// First, as in every entry: SQLite reads URI filenames only if this ran
// before better-sqlite3 loaded (src/core/db/sqlite-uri-env.ts).
import '../src/core/db/sqlite-uri-env'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { createRequire } from 'module'
import { afterAll, expect } from 'vitest'
import { installStallTiming } from './helpers/stall-timing'
import { installIcaclsRecorder } from './helpers/icacls'
import childProcess from 'node:child_process'
import net from 'node:net'
import dgram from 'node:dgram'
import fsPromises from 'node:fs/promises'
import { installNativeUseRecorder, nativeUses } from './helpers/native-use'
import { NATIVE_TESTS_FILE } from '../scripts/test-tracks.mjs'

// The two tracks (docs/TESTING.md, "Two tracks"). Every file records whether it
// started a process, used a socket or watched a file; a file that did, and is
// not listed in test/native-tests.json, fails here — in every run, not only
// `test:unit`.
// REDLOG_NATIVE_USE_LOG also writes the record, for scripts/test-tracks.mjs;
// REDLOG_NATIVE_USE_RECORD_ONLY=1 records without failing.
installNativeUseRecorder({ childProcess, net, dgram, fs, fsPromises, syncBuiltinESMExports: createRequire(import.meta.url)('module').syncBuiltinESMExports })
afterAll(() => {
  const uses = nativeUses()
  const file = path.relative(path.resolve(__dirname, '..'), expect.getState().testPath ?? '').split(path.sep).join('/')
  const log = process.env.REDLOG_NATIVE_USE_LOG
  if (log) fs.mkdirSync(log, { recursive: true })
  if (log) fs.appendFileSync(path.join(log, `native-use-${process.pid}.jsonl`), JSON.stringify({ file, uses }) + '\n')
  if (uses.length === 0 || process.env.REDLOG_NATIVE_USE_RECORD_ONLY === '1') return
  const listed = (JSON.parse(fs.readFileSync(NATIVE_TESTS_FILE, 'utf8')) as { files: string[] }).files
  if (listed.includes(file)) return
  throw new Error(`${file} is a unit-track file but used the machine: ${uses.slice(0, 3).map((u) => u.at ? `${u.detail} at ${u.at}` : u.detail).join('; ')}. `
    + 'A file that starts a process, uses a socket or watches a file belongs in test/native-tests.json (docs/TESTING.md, "Two tracks").')
})

// restrictToOwner records its icacls arguments instead of spawning icacls; why,
// and which files put the real one back, is in test/helpers/icacls.ts.
installIcaclsRecorder()

// v0.6.89: isolate signing keypair storage from the operator's real
// ~/.redlog/keys directory. Every test session gets a fresh tmpdir so
// createOperator (which mints an Ed25519 key on the fly) can't leak state
// across runs, and CI environments without a writable $HOME still function.
//
// This file runs once per test file, so anything it makes is made about a
// thousand times a run. It used to make two tmpdirs per file and never remove
// them: about 2,000 directories left behind by every run, 187,000 on one Mac in
// a day. Now both live under one scratch root per file, inside the run's
// capability directory when there is one (test/helpers/capability-report.ts
// removes that at the end of the run, so a worker that dies during collection
// leaves nothing either), and afterAll removes the root as soon as the file is
// done. A test can replace either environment variable; only our own root is
// removed.
const scratch = fs.mkdtempSync(path.join(process.env.REDLOG_CAPABILITY_LOG || os.tmpdir(), 'redlog-vitest-'))
afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
})
const keysDir = path.join(scratch, 'keys')
fs.mkdirSync(keysDir, { mode: 0o700 })
process.env.REDLOG_KEYS_DIR = keysDir

// hooks-manager asks zsh where it reads `.zshrc` (`zsh -c`, which runs
// `${ZDOTDIR:-$HOME}/.zshenv`). Many tests reach it through detectHooks()
// without moving HOME, and a test must never run the developer's own
// `~/.zshenv`. An empty ZDOTDIR per file makes every zsh a test starts read
// nothing of the operator's. A test about ZDOTDIR itself deletes this first.
// The home directory too: an empty one per file, with no RedLog in it, as on a CI
// runner. Code
// that looks under the operator's home found the developer's own RedLog there:
// with RedLog's zsh hook installed in ~/.redlog, every file that lists the
// hooks asked zsh for ZDOTDIR, 13 files CI runs offline started zsh on a Mac,
// and the unit track's check failed them (docs/TESTING.md, "Two tracks"). A
// test about the home directory sets HOME itself.
//
// USERPROFILE on Windows, which is what os.homedir() reads there: a test that
// moved only HOME (private-modes) replaced the developer's own
// ~/.redlog/api-token and api-port (2027-01-02).
{
  const home = path.join(scratch, 'home')
  fs.mkdirSync(home, { mode: 0o700 })
  process.env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] = home
}
const zdotdir = path.join(scratch, 'zdotdir')
fs.mkdirSync(zdotdir, { mode: 0o700 })
process.env.ZDOTDIR = zdotdir

