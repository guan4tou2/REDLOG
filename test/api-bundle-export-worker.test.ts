import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import http from 'node:http'
import { Readable } from 'node:stream'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// #695: POST /api/export/bundle used to digest the logged tier, chain the
// digest event and dump both tiers on the main thread. With a bundle exporter
// configured, the scans run in the export worker (out/main/export-worker.js,
// built by `npm run build:export-worker`) and main only inserts the digest.
// Same no-socket harness as api-route-guards.test.ts.

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apibundle-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
process.env.REDLOG_KEYS_DIR = path.join(FAKE_HOME, 'keys')

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void
let handler: Handler | null = null
vi.spyOn(http, 'createServer').mockImplementation(((h: Handler) => {
  handler = h
  return { listen: (_p: number, _h: string, cb: () => void) => { cb() }, address: () => ({ port: 6660 }), on: () => {}, close: () => {} }
}) as never)

// Pass-through spies: they count calls made in THIS thread only. The worker
// runs its own bundled copy of these modules.
vi.mock('../src/core/db/events', async (original) => {
  const m = await original<typeof import('../src/core/db/events')>()
  return { ...m, loggedTierDigest: vi.fn(m.loggedTierDigest) }
})
vi.mock('../src/core/bundle-export', async (original) => {
  const m = await original<typeof import('../src/core/bundle-export')>()
  return { ...m, exportBundle: vi.fn(m.exportBundle) }
})

const { initDB, closeDB, getDB } = await import('../src/core/db/index')
const events = await import('../src/core/db/events')
const bundleExport = await import('../src/core/bundle-export')
const ops = await import('../src/core/db/operators')
const api = await import('../src/core/api-server')
const { createDirectBundleExporter } = await import('../src/core/export-direct-bundle')
const { runExportTask } = await import('../src/main/services/export-runner')
type Task = Parameters<typeof runExportTask>[0]

let dir = ''
let token = ''
const project = () => ({ id: 'p', name: 'bundle', path: dir, createdAt: 1, lastOpened: 1 })

function call(method: string, url: string, body?: unknown): Promise<{ status: number; json: () => Record<string, unknown> }> {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage
  Object.assign(req, { method, url, headers: { host: '127.0.0.1:6660', authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, socket: { remoteAddress: '127.0.0.1' } })
  return new Promise((resolve) => {
    let status = 200
    const res = {
      headersSent: false, setHeader: () => {},
      writeHead(s: number) { status = s; this.headersSent = true; return this },
      end(data?: string | Buffer) { const text = String(data ?? ''); resolve({ status, json: () => JSON.parse(text) }) }
    } as unknown as http.ServerResponse
    handler!(req, res)
  })
}
// `deliver` judges a row by the target ingest stamped on it and the project's
// scope (`config.yaml`, written in beforeAll): these rows name example.test.
const STAMP = { _ingest: { target_via: 'explicit' } }
function logged(id: string): void {
  getDB().prepare(`INSERT INTO events_logged (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,target_id,data,created_at)
    VALUES (?,?,'eng','s','op-primary','scanner','http_request_start','host','example.test',?,?)`).run(id, Date.now(), JSON.stringify({ ...STAMP, subtype: 'http_request_start', url: `http://example.test/${id}` }), Date.now())
}
function chained(command: string): string {
  return events.insertEvent('shell', { ...STAMP, subtype: 'command_start', command }, { engagementId: 'eng', operatorId: 'op-primary', targetId: 'example.test' })!.id
}
function lines(file: string): Array<Record<string, unknown>> {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
}
function digestEvents(outDir: string): Array<{ count: number; sha256: string }> {
  return lines(path.join(outDir, 'events.jsonl')).map(r => JSON.parse(r.data as string) as { subtype: string; count: number; sha256: string })
    .filter(d => d.subtype === 'logged_tier_digest')
}
const python = ['python3', 'python'].find(bin => spawnSync(bin, ['--version']).status === 0)
/** Spec 071 review A: the stamps of the digest and the seal this export wrote
 *  (the last of each in its events.jsonl), as stored. Both are written in main
 *  — the digest by exportBundle or export-direct-bundle, the seal by
 *  writeExportSeal, on the worker path from the worker's message — and both
 *  are rows the API request caused, so they carry its door. */
function exportStamps(outDir: string): Array<Record<string, unknown>> {
  const rows = lines(path.join(outDir, 'events.jsonl'))
  const last = (subtype: string) => rows.filter(r => JSON.parse(r.data as string).subtype === subtype).at(-1)!
  return ['logged_tier_digest', 'export_sealed'].map(subtype => {
    const stored = getDB().prepare('SELECT data FROM events WHERE id=?').get(last(subtype).id) as { data: string }
    return { subtype, ...(JSON.parse(stored.data) as { _ingest: Record<string, unknown> })._ingest }
  })
}
const API_DOOR = { door: 'legacy-api', producer: 'legacy', auth: 'bearer' }

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apibundle-db-'))
  initDB(dir)
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng', 'scope:', '  targets:', '    - example.test'].join('\n'))
  ops.createOperator({ id: 'op-primary', name: 'Primary', token: ops.generateToken(), isPrimary: true })
  for (let i = 0; i < 4; i++) chained(`echo ${i}`)
  for (let i = 0; i < 5; i++) logged(`logged-${i}`)
  getDB().pragma('wal_checkpoint(TRUNCATE)')
  api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', operatorName: 'Primary' })
  await api.startApiServer(0)
  api.onApiProjectOpen()
  token = api.getApiToken()
})
afterAll(() => {
  api.stopApiServer()
  closeDB()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(FAKE_HOME, { recursive: true, force: true })
})

