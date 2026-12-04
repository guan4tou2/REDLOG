// Spec 077 T014 prep: what the JSON export and the bundle each deliver for a body
// field the operator sanitized (T014 note S24 (3)).
//
// Cases 1 and 2 are the contract: the placeholder is delivered. Cases 3 and 4
// describe TODAY's bundle, which does not route through `deliver()`. T014 slice D3
// sends the bundle through `deliver()`'s transitional mask and flips cases 3 and 4
// to match case 1 (the pointer is gone and the original body is not copied).
//
// The row sits in the chained `events` table because `sanitize()` reads only that
// table; a real mitmproxy row is logged-tier and cannot be sanitized by it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeAll, afterAll, expect, vi } from 'vitest'
import { requires } from '../helpers/requires'
import { addExportEvent } from '../helpers/export-fixtures'
import { filesUnder } from './no-withheld-world'

// data-export.ts imports `dialog` and `shell`; nothing here opens either.
vi.mock('electron', () => ({ shell: { showItemInFolder: vi.fn() }, dialog: {} }))

const sqlite = requires('better-sqlite3')

const ID = 'row-1'
const HOST = 'app.target.example'
const ORIGINAL = 'cnry-original-response-preview-z'

interface Seen {
  placeholder: string
  sha256: string
  jsonFiles: Map<string, string>
  bundleDir: string
  bundleEvents: Record<string, unknown>[]
}

let dir = ''
let seen: Seen

async function seed(): Promise<Seen> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-sanitized-body-'))
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', `    - ${HOST}`, '  excludeTargets: []'].join('\n'))
  const db = await import('../../src/core/db/index')
  db.initDB(dir)
  db.bindDBEngagement('eng-1')
  const { storeBody, resetBodiesDirCache } = await import('../../src/core/http-body-store')
  resetBodiesDirCache()
  const ref = storeBody({ data: ORIGINAL, encoding: 'text', size: ORIGINAL.length, sha256: '' })
  if (ref === null) throw new Error('storeBody stored nothing')
  addExportEvent('events', ID, 1_700_000_000_000, {
    agentType: 'scanner',
    subtype: 'http_response',
    targetId: HOST,
    data: {
      // `deliver` reads the target from the stamp ingest leaves on a row.
      _ingest: { target_via: 'explicit' },
      flow_id: 'flow-1',
      status: 200,
      url: `https://${HOST}/page`,
      host: HOST,
      response_body_preview: ORIGINAL,
      response_body_ref: ref,
      redactions: [{ field: 'response_body_preview', start: 0, end: ORIGINAL.length, pattern: 'entropy', hint: '' }]
    }
  })
  const { linkHttpBodyEvent } = await import('../../src/core/http-body-index')
  linkHttpBodyEvent({ id: ID, data: { response_body_ref: ref }, engagementId: 'eng-1', agentType: 'scanner' }, dir)

  const { sanitize, getSanitizedFields } = await import('../../src/core/sanitize')
  const done = sanitize({ eventIds: [ID], fields: ['response_body_preview'], operatorId: 'op', engagementId: 'eng-1' })
  expect(done.applied).toBe(1)
  const placeholder = getSanitizedFields(ID).response_body_preview

  // (a) the bundle, the direct path: no `includeEventIds`.
  const { exportBundle } = await import('../../src/core/bundle-export')
  const bundle = exportBundle('eng-1', { outRoot: path.join(dir, 'out-bundle') })
  const bundleEvents = fs.readFileSync(path.join(bundle.outDir, 'events.jsonl'), 'utf-8')
    .split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as Record<string, unknown>)

  // (b) the JSON export, through the planned path.
  const { registerDataExportIpc } = await import('../../src/main/ipc/data-export')
  const { ExportPlanRegistry } = await import('../../src/core/export-plan')
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  registerDataExportIpc(
    { handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, fn) } as never,
    { getActiveProject: () => ({ id: 'eng-1', path: dir }) } as never,
    { planRegistry: new ExportPlanRegistry() }
  )
  const resolved = await handlers.get('data:resolveExportPlan')!({}, { format: 'json', subset: { kind: 'all' } }) as { ok: boolean; error?: string; plan?: { id: string } }
  if (!resolved.ok || !resolved.plan) throw new Error(`the plan was not resolved: ${resolved.error}`)
  const exported = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id }) as { ok: boolean; error?: string; artifactPath?: string }
  if (!exported.ok || !exported.artifactPath) throw new Error(`the export failed: ${exported.error}`)
  const jsonFiles = new Map<string, string>()
  for (const p of filesUnder(exported.artifactPath)) jsonFiles.set(path.relative(dir, p), fs.readFileSync(p, 'utf-8'))

  return { placeholder, sha256: ref.sha256, jsonFiles, bundleDir: bundle.outDir, bundleEvents }
}

/** Every object in the parsed JSON that is an event row with this id. */
function rowsOf(value: unknown, found: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) value.forEach((v) => rowsOf(v, found))
  else if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>
    if (o.id === ID && typeof o.data === 'object' && o.data !== null) found.push(o)
    else Object.values(o).forEach((v) => rowsOf(v, found))
  }
  return found
}

/** The row's `data`, which `events.jsonl` carries as a JSON string. */
const bundleData = (): Record<string, unknown> => {
  const rows = seen.bundleEvents.filter((e) => e.id === ID)
  expect(rows.length).toBe(1)
  return JSON.parse(rows[0].data as string) as Record<string, unknown>
}

sqlite.describe('what a sanitized body field is delivered as (Spec 077 T014 prep)', () => {
  beforeAll(async () => { seen = await seed() }, 120_000)
  afterAll(async () => {
    if (dir === '') return
    const bodyIndex = await import('../../src/core/http-body-index')
    const db = await import('../../src/core/db/index')
    try { bodyIndex.closeHttpBodyIndex() } finally {
      try { db.closeDB() } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    }
  })

  sqlite.it('json: the sanitized value is delivered and the body pointer is gone', () => {
    const rows = [...seen.jsonFiles.values()].flatMap((text) => {
      try { return rowsOf(JSON.parse(text)) } catch { return text.split('\n').flatMap((l) => { try { return rowsOf(JSON.parse(l)) } catch { return [] } }) }
    })
    expect(rows.length).toBeGreaterThan(0)
    const data = rows[0].data as Record<string, unknown>
    expect(data.response_body_preview).toBe(seen.placeholder)
    expect([...seen.jsonFiles.values()].some((t) => t.includes(ORIGINAL))).toBe(false)
    expect('response_body_ref' in data).toBe(false)
  })

  sqlite.it('bundle: the sanitized value is delivered', () => {
    expect(bundleData().response_body_preview).toBe(seen.placeholder)
  })

  sqlite.it('today: bundle keeps the body pointer of a sanitized field', () => {
    const ref = bundleData().response_body_ref as { sha256?: string } | undefined
    expect(ref?.sha256).toBe(seen.sha256)
  })

  sqlite.it('today: bundle copies the original body of a sanitized field', () => {
    const copied = path.join(seen.bundleDir, 'http-bodies', `${seen.sha256}.body`)
    expect(fs.readFileSync(copied, 'utf-8')).toBe(ORIGINAL)
  })
})
