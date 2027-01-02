// The Node side of spec 052's shell harness: find a zsh, drive it through
// test/helpers/zsh-pty.py, and give the test the events the adapter sent.
//
// Why a separate process at all is argued in zsh-pty.py. Why it may be a
// *Windows* process talking to a Linux one: this repository is developed on
// Windows, and the delivery target is Kali. `wsl -d kali-linux` is the target
// platform, locally, so the harness uses it rather than declaring the feature
// untestable on the machine it is being written on.
import { spawn, spawnSync } from 'child_process'
import { createServer, type Server } from 'http'
import { createServer as netCreateServer, type Socket } from 'net'
import fs from 'fs'
import os from 'os'
import path from 'path'

/** Removes the line bash 3.2 prints on a pty now and then, and nothing else.
 *
 *  macOS `/bin/bash` is 3.2, and on a pty it prints this on its own:
 *
 *    bash: child setpgid (50003 to 50003): Operation not permitted
 *
 *  Measured in a bare shell with no hook loaded, about once in sixty commands.
 *  It is the shell's, not the adapter's, and not a difference to assert on, so
 *  it is taken out of a step's `output` before comparing. Only that message: a
 *  real `bash: ...` error in the same output must still be seen, so the match is
 *  the whole line, pids and all, not every `bash:` line and not every line that
 *  mentions setpgid.
 *
 *  Where it comes out: `runZsh`, from every step's `output` and from the
 *  `stdout` and `stderr` of every spooled event, through the two functions
 *  below — so no test file has to remember it. The second place was added
 *  when the line turned up in a recorded `stdout`: the hook records what the
 *  terminal was sent, bash's own line included, and a test comparing the
 *  whole recorded output failed on it. On a real machine the record does
 *  carry the line; only what the tests compare is changed here.
 *  Two things are left whole on purpose. `raw` is the bytes the terminal was
 *  sent, and `transcript` is what a failure message prints: a reader of a
 *  failing test still sees the line if it was there.
 *
 *  The tail is not pinned to `Operation not permitted`. bash prints this
 *  through `sys_error`, so what follows the colon is whatever `strerror(errno)`
 *  says, and the regex this replaced (`/^bash: child setpgid.*$/gm`) took any
 *  of them. Every recorded instance is EPERM, but nobody knows the others never
 *  occur, and a helper narrower than the regex it replaces turns a line nobody
 *  has seen yet into a new flake in a test that passes today. */
const BASH_SETPGID_LINE = /^bash: child setpgid \(\d+ to \d+\): .*\r?$/

export function withoutBashSetpgidLine(output: string): string {
  // Untouched when it is not there: the common case, and it must come back
  // byte for byte, trailing newline included.
  if (!output.includes('child setpgid')) return output
  // Line by line, so the removed line takes its own separator with it and no
  // empty line is left where it stood.
  return output.split('\n').filter((line) => !BASH_SETPGID_LINE.test(line)).join('\n')
}

/** The same removal, over a whole report: every step's `output`, nothing else.
 *
 *  `runZsh` returns through this, so a PTY test compares step outputs that
 *  never carry bash's own line, whatever `shellKind` it drove — an interactive
 *  bash started inside a zsh run prints the same line, and the pattern names
 *  bash and nothing else. A run that never met the line comes back byte for
 *  byte, `withoutBashSetpgidLine`'s early return doing the work.
 *
 *  `raw` and `transcript` are untouched: see the comment above. The generic
 *  keeps the caller's own report type. */
export function withoutBashSetpgidLineInSteps<T extends { steps: ZshStep[] }>(report: T): T {
  return { ...report, steps: report.steps.map((step) => ({ ...step, output: withoutBashSetpgidLine(step.output) })) }
}

/** The same removal from what the hook recorded: the `stdout` and `stderr` of
 *  every spooled event, nothing else.
 *
 *  A recorded output is the terminal's bytes for that command, so bash's line
 *  lands in it the same way it lands in a step's `output`. Every other field
 *  of an event comes back as it was, and a report with no spool is the same
 *  report. */
export function withoutBashSetpgidLineInSpooledEvents<T extends { spooledEvents?: Record<string, unknown>[] }>(report: T): T {
  if (!report.spooledEvents) return report
  return {
    ...report,
    spooledEvents: report.spooledEvents.map((event) => {
      const cleaned = { ...event }
      for (const field of ['stdout', 'stderr']) {
        const body = cleaned[field]
        if (typeof body === 'string') cleaned[field] = withoutBashSetpgidLine(body)
      }
      return cleaned
    })
  }
}

