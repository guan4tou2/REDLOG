// What a test file did that needs the machine rather than the process: a child
// process, a listening or connecting socket, an OS file watch (fs.watch, which
// chokidar uses; a command sandbox refuses it, as EMFILE on macOS). It is what divides the suite into
// its two tracks (docs/TESTING.md, "Two tracks"): a file that does any of these
// belongs in test/native-tests.json and runs in `test:native`; every other file
// is `test:unit` and must run offline, in a sandbox, with no shell and no port.
//
// The list is not trusted. test/setup.ts installs this in every file of every
// run — `npm test`, both tracks, every CI leg — and fails a unit-track file the
// moment it is seen to do one of these, so a file cannot drift into the wrong
// track by being edited. The calls themselves go ahead: the record is checked
// in afterAll, so a product path that catches the error cannot hide the use.
import type * as ChildProcess from 'node:child_process'
import type * as Net from 'node:net'
import type * as Dgram from 'node:dgram'
import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'

export interface NativeUse { kind: string; detail: string; at?: string }

// The first frame outside this file and node_modules: the line that made the
// call, so the failure says where to look.
function caller(): string | undefined {
  const frames = (new Error().stack ?? '').split('\n').slice(1)
  const line = frames.find((f) => /[\\/](src|test|scripts|optional-plugins)[\\/]/.test(f) && !/native-use\.ts|node_modules/.test(f))
  return line?.trim().replace(/^at /, '').replace(/\(?(?:file:\/\/)?[^()]*?[\\/]((?:src|test|scripts|optional-plugins)[\\/][^()]*)\)?$/, '$1')
}

const SPAWNERS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const
const KEY = Symbol.for('redlog.test.nativeUse')

export interface Recorder { uses: NativeUse[]; restore: Array<() => void> }

function recorder(): Recorder {
  const g = globalThis as Record<symbol, Recorder | undefined>
  return (g[KEY] ??= { uses: [], restore: [] })
}

const short = (v: unknown): string => String(v).slice(0, 120)

function describeListen(args: unknown[]): string {
  const [first] = args
  if (typeof first === 'object' && first !== null) {
    const o = first as { port?: unknown; path?: unknown; host?: unknown }
    return o.path !== undefined ? `listen on ${short(o.path)}` : `listen on port ${short(o.port ?? 0)}`
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return `listen on ${short(first)}`
  return `listen on port ${short(first ?? 0)}`
}

function describeConnect(args: unknown[]): string {
  const [first, second] = args
  if (Array.isArray(first)) return describeConnect(first)
  if (typeof first === 'object' && first !== null) {
    const o = first as { port?: unknown; host?: unknown; path?: unknown }
    return o.path !== undefined ? `connect to ${short(o.path)}` : `connect to ${short(o.host ?? 'localhost')}:${short(o.port)}`
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return `connect to ${short(first)}`
  return `connect to ${short(typeof second === 'string' ? second : 'localhost')}:${short(first)}`
}

export function installNativeUseRecorder(mods: {
  childProcess: typeof ChildProcess
  net: typeof Net
  dgram: typeof Dgram
  fs: typeof Fs
  fsPromises: typeof FsPromises
  syncBuiltinESMExports: () => void
}, r: Recorder = recorder()): Recorder {
  const note = (kind: string, detail: string): void => {
    if (r.uses.length < 20) r.uses.push({ kind, detail, at: caller() })
  }
  const cp = mods.childProcess as unknown as Record<string, (...a: unknown[]) => unknown>
  for (const name of SPAWNERS) {
    const real = cp[name]
    if (typeof real !== 'function') continue
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      note('child process', `${name}(${short(args[0])})`)
      return real.apply(this, args)
    }
    // util.promisify(exec) and friends read the custom promisified form.
    for (const sym of Object.getOwnPropertySymbols(real)) {
      Object.defineProperty(wrapped, sym, { value: (real as unknown as Record<symbol, unknown>)[sym] })
    }
    cp[name] = wrapped
    r.restore.push(() => { cp[name] = real })
  }
  const patch = <T extends object>(proto: T, name: string, kind: string, detail: (args: unknown[]) => string): void => {
    const p = proto as Record<string, (...a: unknown[]) => unknown>
    const real = p[name]
    p[name] = function (this: unknown, ...args: unknown[]): unknown {
      note(kind, detail(args))
      return real.apply(this, args)
    }
    r.restore.push(() => { p[name] = real })
  }
  patch(mods.net.Server.prototype, 'listen', 'socket', describeListen)
  patch(mods.net.Socket.prototype, 'connect', 'socket', describeConnect)
  patch(mods.dgram.Socket.prototype, 'bind', 'socket', () => 'udp bind')
  patch(mods.dgram.Socket.prototype, 'send', 'socket', () => 'udp send')
  patch(mods.fs, 'watch', 'file watch', (args) => `fs.watch(${short(args[0])})`)
  patch(mods.fsPromises, 'watch', 'file watch', (args) => `fs.promises.watch(${short(args[0])})`)
  mods.syncBuiltinESMExports()
  return r
}

/** Everything recorded in this file so far. */
export function nativeUses(): readonly NativeUse[] { return recorder().uses }
