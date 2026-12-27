import { afterAll, describe, expect } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'

// #25. The PowerShell prompt sent both rows of every command itself, two
// POSTs in front of each prompt, each with a 2 s timeout. Now it writes each
// event to `outbox/` and a sender, a runspace of the same shell, delivers it.
// What must not change: every event arrives, in order; a RedLog that does not
// answer still leaves them in `pending/`; a shell that dies before its sender
// got to them loses none, because the next shell moves them into `pending/`.

const HOOK = path.resolve(__dirname, '..', 'hooks', 'shell-hook.ps1')
const pwsh = requires('pwsh')
const canListen = requires('listen')
const shells = pwsh.ok
  ? ['pwsh', 'powershell'].filter((exe) => spawnSync(exe, ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' }).status === 0)
  : ['pwsh']

interface Received { subtype: string; command: string }

function makeHome(port: number | null, identity = true): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-psoutbox-'))
  const dir = path.join(home, '.redlog')
  fs.mkdirSync(dir, { recursive: true })
  if (identity) fs.writeFileSync(path.join(dir, 'active-identity.json'), JSON.stringify({ engagementId: 'eng-1', operatorId: 'op-1' }))
  if (port !== null) {
    fs.writeFileSync(path.join(dir, 'api-port'), String(port))
    fs.writeFileSync(path.join(dir, 'api-token'), 'token')
  }
  return home
}

/** RedLog, answering each event after `delayMs`. */
function serve(delayMs: number): Promise<{ port: number; got: Received[]; close: () => void }> {
  const got: Received[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      try { got.push((JSON.parse(body) as { data: Received }).data) } catch { /* not an event */ }
      setTimeout(() => res.writeHead(201, { 'Content-Type': 'application/json' }).end('{}'), delayMs)
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: (server.address() as { port: number }).port, got, close: () => server.close()
  })))
}