export interface ZshStep {
  command: string
  output: string
  /** Wall time for a plain-string command, in ms. Absent for dict steps. */
  ms?: number
  /** From the line being sent to the next prompt being drawn — what an
   *  operator waits for. `ms` also holds the driver's own 250 ms drain. */
  prompt_ms?: number; raw?: string | null /* the bytes sent to the terminal, escapes intact — only with keepRaw */
}

/** A step that is not "type a line and wait for the prompt" — see the block
 *  comment in zsh-pty.py. A plain string is still the common case. */
export type ZshCommand =
  | string
  | { line: string; until: string; timeout?: number }
  | { raw: string; resendEvery?: number }
  | ({ line: string } | { raw: string }) & { promptLevel: number }
  | { peer: { port: number; send?: string; hold?: number; host?: string } }
  | { sh: string }
  | { prompt: true }
  | { foreground: string }
  /** Types the line (`exit 3`), waits for the shell to end, and answers with
   *  its exit status as a decimal string. */
  | { exit: string }
  /** Types a line that runs `sleep`, closes the terminal under it, waits for
   *  the shell to end. */
  | { hangup: string }
export interface ZshReport {
  ok: boolean
  steps: ZshStep[]
  error?: string
  exit_code?: number
  transcript: string
  marker: string
  /** The interactive shell's pid: what its relays were started with as `--owner`. */
  shell_pid?: number
  spooledEvents?: Record<string, unknown>[]
  /** One line per outbox sender a shell found gone and started again
   *  (`_redlog_outbox_note_restart`): a cause of a slow prompt. */
  senderRestarts?: string[]
  /** Wall clock for the shell itself, measured INSIDE the WSL lock.
   *  A caller timing `await runZsh(...)` from outside would be timing the
   *  queue as much as the shell, and the one test that asserts a ceiling on
   *  how long the hook may wait would be measuring this harness instead. */
  elapsedMs: number
}

export interface ShellTarget {
  /** How to run a Linux command: argv prefix, empty when we are already on Linux. */
  prefix: string[]
  /** Turns a path on this filesystem into one the shell can open. */
  toShellPath: (p: string) => string
  label: string
}

const WSL_DISTRO = 'kali-linux'

// Only when the shell is on the other side of `wsl.exe`.
//
// Vitest runs test FILES in parallel, and there are now five of them driving a
// shell. On Linux that is five zsh processes and nothing notices. Through WSL
// interop it is five concurrent `wsl.exe` sessions, and the service starts
// refusing them: `Wsl/Service/0x8007274c` (a timeout), returned as an error
// message on stdout in the console code page, which then arrives spliced into
// the next command line as mojibake. It presents as a python3 that cannot open
// a garbled path — a failure that names everything except what went wrong.
//
// So the WSL work is serialised across processes by a directory, which is
// atomic to create. CI is unaffected: on ubuntu `prefix` is empty, no lock is
// taken, and the files run in parallel as before.
const WSL_LOCK = path.join(os.tmpdir(), 'redlog-wsl-harness.lock')
const LOCK_STALE_MS = 5 * 60_000

async function withWslLock<T>(target: ShellTarget, fn: () => Promise<T>): Promise<T> {
  if (target.prefix.length === 0) return fn()
  const deadline = Date.now() + 10 * 60_000
  for (;;) {
    try {
      fs.mkdirSync(WSL_LOCK)
      break
    } catch {
      // A holder that died takes its lock with it, eventually: a worker killed
      // mid-run would otherwise wedge every later file.
      try {
        if (Date.now() - fs.statSync(WSL_LOCK).mtimeMs > LOCK_STALE_MS) {
          fs.rmSync(WSL_LOCK, { recursive: true, force: true })
          continue
        }
      } catch { continue }
      if (Date.now() > deadline) throw new Error('WSL harness lock never freed')
      await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 150))
    }
  }
  try {
    return await fn()
  } finally {
    try { fs.rmSync(WSL_LOCK, { recursive: true, force: true }) } catch { /* already gone */ }
  }
}

/** One `wsl.exe` for the whole probe, retried.
 *
 *  It used to be one per command, run at module load, in five test files that
 *  vitest starts at the same moment — ten concurrent interop sessions before
 *  a single test had run. A refused probe does not fail: it makes
 *  `findShellTarget` return null and the file SKIP, which reads as green.
 *  That is the worst outcome available here, so it retries rather than
 *  concluding the machine has no zsh. */
