// Spec 077 T008 (FR-111): a scope change does not modify stored evidence.
//
// The claim is narrow and absolute: changing the scope, re-judging what is
// already recorded, and exporting what was recorded only ever APPEND rows. No
// row that existed before the change may be missing afterwards, and none may
// have a different `hash`, `prev_hash` or `data`. If that ever stopped being
// true the chain would no longer say what it said when it was written, and no
// later reader could tell.
//
// The first case runs the whole flow against a real database and compares every
// row of both tiers before and after. It also closes the other direction: every
// row that appeared is of a kind in the list below, each with the step that
// writes it. A row of any other kind means the change wrote something nobody
// accounted for.
//
// The second case is the comparison's own mutation. The database refuses an
// UPDATE of `events` (the `no_update_events_hash` trigger, db/event-write.ts),
// so a rewrite would fail loudly there — but the test must also fail on a
// database where the trigger is gone, or it would be testing the trigger
// instead of the recompute. It drops the trigger, rewrites one row, and asserts
// that the same comparison reports it.
//
// What it cannot see: a rewrite that restores the original bytes before the
// second snapshot, a write to a table other than `events` and `events_logged`,
// and the `config_changed` row itself — that one is written from main's
// Electron-bound `logConfigDiff`, so the configuration here is written with the
// core function and that row is not exercised (see the report).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requires } from '../helpers/requires'
import { initDB, closeDB, getDB, bindDBEngagement } from '../../src/core/db/index'
import { insertEvent } from '../../src/core/db/events'
import { ensurePrimaryOperator, generateToken } from '../../src/core/db/operators'
import { loadConfig, saveConfig, snapshotScope } from '../../src/core/config'
import { applyConfigPatch } from '../../src/core/config-patch'
import { alertFloorFor, type ScopeSnapshot } from '../../src/core/alert/policies'
import { runScopeRecompute } from '../../src/core/scope-recompute-run'
import { buildExportPlan } from '../../src/core/export-planning'
import { executeExportTask } from '../../src/core/export-task'
import { closeHttpBodyIndex } from '../../src/core/http-body-index'
import type { ProjectMeta } from '../../src/core/project-manager'

const sqlite = requires('better-sqlite3')

const ENG = 'eng-append'
const OP = 'op-append'
const IDS = { engagementId: ENG, operatorId: OP }

/** The starting boundary, and the one the change moves to. */
const BEFORE_SCOPE = { targets: ['in.test'], excludeTargets: [] as string[] }
const AFTER_SCOPE = { targets: ['in.test'], excludeTargets: ['out.test'] }

interface Evidence {
  /** Per table, per row id: the columns that must never move. */
  rows: Map<string, { table: string; hash: string | null; prev_hash: string | null; data: string }>
}

/** Every row of both tiers, keyed by table and id. The logged tier has no
 *  chain of its own (db/index.ts, `events_logged`), so it has no hash to
 *  compare; its `data` is the whole of what must not move. */
function snapshotEvidence(db: ReturnType<typeof getDB>): Evidence {
  const rows: Evidence['rows'] = new Map()
  for (const table of ['events', 'events_logged'] as const) {
    const chained = table === 'events'
    const all = db.prepare(
      chained ? `SELECT id, hash, prev_hash, data FROM ${table} ORDER BY rowid`
        : `SELECT id, data FROM ${table} ORDER BY rowid`
    ).all() as Array<{ id: string; hash?: string | null; prev_hash?: string | null; data: string }>
    for (const r of all) {
      rows.set(`${table}:${r.id}`, { table, hash: r.hash ?? null, prev_hash: r.prev_hash ?? null, data: r.data })
    }
  }
  return { rows }
}

/** Rows that were there before and are gone, or whose stored bytes moved. */
function rewrittenOrMissing(before: Evidence, after: Evidence): string[] {
  const out: string[] = []
  for (const [key, was] of before.rows) {
    const now = after.rows.get(key)
    if (!now) { out.push(`${key}: gone`); continue }
    if (now.hash !== was.hash) out.push(`${key}: hash ${String(was.hash)} → ${String(now.hash)}`)
    if (now.prev_hash !== was.prev_hash) out.push(`${key}: prev_hash ${String(was.prev_hash)} → ${String(now.prev_hash)}`)
    if (now.data !== was.data) out.push(`${key}: data rewritten`)
  }
  return out.sort()
}

