import { beforeEach, afterEach, expect } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'

// Three behaviours of the PowerShell hook that the bash and zsh adapters already had:
//
//  0. `redlog attach <file>...` POSTs each named file to `/api/artifact` and says
//     what became of it (D36, ruling 91; test/shell-attach.test.ts is the POSIX twin).
//
//  1. `redlog status` asks the running RedLog (`/api/health`, then
//     `/api/recording`) and answers with the same line heads, exit 0 only while
//     this terminal is recorded (the answer is in `$LASTEXITCODE`).
//  2. An event that was dropped, neither delivered nor spooled because no
//     project is open, is said once per reason at the next prompt.
//
// They run where `pwsh` exists (CI has it on Linux, macOS and Windows; Windows
// PowerShell 5.1 as well where installed) and skip elsewhere. Assertions use
// ASCII fragments only: the console code page mangles the middle dot and the
// em dash the lines carry.

const HOOK = path.resolve(__dirname, '..', 'hooks', 'shell-hook.ps1')

const pwsh = requires('pwsh')
const shells = pwsh.ok
  ? ['pwsh', 'powershell'].filter((exe) => spawnSync(exe, ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' }).status === 0)
  : ['pwsh']

interface App { projectOpen: boolean; recording: boolean; refuseToken?: boolean; recordingBody?: string }

function serve(app: App): Promise<{ port: number; close: () => void; paths: string[] }> {
  const paths: string[] = []
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      paths.push(`${req.method} ${req.url} auth=${req.headers.authorization ?? ''}`)
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/api/health') { res.end(JSON.stringify({ ok: true, version: 'test', projectOpen: app.projectOpen })); return }
      if (req.url === '/api/recording' && req.headers.authorization === 'Bearer tok' && !app.refuseToken) {
        res.end(app.recordingBody ?? JSON.stringify({ recording: app.recording })); return
      }
      if (req.url === '/api/recording') { res.statusCode = 401; res.end('{}'); return }
      res.statusCode = 404; res.end('{}')
    })
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: (server.address() as { port: number }).port, close: () => server.close(), paths })
    })
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = http.createServer()
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)) })
  })
}

/** An app that records every `/api/artifact` request and answers it by `mode`. */
function serveArtifact(mode: 'created' | '503'): Promise<{ port: number; close: () => void; seen: Array<{ url: string; auth: string; body: Record<string, unknown> | null }> }> {
  const seen: Array<{ url: string; auth: string; body: Record<string, unknown> | null }> = []
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        let body: Record<string, unknown> | null = null
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> } catch { /* recorded as null */ }
        seen.push({ url: req.url ?? '', auth: req.headers.authorization ?? '', body })
        res.setHeader('Content-Type', 'application/json')
        if (mode === '503') { res.statusCode = 503; res.end(JSON.stringify({ error: 'No project open' })); return }
        res.statusCode = 201
        res.end(JSON.stringify({ stored: 'artifacts/0123456789ab-scan.nmap', sha256: 'ab12cd34ef56'.repeat(5) + 'abcd', size: 12, duplicate: false, event_id: 'e1' }))
      })
    })
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: (server.address() as { port: number }).port, close: () => server.close(), seen })
    })
  })
}

/** An app whose `/api/events` answer is read from a file on every request. */
function serveEvents(modeFile: string): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        let mode = 'ok'
        try { mode = fs.readFileSync(modeFile, 'utf8').trim() } catch { /* keep ok */ }
        if (mode === 'reset') { req.socket.destroy(); return }
        res.setHeader('Content-Type', 'application/json')
        if (mode === '503') { res.statusCode = 503; res.end(JSON.stringify({ error: 'No project open' })); return }
        res.end(JSON.stringify({ ok: true }))
      })
    })
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: (server.address() as { port: number }).port, close: () => server.close() })
    })
  })
}

