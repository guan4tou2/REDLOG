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

async function runShell(exe: string, home: string, commands: string[]): Promise<Spooled[]> {
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NoExit', '-Command', `. '${HOOK}'`], {
    env: { ...process.env, USERPROFILE: home, HOME: home, REDLOG_DEBUG_TIMING: path.join(home, 'timing.log') },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  child.stdout.on('data', () => undefined)
  child.stderr.on('data', () => undefined)
  const closed = new Promise<void>((resolve) => child.on('close', () => resolve()))
  for (const c of commands) child.stdin.write(`${c}\n`)
  child.stdin.end()
  await closed
  const tlog = path.join(home, 'timing.log')
  console.log(`[DEBUG-196] ${exe} ${commands.length} cmds:\n` + (fs.existsSync(tlog) ? fs.readFileSync(tlog, 'utf8') : '(no timing)'))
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

/** Holds the port and answers nothing. */
function deadPort(): Promise<Listener> {
  const held: net.Socket[] = []
  const server = net.createServer((socket) => { held.push(socket); socket.on('error', () => undefined) })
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

  it('asks again as soon as the port file is written again', async () => {
    listener = await deadPort()
    fs.writeFileSync(portFile, String(listener.port))
    // RedLog starting writes the file. Here the second command does, with the
    // same port, so the stand-in can count the attempt that follows.
    const rewrite = `Set-Content -LiteralPath '${portFile}' -Value '${listener.port}'`
    const events = await runShell(ps, home, ['Write-Output one', rewrite, 'Write-Output three'])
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

  // TEMP DEBUG #196: sample the drop timing several times without asserting.
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('DEBUG-196 drop sample under CPU load %i', async () => {
    listener = await droppingPort()
    fs.writeFileSync(portFile, String(listener.port))
    const burners = Array.from({ length: os.cpus().length * 3 }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }))
    try {
      await new Promise((r) => setTimeout(r, 300))
      await runShell(ps, home, ['Write-Output one', 'Write-Output two'])
    } finally { for (const b of burners) b.kill() }
    console.log(`[DEBUG-196] ${ps} cpus=${os.cpus().length} attempts=${listener.attempts()}`)
  }, 120_000)
  it.each([1, 2, 3])('DEBUG-196 dead port under CPU load %i', async () => {
    listener = await deadPort()
    fs.writeFileSync(portFile, String(listener.port))
    const burners = Array.from({ length: os.cpus().length * 3 }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }))
    try {
      await new Promise((r) => setTimeout(r, 300))
      await runShell(ps, home, ['Write-Output one', 'Write-Output two', 'Write-Output three'])
    } finally { for (const b of burners) b.kill() }
    console.log(`[DEBUG-196] ${ps} dead attempts=${listener.attempts()}`)
  }, 120_000)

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