/** Rows that were not there before, as `table:agent_type.subtype`. */
function addedKinds(before: Evidence, after: Evidence, db: ReturnType<typeof getDB>): string[] {
  const kinds: string[] = []
  for (const [key, row] of after.rows) {
    if (before.rows.has(key)) continue
    const id = key.slice(row.table.length + 1)
    const meta = db.prepare(`SELECT agent_type, subtype FROM ${row.table} WHERE id = ?`).get(id) as
      { agent_type: string; subtype: string | null } | undefined
    kinds.push(`${row.table}:${meta?.agent_type ?? '?'}.${meta?.subtype ?? ''}`)
  }
  return kinds.sort()
}

/** Every kind this flow may append, and the step that writes it.
 *
 *  system.scope_recomputed  step 4 — the recompute's summary row
 *                           (src/core/scope-recompute-run.ts:254)
 *  system.scope_violation   step 4 — a retroactive verdict the recompute derives
 *                           from a stored row (src/core/scope-recompute-run.ts:292)
 *  system.scope_cleared     step 4 — the withdrawal of a standing violation
 *                           (src/core/scope-recompute-run.ts:316)
 *  system.export_sealed     step 5 — the bundle's seal, the one chained row an
 *                           export writes (src/core/bundle-export.ts:951, :959)
 *  system.config_changed    step 3 — in the app only, from main's
 *                           `logConfigDiff` (src/main/index.ts:724); not
 *                           exercised here, and listed so that if the core
 *                           write path ever starts recording it, this test
 *                           already allows it.
 */
const ALLOWED_NEW_KINDS = [
  'events:system.scope_recomputed',
  'events:system.scope_violation',
  'events:system.scope_cleared',
  'events:system.export_sealed',
  'events:system.config_changed'
]

const scopeOf = (s: { targets: string[]; excludeTargets: string[] }): ScopeSnapshot =>
  ({ targets: s.targets, excludeTargets: s.excludeTargets, alertFloor: alertFloorFor(true) })

