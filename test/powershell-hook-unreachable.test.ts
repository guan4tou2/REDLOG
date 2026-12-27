import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'

// #25. RedLog leaves `api-port` and `api-token` behind when it crashes or is
// uninstalled, so the hook took it for running and POSTed both rows of every
// command at a port nobody held. Windows does not refuse that quickly: each
// POST waited out its 2 s timeout, about 4.3 s in front of every prompt, until
// RedLog was started again. The hook now remembers a POST that waited and got
// no answer, and goes straight to the spool, which is where a failed POST ends
// up anyway. A failure that came back at once is not remembered.
//
// The stand-in for the dead port accepts a connection and never answers, so
// each attempt costs its real 2 s and is counted. Dropping the connection
// would be quicker, but Windows PowerShell 5.1 retries a dropped request once
// by itself and the count doubles.

const HOOK = path.resolve(__dirname, '..', 'hooks', 'shell-hook.ps1')
const pwsh = requires('pwsh')
const canListen = requires('listen')
const shells = pwsh.ok
  ? ['pwsh', 'powershell'].filter((exe) => spawnSync(exe, ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' }).status === 0)
  : ['pwsh']

type Spooled = { subtype: string; command: string }

async function runShell(exe: string, home: string, commands: string[], after = ''): Promise<Spooled[]> {
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NoExit', '-Command', `. '${HOOK}'${after}`], {
    env: { ...process.env, USERPROFILE: home, HOME: home },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  child.stdout.on('data', () => undefined)
  child.stderr.on('data', () => undefined)
  const closed = new Promise<void>((resolve) => child.on('close', () => resolve()))
  for (const c of commands) child.stdin.write(`${c}\n`)
  child.stdin.end()
  await closed
  const pending = path.join(home, '.redlog', 'pending')
  if (!fs.existsSync(pending)) return []
  return fs.readdirSync(pending).filter((f) => f.endsWith('.json')).sort()
    .map((f) => (JSON.parse(fs.readFileSync(path.join(pending, f), 'utf8')) as { data: Spooled }).data)
}

interface Listener { port: number; attempts: () => number; close: () => Promise<void> }

function listen(server: net.Server, attempts: () => number): Promise<Listener> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: (server.address() as net.AddressInfo).port,
    attempts,
    close: () => new Promise<void>((done) => server.close(() => done()))
  })))
}

/** Holds the port and answers nothing. `onAttempt` runs on each connection. */
function deadPort(onAttempt: () => void = () => undefined): Promise<Listener> {
  const held: net.Socket[] = []
  const server = net.createServer((socket) => { held.push(socket); socket.on('error', () => undefined); onAttempt() })
  return listen(server, () => held.length).then((l) => ({
    ...l,
    close: () => { for (const socket of held) socket.destroy(); return l.close() }
  }))
}

/** Drops every connection at once: a failure that costs no wait. */
function droppingPort(): Promise<Listener> {
  let n = 0
  return listen(net.createServer((socket) => { n += 1; socket.on('error', () => undefined); socket.destroy() }), () => n)
}

/** RedLog with no project open: it answers, with 503. */
function noProject(): Promise<Listener> {
  let n = 0
  return listen(http.createServer((_req, res) => { n += 1; res.writeHead(503, { Connection: 'close' }); res.end('{}') }), () => n)
}

// Set after the hook is loaded, so it must reach the sender's runspace, which
// is started at load: through the sender state, read on every send. Set on
// the prompt's own copy as well, for REDLOG_SENDER=off.
const threshold = (ms: number): string =>
  `; $script:_RedLogSlowFailureMs = ${ms}; $global:_RedLogSenderState.SlowFailureMs = ${ms}`
const NO_THRESHOLD = threshold(0)