function wslProbe(distro: string, commands: string[]): boolean {
  const script = commands.map((c) => `command -v ${c} >/dev/null`).join(' && ')
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = spawnSync('wsl', ['-d', distro, '--', 'bash', '-lc', script], { encoding: 'utf8' })
    if (r.status === 0) return true
    // `wsl.exe` reports its own failures (`Wsl/Service/0x8007274c`) on stdout
    // in the console code page, with a non-zero status — indistinguishable
    // from "the command is not installed" except by trying again.
    spawnSync('cmd', ['/c', 'timeout', '/t', '1', '/nobreak'], { stdio: 'ignore' })
  }
  return false
}

/** `C:\x\y` → `/mnt/c/x/y`, in process.
 *
 *  This was `wsl.exe wslpath`, one interop session per path, several per test
 *  file and none of them under the lock below — the storm that the lock was
 *  added to stop was mostly these. The translation is fixed and documented;
 *  spawning a Linux process to perform it was never buying anything. */
function toWslPath(p: string): string {
  const win = path.resolve(p).replace(/\\/g, '/')
  const drive = /^([A-Za-z]):\//.exec(win)
  return drive ? `/mnt/${drive[1].toLowerCase()}/${win.slice(3)}` : win
}

/** The shell this machine can actually drive, or null — which is a skip, not
 *  a failure: the adapter is POSIX-only by FR-019, and saying so is honest. */
export function findShellTarget(): ShellTarget | null {
  if (process.platform !== 'win32') {
    const zsh = spawnSync('command', ['-v', 'zsh'], { encoding: 'utf8', shell: true })
    if (zsh.status !== 0 || !zsh.stdout.trim()) return null
    return { prefix: [], toShellPath: (p) => p, label: 'local zsh' }
  }
  if (!wslProbe(WSL_DISTRO, ['zsh', 'python3'])) return null
  return {
    // Without WSL_DISTRO_NAME the hook reads the harness HOME and nothing else,
    // as on CI's Linux. With it, a shell that could not reach the collector
    // (NAT networking, or a run with no RedLog at all) resolved the real
    // Windows profile and spooled the test's commands into the developer's
    // ~/.redlog, under the project open there (2027-01-02).
    prefix: ['wsl', '-d', WSL_DISTRO, '--', 'env', '-u', 'WSL_DISTRO_NAME'],
    toShellPath: toWslPath,
    label: `wsl ${WSL_DISTRO}`
  }
}

export interface CapturedEvent { agentType: string; data: Record<string, unknown>; receivedAt: number }

/** Stands in for the running app: the endpoints `hooks/shell-common.sh`
 *  reaches for, and nothing else. Bound on every interface because under WSL
 *  the shell is on the other side of a virtual switch and resolves the host by
 *  the default gateway — the hook already does that, so the harness does not
 *  have to teach it anything.
 *
 *  `/api/whoami` is how the hook decides, under WSL, whether a native
 *  `~/.redlog` is current (#326): anything but 200 or 503 and it abandons the
 *  harness HOME for the Windows profile. Without it every WSL run — through
 *  `wsl.exe` or inside kali — recorded nothing and never defined `redlog`,
 *  while CI, which has no `WSL_DISTRO_NAME`, never asks. */
