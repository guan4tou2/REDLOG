// C3.2(a) PR B2d-2: the re-export worker and the service that runs it.
// A real bundle is exported and imported as a view, then re-exported by the
// built worker (out/main/bundle-reexport-worker.js). Stand-in workers cover
// what a real one does not do on cue: hang past Cancel, die, or answer
// something it should not.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { importBundleFolder } from '../src/core/bundle-import/import'
import { verifyBundleDir } from '../src/core/bundle-verify'
import { generateOperatorKeyPair } from '../src/core/signing'
import { BundleReexporter, bundleReexportWorkerPath } from '../src/main/services/bundle-reexport-service'
import type { ReexportJob } from '../src/main/services/bundle-reexport-protocol'
import { requires } from './helpers/requires'
import { exportRealBundle, removeCorpusFolders } from './helpers/bundle-corpus'

const sqlite = requires('better-sqlite3')
const describeDB = sqlite.ok ? describe : describe.skip
const VERIFIER = path.resolve(__dirname, '..', 'tools', 'redlog-verify.py')

let root = '', views = '', projects = '', out = '', viewDir = '', keysEnv: string | undefined

const job = (over: Partial<ReexportJob> = {}): ReexportJob => ({
  viewDir, outRoot: out, forbidden: [views, projects], signer: { operatorId: 'local-op', operatorName: 'local-op' }, denylist: [], verifierPath: VERIFIER, ...over,
})
const made = (): string[] => fs.readdirSync(out).filter((n) => n.startsWith('bundle-reexport-'))
/** A stand-in worker: CommonJS, so it runs without the build. */
function fakeWorker(name: string, body: string): string {
  const file = path.join(root, `${name}.cjs`)
  fs.writeFileSync(file, `const { parentPort, workerData } = require('node:worker_threads')\nconst fs = require('node:fs')\n${body}\n`)
  return file
}

beforeAll(() => {
  if (!sqlite.ok) return
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-reexport-svc-')))
  keysEnv = process.env.REDLOG_KEYS_DIR
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
  views = path.join(root, 'views'); projects = path.join(root, 'projects'); out = path.join(root, 'out')
  fs.mkdirSync(projects); fs.mkdirSync(out)
  const bundle = exportRealBundle(path.join(root, 'src'), { noSecret: true }).bundle
  viewDir = path.join(views, importBundleFolder(bundle, views, { projectsRoot: projects }).id)
  generateOperatorKeyPair('local-op')
})
afterAll(() => {
  if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR; else process.env.REDLOG_KEYS_DIR = keysEnv
  if (root) fs.rmSync(root, { recursive: true, force: true })
  removeCorpusFolders()
})

describeDB('the re-export worker', () => {
  it('is built beside the other workers', () => {
    expect(fs.existsSync(bundleReexportWorkerPath())).toBe(true)
  })

  it('re-exports the view off the main thread: the folder name only comes back, and the output verifies', async () => {
    const r = new BundleReexporter()
    const done = await r.start(job())
    expect(done).toMatchObject({ ok: true, signed: true })
    if (!done.ok) return
    expect(done.folder).toBe(path.basename(done.folder))
    expect(verifyBundleDir(path.join(out, done.folder)).category).toBe('verified')
    expect(r.busy()).toBe(false)
    fs.rmSync(path.join(out, done.folder), { recursive: true })
  })

  it('Cancel stops it and nothing is left in the folder', async () => {
    const r = new BundleReexporter()
    const running = r.start(job())
    expect(r.busy()).toBe(true)
    expect(r.runningView()).toBe(viewDir)
    expect(await r.start(job())).toEqual({ ok: false, error: 'busy' })
    expect(await r.cancel()).toBe(true)
    expect(await running).toEqual({ ok: false, error: 'cancelled' })
    expect(made()).toEqual([])
    expect(await r.cancel()).toBe(false)
  })

  it('a refusal comes back as its code', async () => {
    const r = new BundleReexporter()
    expect(await r.start(job({ outRoot: views }))).toEqual({ ok: false, error: 'output-forbidden' })
  })
})

describeDB('the service around a worker that misbehaves', () => {
  it('a worker that ignores Cancel is terminated after the grace period, and the folders it reported are removed', async () => {
    const finalDir = path.join(out, 'bundle-reexport-hang')
    const file = fakeWorker('hang', `
      const finalDir = ${JSON.stringify(finalDir)}, work = finalDir + '.partial-1-ab'
      fs.mkdirSync(finalDir); fs.mkdirSync(work); fs.writeFileSync(work + '/events.jsonl', 'x')
      parentPort.postMessage({ t: 'reserved', finalDir, work })
      setInterval(() => {}, 1000)`)
    const r = new BundleReexporter({ workerFile: file, cancelGraceMs: 100 })
    const running = r.start(job())
    await new Promise((done) => setTimeout(done, 300))
    expect(fs.existsSync(finalDir)).toBe(true)
    await r.cancel()
    expect(await running).toEqual({ ok: false, error: 'cancelled' })
    expect(made()).toEqual([])
  })

  it('a worker that dies answers reexport-failed, and its folders are removed', async () => {
    const finalDir = path.join(out, 'bundle-reexport-dies')
    const file = fakeWorker('dies', `
      const finalDir = ${JSON.stringify(finalDir)}, work = finalDir + '.partial-1-cd'
      fs.mkdirSync(finalDir); fs.mkdirSync(work)
      parentPort.postMessage({ t: 'reserved', finalDir, work })
      setTimeout(() => process.exit(3), 50)`)
    expect(await new BundleReexporter({ workerFile: file }).start(job())).toEqual({ ok: false, error: 'reexport-failed' })
    expect(made()).toEqual([])
  })

  it('removes nothing a worker names that is not the shape a re-export makes', async () => {
    const keep = path.join(root, 'keep-me')
    fs.mkdirSync(keep, { recursive: true })
    const file = fakeWorker('names', `
      parentPort.postMessage({ t: 'reserved', finalDir: ${JSON.stringify(keep)}, work: ${JSON.stringify(path.join(root, 'other'))} })
      setTimeout(() => process.exit(1), 50)`)
    expect(await new BundleReexporter({ workerFile: file }).start(job())).toEqual({ ok: false, error: 'reexport-failed' })
    expect(fs.existsSync(keep)).toBe(true)
  })

  it('a refusal code this app does not name is answered as reexport-failed, and a message is never passed on', async () => {
    const file = fakeWorker('odd', `parentPort.postMessage({ t: 'refused', code: '/Users/someone/secret' })`)
    expect(await new BundleReexporter({ workerFile: file }).start(job())).toEqual({ ok: false, error: 'reexport-failed' })
  })

  it('shutdown terminates, waits for the thread to stop, then removes the reported folders', async () => {
    const finalDir = path.join(out, 'bundle-reexport-quit')
    const file = fakeWorker('quit', `
      const finalDir = ${JSON.stringify(finalDir)}, work = finalDir + '.partial-1-ef'
      fs.mkdirSync(finalDir); fs.mkdirSync(work)
      parentPort.postMessage({ t: 'reserved', finalDir, work })
      setInterval(() => {}, 1000)`)
    const r = new BundleReexporter({ workerFile: file })
    const outcome = r.start(job())
    await new Promise((done) => setTimeout(done, 300))
    const stopped = r.shutdown()
    expect(r.busy()).toBe(false)
    await stopped
    expect(made()).toEqual([])
    expect(await outcome).toEqual({ ok: false, error: 'cancelled' })
  })
})
