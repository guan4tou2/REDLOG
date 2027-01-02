// C3.2(a) PR B1: the bundle import in its own process (the built entry,
// out/main/bundle-import-worker.js, made by `pretest`, run as a Node child as
// the app runs it as a utility process), its cancel, a crash, the protocol
// check, and the IPC that runs it. Every case checks the views root
// afterwards: an import that does not finish leaves no folder.
//
// Keys are generated at run time into a temporary directory; nothing here is a
// real credential.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { BundleImporter, bundleImportWorkerPath, type ImportProcess } from '../src/main/services/bundle-import-service'
import { importProcessEnv, parseImportReply, MAX_REPLY_BYTES } from '../src/main/services/bundle-import-protocol'
import { forkImportProcess } from './helpers/import-process'
import { registerBundleViewIpc } from '../src/main/ipc/bundle-view'
import { sweepUnfinishedViews, VIEW_COMPLETE, type ImportProgress } from '../src/core/bundle-import/import'
import { stageBundleFolder } from '../src/core/bundle-import/stage'
import { IMPORT_LIMITS } from '../src/core/bundle-import/limits'
import { ImportRefused } from '../src/core/bundle-import/refusal'
import { writeRedlogFile } from '../src/core/redlog-file'
import { requires } from './helpers/requires'
import { exportRealBundle, copyBundle, corpusFolder, removeCorpusFolders, editManifest } from './helpers/bundle-corpus'

const sqlite = requires('better-sqlite3')
const describeDB = sqlite.ok ? describe : describe.skip
const WORKER = bundleImportWorkerPath(path.resolve(__dirname, '../out/main'))

let root = ''
let bundle = ''
let projects = ''
let keysEnv: string | undefined

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-import-svc-'))
  keysEnv = process.env.REDLOG_KEYS_DIR
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
  projects = path.join(root, 'projects')
  fs.mkdirSync(projects)
  if (sqlite.ok) bundle = exportRealBundle(path.join(root, 'src')).bundle
}, 60_000)

afterEach(() => { removeCorpusFolders(); vi.restoreAllMocks() })

afterAll(() => {
  if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR
  else process.env.REDLOG_KEYS_DIR = keysEnv
  fs.rmSync(root, { recursive: true, force: true })
})

/** A fresh, empty views root. */
const viewsRoot = (): string => path.join(corpusFolder(), 'views')
const entries = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])
const importer = (views: string, extra: Partial<ConstructorParameters<typeof BundleImporter>[0]> = {}) =>
  new BundleImporter({ viewsRoot: views, projectsRoot: projects, workerFile: WORKER, spawn: forkImportProcess, ...extra })