function makeHome(opts: { port?: number | null; identity?: boolean; terminalApp?: string }): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-psstatus-'))
  const dir = path.join(home, '.redlog')
  fs.mkdirSync(dir, { recursive: true })
  if (opts.identity !== false) {
    fs.writeFileSync(path.join(dir, 'active-identity.json'), JSON.stringify({ engagementId: 'status-project', operatorId: 'status-operator' }))
  }
  if (opts.port != null) {
    fs.writeFileSync(path.join(dir, 'api-port'), String(opts.port))
    fs.writeFileSync(path.join(dir, 'api-token'), 'tok')
  }
  if (opts.terminalApp) fs.writeFileSync(path.join(dir, 'terminal-app'), opts.terminalApp)
  return home
}

function collect(exe: string, args: string[], home: string, env: Record<string, string>, stdin?: string[]): Promise<string> {
  const child = spawn(exe, args, {
    env: { ...process.env, USERPROFILE: home, HOME: home, ...env },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let out = ''
  child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8') })
  child.stderr.on('data', (d: Buffer) => { out += d.toString('utf8') })
  const closed = new Promise<void>((resolve) => child.on('close', () => resolve()))
  for (const c of stdin ?? []) child.stdin.write(`${c}\n`)
  child.stdin.end()
  return closed.then(() => out)
}

async function status(exe: string, home: string, sub = 'status'): Promise<{ out: string; rc: number }> {
  const command = `. '${HOOK}'; redlog ${sub}; Write-Output "rc=$LASTEXITCODE"`
  const out = await collect(exe, ['-NoLogo', '-NoProfile', '-Command', command], home, {})
  return { out, rc: Number(/rc=(\d+)/.exec(out)?.[1] ?? NaN) }
}

async function typed(exe: string, home: string, commands: string[], env: Record<string, string>): Promise<string> {
  return collect(exe, ['-NoLogo', '-NoProfile', '-NoExit', '-Command', `. '${HOOK}'`], home, env, commands)
}

pwsh.describe.each(shells)('%s redlog status', (ps) => {
  let home = ''
  let close: (() => void) | null = null
  beforeEach(() => { home = ''; close = null })
  afterEach(() => {
    close?.()
    if (home) fs.rmSync(home, { recursive: true, force: true })
  })

  pwsh.it('recording: says so, with the project, exit 0', async () => {
    const app = await serve({ projectOpen: true, recording: true })
    close = app.close
    home = makeHome({ port: app.port })
    const r = await status(ps, home)
    expect(r.out).toContain('recording enabled')
    expect(r.out).toContain('project status-project')
    expect(r.rc, r.out).toBe(0)
    expect(app.paths).toContain('GET /api/recording auth=Bearer tok')
  }, 60_000)

  pwsh.it('paused: says so, exit non-zero', async () => {
    const app = await serve({ projectOpen: true, recording: false })
    close = app.close
    home = makeHome({ port: app.port })
    const r = await status(ps, home)
    expect(r.out).toContain('recording paused')
    expect(r.out).not.toContain('recording enabled')
    expect(r.rc, r.out).toBeGreaterThan(0)
  }, 60_000)

  pwsh.it('no project open: says so and does not ask /api/recording', async () => {
    const app = await serve({ projectOpen: false, recording: true })
    close = app.close
    home = makeHome({ port: app.port })
    const r = await status(ps, home)
    expect(r.out).toContain('RedLog running, no project open')
    expect(r.rc, r.out).toBeGreaterThan(0)
    expect(app.paths.some((p) => p.includes('/api/recording'))).toBe(false)
  }, 60_000)

  pwsh.it('not reachable: nothing listens on the port the files name', async () => {
    home = makeHome({ port: await freePort() })
    const r = await status(ps, home)
    expect(r.out).toContain('RedLog not reachable')
    // A project is known, so the commands are spooled: said, with what is not (#101).
    expect(r.out).toContain('commands are kept and taken in within a minute while the project is open, their output is not')
    expect(r.rc, r.out).toBeGreaterThan(0)
  }, 60_000)

  pwsh.it('not reachable with no project known: promises nothing is kept (#101)', async () => {
    home = makeHome({ port: await freePort(), identity: false })
    const r = await status(ps, home)
    expect(r.out).toContain('RedLog not reachable')
    expect(r.out).not.toContain('commands are kept')
  }, 60_000)

  pwsh.it('not reachable: no port file', async () => {
    home = makeHome({})
    const r = await status(ps, home)
    expect(r.out).toContain('RedLog not reachable')
    expect(r.rc, r.out).toBeGreaterThan(0)
  }, 60_000)

  pwsh.it('a refused token is "could not be read"', async () => {
    const app = await serve({ projectOpen: true, recording: true, refuseToken: true })
    close = app.close
    home = makeHome({ port: app.port })
    const r = await status(ps, home)
    expect(r.out).toContain('RedLog running, recording state could not be read')
    expect(r.rc, r.out).toBeGreaterThan(0)
  }, 60_000)

  pwsh.it('an answer of another shape is "could not be read"', async () => {
    const app = await serve({ projectOpen: true, recording: true, recordingBody: '{"state":"on"}' })
    close = app.close
    home = makeHome({ port: app.port })
    const r = await status(ps, home)
    expect(r.out).toContain('RedLog running, recording state could not be read')
    expect(r.out).not.toContain('recording enabled')
    expect(r.rc, r.out).toBeGreaterThan(0)
  }, 60_000)

  pwsh.it('a machine set to record one terminal app: says so and asks RedLog nothing', async () => {
    const app = await serve({ projectOpen: true, recording: true })
    close = app.close
    home = makeHome({ port: app.port, terminalApp: 'iTerm' })
    const r = await status(ps, home)
    expect(r.out).toContain('this terminal is not recorded')
    expect(r.out).toContain('record only in iTerm')
    expect(r.rc, r.out).toBeGreaterThan(0)
    expect(app.paths).toEqual([])
  }, 60_000)

  pwsh.it('any other subcommand prints the usage and exits 2', async () => {
    home = makeHome({})
    const r = await status(ps, home, 'stop')
    expect(r.out).toContain('usage: redlog status')
    expect(r.rc, r.out).toBe(2)
  }, 60_000)

  pwsh.it('no identity file: the project reads (none)', async () => {
    const app = await serve({ projectOpen: true, recording: true })
    close = app.close
    home = makeHome({ port: app.port, identity: false })
    const r = await status(ps, home)
    expect(r.out).toContain('project (none)')
    expect(r.rc, r.out).toBe(0)
  }, 60_000)
})

pwsh.describe.each(shells)('%s says once per reason that a command was not recorded', (ps) => {
  let home = ''
  let close: (() => void) | null = null
  beforeEach(() => { home = ''; close = null })
  afterEach(() => {
    close?.()
    if (home) fs.rmSync(home, { recursive: true, force: true })
  })

  const reasons = (out: string): string[] => out.split(/\r?\n/).filter((l) => l.includes('not being recorded'))
    .map((l) => (l.includes('no project is open in RedLog') ? 'no-project' : l.includes('RedLog is not reachable') ? 'unreachable' : l))

  pwsh.it('says a reason once, again on a change, and again after a delivered event', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-psmode-'))
    const modeFile = path.join(dir, 'mode')
    // Delivered first: only a terminal that has recorded is told it stopped.
    fs.writeFileSync(modeFile, 'ok')
    const app = await serveEvents(modeFile)
    close = () => { app.close(); fs.rmSync(dir, { recursive: true, force: true }) }
    home = makeHome({ port: app.port, identity: false })
    const set = (m: string): string => `Set-Content -Path $env:REDLOG_TEST_MODE -Value ${m}`
    const out = await typed(ps, home, [
      'Write-Output zero', set('503'), 'Write-Output one', 'Write-Output two', set('reset'), 'Write-Output four', set('503'), set('ok'), set('503')
      // Each prompt waits for its own events (#25): the mode changes must land
      // between the same two sends as when the prompt sent them itself.
    ], { REDLOG_TEST_MODE: modeFile, REDLOG_OUTBOX_SYNC: '1' })
    expect(reasons(out), out).toEqual(['no-project', 'unreachable', 'no-project', 'no-project'])
  }, 60_000)

  // Since the outbox (#25), a prompt waits 5 ms for its command's events and a
  // later answer is said at the next prompt. With commands piped in, the shell
  // can reach its last prompt before a slow sender has answered (a loaded CI
  // runner, #332), and nothing is said at all. REDLOG_OUTBOX_SYNC=1 makes each
  // prompt wait for its own events, so the line is said where the cases count it.
  // The owner's case (2026-12-27): RedLog never started, or never opened a
  // project, while this terminal was open. Nothing stopped, nothing is said.
  pwsh.it('RedLog closed and no project, never recorded: nothing is said', async () => {
    home = makeHome({ identity: false })
    const out = await typed(ps, home, ['Write-Output one', 'Write-Output two'], { REDLOG_OUTBOX_SYNC: '1' })
    expect(out).toContain('two')
    expect(out).not.toContain('not being recorded')
  }, 60_000)

  pwsh.it('RedLog answering with no project, never recorded: nothing is said', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-psmode-'))
    const modeFile = path.join(dir, 'mode')
    fs.writeFileSync(modeFile, '503')
    const app = await serveEvents(modeFile)
    close = () => { app.close(); fs.rmSync(dir, { recursive: true, force: true }) }
    home = makeHome({ port: app.port, identity: false })
    const out = await typed(ps, home, ['Write-Output one', 'Write-Output two'], { REDLOG_TEST_MODE: modeFile, REDLOG_OUTBOX_SYNC: '1' })
    expect(out).toContain('two')
    expect(reasons(out), out).toEqual([])
  }, 60_000)

  // Loaded while RedLog ran with a project open: recording from the start
  // (coordinator decision, 2026-12-27).
  pwsh.it('loaded with a project open, lost before any delivery: one line', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-psmode-'))
    const modeFile = path.join(dir, 'mode')
    fs.writeFileSync(modeFile, '503')
    const app = await serveEvents(modeFile)
    close = () => { app.close(); fs.rmSync(dir, { recursive: true, force: true }) }
    home = makeHome({ port: app.port })
    const ident = path.join(home, '.redlog', 'active-identity.json')
    const out = await typed(ps, home, [
      `Remove-Item -LiteralPath '${ident}'`, 'Write-Output one', 'Write-Output two'
    ], { REDLOG_TEST_MODE: modeFile, REDLOG_OUTBOX_SYNC: '1' })
    expect(out).toContain('two')
    expect(reasons(out), out).toEqual(['no-project'])
  }, 60_000)

  pwsh.it('recorded, then RedLog closed with no project: one line, however many commands', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-psmode-'))
    const modeFile = path.join(dir, 'mode')
    fs.writeFileSync(modeFile, 'ok')
    const app = await serveEvents(modeFile)
    close = () => { app.close(); fs.rmSync(dir, { recursive: true, force: true }) }
    home = makeHome({ port: app.port, identity: false })
    const portFile = path.join(home, '.redlog', 'api-port')
    const out = await typed(ps, home, [
      'Write-Output live',
      `Remove-Item -LiteralPath '${portFile}'`,
      'Write-Output one', 'Write-Output two'
    ], { REDLOG_OUTBOX_SYNC: '1' })
    const said = out.split(/\r?\n/).filter((l) => l.includes('RedLog is not reachable; this terminal is not being recorded'))
    expect(said, out).toHaveLength(1)
  }, 60_000)

  pwsh.it('RedLog closed with a project: the events are spooled and nothing is said', async () => {
    home = makeHome({})
    // Synchronous too: without it, "nothing is said" also holds when the
    // sender has not answered yet.
    const out = await typed(ps, home, ['Write-Output one', 'Write-Output two'], { REDLOG_OUTBOX_SYNC: '1' })
    expect(out).not.toContain('not being recorded')
    const pending = path.join(home, '.redlog', 'pending')
    expect(fs.existsSync(pending) && fs.readdirSync(pending).some((f) => f.endsWith('.json'))).toBe(true)
  }, 60_000)
})

