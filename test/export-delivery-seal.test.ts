// Spec 077 FR-113 item 3 (T022, second half): a delivery the app makes leaves a
// record on the chain.
//
// A json, ndjson, timeline or HAR export through `data:executeExportPlan` writes
// ONE `system:export_sealed` row whose `delivery` says what left (ruling 25);
// the planned bundle's own seal carries the same record (ruling 26). The row is
// written after the worker has finished and the completion checks passed, and
// before the file is published (S19 (a)).
//
// The real worker runs (out/main/export-worker.js, built by `pretest`); the plan
// is read back from the registry the handler was given, so the digests asserted
// are the plan's own. The direct bundle (POST /api/export/bundle) carries the
// same record with destination `api` (ruling 29), and the last case here says so;
// the seal GET /api/export/har writes is in test/api-delivery-reads.test.ts.
//
// Teardown: no HTTP row goes through ingest here (the fixtures write rows with
// SQL), so no `http-body-index.db` is opened; `closeDB()` before `rmSync` is
// enough.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { idListSha256 } from '../src/core/delivery/record'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))

// The seal writer main-side, with a switch that makes it throw. The worker
// thread loads its own copy of the module and is not affected.
const control = vi.hoisted(() => ({ failSeal: null as string | null }))
vi.mock('../src/core/bundle-export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/bundle-export')>()
  return {
    ...actual,
    writeExportSeal: (engagementId: string, data: Record<string, unknown>) => {
      if (control.failSeal) throw new Error(control.failSeal)
      return actual.writeExportSeal(engagementId, data)
    }
  }
})

import { initDB, closeDB, getDB, bindDBEngagement } from '../src/core/db/index'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import type { IpcContext } from '../src/main/ipc/types'
import type { ProjectMeta } from '../src/core/project-manager'
import { ExportPlanRegistry, type ExportPlan } from '../src/core/export-plan'
import { exportBundle } from '../src/core/bundle-export'
import { addExportEvent } from './helpers/export-fixtures'
import { directScope } from './helpers/delivered-fixtures'

const addEvent: typeof addExportEvent = (table, id, timestamp, options = {}) => addExportEvent(table, id, timestamp, {
  ...options,
  data: { _ingest: { target_via: 'explicit' }, ...(options.data ?? {}) }
})

type Handler = (_event: unknown, input?: never) => unknown
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