describeDB('the import in its own process', () => {
  it('imports a real export: verified, complete, each stage reported in order', async () => {
    const views = viewsRoot()
    const stages: ImportProgress[] = []
    const outcome = await importer(views).start(bundle, (s) => stages.push(s))
    expect(outcome).toMatchObject({ ok: true, category: 'verified', inexact: 2 })
    expect(stages).toEqual(['staging', 'verifying', 'recheck'])
    const id = (outcome as { id: string }).id
    expect(entries(views)).toEqual([id])
    expect(fs.existsSync(path.join(views, id, VIEW_COMPLETE))).toBe(true)
  }, 30_000)

  it('imports a single .redlog file, and refuses a broken one by its reason', async () => {
    const views = viewsRoot(), dir = corpusFolder()
    writeRedlogFile(bundle, path.join(dir, 'a.redlog'))
    const stages: ImportProgress[] = []
    const outcome = await importer(views).start(path.join(dir, 'a.redlog'), (s) => stages.push(s))
    expect(outcome).toMatchObject({ ok: true, category: 'verified', inexact: 2 })
    expect(stages).toEqual(['staging', 'verifying', 'recheck'])
    const kept = entries(views)
    fs.writeFileSync(path.join(dir, 'b.redlog'), 'not an archive')
    expect(await importer(views).start(path.join(dir, 'b.redlog'))).toMatchObject({ ok: false, error: 'refused', stage: 'stage', reason: 'archive' })
    expect(entries(views)).toEqual(kept)
  }, 30_000)

  it('a refused bundle answers its stage and reason, and leaves no folder', async () => {
    const views = viewsRoot()
    const dir = copyBundle(bundle)
    editManifest(dir, (m) => { m.bundleVersion = 4 })
    expect(await importer(views).start(dir)).toMatchObject({ ok: false, error: 'refused', stage: 'verify', reason: 'version' })
    expect(entries(views)).toEqual([])
  }, 30_000)

  it.each(['staging', 'verifying', 'recheck'] as const)('a cancel during %s leaves no folder', async (stage) => {
    const views = viewsRoot()
    const imp = importer(views, { _job: { _holdAt: { stage, ms: 20_000 } } })
    let cancelled: Promise<boolean> | undefined
    const outcome = imp.start(bundle, (s) => {
      if (s !== stage) return
      // The folder exists now, held mid-stage.
      expect(entries(views)).toHaveLength(1)
      cancelled = imp.cancel()
    })
    expect(await outcome).toEqual({ ok: false, error: 'cancelled' })
    expect(await cancelled).toBe(true)
    expect(entries(views)).toEqual([])
    expect(imp.busy()).toBe(false)
  }, 30_000)

  it.each(['staging', 'verifying', 'recheck'] as const)('a process that dies during %s: import-failed, and no folder', async (stage) => {
    const views = viewsRoot()
    expect(await importer(views, { _job: { _crashAt: stage } }).start(bundle)).toEqual({ ok: false, error: 'import-failed' })
    expect(entries(views)).toEqual([])
  }, 30_000)

  it('the app dying mid-import leaves a folder, and the startup sweep deletes it', async () => {
    const views = viewsRoot()
    // The process alone, with no importer to clean up after it: what is left
    // when the whole app stops mid-import.
    const child = fork(WORKER, [], { env: importProcessEnv(), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    child.send({ viewId: crypto.randomUUID(), source: bundle, viewsRoot: views, projectsRoot: projects, _crashAt: 'verifying' })
    await new Promise((resolve) => child.once('exit', resolve))
    expect(entries(views)).toHaveLength(1)
    const [left] = entries(views)
    expect(fs.existsSync(path.join(views, left, VIEW_COMPLETE))).toBe(false)
    expect(sweepUnfinishedViews(views)).toEqual([left])
    expect(entries(views)).toEqual([])
  }, 30_000)

  it('a bundle that needs more memory than the heap cap in one allocation ends that process, not this one: import-failed, and no folder', async () => {
    const views = viewsRoot()
    const dir = copyBundle(bundle)
    // One 48 MiB line: within the line cap, and decoded into a string far past
    // a 32 MiB heap.
    fs.appendFileSync(path.join(dir, 'events.jsonl'), `{"id":"big","x":"${'a'.repeat(48 * 1024 * 1024)}"}\n`)
    expect(await importer(views, { heapMb: 32 }).start(dir)).toEqual({ ok: false, error: 'import-failed' })
    expect(entries(views)).toEqual([])
    // Still here, and the next import runs.
    expect(await importer(views).start(bundle)).toMatchObject({ ok: true })
  }, 60_000)

  it.each(['SIGTERM', 'SIGKILL', 'SIGSEGV'] as const)('a process ended from outside by %s, mid-stage: import-failed, and no folder', async (signal) => {
    const views = viewsRoot()
    let child: ReturnType<typeof fork> | undefined
    // The same child the helper makes, kept so the test can signal it.
    const spawn = (file: string, heapMb: number): ImportProcess => {
      child = fork(file, [], { execArgv: [`--max-old-space-size=${heapMb}`], env: importProcessEnv(), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
      const c = child
      return { send: (job) => { c.send(job) }, onMessage: (fn) => { c.on('message', fn) }, onExit: (fn) => { c.once('exit', () => fn()) }, kill: () => { c.kill('SIGKILL') } }
    }
    const outcome = importer(views, { spawn, _job: { _holdAt: { stage: 'verifying', ms: 20_000 } } }).start(bundle, (s) => {
      if (s !== 'verifying') return
      expect(entries(views)).toHaveLength(1)
      child!.kill(signal)
    })
    expect(await outcome).toEqual({ ok: false, error: 'import-failed' })
    expect(entries(views)).toEqual([])
  }, 30_000)

  it('a quit mid-import kills the process and deletes its folder without waiting', async () => {
    const views = viewsRoot()
    const imp = importer(views, { _job: { _holdAt: { stage: 'verifying', ms: 20_000 } } })
    await new Promise<void>((resolve) => { void imp.start(bundle, (s) => { if (s === 'verifying') resolve() }) })
    expect(entries(views)).toHaveLength(1)
    imp.shutdown()
    expect(entries(views)).toEqual([])
    expect(imp.busy()).toBe(false)
  }, 30_000)

  it('one import at a time, and a cancel with none running answers false', async () => {
    const views = viewsRoot()
    const imp = importer(views, { _job: { _holdAt: { stage: 'staging', ms: 20_000 } } })
    let second: unknown
    const first = imp.start(bundle, () => { void imp.start(bundle).then((o) => { second = o; void imp.cancel() }) })
    expect(await first).toEqual({ ok: false, error: 'cancelled' })
    expect(second).toEqual({ ok: false, error: 'import-failed' })
    expect(await imp.cancel()).toBe(false)
  }, 30_000)
})

describe('what main accepts from the import process', () => {
  const ID = '0b6f8a52-3c0e-4f7a-9d21-6a1e2b3c4d5e'
  it('exactly the protocol, and nothing else', () => {
    expect(parseImportReply({ t: 'created', id: ID })).toEqual({ t: 'created', id: ID })
    expect(parseImportReply({ t: 'progress', stage: 'recheck' })).toEqual({ t: 'progress', stage: 'recheck' })
    expect(parseImportReply({ t: 'done', id: ID, category: 'verified', rows: 3, inexact: 0 })).toMatchObject({ t: 'done' })
    expect(parseImportReply({ t: 'refused', stage: 'verify', reason: 'version', detail: 'x' })).toMatchObject({ t: 'refused' })
    expect(parseImportReply({ t: 'failed' })).toEqual({ t: 'failed' })
    for (const bad of [
      null, 'done', [], { t: 'nope' },
      { t: 'done', id: ID, category: 'constructor', rows: 1, inexact: 0 }, { t: 'done', id: ID, category: 'failed', rows: 1, inexact: 0 }, { t: 'done', id: ID, category: '__proto__', rows: 1, inexact: 0 },
      { t: 'created', id: '../x' }, { t: 'created', id: ID, extra: 1 }, { t: 'created' },
      { t: 'progress', stage: 'opening' },
      { t: 'done', id: ID, category: 'verified', rows: -1, inexact: 0 }, { t: 'done', id: ID, category: 'a b', rows: 1, inexact: 0 },
      { t: 'refused', stage: 'verify', reason: 'made-up', detail: 'x' }, { t: 'refused', stage: 'open', reason: 'version', detail: 'x' },
      { t: 'refused', stage: 'verify', reason: 'version', detail: 'x'.repeat(MAX_REPLY_BYTES) },
      { t: 'failed', message: '/Users/someone/secret' }
    ]) expect(parseImportReply(bad), JSON.stringify(bad)?.slice(0, 80)).toBeNull()
  })

  // A stand-in process that makes the view folder main named, says so, then
  // sends what the test gives it (or nothing). `then` may use the view id.
  const fake = (views: string, then: ((viewId: string) => unknown[]) | 'silent', createdId?: string): { spawn: () => ImportProcess; killed: () => boolean } => {
    let killed = false
    let exit: () => void = () => {}
    let onMsg: (m: unknown) => void = () => {}
    return {
      killed: () => killed,
      spawn: () => ({
        send: (job) => {
          setImmediate(() => {
            const id = createdId ?? job.viewId
            fs.mkdirSync(path.join(views, id), { recursive: true })
            onMsg({ t: 'created', id })
            if (then !== 'silent') for (const m of then(job.viewId)) onMsg(m)
          })
        },
        onMessage: (fn) => { onMsg = fn },
        onExit: (fn) => { exit = fn },
        kill: () => { killed = true; setImmediate(() => exit()) }
      })
    }
  }

  it.each([
    ['an unknown message', () => [{ t: 'shell', cmd: 'rm -rf ~' }]],
    ['a done with a path for an id', () => [{ t: 'done', id: '../../projects/x', category: 'verified', rows: 1, inexact: 0 }]],
    ['a done naming another view', () => [{ t: 'done', id: ID, category: 'verified', rows: 1, inexact: 0 }]],
    ['a done with an unknown category', (id: string) => [{ t: 'done', id, category: 'constructor', rows: 1, inexact: 0 }]],
    ['an oversized message', () => [{ t: 'refused', stage: 'verify', reason: 'version', detail: 'x'.repeat(MAX_REPLY_BYTES + 1) }]]
  ] as Array<[string, (id: string) => unknown[]]>)('%s: import-failed, the process killed, and no folder', async (_name, then) => {
    const views = viewsRoot()
    const f = fake(views, then)
    expect(await new BundleImporter({ viewsRoot: views, projectsRoot: projects, spawn: f.spawn }).start('/nowhere')).toEqual({ ok: false, error: 'import-failed' })
    expect(f.killed()).toBe(true)
    expect(entries(views)).toEqual([])
  })

  it('a created naming another view than main chose: import-failed, and both folders gone', async () => {
    const views = viewsRoot()
    const f = fake(views, () => [], ID)
    expect(await new BundleImporter({ viewsRoot: views, projectsRoot: projects, spawn: f.spawn }).start('/nowhere')).toEqual({ ok: false, error: 'import-failed' })
    expect(f.killed()).toBe(true)
    expect(entries(views)).toEqual([])
  })

  it('a done for the view main chose is the outcome', async () => {
    const views = viewsRoot()
    const f = fake(views, (id) => [{ t: 'done', id, category: 'notAuthenticated', rows: 2, inexact: 0 }])
    const outcome = await new BundleImporter({ viewsRoot: views, projectsRoot: projects, spawn: f.spawn }).start('/nowhere')
    expect(outcome).toMatchObject({ ok: true, category: 'notAuthenticated', rows: 2 })
    expect(entries(views)).toEqual([(outcome as { id: string }).id])
  })

  it('a refusal\'s detail is sanitized and capped again in main', async () => {
    const views = viewsRoot()
    const detail = `\u202epath\u0007 ${'y'.repeat(10_000)}`
    const f = fake(views, () => [{ t: 'refused', stage: 'verify', reason: 'verify-failed', detail }])
    const outcome = await new BundleImporter({ viewsRoot: views, projectsRoot: projects, spawn: f.spawn }).start('/nowhere') as { detail: string }
    expect(outcome).toMatchObject({ ok: false, error: 'refused', reason: 'verify-failed' })
    expect([...outcome.detail].length).toBeLessThanOrEqual(4000)
    expect(outcome.detail).not.toMatch(/[\u202e\u0007]/)
    expect(entries(views)).toEqual([])
  })

  it('no answer within the timeout: import-failed, the process killed, and no folder', async () => {
    const views = viewsRoot()
    const f = fake(views, 'silent')
    expect(await new BundleImporter({ viewsRoot: views, projectsRoot: projects, spawn: f.spawn, timeoutMs: 50 }).start('/nowhere')).toEqual({ ok: false, error: 'import-failed' })
    expect(f.killed()).toBe(true)
    expect(entries(views)).toEqual([])
  })

  it('the process inherits none of main\'s environment but what the OS needs', () => {
    const env = importProcessEnv({ PATH: '/bin', HOME: '/h', REDLOG_API_TOKEN: 'secret', AWS_SECRET_ACCESS_KEY: 'k', TMPDIR: '/t', SystemRoot: 'C:\\Windows', NODE_OPTIONS: '--require x' })
    expect(env).toEqual({ TMPDIR: '/t', SystemRoot: 'C:\\Windows' })
  })
})

describeDB('bundleView IPC', () => {
  type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
  const register = (deps: Parameters<typeof registerBundleViewIpc>[1]) => {
    const handlers = new Map<string, Handler>()
    registerBundleViewIpc({ handle: (c: string, fn: Handler) => { handlers.set(c, fn) } } as never, deps)
    return handlers
  }
  const sender = () => ({ isDestroyed: () => false, send: vi.fn() })

  it('picks a folder, imports it, and pushes each stage', async () => {
    const views = viewsRoot()
    const h = register({ getMainWindow: () => null, importer: importer(views), pickFolder: async () => bundle })
    const s = sender()
    expect(await h.get('bundleView:pickAndImport')!({ sender: s })).toMatchObject({ ok: true, category: 'verified' })
    expect(s.send.mock.calls).toEqual([
      ['bundleView:progress', { stage: 'staging' }], ['bundleView:progress', { stage: 'verifying' }], ['bundleView:progress', { stage: 'recheck' }]
    ])
  }, 30_000)

  it('asks for a file only when the page says file, and takes no path from it', async () => {
    const views = viewsRoot()
    const pickFolder = vi.fn(async () => null), pickFile = vi.fn(async () => null)
    const h = register({ getMainWindow: () => null, importer: importer(views), pickFolder, pickFile })
    const pick = h.get('bundleView:pickAndImport')!
    await pick({ sender: sender() }, 'file')
    expect([pickFolder.mock.calls.length, pickFile.mock.calls.length]).toEqual([0, 1])
    expect(await pick({ sender: sender() }, bundle)).toEqual({ ok: false, error: 'not-picked' })
    expect([pickFolder.mock.calls.length, pickFile.mock.calls.length]).toEqual([1, 1])
    expect(entries(views)).toEqual([])
  })

  it('no folder picked: not-picked; a second press while one runs: busy', async () => {
    const views = viewsRoot()
    expect(await register({ getMainWindow: () => null, importer: importer(views), pickFolder: async () => null }).get('bundleView:pickAndImport')!({ sender: sender() })).toEqual({ ok: false, error: 'not-picked' })
    let release!: (dir: string | null) => void
    const h = register({ getMainWindow: () => null, importer: importer(views), pickFolder: () => new Promise((r) => { release = r }) })
    const first = h.get('bundleView:pickAndImport')!({ sender: sender() })
    expect(await h.get('bundleView:pickAndImport')!({ sender: sender() })).toEqual({ ok: false, error: 'busy' })
    release(null)
    expect(await first).toEqual({ ok: false, error: 'not-picked' })
    expect(await h.get('bundleView:cancel')!({})).toEqual({ ok: false })
  }, 30_000)
})

// Review of #438: other-volume without a mount point. The copy compares each
// entry's device with the bundle folder's; a stubbed fstat stands in for a
// mount inside the bundle.
describe('the copy refuses a file on another volume', () => {
  it('other-volume, naming the file', () => {
    const src = path.join(corpusFolder(), 'bundle')
    fs.mkdirSync(src)
    fs.writeFileSync(path.join(src, 'a.json'), '{}')
    fs.writeFileSync(path.join(src, 'mounted.bin'), 'x')
    // The file reports one device more than the folder, from both lstat and
    // fstat, as a file on a mount inside the bundle would.
    const shifted = (st: fs.Stats): fs.Stats => Object.assign(Object.create(Object.getPrototypeOf(st)) as fs.Stats, st, { dev: st.dev + 1 })
    const realOpen = fs.openSync, realFstat = fs.fstatSync, realLstat = fs.lstatSync
    const mountedFds = new Set<number>()
    vi.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      const fd = Reflect.apply(realOpen, fs, [p, ...rest]) as number
      if (String(p).endsWith('mounted.bin')) mountedFds.add(fd)
      return fd
    }) as typeof fs.openSync)
    vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, ...rest: unknown[]) => {
      const st = Reflect.apply(realFstat, fs, [fd, ...rest]) as fs.Stats
      return mountedFds.has(fd) ? shifted(st) : st
    }) as typeof fs.fstatSync)
    vi.spyOn(fs, 'lstatSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      const st = Reflect.apply(realLstat, fs, [p, ...rest]) as fs.Stats | undefined
      return st && String(p).endsWith('mounted.bin') ? shifted(st) : st
    }) as typeof fs.lstatSync)
    let caught: unknown
    try { stageBundleFolder(src, path.join(corpusFolder(), 'staging'), IMPORT_LIMITS, null) } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(ImportRefused)
    expect([(caught as ImportRefused).stage, (caught as ImportRefused).reason]).toEqual(['stage', 'other-volume'])
    expect((caught as ImportRefused).detail).toContain('mounted.bin')
  })
})