function run(exe: string, home: string, commands: string[], env: Record<string, string> = {}, mark = ''): Promise<{ ms: number; markMs: number; out: string }> {
  const started = Date.now()
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NoExit', '-Command', `. '${HOOK.replace(/'/g, "''")}'`], {
    env: { ...process.env, USERPROFILE: home, HOME: home, ...env },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let out = ''
  let markMs = -1
  child.stdout.on('data', (c: Buffer) => {
    out += c.toString()
    if (mark && markMs < 0 && out.includes(mark)) markMs = Date.now() - started
  })
  child.stderr.on('data', (c: Buffer) => { out += c.toString() })
  const closed = new Promise<void>((resolve) => child.on('close', () => resolve()))
  for (const c of commands) child.stdin.write(`${c}\n`)
  child.stdin.end()
  return closed.then(() => ({ ms: Date.now() - started, markMs, out }))
}

function pending(home: string): Received[] {
  const dir = path.join(home, '.redlog', 'pending')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
    .map((f) => (JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { data: Received }).data)
}

function outbox(home: string): string[] {
  const dir = path.join(home, '.redlog', 'outbox')
  return fs.existsSync(dir) ? fs.readdirSync(dir) : []
}

const describePowerShell = canListen.ok ? pwsh.describe : describe.skip
describePowerShell.each(shells)('the %s hook\'s outbox (#25)', (ps) => {
  const homes: string[] = []
  const home = (port: number | null, identity = true): string => { const h = makeHome(port, identity); homes.push(h); return h }
  const lines = Array.from({ length: 8 }, (_, i) => `Write-Output step${i}`)

  pwsh.it('delivers every event in order, and leaves nothing behind', async () => {
    const app = await serve(0)
    try {
      const h = home(app.port)
      await run(ps, h, lines)
      const sent = app.got.map((e) => `${e.subtype} ${e.command}`)
      expect(sent).toEqual(lines.flatMap((l) => [`command_start ${l}`, `command_end ${l}`]))
      expect(outbox(h)).toEqual([])
      expect(pending(h)).toEqual([])
    } finally { app.close() }
  }, 120_000)

  pwsh.it('does not hold the prompt for a RedLog that is slow to answer', async () => {
    // 300 ms per answer: with both sends on the prompt, the last line's
    // output came after seven prompts of 600 ms each, 4.2 s at the least.
    //
    // Each shell is timed twice, in turn, and the faster of each pair is
    // compared. One start of the shell on a loaded CI runner can take a second
    // or more longer than the next (macOS unit 3/3, #431: 2268 ms in one pair,
    // while the test's time on that runner is 9-12 s on every branch); a
    // blocking prompt is slow on both of its runs.
    const slow = await serve(300)
    try {
      const fast: number[] = []
      const slowed: number[] = []
      for (let i = 0; i < 2; i++) {
        fast.push((await run(ps, home(null), lines, {}, 'step7')).markMs)
        const got = slow.got.length
        const h = home(slow.port)
        slowed.push((await run(ps, h, lines, {}, 'step7')).markMs)
        // Every event still arrives: what the exit wait does not cover is in
        // pending/, for RedLog's own replay.
        const all = [...slow.got.slice(got), ...pending(h)].map((e) => `${e.subtype} ${e.command}`)
        expect(new Set(all)).toEqual(new Set(lines.flatMap((l) => [`command_start ${l}`, `command_end ${l}`])))
        expect(outbox(h)).toEqual([])
      }
      const timings = `no RedLog: ${fast.join(', ')} ms; slow RedLog: ${slowed.join(', ')} ms`
      console.log(`[powershell-outbox ${ps}] step7 printed at ${timings}`)
      // Against the same shell with RedLog not running, where the sender
      // only spools: what the slow answers add is well under one of them.
      for (const ms of [...fast, ...slowed]) expect(ms, timings).toBeGreaterThan(0)
      expect(Math.min(...slowed) - Math.min(...fast), timings).toBeLessThan(1_500)
    } finally { slow.close() }
  }, 120_000)

  pwsh.it('keeps in pending/ what a RedLog that is not running cannot take', async () => {
    const h = home(null)
    await run(ps, h, lines.slice(0, 2))
    expect(pending(h).map((e) => `${e.subtype} ${e.command}`)).toEqual([
      'command_start Write-Output step0', 'command_end Write-Output step0',
      'command_start Write-Output step1', 'command_end Write-Output step1'
    ])
    expect(outbox(h)).toEqual([])
  }, 120_000)

  pwsh.it('moves what a dead shell left in the outbox into pending/, or drops it with no project', async () => {
    const h = home(null)
    const dir = path.join(h, '.redlog', 'outbox')
    fs.mkdirSync(dir, { recursive: true })
    // A pid that is not running: the highest a 32-bit pid table can hold.
    const dead = 2147483646
    const event = (cmd: string, ident: boolean): string => JSON.stringify({
      agent_type: 'shell',
      data: { subtype: 'command_start', command: cmd, shell: 'powershell', pid: dead },
      ...(ident ? { _identity: { engagementId: 'eng-1', operatorId: 'op-1' } } : {})
    })
    fs.writeFileSync(path.join(dir, `ps.${dead}.0000000001.aa.json`), event('left behind', true))
    fs.writeFileSync(path.join(dir, `ps.${dead}.0000000002.bb.json`), event('no project then', false))
    await run(ps, h, [])
    expect(pending(h).map((e) => e.command)).toEqual(['left behind'])
    expect(outbox(h)).toEqual([])
  }, 120_000)

  pwsh.it('REDLOG_SENDER=off sends on the prompt, with no outbox', async () => {
    const app = await serve(0)
    try {
      const h = home(app.port)
      await run(ps, h, lines.slice(0, 1), { REDLOG_SENDER: 'off' })
      expect(app.got.map((e) => e.subtype)).toEqual(['command_start', 'command_end'])
      expect(fs.existsSync(path.join(h, '.redlog', 'outbox'))).toBe(false)
    } finally { app.close() }
  }, 120_000)

  afterAll(() => { for (const h of homes) fs.rmSync(h, { recursive: true, force: true }) })
})