describe('POST /api/export/bundle', () => {
  // Runs first: configureApi can set the exporter but not clear it.
  it('without an exporter builds the bundle in-process, as before', async () => {
    const r = await call('POST', '/api/export/bundle')
    expect(r.status).toBe(201)
    expect(bundleExport.exportBundle).toHaveBeenCalledTimes(1)
    expect(events.loggedTierDigest).toHaveBeenCalledTimes(1)
    expect(digestEvents(r.json().outDir as string)).toHaveLength(1)
    expect(exportStamps(r.json().outDir as string)).toEqual([
      expect.objectContaining({ subtype: 'logged_tier_digest', ...API_DOOR }), expect.objectContaining({ subtype: 'export_sealed', ...API_DOOR })])
  })

  it('with an exporter, scans in the worker, inserts the digest here, and stays inside both boundaries', async () => {
    vi.mocked(bundleExport.exportBundle).mockClear(); vi.mocked(events.loggedTierDigest).mockClear()
    const before = { logged: (getDB().prepare('SELECT count(*) AS n FROM events_logged').get() as { n: number }).n }
    let midChained = '', lateChained = ''
    // Rows written between the stages, the way capture would.
    const run = async (task: Task, allowed?: (completed?: boolean) => boolean) => {
      if (task.kind === 'logged-digest') logged('before-digest-task')
      if (task.kind === 'direct-bundle') { logged('before-bundle-task'); lateChained = chained('late') }
      const result = await runExportTask(task, allowed)
      if (task.kind === 'logged-digest') { logged('after-digest-task'); midChained = chained('mid') }
      return result
    }
    api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', bundleExporter: createDirectBundleExporter(run, project) })

    const r = await call('POST', '/api/export/bundle')
    expect(r.status).toBe(201)
    const { outDir, manifest } = r.json() as { outDir: string; manifest: { tiers: { chained: number; logged: number; loggedDigest: { count: number; sha256: string } }; chainHead: { eventCount: number }; evidence: { kind: string } } }
    // Nothing heavy ran on this thread.
    expect(bundleExport.exportBundle).not.toHaveBeenCalled()
    expect(events.loggedTierDigest).not.toHaveBeenCalled()

    // Same name and shape as the in-process bundle.
    expect(path.basename(outDir)).toMatch(/^bundle-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d(-\d+)?$/)
    expect(path.dirname(outDir)).toBe(path.join(dir, 'exports'))
    expect(JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'))).toEqual(manifest)
    expect(fs.readdirSync(path.join(dir, 'exports')).filter(n => n.startsWith('.redlog-export-'))).toEqual([])

    // The digest is of the logged tier as it was when the request arrived.
    const loggedIds = lines(path.join(outDir, 'events_logged.jsonl')).map(r => r.id)
    expect(loggedIds).toHaveLength(before.logged)
    for (const id of ['before-digest-task', 'after-digest-task', 'before-bundle-task']) expect(loggedIds).not.toContain(id)
    expect(manifest.tiers.loggedDigest.count).toBe(before.logged)
    const boundedRowId = (getDB().prepare("SELECT rowid AS r FROM events_logged WHERE id='before-digest-task'").get() as { r: number }).r - 1
    expect(events.loggedTierDigest(boundedRowId)).toMatchObject(manifest.tiers.loggedDigest)

    // The chained digest event is inside the bundle and is the manifest's.
    const ids = lines(path.join(outDir, 'events.jsonl')).map(r => r.id)
    const digests = digestEvents(outDir)
    expect(digests.at(-1)).toMatchObject(manifest.tiers.loggedDigest)
    // Written before the digest event: in. Written after it: out.
    expect(ids).toContain(midChained)
    expect(ids).not.toContain(lateChained)
    expect(manifest.tiers.chained).toBe(ids.length)
    // The last line is the seal main inserted at the worker's request, after
    // `late`; the head describes the delivered chain before it.
    const sealRow = lines(path.join(outDir, 'events.jsonl')).at(-1)!
    expect(JSON.parse(sealRow.data as string).subtype).toBe('export_sealed')
    expect((getDB().prepare('SELECT rowid AS r FROM events WHERE id=?').get(sealRow.id) as { r: number }).r)
      .toBeGreaterThan((getDB().prepare('SELECT rowid AS r FROM events WHERE id=?').get(lateChained) as { r: number }).r)
    expect(manifest.chainHead.eventCount).toBe(ids.length - 1)
    expect(manifest.tiers.logged).toBe(before.logged)
    expect(manifest.evidence.kind).toBe('complete-chain')
    expect(exportStamps(outDir)).toEqual([
      expect.objectContaining({ subtype: 'logged_tier_digest', ...API_DOOR }), expect.objectContaining({ subtype: 'export_sealed', ...API_DOOR })])

    // Ruling 29: the seal of an API bundle carries FR-113's record, destination
    // `api`, with no artifact digest (the seal is inside the bundle), and both
    // verifiers accept a seal that has one.
    const seal = JSON.parse(sealRow.data as string) as { exportId: string; delivery: { exportId: string; result: Record<string, unknown> } }
    expect(seal.delivery).toMatchObject({ v: 1, exportId: seal.exportId, format: 'bundle', destination: 'api' })
    expect(seal.delivery.result).not.toHaveProperty('artifactSha256')
    const { verifyBundleDir } = await import('../src/core/bundle-verify')
    expect(verifyBundleDir(outDir, { hashOnly: true }).seal).toBe('sealed')

    if (python) {
      const v = spawnSync(python, [path.resolve('tools/redlog-verify.py'), '--hash-only', outDir], { encoding: 'utf8' })
      expect(v.status, v.stdout + v.stderr).toBe(0)
    }
  }, 60_000)

  it('serialises concurrent requests so a bundle carries only digests chained before it', async () => {
    const order: string[] = []
    let first = true
    const run = async (task: Task, allowed?: (completed?: boolean) => boolean) => {
      const label = task.kind === 'logged-digest' ? (first ? 'A' : 'B') : ''
      if (task.kind === 'logged-digest') first = false
      order.push(`${task.kind}${label}`)
      // A's digest is slow: without the queue B's digest event lands first,
      // inside A's boundary.
      if (label === 'A') await new Promise(resolve => setTimeout(resolve, 300))
      return runExportTask(task, allowed)
    }
    api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', bundleExporter: createDirectBundleExporter(run, project) })
    const before = new Set(fs.readdirSync(path.join(dir, 'exports')))
    const [a, b] = await Promise.all([call('POST', '/api/export/bundle'), call('POST', '/api/export/bundle')])
    expect([a.status, b.status]).toEqual([201, 201])
    expect(order).toEqual(['logged-digestA', 'direct-bundle', 'logged-digestB', 'direct-bundle'])
    const outA = a.json().outDir as string, outB = b.json().outDir as string
    expect(outA).not.toBe(outB)
    expect(fs.readdirSync(path.join(dir, 'exports')).filter(n => !before.has(n))).toHaveLength(2)
    const priorDigests = 2 // one from each earlier test
    expect(digestEvents(outA)).toHaveLength(priorDigests + 1)
    expect(digestEvents(outB)).toHaveLength(priorDigests + 2)
    for (const r of [a, b]) {
      const manifest = r.json().manifest as { tiers: { loggedDigest: unknown } }
      expect(digestEvents(r.json().outDir as string).at(-1)).toMatchObject(manifest.tiers.loggedDigest as object)
    }
  }, 60_000)

  it('passes scope_basis to the worker bundle, whose seal records it; a value it does not know is a 400 (Spec 077 FR-118)', async () => {
    api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', bundleExporter: createDirectBundleExporter(runExportTask, project) })
    const seal = (outDir: string): Record<string, any> => JSON.parse(lines(path.join(outDir, 'events.jsonl')).at(-1)!.data as string)
    const atEvent = await call('POST', '/api/export/bundle', { scope_basis: 'at-event' })
    expect(atEvent.status).toBe(201)
    expect(seal(atEvent.json().outDir as string).delivery.basis.scopeBasis).toBe('at-event')
    const current = await call('POST', '/api/export/bundle')
    expect(current.status).toBe(201)
    expect(seal(current.json().outDir as string).delivery.basis.scopeBasis).toBe('current')
    const bad = await call('POST', '/api/export/bundle', { scope_basis: 'then' })
    expect(bad.status).toBe(400)
    expect(bad.json()).toEqual({ error: 'scope_basis must be current or at-event' })
    const camel = await call('POST', '/api/export/bundle', { scopeBasis: 'at-event' })
    expect(camel.status).toBe(400)
  }, 60_000)

  it('leaves personal flows out of HAR and worker bundles unless they are in scope', async () => {
    const { DEFAULT_CONFIG, saveConfig } = await import('../src/core/config')
    const personal = 'personal.export.test', work = 'work.export.test'
    saveConfig(dir, { ...DEFAULT_CONFIG, scope: { ...DEFAULT_CONFIG.scope, targets: [work], personalDomains: ['*.export.test'] } })
    try {
      const ids = new Map<string, string>()
      for (const targetId of [personal, work]) {
        const row = events.insertEvent('scanner', {
          ...STAMP, subtype: 'http_request_start', flow_id: targetId, method: 'GET', url: `https://${targetId}/request`
        }, { targetId, engagementId: 'eng', operatorId: 'op-primary' })
        expect(row).not.toBeNull()
        ids.set(targetId, row!.id)
      }
      api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', bundleExporter: createDirectBundleExporter(runExportTask, project) })
      const har = await call('GET', '/api/export/har')
      expect(har.status).toBe(200)
      const { log } = har.json() as { log: { entries: Array<{ _redlog: { flowId: string } }> } }
      expect(log.entries.map(entry => entry._redlog.flowId)).toEqual([work])

      const bundle = await call('POST', '/api/export/bundle')
      expect(bundle.status).toBe(201)
      const { outDir, manifest } = bundle.json() as { outDir: string; manifest: Record<string, unknown> }
      const exported = lines(path.join(outDir, 'events_logged.jsonl')).map(row => row.id)
      expect(exported).not.toContain(ids.get(personal))
      expect(exported).toContain(ids.get(work))
      // The bundle no longer counts personal rows: they are out of scope, and
      // the delivery leaves out-of-scope rows out. A v5 bundle says it was
      // filtered and keeps every chain position (Spec 077 FR-042, FR-114).
      expect(manifest).not.toHaveProperty('personalDropped')
      expect(manifest).toMatchObject({ bundleVersion: 5, evidence: { kind: 'complete-chain', selection: 'filtered' } })
    } finally { fs.rmSync(path.join(dir, 'config.yaml'), { force: true }) }
  }, 60_000)

  it('a failing stage answers the generic 500, with the stack only in console.error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', bundleExporter: createDirectBundleExporter(async () => { throw new Error(`boom in ${dir}`) }, project) })
    const r = await call('POST', '/api/export/bundle')
    expect(r.status).toBe(500)
    expect(r.json()).toEqual({ error: 'export failed' })
    expect(error.mock.calls.some(c => String(c[1]).includes('boom in'))).toBe(true)
    error.mockRestore()
  })
})
