import { describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The relay is started the way the adapters start it: its stdout is the shell's
// stdout and `--err-fd 3` is the shell's stderr, and since #849 it serves ONE
// pty for both and only when those two are the same file. Here they are one
// file we read back: the terminal.
const terminal = (dir: string): { file: string; fd: number } => {
  const file = path.join(dir, 'terminal.out')
  return { file, fd: fs.openSync(file, 'w') }
}
const stdioOf = (fd: number): Array<'ignore' | 'pipe' | number> => ['ignore', fd, 'pipe', fd]
const shown = (file: string): string => fs.readFileSync(file, 'utf8')
const partOf = (dir: string, name: string): unknown => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))

describe.skipIf(process.platform === 'win32')('automatic relay PTY completion boundary', () => {
  it('rechecks queued bytes after completion arrives during an empty readiness poll', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-relay-stale-poll-'))
    const wrapper = `
import importlib.util, os, sys, time
spec = importlib.util.spec_from_file_location('relay', 'hooks/redlog-relay.py')
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)
original = relay.select.select
injected = False
def select(*args):
    global injected
    ready = original(*args)
    if not injected and not ready[0]:
        injected = True
        print('EMPTY_POLL', file=sys.stderr, flush=True)
        deadline = time.monotonic() + 5
        while not os.path.exists(os.path.join(sys.argv[2], 'closed')):
            if time.monotonic() > deadline: raise RuntimeError('completion was not supplied')
            time.sleep(0.005)
    return ready
relay.select.select = select
sys.exit(relay.pty_pipe(sys.argv[1:]))
`
    const tty = terminal(dir)
    const child = spawn('python3', ['-c', wrapper, '--dir', dir, '--err-fd', '3'], { stdio: stdioOf(tty.fd) })
    const finished = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
    let diagnostic = ''
    child.stderr?.on('data', b => { diagnostic += b })
    const writers: number[] = []
    try {
      await expect.poll(() => fs.existsSync(path.join(dir, 'pts'))).toBe(true)
      for (const name of fs.readFileSync(path.join(dir, 'pts'), 'utf8').split('\n')) writers.push(fs.openSync(name, 'w'))
      fs.writeFileSync(path.join(dir, 'opened'), '')
      await expect.poll(() => diagnostic).toContain('EMPTY_POLL')
      // Reproduce descheduling after select saw no bytes, then completing the
      // whole command before the recorder observes the completion marker.
      fs.writeSync(writers[0], 'after-poll-out\n')
      fs.writeSync(writers[1], 'after-poll-err\n')
      for (const fd of writers.splice(0)) fs.closeSync(fd)
      fs.writeFileSync(path.join(dir, 'closed'), '')
      expect(await finished).toBe(0)
      // One stream: both writes arrive, in order, and are kept as one part.
      expect(shown(tty.file)).toBe('after-poll-out\nafter-poll-err\n')
      expect(partOf(dir, 'stdout.json')).toMatchObject({ stream: 'merged', text: 'after-poll-out\nafter-poll-err\n', bytes: 30 })
      expect(fs.existsSync(path.join(dir, 'stderr.json'))).toBe(false)
    } finally {
      fs.closeSync(tty.fd)
      for (const fd of writers) fs.closeSync(fd)
      child.kill('SIGKILL')
      await finished
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('drains a command that closes both writers before the relay receives its handover', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-relay-fast-close-'))
    const tty = terminal(dir)
    const child = spawn('python3', ['hooks/redlog-relay.py', 'pty', '--dir', dir, '--err-fd', '3'], { stdio: stdioOf(tty.fd) })
    const finished = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
    const writers: number[] = []
    try {
      await expect.poll(() => fs.existsSync(path.join(dir, 'pts'))).toBe(true)
      for (const name of fs.readFileSync(path.join(dir, 'pts'), 'utf8').split('\n')) writers.push(fs.openSync(name, 'w'))
      // A fast command can finish before the recorder gets another timeslice.
      // On macOS, closing the final slave flushes unread master data. Queue
      // both bodies and close the command's writers BEFORE permitting handover.
      fs.writeSync(writers[0], 'fast-output\n')
      fs.writeSync(writers[1], 'fast-error\n')
      for (const fd of writers.splice(0)) fs.closeSync(fd)
      fs.writeFileSync(path.join(dir, 'closed'), '')
      fs.writeFileSync(path.join(dir, 'opened'), '')
      expect(await finished).toBe(0)
      expect(shown(tty.file)).toBe('fast-output\nfast-error\n')
      expect(partOf(dir, 'stdout.json')).toMatchObject({ stream: 'merged', text: 'fast-output\nfast-error\n', bytes: 23, truncated: false })
      expect(fs.existsSync(path.join(dir, 'stderr.json'))).toBe(false)
    } finally {
      fs.closeSync(tty.fd)
      for (const fd of writers) fs.closeSync(fd)
      child.kill('SIGKILL')
      await finished
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('finishes at EOF after an incomplete work directory is removed, without recreating it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-relay-abandon-'))
    const tty = terminal(dir)
    const child = spawn('python3', ['hooks/redlog-relay.py', 'pty', '--dir', dir, '--err-fd', '3'], { stdio: stdioOf(tty.fd) })
    const finished = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
    const writers: number[] = []
    try {
      await expect.poll(() => fs.existsSync(path.join(dir, 'pts'))).toBe(true)
      for (const name of fs.readFileSync(path.join(dir, 'pts'), 'utf8').split('\n')) writers.push(fs.openSync(name, 'w'))
      fs.writeFileSync(path.join(dir, 'opened'), '')
      fs.writeSync(writers[0], 'ready\n')
      await expect.poll(() => shown(tty.file)).toContain('ready')
      // Omit the completion marker, like a failed drain; the owner is still
      // alive. Removing the work directory must release the background PTYs.
      for (const fd of writers.splice(0)) fs.closeSync(fd)
      fs.rmSync(dir, { recursive: true })
      expect(await finished).toBe(0)
      expect(fs.existsSync(dir)).toBe(false)
    } finally {
      fs.closeSync(tty.fd)
      for (const fd of writers) fs.closeSync(fd)
      child.kill('SIGKILL')
      await finished
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(['eof', 'eio'] as const)('keeps the one writable stream after a transient %s before shell completion', async (fault) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-relay-boundary-'))
    const wrapper = `
import errno, importlib.util, sys
spec = importlib.util.spec_from_file_location('relay', 'hooks/redlog-relay.py')
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)
original = relay.Stream.pump
injected = False
def pump(self):
    global injected
    if not injected:
        injected = True
        print('INJECTED_${fault}', file=sys.stderr, flush=True)
        ${fault === 'eio' ? "raise OSError(errno.EIO, 'transient read')" : 'return False'}
    return original(self)
relay.Stream.pump = pump
sys.exit(relay.pty_pipe(sys.argv[1:]))
`
    const tty = terminal(dir)
    const child = spawn('python3', ['-c', wrapper, '--dir', dir, '--err-fd', '3', '--max-bytes', '4096'], { stdio: stdioOf(tty.fd) })
    const finished = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
    let diagnostic = ''
    child.stderr?.on('data', b => { diagnostic += b })
    const writers: number[] = []
    try {
      await expect.poll(() => fs.existsSync(path.join(dir, 'pts'))).toBe(true)
      const names = fs.readFileSync(path.join(dir, 'pts'), 'utf8').split('\n')
      for (const name of names) writers.push(fs.openSync(name, 'w'))
      fs.writeFileSync(path.join(dir, 'opened'), '')
      fs.writeSync(writers[0], 'initial-out\n')
      fs.writeSync(writers[1], 'initial-err\n')
      await expect.poll(() => diagnostic).toContain(`INJECTED_${fault}`)
      // The shell still owns both descriptors. A read-side EOF/EIO must not
      // close their masters and make the next real write fail with EIO.
      expect(() => {
        fs.writeSync(writers[0], 'later-out\n')
        fs.writeSync(writers[1], 'later-err\n')
      }).not.toThrow()
      for (const fd of writers.splice(0)) fs.closeSync(fd)
      fs.writeFileSync(path.join(dir, 'closed'), '')
      expect(await finished).toBe(0)
      const all = 'initial-out\ninitial-err\nlater-out\nlater-err\n'
      expect(shown(tty.file)).toBe(all)
      expect(partOf(dir, 'stdout.json')).toMatchObject({ stream: 'merged', text: all, bytes: Buffer.byteLength(all), truncated: false })
    } finally {
      fs.closeSync(tty.fd)
      for (const fd of writers) fs.closeSync(fd)
      child.kill('SIGKILL')
      await finished
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // Neither of these opens a pty: the first is refused before one is made, the
  // second only reads a part file.
  it('serves no pty when the shell\'s stdout and stderr are different files, and says so in `pts`', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-relay-refuse-'))
    try {
      const out = fs.openSync(path.join(dir, 'out.log'), 'w')
      const err = fs.openSync(path.join(dir, 'err.log'), 'w')
      const r = spawnSync('python3', ['hooks/redlog-relay.py', 'pty', '--dir', dir, '--err-fd', '3'], { stdio: ['ignore', out, 'pipe', err], timeout: 10_000 })
      fs.closeSync(out); fs.closeSync(err)
      expect(r.status).toBe(1)
      // The adapters read two lines and need both; a file with one line is
      // their "the relay did not come up", and the command runs on the
      // shell's own descriptors. No slave path is offered.
      const lines = fs.readFileSync(path.join(dir, 'pts'), 'utf8').split('\n')
      expect(lines).toEqual(['refused'])
      expect(fs.existsSync(path.join(dir, 'opened'))).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // macOS hands a pty over about 1 KB at a read. What waits for RedLog was
  // limited to 64 reads, whatever their size: `seq 1 20000` lost 2.5 KB of its
  // record on a CI runner (#495) while the terminal showed all of it.
  it('keeps every byte of many small reads while RedLog is slow to answer, and stays bounded', () => {
    const script = `
import importlib.util, json, sys, time
spec = importlib.util.spec_from_file_location('relay', 'hooks/redlog-relay.py')
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)
def capture():
    made = relay.ForegroundOutput({'command_id': 'c', 'source': 's', 'captured_by': 'auto-relay', 'max_bytes': 1 << 23, 'home': '/nonexistent', 'merged': True}, {})
    sent = []
    def send(payload):
        time.sleep(0.05)
        sent.append(payload['data'])
        return 'accepted'
    made.sender._send = send
    made.active = True
    made.thread = relay.threading.Thread(target=made.drain, daemon=True)
    return made, sent
small, sent = capture()
small.thread.start()
for i in range(400):
    small.feed('merged', b'%01023d\\n' % i)
small.finish()
print(json.dumps({'kept': sum(d['bytes'] for d in sent), 'dropped': sent[-1]['dropped_bytes']}))
# Nothing takes it here: it has to stop growing, and to count the rest.
big, _ = capture()
for i in range(100):
    big.feed('merged', b'x' * 65536)
print(json.dumps({'bounded': 0 < big.dropped < 100 * 65536}))
`
    const run = spawnSync('python3', ['-c', script], { encoding: 'utf8', timeout: 30_000 })
    expect(run.stdout.trim().split('\n').map((l) => JSON.parse(l) as unknown), run.stderr)
      .toEqual([{ kept: 400 * 1024, dropped: 0 }, { bounded: true }])
  })

  it('finish builds a merged row from the one part and does not wait for a stderr part', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-relay-finish-'))
    try {
      fs.writeFileSync(path.join(dir, 'stdout.json'), JSON.stringify({
        stream: 'merged', text: 'a\nb\nc\n', bytes: 6, truncated: false, streamed: false, observed_at: 1700000000000, cap: 102400
      }))
      const started = Date.now()
      // The adapters still pass `--stderr-part`; the file is never written.
      const r = spawnSync('python3', ['hooks/redlog-relay.py', 'finish', '--stdout-part', path.join(dir, 'stdout.json'),
        '--stderr-part', path.join(dir, 'stderr.json'), '--drain-timeout', '8', '--exit-code', '0', '--duration-sec', '0',
        '--cwd', '/tmp', '--command-id', 'cid', '--command-line', 'echo a; echo b >&2; echo c'], { encoding: 'utf8', timeout: 20_000 })
      expect(r.status).toBe(0)
      expect(Date.now() - started, 'finish sat in the drain timeout').toBeLessThan(4000)
      const row = JSON.parse(r.stdout) as Record<string, unknown>
      expect(row).toMatchObject({
        stdout: 'a\nb\nc\n', stdout_bytes: 6, stdout_truncated: false, stdout_stderr: 'merged',
        completeness: 'complete', output_disposition: 'captured', limit_hit: null, output_started_at: 1700000000000
      })
      expect(Object.keys(row).filter((k) => k.startsWith('stderr'))).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