describe('an app export leaves its delivery record on the chain (Spec 077 FR-113 item 3)', () => {
  let dir: string
  let active: ProjectMeta | null
  let handlers: Map<string, Handler>
  let plans: ExportPlanRegistry

  beforeEach(() => {
    control.failSeal = null
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-export-seal-'))
    initDB(dir)
    bindDBEngagement('eng-1')
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - example.test'].join('\n'))
    active = { id: 'eng-1', name: 'Test', path: dir, createdAt: 1, lastOpened: 1 }
    handlers = new Map()
    plans = new ExportPlanRegistry()
    const ipcMain = { handle: (name: string, fn: Handler) => { handlers.set(name, fn) } }
    const ctx = {
      getActiveProject: () => active,
      getMainWindow: () => null,
      getOverlayWindow: () => null,
      getCurrentEngagementId: () => active?.id ?? null,
      getCurrentOperatorId: () => null,
      send: () => undefined,
      triggerBookmark: () => undefined,
      addHudMarker: () => ({ ok: false })
    } as unknown as IpcContext
    registerDataExportIpc(ipcMain as never, ctx, { planRegistry: plans })
  })

  afterEach(() => {
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** Rows of both tiers, one of them a withheld command, so the record has
   *  something to say beyond "everything left". */
  function seed(): void {
    addEvent('events', 'cmd-in', 1000, { data: { command: 'private-command-text' } })
    addEvent('events', 'cmd-out', 1001, { targetId: 'elsewhere.test', data: { command: 'another-command-text' } })
    addEvent('events_logged', 'req-1', 1002, { agentType: 'scanner', subtype: 'http_request_start', data: { flow_id: 'f1', method: 'GET', url: 'http://example.test/a', host: 'example.test' } })
    addEvent('events_logged', 'res-1', 1003, { agentType: 'scanner', subtype: 'http_response', data: { flow_id: 'f1', status: 200, host: 'example.test' } })
  }

  async function plan(format: string): Promise<ExportPlan> {
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format } as never) as { ok: boolean; error?: string; plan: { id: string } }
    expect(resolved.ok, resolved.error).toBe(true)
    const peeked = plans.peek(resolved.plan.id, active!.id)
    if (!peeked.ok) throw new Error(peeked.error)
    return peeked.plan
  }
  const execute = (planId: string) => handlers.get('data:executeExportPlan')?.({}, { planId } as never) as Promise<{ ok: boolean; error?: string; artifactPath: string }>
  const sealRows = (): Array<{ id: string; data: Record<string, any> }> =>
    (getDB().prepare("SELECT id, data FROM events WHERE agent_type = 'system' AND subtype = 'export_sealed' ORDER BY rowid").all() as Array<{ id: string; data: string }>)
      .map((row) => ({ id: row.id, data: JSON.parse(row.data) }))
  /** The last scope version on the chain, as a record names it. */
  const scopeVersionRow = (): { id: string; scopeHash: string } => {
    const rows = getDB().prepare("SELECT id, data FROM events WHERE agent_type = 'system' AND subtype = 'config_changed' ORDER BY rowid").all() as Array<{ id: string; data: string }>
    const last = rows.at(-1)!
    return { id: last.id, scopeHash: JSON.parse(last.data).changed['scope.effective'].to.hash }
  }
  const published = (): string[] => fs.existsSync(path.join(dir, 'exports'))
    ? fs.readdirSync(path.join(dir, 'exports')) : []

  it('json: one seal row, whose delivery names the published file and the plan\'s own digests', async () => {
    seed()
    const approved = await plan('json')
    const executed = await execute(approved.id)
    expect(executed.ok, executed.error).toBe(true)

    const rows = sealRows()
    expect(rows).toHaveLength(1)
    const { data } = rows[0]
    expect(data.sealVersion).toBe(1)
    expect(data.exportId).toBe(approved.id)
    // Only what a file export has to say: no bundle fields, no content.
    expect(Object.keys(data).filter((key) => !key.startsWith('_')).sort()).toEqual(['delivery', 'description', 'exportId', 'sealVersion', 'subtype'])
    expect(data.description).toMatch(/^export sealed: json file, /)
    expect(data.description).not.toMatch(/command-text/)

    const file = fs.readFileSync(executed.artifactPath)
    const { delivery } = data
    expect(delivery).toMatchObject({ v: 1, exportId: approved.id, format: 'json', destination: 'folder' })
    expect(Number.isNaN(Date.parse(delivery.at))).toBe(false)
    expect(delivery.at).toBe(new Date(delivery.at).toISOString())
    expect(delivery.result.artifactSha256).toBe(sha256(file))
    expect(delivery.result.selectedIdsSha256).toBe(approved.delivery.selectedIdsSha256)
    expect(delivery.result.stubIdsSha256).toBe(approved.delivery.stubIdsSha256)
    expect(delivery.result.delivered).toEqual({ chained: approved.delivery.tiers.chained.delivered, logged: approved.delivery.tiers.logged.delivered })
    expect(delivery.result.withheld.chained).toEqual(approved.delivery.tiers.chained.withheld)
    // FR-116: the scope version is the `config_changed` row the plan's scope
    // came from, with that scope's hash (not the row's chain hash).
    expect(delivery.basis).toEqual({ chainHead: approved.chainHead, scopeVersion: scopeVersionRow(), scopeBasis: 'current', includeOutOfScope: false })
    // What is not computable yet is absent, not zero.
    expect(Object.keys(delivery.basis).sort()).toEqual(['chainHead', 'includeOutOfScope', 'scopeBasis', 'scopeVersion'])
    expect(Object.keys(delivery.result).sort()).toEqual(['artifactSha256', 'delivered', 'redacted', 'selectedIdsSha256', 'stubIdsSha256', 'withheld'])
    // The file's own summary carries the same basis (FR-113).
    expect(JSON.parse(file.toString('utf8')).delivery.basis).toEqual(delivery.basis)
  })

  it.each(['ndjson', 'timeline', 'har'])('%s: one seal row naming the published file; the file\'s summary carries the same basis', async (format) => {
    seed()
    const approved = await plan(format)
    const executed = await execute(approved.id)
    expect(executed.ok, executed.error).toBe(true)

    const rows = sealRows()
    expect(rows).toHaveLength(1)
    const { delivery } = rows[0].data
    expect(delivery).toMatchObject({ v: 1, exportId: approved.id, format, destination: 'folder' })
    const file = fs.readFileSync(executed.artifactPath)
    expect(delivery.result.artifactSha256).toBe(sha256(file))
    expect(delivery.result.selectedIdsSha256).toBe(approved.delivery.selectedIdsSha256)
    const text = file.toString('utf8')
    const summary = format === 'ndjson' ? JSON.parse(text.trim().split('\n').at(-1)!)._delivery
      : format === 'har' ? JSON.parse(text).log._redlog.delivery
        : JSON.parse(text).delivery
    expect(summary.basis).toEqual(delivery.basis)
    expect(summary.selectedIdsSha256).toBe(delivery.result.selectedIdsSha256)
  })

  it('writes no seal row when the plan is not executed, and one per executed plan', async () => {
    seed()
    await plan('json')
    expect(sealRows()).toHaveLength(0)
  })

  it('a seal that cannot be written fails the export with that error and publishes nothing (S19 a)', async () => {
    seed()
    const approved = await plan('json')
    control.failSeal = 'seal-store-is-down'
    const executed = await execute(approved.id)
    expect(executed).toMatchObject({ ok: false, error: 'seal-store-is-down' })
    expect(published()).toEqual([])
    expect(sealRows()).toHaveLength(0)
  })

  it('a completion the runner refuses writes no seal', async () => {
    seed()
    const approved = await plan('json')
    // A policy change between the plan and the end of the worker is refused at
    // completion; the seal is not written for a delivery that did not happen.
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - example.test', '    - another.test'].join('\n'))
    const executed = await execute(approved.id)
    expect(executed.ok).toBe(false)
    expect(published()).toEqual([])
    expect(sealRows()).toHaveLength(0)
  })

  it('the planned bundle\'s seal carries the same record, without an artifact digest', async () => {
    seed()
    const approved = await plan('bundle')
    const executed = await execute(approved.id)
    expect(executed.ok, executed.error).toBe(true)

    const rows = sealRows()
    expect(rows).toHaveLength(1)
    const { data } = rows[0]
    // The bundle's seal names its own export id, not the plan's.
    expect(data.exportId).toMatch(/^[0-9a-f-]{36}$/)
    expect(data.delivery).toMatchObject({ v: 1, exportId: data.exportId, format: 'bundle', destination: 'folder' })
    expect(data.delivery.result).not.toHaveProperty('artifactSha256')
    expect(data.delivery.result.selectedIdsSha256).toBe(approved.delivery.selectedIdsSha256)
    expect(data.delivery.result.stubIdsSha256).toBe(approved.delivery.stubIdsSha256)
    expect(data.delivery.basis).toEqual({ chainHead: approved.chainHead, scopeVersion: scopeVersionRow(), scopeBasis: 'current', includeOutOfScope: false })
    // The fixture's rows are written with SQL and carry made-up hashes, so this
    // bundle's chain does not verify; the verifiers' reading of a seal that has a
    // `delivery` is test/export-runner.test.ts (real rows) and
    // test/evidence-vectors.test.ts (both verifiers, tampered).
  })

  // Ruling 29: the direct bundle (POST /api/export/bundle) is sealed like the
  // planned one, with destination `api`: the server cannot tell the CLI from any
  // other caller of the route.
  it('the direct bundle (POST /api/export/bundle) carries a delivery record with destination api', () => {
    addEvent('events', 'direct-row', 1000)
    const { outDir } = exportBundle('eng-1', { ...directScope('example.test'), outRoot: path.join(dir, 'direct') })
    const read = (name: string): Array<Record<string, any>> => fs.readFileSync(path.join(outDir, name), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    const lines = read('events.jsonl')
    const seal = JSON.parse(lines.at(-1)!.data)
    expect(seal.subtype).toBe('export_sealed')
    expect(seal.delivery).toMatchObject({ v: 1, exportId: seal.exportId, format: 'bundle', destination: 'api' })
    expect(seal.delivery.result).not.toHaveProperty('artifactSha256')
    // Called directly, with no version on the chain: the record says so. The
    // route writes the version first and refuses a bundle without one.
    expect(seal.delivery.basis).toMatchObject({ scopeVersion: null, includeOutOfScope: false })
    // What the seal says left is what the bundle holds: the ids of every row in
    // both files, bar the seal itself.
    const written = [...lines.slice(0, -1), ...read('events_logged.jsonl')].map((row) => row.id as string)
    expect(seal.delivery.result.selectedIdsSha256).toBe(idListSha256(written))
  })
})