export async function startCollector(token: string, options: { rejectPosts?: boolean } = {}): Promise<{
  port: number; events: CapturedEvent[]; close: () => Promise<void>
}> {
  const events: CapturedEvent[] = []
  const server: Server = createServer((req, res) => {
    // Public, ahead of the token, as in `src/core/api-server.ts`: the hook
    // probes it without one. Behind the check it answered 401, and under WSL
    // the hook then tried the default gateway and waited out its one-second
    // connect timeout — inside the first command, which pushed its output past
    // the relay's streaming threshold and out of `command_end`.
    if (req.url?.startsWith('/api/health')) { res.writeHead(200).end('{"ok":true,"projectOpen":true}'); return }
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end('{}'); return }
    if (options.rejectPosts && req.method === 'POST') {
      req.on('end', () => res.writeHead(503).end('{}'))
      req.resume()
      return
    }
    // What `redlog status` asks after health, as the app answers it.
    if (req.url?.startsWith('/api/recording') && req.method === 'GET') { res.writeHead(200).end('{"recording":true}'); return }
    if (req.url?.startsWith('/api/whoami')) { res.writeHead(200).end('{"operator":null,"engagementId":null}'); return }
    if (req.url?.startsWith('/api/events') && req.method === 'POST') {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body) as { agent_type?: string; agentType?: string; data?: Record<string, unknown> }
          events.push({
            agentType: String(parsed.agent_type ?? parsed.agentType ?? ''),
            data: parsed.data ?? {},
            receivedAt: Date.now()
          })
          res.writeHead(201).end('{"ok":true}')
        } catch { res.writeHead(400).end('{}') }
      })
      return
    }
    res.writeHead(404).end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve))
  const port = (server.address() as { port: number }).port
  return {
    port,
    events,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/** A port that accepts and then says nothing, forever.
 *
 *  This is not a hypothetical: it is how the harness itself behaved while
 *  `runZsh` still used `spawnSync` — the collector was in a blocked event
 *  loop, so it completed the TCP handshake and never replied. `curl
 *  --connect-timeout` is satisfied by the handshake, so an unbounded probe
 *  waits on this for as long as the socket stays open. Any RedLog that is
 *  mid-crash, swapped out, or whose port has been inherited looks exactly
 *  like this from the shell's side. */
export async function startBlackHole(): Promise<{ port: number; close: () => Promise<void> }> {
  const held: Socket[] = []
  const server = netCreateServer((socket) => { held.push(socket) })
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve))
  return {
    port: (server.address() as { port: number }).port,
    close: () => new Promise<void>((resolve) => {
      for (const socket of held) socket.destroy()
      server.close(() => resolve())
    })
  }
}

export interface ZshRunOptions {
  /** Which interactive shell to drive; zsh unless said otherwise. */
  shellKind?: 'zsh' | 'bash'
  /** Exact interpreter when a case depends on a system shell version. */
  shell?: string
  /** Lines written into the generated .zshrc before the commands run. */
  rc?: string
  /** Write both rc files and give each nesting level its own prompt marker. */
  nestedShells?: boolean
  commands: ZshCommand[]
  /** Written into <home>/.redlog so the adapter believes RedLog is running
   *  with a project open: `active-identity.json` is written too, with
   *  `identity` or a stand-in. `identity: null` leaves it out, which is RedLog
   *  with no project open — the adapters then do not relay output (#856). */
  redlog?: { port: number; token: string; identity?: { engagementId: string; operatorId?: string } | null }
  /** Extra environment for the shell, on the far side of the pty. */
  env?: Record<string, string>
  /** Per COMMAND: how long the driver waits for a prompt or a string. */
  timeoutSeconds?: number
  /** For the whole shell. Defaults to `timeoutSeconds` — enough for a handful
   *  of commands, and far too little for a hundred (spec 052 T045), where the
   *  per-command wait is fine and the total is the number of commands times
   *  what each one costs. */
  totalTimeoutSeconds?: number; winsize?: [number, number] /* the pty's rows, cols; default 24x80 */; keepRaw?: boolean /* return each command's output unstripped as `raw` */
}

/** One throwaway HOME, one interactive zsh, one report.
 *
 *  The HOME is made by the driver, on the shell's own filesystem — not here.
 *  Handing a Windows path across `wsl` put it on the 9p mount, where the rc,
 *  `.redlog`, zsh's compdump and the adapter's spool all became network reads:
 *  one command took over thirty seconds that way and six when the same HOME
 *  was local, which reads as a hung adapter rather than as a slow mount. */