// A suite run from a tmux pane must not hand that pane to every shell it
// starts: the hooks would ask the developer's tmux server about it and every
// event would carry it (#176). A test about tmux passes its own.
delete process.env.TMUX
// Likewise the proxy of the shell the suite was started from: a command sandbox
// routes everything through one, and the terminal code passes HTTP_PROXY on to
// every pane, so a test that asks which panes carry RedLog's proxy saw the
// sandbox's. CI sets none. A test about proxies sets its own.
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
  delete process.env[name]
  delete process.env[name.toLowerCase()]
}
delete process.env.TMUX_PANE

// The project writer sets `synchronous = FULL` (spec 071), which flushes the
// disk on every commit; a derived index in WAL flushes at every checkpoint.
// On a Windows runner one flush costs about 100 ms: read against the flush
// counts taken with a native fsync counter, the three slowest files fit that
// figure (404 flushes, 37-50 s; 579, 50-68 s; about 15, 1.2 s), and a slow
// spell on the runner took a 200-row loop past the 15 s timeout. Lowering
// the writer to NORMAL removed the per-commit flush and left the checkpoint
// ones, so the suite runs every connection at OFF: SQLite hands the pages to
// the operating system and never waits for the disk. Nothing in the suite
// pulls the power, so no test can tell the difference, and a killed process
// loses nothing the operating system already holds.
//
// Two places set it. An explicit `synchronous = FULL` is rewritten before it
// reaches SQLite. The derived indexes (http-body-index, cast-index) never set
// `synchronous` at all and run at the WAL default, NORMAL, which still
// flushes at checkpoints; a rewrite has nothing to catch there, so OFF is
// also set right after `journal_mode = WAL`.
// Production is untouched; `test/hash-input-pin.test.ts` is the place that
// checks the real setting (it sets REDLOG_TEST_REAL_SYNCHRONOUS=1).
// If the native module cannot load here, do nothing: the files that need it
// report that through test/helpers/requires.ts, and this setup also runs for
// the jsdom component tests.
try {
  const Database = createRequire(import.meta.url)('better-sqlite3')
  const marker = Symbol.for('redlog.test.synchronousRelaxed')
  const proto = Database.prototype
  if (!proto[marker]) {
    const realPragma = proto.pragma
    proto.pragma = function (this: unknown, ...args: unknown[]) {
      if (
        typeof args[0] === 'string' &&
        process.env.REDLOG_TEST_REAL_SYNCHRONOUS !== '1' &&
        /^\s*synchronous\s*=\s*FULL\s*$/i.test(args[0])
      ) {
        args[0] = 'synchronous = OFF'
      }
      const toWal =
        typeof args[0] === 'string' &&
        process.env.REDLOG_TEST_REAL_SYNCHRONOUS !== '1' &&
        /^\s*journal_mode\s*=\s*WAL\s*$/i.test(args[0])
      // Before the switch as well as after: the switch itself commits through
      // the rollback journal at whatever `synchronous` the connection has, and
      // a new connection has FULL. On the Windows runner that one pragma was
      // 30 of the 47 calls over 250 ms in a run, up to 2.5 s each.
      if (toWal) realPragma.call(this, 'synchronous = OFF')
      const result = realPragma.apply(this, args)
      if (toWal) realPragma.call(this, 'synchronous = OFF')
      return result
    }
    Object.defineProperty(proto, marker, { value: true })
  }
  // The helper's injected flag lets tests exercise this gate on other OSes.
  const enabled = process.platform === 'win32' && !!process.env.CI
  const timing = installStallTiming({
    enabled,
    fs,
    Database,
    get statementPrototype() {
      const probe = new Database(':memory:')
      try { return Object.getPrototypeOf(probe.prepare('SELECT 1')) } finally { probe.close() }
    },
    replaceDatabase: replacement => {
      const require = createRequire(import.meta.url)
      require.cache[require.resolve('better-sqlite3')]!.exports = replacement
    },
    syncBuiltinESMExports: createRequire(import.meta.url)('module').syncBuiltinESMExports,
  })
  afterAll(() => {
    timing.summary(expect.getState().testPath ?? '<unknown test file>')
    timing.restore()
  })
} catch {
  // The SQLite binding could not be loaded; requires() reports availability.
}

// The shell hooks load only in an interactive shell (hooks/shell-zsh-hook.zsh,
// shell-bash-hook.sh, shell-hook.ps1). Most shell tests drive the hook from
// `bash -c`, `zsh -c` or `pwsh -Command`, where it would now return at once, so
// every child of a test file loads it as an interactive terminal does. The
// guard itself is tested with this variable taken away
// (test/shell-hook-noninteractive.test.ts).
process.env.REDLOG_HOOK_NONINTERACTIVE ??= '1'
// On Windows the shell tests run inside WSL, which sees only what WSLENV names.
if (process.platform === 'win32' && !(process.env.WSLENV ?? '').split(':').some((e) => e.split('/')[0] === 'REDLOG_HOOK_NONINTERACTIVE')) {
  process.env.WSLENV = [process.env.WSLENV, 'REDLOG_HOOK_NONINTERACTIVE'].filter(Boolean).join(':')
}
