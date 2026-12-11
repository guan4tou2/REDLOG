import { describe, it, expect, afterEach } from 'vitest'
import { requires } from './helpers/requires'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// While a command is relayed, its stdout and stderr are a pseudo-terminal the
// relay reads, so a pager started on them cannot be used. The relay writes four
// small scripts into the work directory (`write_pager_wrappers`); the adapters
// point PAGER, GIT_PAGER, MANPAGER and SYSTEMD_PAGER at them, and a script runs
// the operator's own pager on the real terminal (`pager` mode). Nothing here
// opens a terminal: a PTY run of the same thing is in
// test/{bash,zsh}-transparency.pty.test.ts.

const RELAY = path.resolve(__dirname, '../hooks/redlog-relay.py')
const python = requires('python')
// POSIX only: the scripts are `#!/bin/sh`, and the relay writes none on win32.
const describePosix = process.platform === 'win32' ? describe.skip : python.describe

let dirs: string[] = []
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  dirs = []
})
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pager-'))
  dirs.push(d)
  return d
}

const OPERATOR_ENV = (): NodeJS.ProcessEnv => {
  const env = { ...process.env }
  for (const name of ['PAGER', 'GIT_PAGER', 'MANPAGER', 'SYSTEMD_PAGER']) delete env[name]
  return env
}

/** Call `write_pager_wrappers(dir)` in a process whose environment is `env`. */
function writeWrappers(dir: string, env: NodeJS.ProcessEnv): void {
  const script = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location('relay', ${JSON.stringify(RELAY)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.write_pager_wrappers(sys.argv[1])
`
  const r = spawnSync('python3', ['-c', script, dir], { env, encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
}

/** Run a program in a session of its own, so it has no controlling terminal
 *  and `/dev/tty` cannot be opened. */
function runDetached(cmd: string, args: string[], env: NodeJS.ProcessEnv, input: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (c) => { out += String(c) })
    child.stderr.on('data', (c) => { err += String(c) })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out, err }))
    child.stdin.end(input)
  })
}

describePosix('the relay\'s pager wrappers', () => {
  it('writes one executable script per variable, restoring exactly the operator\'s values', () => {
    const dir = tmp()
    writeWrappers(dir, { ...OPERATOR_ENV(), PAGER: 'less -R', MANPAGER: '' })
    for (const name of ['PAGER', 'GIT_PAGER', 'MANPAGER', 'SYSTEMD_PAGER']) {
      const file = path.join(dir, `pager-${name}`)
      expect(() => fs.accessSync(file, fs.constants.X_OK), `${file} is not executable`).not.toThrow()
      const text = fs.readFileSync(file, 'utf8')
      expect(text.startsWith('#!/bin/sh\n')).toBe(true)
      expect(text).toContain("PAGER='less -R'; export PAGER")
      expect(text).toContain('unset GIT_PAGER')
      expect(text).toContain("MANPAGER=''; export MANPAGER")
      expect(text).toContain('unset SYSTEMD_PAGER')
      const last = text.trimEnd().split('\n').pop()!
      expect(last).toMatch(new RegExp(`^exec .* pager ${name} .* "\\$@"$`))
      expect(last).toContain('redlog-relay.py')
    }
  })

  it('writes none for a work directory whose path has whitespace, and the adapter falls back to cat', () => {
    const dir = path.join(tmp(), 'a b')
    fs.mkdirSync(dir)
    writeWrappers(dir, { ...OPERATOR_ENV(), PAGER: 'less' })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('pager mode with no controlling terminal passes the content through, and leaves no flag', async () => {
    const dir = tmp()
    const r = await runDetached('python3', [RELAY, 'pager', 'PAGER', dir], { ...OPERATOR_ENV(), PAGER: 'less' }, 'paged-content\n')
    expect(r.code, r.err).toBe(0)
    expect(r.out).toBe('paged-content\n')
    expect(fs.existsSync(path.join(dir, 'paged'))).toBe(false)
  })

  it('pager mode with the operator\'s own pager set to cat passes the content through, and leaves no flag', async () => {
    const dir = tmp()
    const r = await runDetached('python3', [RELAY, 'pager', 'PAGER', dir], { ...OPERATOR_ENV(), PAGER: 'cat' }, 'via-cat\n')
    expect(r.code, r.err).toBe(0)
    expect(r.out).toBe('via-cat\n')
    expect(fs.existsSync(path.join(dir, 'paged'))).toBe(false)
  })

  it('GIT_PAGER set but empty means no pager, as it does for git', async () => {
    const dir = tmp()
    const r = await runDetached('python3', [RELAY, 'pager', 'GIT_PAGER', dir], { ...OPERATOR_ENV(), GIT_PAGER: '', PAGER: 'less' }, 'empty-means-cat\n')
    expect(r.code, r.err).toBe(0)
    expect(r.out).toBe('empty-means-cat\n')
    expect(fs.existsSync(path.join(dir, 'paged'))).toBe(false)
  })

  it('a generated script, run end to end with no terminal, behaves like cat', async () => {
    const dir = tmp()
    writeWrappers(dir, { ...OPERATOR_ENV(), PAGER: 'less' })
    const r = await runDetached(path.join(dir, 'pager-PAGER'), [], OPERATOR_ENV(), 'through-the-script\n')
    expect(r.code, r.err).toBe(0)
    expect(r.out).toBe('through-the-script\n')
    expect(fs.existsSync(path.join(dir, 'paged'))).toBe(false)
  })
})

describePosix('finish and a paged command', () => {
  const PART = { stream: 'merged', text: '', bytes: 0, truncated: false, streamed: false, observed_at: null, cap: 102400 }

  /** `finish` with the options both adapters pass. */
  function finishOf(dir: string, part: Record<string, unknown>, paged: boolean): Record<string, unknown> {
    fs.writeFileSync(path.join(dir, 'stdout.json'), JSON.stringify(part))
    if (paged) fs.writeFileSync(path.join(dir, 'paged'), '')
    const r = spawnSync('python3', [
      RELAY, 'finish',
      '--stdout-part', path.join(dir, 'stdout.json'),
      '--stderr-part', path.join(dir, 'stderr.json'),
      '--exit-code', '0', '--duration-sec', '1', '--cwd', dir,
      '--command-id', 'cmd-1', '--command-line', 'git log',
      '--captured-by', 'auto-relay', '--source', 'terminal',
      '--drain-timeout', '2'
    ], { encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    return JSON.parse(r.stdout)
  }

  it('says the output was interactive when a pager ran and nothing else was printed', () => {
    expect(finishOf(tmp(), PART, true)).toMatchObject({ output_disposition: 'interactive', completeness: 'metadata-only', stdout: '', stdout_bytes: 0 })
  })

  it('says captured and complete without the flag', () => {
    expect(finishOf(tmp(), PART, false)).toMatchObject({ output_disposition: 'captured', completeness: 'complete' })
  })

  it('keeps what was printed and says it is partial when a pager ran as well', () => {
    const event = finishOf(tmp(), { ...PART, text: 'before the pager\n', bytes: 17 }, true)
    expect(event).toMatchObject({ output_disposition: 'captured', completeness: 'partial', stdout: 'before the pager\n', stdout_bytes: 17 })
  })
})