sqlite.describe('a scope change only appends (FR-111)', () => {
  let dir: string
  let project: ProjectMeta

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-append-only-'))
    initDB(dir)
    bindDBEngagement(ENG)
    ensurePrimaryOperator(OP, 'Append', generateToken())
    project = { id: ENG, name: 'append', path: dir, createdAt: 1, lastOpened: 1 }
    // The starting scope, in the project's own file, the way the app stores it.
    fs.writeFileSync(path.join(dir, 'config.yaml'), [
      'engagement:', `  id: ${ENG}`,
      'scope:', '  targets:', `    - ${BEFORE_SCOPE.targets[0]}`, '  excludeTargets: []'
    ].join('\n'))
  })

  afterEach(() => {
    // The body index holds its own handle; on Windows an open one makes the
    // rmSync below fail with EBUSY after every assertion has passed.
    closeHttpBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** Rows of several kinds, some inside the starting scope and some outside. */
  function seed(): void {
    getDB().transaction(() => {
      insertEvent('shell', { subtype: 'command_start', detectedTarget: 'in.test', command: 'curl in.test', terminalId: 't1', command_id: 'c1' }, IDS)
      insertEvent('shell', { subtype: 'command_start', detectedTarget: 'out.test', command: 'curl out.test', terminalId: 't1', command_id: 'c2' }, IDS)
      insertEvent('shell', { subtype: 'command_end', detectedTarget: 'out.test', command: 'curl out.test', terminalId: 't1', command_id: 'c2', exit_code: 0, stdout: 'ok\n' }, IDS)
      insertEvent('dns', { subtype: 'dns_query', query_name: 'out.test.', query_type: 'A' }, IDS)
      insertEvent('scanner', { subtype: 'http_request_start', host: 'out.test', method: 'GET', url: 'https://out.test/', flow_id: 'f1' }, IDS)
      insertEvent('scanner', { subtype: 'http_request_start', host: 'in.test', method: 'GET', url: 'https://in.test/', flow_id: 'f2' }, IDS)
      insertEvent('marker', { title: 'before the change', notes: '' }, IDS)
    })()
  }

  /** The scope change, through the core half of `configStore.patch`. */
  function changeScope(): { before: ScopeSnapshot; after: ScopeSnapshot } {
    const disk = loadConfig(dir)
    const before = snapshotScope(disk)
    const { config, conflicts } = applyConfigPatch(disk, [
      { path: ['scope', 'excludeTargets'], value: [...AFTER_SCOPE.excludeTargets], base: [...BEFORE_SCOPE.excludeTargets] }
    ])
    expect(conflicts, 'the patch conflicted with the file').toEqual([])
    saveConfig(dir, config)
    const after = snapshotScope(loadConfig(dir))
    expect(after.excludeTargets).toEqual(AFTER_SCOPE.excludeTargets)
    return { before: scopeOf(before), after: scopeOf(after) }
  }

  it('changing scope, recomputing and exporting leaves every stored row byte-identical', async () => {
    seed()
    const before = snapshotEvidence(getDB())
    // Both tiers, or the logged half compares nothing: `dns:dns_query` and
    // `scanner:http_request_start` are in LOGGED_TIER (db/event-write.ts:78).
    const tierOf = (e: Evidence): string[] => [...new Set([...e.rows.values()].map((r) => r.table))].sort()
    expect(tierOf(before), 'the seed wrote to only one tier; the logged half would compare nothing').toEqual(['events', 'events_logged'])

    const { before: scopeBefore, after: scopeAfter } = changeScope()
    const recomputed = await runScopeRecompute({ before: scopeBefore, after: scopeAfter, ...IDS })
    expect(recomputed.ran, 'the recompute did not run; the boundary did not move').toBe(true)

    // One export plan, executed twice: once as a bundle, once as json.
    const outDir = path.join(dir, 'exports')
    fs.mkdirSync(outDir, { recursive: true })

    const bundlePlan = buildExportPlan(project, { format: 'bundle' })
    const bundle = executeExportTask({
      kind: 'bundle', project, engagementId: ENG, approvedPlan: bundlePlan,
      attachmentDigest: bundlePlan.attachmentDigest,
      options: {
        snapshot: bundlePlan.snapshot,
        includeEventIds: new Set(bundlePlan.selectedEventIds),
        attachments: bundlePlan.attachments,
        exportPlan: { id: bundlePlan.id, fingerprint: bundlePlan.fingerprint, counts: bundlePlan.counts, request: bundlePlan.request },
        outRoot: outDir
      }
    })
    expect('artifactPath' in bundle, 'the bundle was not written').toBe(true)

    const jsonPlan = buildExportPlan(project, { format: 'json' })
    const jsonFile = path.join(outDir, 'events.json')
    const fd = fs.openSync(jsonFile, 'wx', 0o600)
    try {
      executeExportTask({ kind: 'events', project, plan: jsonPlan, format: 'json', metadata: null, outDir, file: jsonFile, fd })
    } finally {
      fs.closeSync(fd)
    }
    expect(JSON.parse(fs.readFileSync(jsonFile, 'utf8')).events.length).toBeGreaterThan(0)

    const after = snapshotEvidence(getDB())

    expect(rewrittenOrMissing(before, after), 'a stored row was rewritten or removed by the scope change').toEqual([])
    const added = addedKinds(before, after, getDB())
    const unexpected = added.filter((k) => !ALLOWED_NEW_KINDS.includes(k))
    expect(unexpected, 'a row of a kind this flow does not account for was appended').toEqual([])
    // The flow has to have appended what it is supposed to, or the comparison
    // above proved nothing about the recompute or the seal.
    expect(added, 'the recompute wrote no summary row').toContain('events:system.scope_recomputed')
    expect(added, 'the bundle wrote no seal').toContain('events:system.export_sealed')
    expect(added, 'the recompute flagged nothing; the boundary did not move for the seeded rows').toContain('events:system.scope_violation')
  }, 120_000)

  it('the comparison reports a rewritten row even where the trigger is gone', () => {
    // The test's own mutation: it shows that if a recompute ever rewrote a row,
    // the first case would fail on a database where nothing stopped it.
    seed()
    const before = snapshotEvidence(getDB())
    const db = getDB()
    const target = db.prepare(`SELECT id, data FROM events WHERE agent_type = 'shell' ORDER BY rowid LIMIT 1`).get() as
      { id: string; data: string }
    expect(target, 'the seed wrote no shell row').toBeTruthy()

    // The two append-only triggers (src/core/db/event-write.ts:240, :248).
    db.prepare('DROP TRIGGER IF EXISTS no_update_events_hash').run()
    db.prepare('DROP TRIGGER IF EXISTS no_delete_events').run()
    const rewritten = JSON.parse(target.data) as Record<string, unknown>
    rewritten.command = 'curl somewhere-else.test'
    db.prepare('UPDATE events SET data = ? WHERE id = ?').run(JSON.stringify(rewritten), target.id)

    const after = snapshotEvidence(db)
    expect(rewrittenOrMissing(before, after)).toEqual([`events:${target.id}: data rewritten`])
  })
})