const describePowerShell = canListen.ok ? pwsh.describe : describe.skip
describePowerShell.each(shells)('the %s hook and a port nobody answers on (#25)', (ps) => {
  let home: string
  let portFile: string
  let listener: Listener | null = null
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-psdead-'))
    const dir = path.join(home, '.redlog')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'active-identity.json'), JSON.stringify({ engagementId: 'eng-1', operatorId: 'op-1' }))
    fs.writeFileSync(path.join(dir, 'api-token'), 'token')
    portFile = path.join(dir, 'api-port')
  })
  afterEach(async () => {
    await listener?.close()
    listener = null
    fs.rmSync(home, { recursive: true, force: true })
  })

  const commandsOf = (events: Spooled[], subtype: string): string[] =>
    events.filter((e) => e.subtype === subtype).map((e) => e.command)

  it('asks once, then keeps every row without asking again', async () => {
    listener = await deadPort()
    fs.writeFileSync(portFile, String(listener.port))
    const typed = ['Write-Output one', 'Write-Output two', 'Write-Output three']
    const events = await runShell(ps, home, typed)
    // Six rows, and before this one attempt for each of them.
    expect(listener.attempts()).toBe(1)
    // The spool contract is untouched: nothing that was not delivered is dropped.
    expect(commandsOf(events, 'command_start')).toEqual(typed)
    expect(commandsOf(events, 'command_end')).toEqual(typed)
  }, 120_000)

  it('keeps the row it is still sending when the shell exits', async () => {
    // The shell exits while its first POST is still waiting on the dead port.
    // On a loaded Windows runner that POST (2 s, plus loading the web stack)
    // outlived the 2.5 s the exit waited past the last answer, and the row was
    // left in the outbox for a next shell to sweep: `Write-Output one` was
    // missing from the spool. A 100 ms wait makes that case happen every run.
    listener = await deadPort()
    fs.writeFileSync(portFile, String(listener.port))
    const typed = ['Write-Output one', 'Write-Output two', 'Write-Output three']
    const events = await runShell(ps, home, typed, '; $global:_RedLogSenderState.ExitIdleMs = 100')
    expect(listener.attempts()).toBe(1)
    expect(commandsOf(events, 'command_start')).toEqual(typed)
    expect(commandsOf(events, 'command_end')).toEqual(typed)
    // Nothing is left behind for another shell, and the spool is in order.
    expect(fs.readdirSync(path.join(home, '.redlog', 'outbox')).filter((f) => f.endsWith('.json'))).toEqual([])
    expect(events.map((e) => e.subtype).slice(0, 2)).toEqual(['command_start', 'command_end'])
  }, 120_000)

  it('keeps each row once, in order, when the exit stops waiting while the sender holds one', async () => {
    // The window of #329: the sender has taken an event but not yet marked it
    // `Current`, and the exit's wait runs out. The exit once swept the outbox
    // then and kept that event twice, or out of order. Here every take is held
    // 300 ms, past a 100 ms exit wait, so the exit stops waiting in that
    // window on every run.
    listener = await deadPort()
    fs.writeFileSync(portFile, String(listener.port))
    const typed = ['Write-Output one', 'Write-Output two', 'Write-Output three']
    const events = await runShell(ps, home, typed,
      '; $global:_RedLogSenderState.ExitIdleMs = 100; $global:_RedLogSenderState.TakePauseMs = 300')
    expect(events.map((e) => `${e.subtype} ${e.command}`)).toEqual(
      typed.flatMap((c) => [`command_start ${c}`, `command_end ${c}`]))
    expect(fs.readdirSync(path.join(home, '.redlog', 'outbox')).filter((f) => f.endsWith('.json'))).toEqual([])
  }, 120_000)

  it('asks again as soon as the port file is written again', async () => {
    // The stand-in marks the first attempt, which the rewrite waits for: the
    // sender runs beside the prompt, so a rewrite made before the sender first
    // asked was simply the file that ask read, and there was nothing to ask
    // again (main CI, 3977b3e8 and dfd99d64). The pause makes the sender that
    // late every time, so the rewrite has to wait for the attempt.
    const asked = path.join(home, 'first-attempt')
    listener = await deadPort(() => { if (!fs.existsSync(asked)) fs.writeFileSync(asked, '') })
    fs.writeFileSync(portFile, String(listener.port))
    // RedLog starting writes the file. Here the second command does, with the
    // same port, once the first attempt is waiting, so the stand-in can count
    // the attempt that follows. 30 s only bounds a hook that never asks.
    const rewrite = `$until = [DateTime]::UtcNow.AddSeconds(30); ` +
      `while (-not (Test-Path -LiteralPath '${asked}') -and [DateTime]::UtcNow -lt $until) { Start-Sleep -Milliseconds 20 }; ` +
      `Set-Content -LiteralPath '${portFile}' -Value '${listener.port}'`
    const events = await runShell(ps, home, ['Write-Output one', rewrite, 'Write-Output three'], '; $global:_RedLogSenderState.TakePauseMs = 300')
    expect(listener.attempts()).toBe(2)
    expect(commandsOf(events, 'command_end')).toHaveLength(3)
  }, 120_000)

  it('keeps asking when the failure came back at once', async () => {
    listener = await droppingPort()
    fs.writeFileSync(portFile, String(listener.port))
    const events = await runShell(ps, home, ['Write-Output one', 'Write-Output two'])
    // Nothing was waited for, so there is nothing to save by not asking: a
    // RedLog that dropped one request must be seen by the next command.
    // Windows PowerShell 5.1 retries a dropped request once by itself, so the
    // count is the four rows or twice that.
    expect(listener.attempts()).toBeGreaterThanOrEqual(4)
    expect(commandsOf(events, 'command_end')).toHaveLength(2)
  }, 120_000)

  it('keeps asking when the failure was a reset, however long it took (#196)', async () => {
    // On a loaded runner the first request of a shell took up to 1.3 s before
    // its reset came back, only because the web stack was loading. With no
    // threshold at all every failure is slow, so this is that case every time.
    listener = await droppingPort()
    fs.writeFileSync(portFile, String(listener.port))
    const events = await runShell(ps, home, ['Write-Output one', 'Write-Output two'], NO_THRESHOLD)
    expect(listener.attempts()).toBeGreaterThanOrEqual(4)
    expect(commandsOf(events, 'command_end')).toHaveLength(2)
  }, 120_000)

  it('still asks a port that never answers only once with no threshold', async () => {
    // The other side of the case above: a reset is not taken for a dead port,
    // and a wait still is, so the fix does not hide the stale port of #25.
    listener = await deadPort()
    fs.writeFileSync(portFile, String(listener.port))
    const typed = ['Write-Output one', 'Write-Output two']
    const events = await runShell(ps, home, typed, NO_THRESHOLD)
    expect(listener.attempts()).toBe(1)
    expect(commandsOf(events, 'command_end')).toEqual(typed)
  }, 120_000)

  it('the threshold set after load is the one the sender uses', async () => {
    // Under a threshold longer than the 2 s deadline, even a wait is quick, so
    // a port that never answers is asked for both rows. A sender that kept the
    // 1000 ms it was started with asks once, and the two cases above would not
    // test what they say.
    listener = await deadPort()
    fs.writeFileSync(portFile, String(listener.port))
    const events = await runShell(ps, home, ['Write-Output one'], threshold(60_000))
    expect(listener.attempts()).toBe(2)
    expect(commandsOf(events, 'command_end')).toEqual(['Write-Output one'])
  }, 120_000)

  it('takes a cancelled request for a wait, whatever the socket says under it', () => {
    // Linux and macOS report our own 2 s deadline as an aborted socket under
    // the cancellation, which read as a drop: a port that never answers was
    // asked again on every command. Built here, so every run sees both shapes.
    if (ps !== 'pwsh') return
    const probe = [
      `. '${HOOK}'`,
      'Add-Type -AssemblyName System.Net.Http',
      '$aborted = [System.Net.Sockets.SocketException]::new(10053)',
      '$reset = [System.Net.Sockets.SocketException]::new(10054)',
      "$deadline = [System.Threading.Tasks.TaskCanceledException]::new('deadline', [System.Net.Http.HttpRequestException]::new('h', $aborted))",
      "Write-Output \"deadline=$(_RedLogPeerDropped $deadline)\"",
      "Write-Output \"reset=$(_RedLogPeerDropped ([System.Net.Http.HttpRequestException]::new('h', $reset)))\"",
      "Write-Output \"aborted=$(_RedLogPeerDropped ([System.Net.Http.HttpRequestException]::new('h', $aborted)))\""
    ].join('; ')
    const out = spawnSync(ps, ['-NoLogo', '-NoProfile', '-Command', probe], {
      env: { ...process.env, USERPROFILE: home, HOME: home }, encoding: 'utf8'
    }).stdout
    expect(out).toContain('deadline=False')
    expect(out).toContain('reset=True')
    expect(out).toContain('aborted=True')
  }, 60_000)

  it('keeps asking a RedLog that answers, even with an error', async () => {
    listener = await noProject()
    fs.writeFileSync(portFile, String(listener.port))
    const events = await runShell(ps, home, ['Write-Output one', 'Write-Output two'])
    // An answer is not a dead port: a project opened a moment later must be
    // seen by the very next command.
    expect(listener.attempts()).toBe(4)
    expect(commandsOf(events, 'command_end')).toHaveLength(2)
  }, 120_000)
})