export async function runZsh(target: ShellTarget, opts: ZshRunOptions): Promise<ZshReport> {
  const driver = target.toShellPath(path.join(__dirname, 'zsh-pty.py'))
  const job = JSON.stringify({
    rc: opts.rc ?? '',
    shell_kind: opts.shellKind,
    nested_shells: opts.nestedShells,
    shell: opts.shell,
    redlog: opts.redlog,
    commands: opts.commands,
    env: opts.env, winsize: opts.winsize, keep_raw: opts.keepRaw,
    timeout_s: opts.timeoutSeconds ?? 20
  })

  // Asynchronous on purpose. `spawnSync` blocks this process — including the
  // collector above, which lives in it — so the adapter's POST connects and
  // then waits for a reply that cannot come until the shell has exited. The
  // shell waits on curl, curl waits on us, we wait on the shell. It presents
  // as "no prompt after <command>" thirty seconds later, which looks like a
  // hung adapter and is not.
  const argv = [...target.prefix, 'python3', driver]
  const run = await withWslLock(target, () => new Promise<
    { status: number | null; stdout: string; stderr: string; elapsedMs: number }
  >((resolve) => {
    const startedAt = Date.now()
    const child = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const total = opts.totalTimeoutSeconds ?? opts.timeoutSeconds ?? 20
    const killer = setTimeout(() => child.kill('SIGKILL'), total * 1000 + 10_000)
    child.stdout.on('data', (c) => { stdout += String(c) })
    child.stderr.on('data', (c) => { stderr += String(c) })
    child.on('close', (status) => {
      clearTimeout(killer)
      resolve({ status, stdout, stderr, elapsedMs: Date.now() - startedAt })
    })
    child.stdin.end(job)
  }))
  if (run.status !== 0 || !run.stdout) {
    return {
      ok: false, steps: [], transcript: run.stderr, marker: '', elapsedMs: run.elapsedMs,
      error: `driver exited ${run.status}: ${run.stderr.slice(0, 400)}`
    }
  }
  return withoutBashSetpgidLineInSpooledEvents(
    withoutBashSetpgidLineInSteps({ ...(JSON.parse(run.stdout) as ZshReport), elapsedMs: run.elapsedMs }))
}

/** The relays that outlived the shells of these runs, as `ps` lines.
 *
 *  Every run's shell has exited by the time `runZsh` returns, and a relay ends
 *  when its owner does, so the answer should be none. It was one per run of each
 *  transparency suite for as long as nothing asked: a test wrapper held the
 *  relay of the closing `exit` on a FIFO nobody would write to again, and the
 *  process sat there, re-parented to pid 1, until the machine was restarted.
 *
 *  A relay is matched by `--owner <pid>`, the pid of a shell this suite
 *  started, so a relay belonging to another suite running beside this one is
 *  not counted. It is given a moment: a relay notices its owner by polling. */
export async function relaysLeftBy(
  target: ShellTarget,
  reports: ReadonlyArray<ZshReport | undefined>,
  waitMs = 5_000
): Promise<string[]> {
  const owners = reports.map((r) => r?.shell_pid).filter((pid): pid is number => typeof pid === 'number')
  if (owners.length === 0) return []
  const owned = new RegExp(`redlog-relay\\.py\\b.*--owner (?:${owners.join('|')})(?:\\s|$)`)
  const argv = [...target.prefix, 'ps', '-A', '-ww', '-o', 'pid=', '-o', 'args=']
  // A `ps` that cannot be run is an error, not "none left".
  const alive = (): Promise<string[]> => new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'ignore'] })
    let stdout = ''
    child.stdout.on('data', (c) => { stdout += String(c) })
    child.on('error', reject)
    child.on('close', (status) => {
      if (status !== 0) reject(new Error(`ps exited ${status}`))
      else resolve(stdout.split('\n').map((line) => line.trim()).filter((line) => owned.test(line)))
    })
  })
  const deadline = Date.now() + waitMs
  let left = await alive()
  while (left.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    left = await alive()
  }
  return left
}

export interface ShellRun {
  status: number | null
  stdout: string
  stderr: string
  /** When the first byte of stdout arrived, or null if none did. Streaming is
   *  part of the relay's contract — the operator watches a long command run —
   *  and only a timestamp can tell "streamed" from "flushed at exit". */
  firstStdoutAt: number | null
  startedAt: number
  endedAt: number
}

/** Run one bash script on the target shell. No pty: this is for the pieces
 *  that do not depend on an interactive shell, where a pty only adds echo and
 *  line discipline to reason about. Temp files the script makes belong on the
 *  shell's own filesystem — see the note in zsh-pty.py about the 9p mount.
 *
 *  The script travels as a FILE, never as `bash -c <string>`. Between Node's
 *  Windows argument quoting and `wsl.exe` re-parsing the command line, a
 *  script passed that way arrives subtly altered: `$?` and `"$var"` came
 *  through emptied, which reads as a shell that returns 0 for everything.
 *  `runZsh` hands its job over stdin for the same reason. */