pwsh.describe.each(shells)('%s redlog attach', (ps) => {
  let home = ''
  let close: (() => void) | null = null
  beforeEach(() => { home = ''; close = null })
  afterEach(() => {
    close?.()
    if (home) fs.rmSync(home, { recursive: true, force: true })
  })

  /** Runs `redlog attach <args>` in a work directory holding `scan.nmap` (12 bytes) and `empty.txt`. */
  const attach = async (exe: string, args: string): Promise<{ out: string; rc: number }> => {
    const work = path.join(home, 'work')
    fs.mkdirSync(work, { recursive: true })
    fs.writeFileSync(path.join(work, 'scan.nmap'), 'twelve bytes')
    fs.writeFileSync(path.join(work, 'empty.txt'), '')
    const command = `. '${HOOK}'; Set-Location '${work}'; redlog attach ${args}; Write-Output "rc=$LASTEXITCODE"`
    const out = await collect(exe, ['-NoLogo', '-NoProfile', '-Command', command], home, {})
    return { out, rc: Number(/rc=(\d+)/.exec(out)?.[1] ?? NaN) }
  }

  pwsh.it('attaches a file given relatively: absolute path, terminal id and token sent, one line said, rc 0', async () => {
    const app = await serveArtifact('created')
    close = app.close
    home = makeHome({ port: app.port })
    const r = await attach(ps, 'scan.nmap')
    expect(r.out).toMatch(/\[redlog\] attached scan\.nmap .* sha256 ab12cd34ef56 .* 12 bytes/)
    expect(r.rc, r.out).toBe(0)
    expect(app.seen).toHaveLength(1)
    expect(app.seen[0].url).toBe('/api/artifact')
    expect(app.seen[0].auth).toBe('Bearer tok')
    const sent = String(app.seen[0].body?.path)
    expect(sent.endsWith('scan.nmap')).toBe(true)
    expect(path.isAbsolute(sent)).toBe(true)
    expect(String(app.seen[0].body?.terminal_id).length).toBeGreaterThan(0)
    // PowerShell does not expand a wildcard for a function; the hook does.
    const w = await attach(ps, 'scan.*')
    expect(w.out).toMatch(/\[redlog\] attached scan\.nmap /)
    expect(w.rc, w.out).toBe(0)
    expect(app.seen).toHaveLength(2)
    expect(String(app.seen[1].body?.path).endsWith('scan.nmap')).toBe(true)
  }, 60_000)

  pwsh.it('a missing file and an empty one are said, nothing is asked of RedLog, rc 1', async () => {
    const app = await serveArtifact('created')
    close = app.close
    home = makeHome({ port: app.port })
    const r = await attach(ps, 'nope.txt empty.txt')
    expect(r.out).toContain('[redlog] attach: not a file: nope.txt')
    expect(r.out).toContain('[redlog] attach: empty file: empty.txt')
    expect(r.rc, r.out).toBe(1)
    expect(app.seen).toEqual([])
  }, 60_000)

  pwsh.it('no project open (503): says so, rc 1', async () => {
    const app = await serveArtifact('503')
    close = app.close
    home = makeHome({ port: app.port })
    const r = await attach(ps, 'scan.nmap')
    expect(r.out).toContain('no project is open in RedLog; nothing was attached')
    expect(r.rc, r.out).toBe(1)
  }, 60_000)

  pwsh.it('not reachable: nothing listens on the port the files name, rc 1', async () => {
    home = makeHome({ port: await freePort() })
    const r = await attach(ps, 'scan.nmap')
    expect(r.out).toContain('[redlog] attach: RedLog is not reachable; nothing was attached')
    expect(r.rc, r.out).toBe(1)
  }, 60_000)

  pwsh.it('no argument: prints the usage, rc 2', async () => {
    home = makeHome({})
    const r = await attach(ps, '')
    expect(r.out).toContain('usage: redlog attach <file>...')
    expect(r.rc, r.out).toBe(2)
  }, 60_000)
})