export async function runInShell(
  target: ShellTarget,
  script: string,
  opts: { timeoutMs?: number; env?: Record<string, string> } = {}
): Promise<ShellRun> {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-script-')), 'run.sh')
  fs.writeFileSync(file, script.replace(/\r\n/g, '\n'), 'utf8')
  const argv = [...target.prefix, 'bash', target.toShellPath(file)]
  // Inside the lock, so `startedAt` measures the shell and not the queue —
  // the streaming assertions compare against it.
  return withWslLock(target, () => new Promise<ShellRun>((resolve) => {
    const startedAt = Date.now()
    const child = spawn(argv[0], argv.slice(1), {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...opts.env }
    })
    let stdout = ''
    let stderr = ''
    let firstStdoutAt: number | null = null
    const killer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 30_000)
    child.stdout.on('data', (c) => { firstStdoutAt ??= Date.now(); stdout += String(c) })
    child.stderr.on('data', (c) => { stderr += String(c) })
    child.on('close', (status) => {
      clearTimeout(killer)
      fs.rmSync(path.dirname(file), { recursive: true, force: true })
      resolve({ status, stdout, stderr, firstStdoutAt, startedAt, endedAt: Date.now() })
    })
  }))
}

// ── Reading what the adapter spooled ─────────────────────────────────────
// A session's HOME is removed when it ends, so the spool is read from inside
// it: the rc writes a small script, a command runs it, and it prints one line
// per spooled `command_end` — its facts, not its body, which may be megabytes.
//
// This is how the INLINE record is looked at. With a project open and RedLog
// answering, the relay sends a body past 16 KiB as `command_output` records
// instead (hooks/redlog-relay.py, `maybe_start`), so a whole body inside
// `command_end` exists only where that cannot happen: the project's identity
// is there and RedLog is not, and the event waits in the spool for replay.

/** rc lines that write `$HOME/spooled-ends.py`. */
export const SPOOLED_ENDS_RC = [
  `cat > $HOME/spooled-ends.py <<'EOF'`,
  `import glob, json, os`,
  `for f in sorted(glob.glob(os.path.expanduser('~/.redlog/pending/*.json'))):`,
  `    try:`,
  `        d = json.load(open(f, encoding='utf-8'))['data']`,
  `    except Exception:`,
  `        continue`,
  `    if d.get('subtype') != 'command_end':`,
  `        continue`,
  `    out = d.get('stdout')`,
  `    print('SPOOLED-END ' + json.dumps({`,
  `        'command': d.get('command'), 'exit_code': d.get('exit_code'),`,
  `        'stdout_bytes': d.get('stdout_bytes'), 'stdout_stderr': d.get('stdout_stderr'),`,
  `        'stderr_keys': sorted(k for k in d if k.startswith('stderr')),`,
  `        'stdout_chars': len(out) if isinstance(out, str) else None,`,
  `        'stdout_tail': out[-16:] if isinstance(out, str) else None,`,
  `        'completeness': d.get('completeness'), 'stdout_truncated': d.get('stdout_truncated'),`,
  `        'limit_hit': d.get('limit_hit'), 'captured_by': d.get('captured_by')}))`,
  `EOF`,
  ''
].join('\n')

/** The command that prints them. */
export const SPOOLED_ENDS_COMMAND = 'python3 $HOME/spooled-ends.py'

export interface SpooledEnd {
  command: string
  exit_code: number | null
  stdout_bytes: number | null
  /** `merged` on every row the automatic relay writes (#849). */
  stdout_stderr: string | null
  /** Every key of the row that starts with `stderr`: none, on a merged row. */
  stderr_keys: string[]
  /** Length of the stored `stdout` text; null when the event has none. */
  stdout_chars: number | null
  stdout_tail: string | null
  completeness: string | null
  stdout_truncated: boolean | null
  limit_hit: string | null
  captured_by: string | null
}

/** The `command_end` records in the spool, from the output of
 *  SPOOLED_ENDS_COMMAND. */
export function spooledEnds(output: string): SpooledEnd[] {
  return output.split('\n').flatMap((line) => {
    const at = line.indexOf('SPOOLED-END {')
    if (at < 0) return []
    try { return [JSON.parse(line.slice(at + 'SPOOLED-END '.length).trim()) as SpooledEnd] } catch { return [] }
  })
}

/** A port nothing listens on: RedLog's files are there and RedLog is not. */
export async function closedPort(): Promise<number> {
  const stillborn = await startCollector('unused')
  const port = stillborn.port
  await stillborn.close()
  return port
}

/** The repository's own hook files, as the shell sees them. */
export function hookPath(target: ShellTarget, file: string): string {
  return target.toShellPath(path.join(__dirname, '..', '..', 'hooks', file))
}
