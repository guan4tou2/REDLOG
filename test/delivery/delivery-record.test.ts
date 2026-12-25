// Spec 077 T022 (first half) — the gate: a delivery re-run at the same basis
// records the same thing.
//
// Rows are real: a temp project, the real ingest door, the real query layer, the
// real marks writer. Nothing here starts the API server, opens a window or
// writes outside the temp directory.
//
// The point of the file is the record's `basis`. Everything a record says about
// the state it was worked out from has to be reproducible from that basis alone,
// or the record is a claim about "now" wearing the clothes of a claim about
// "then". Cases 1–3 are that: same basis, more rows and more marks in between,
// same record; a later basis, a different record.
//
// Cases 4 and 5 are the other half of the same point, and they are **pinned, not
// endorsed**: two things a basis does not freeze today, stated so that the day
// they change the change is visible. A sanitized value sits in the
// `sanitized_events` side table, which has no chain position, so a basis cannot
// bound it; FR-053's `system:redacted` row (a later phase) is what will. And a
// logged row removed by retention is gone from the table the basis bounds, so a
// re-run has one row fewer to deliver. Neither is a bug in this change and
// neither is written as `it.fails`: they are what the code does.
//
// Case 6 is the gate itself, end to end: a real json export through the plan and
// the worker writes its record into the chain, and the record read back from the
// seal row is what a delivery re-run at the record's own `basis.chainHead`
// gives — after more rows and another mark. The record holds a chain head and
// no position in the logged tier (a logged row has none), so that tier is cut
// at the plan's snapshot, which the record does not carry.
//
// Teardown order matters: ingesting an HTTP row opens `http-body-index.db`
// beside the project database, and `closeDB()` does not close it. Windows
// refuses to delete a directory holding an open file, so the index is closed
// first.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requires } from '../helpers/requires'
import type { DeliverySummary } from '../../src/core/delivery/deliver'
import type { DeliveryBasis, DeliveryRecord, DeliveryResult } from '../../src/core/delivery/record'
import type { ProjectMeta } from '../../src/core/project-manager'

const sqlite = requires('better-sqlite3')

type Load = typeof import('../../src/core/delivery/load')
type Marks = typeof import('../../src/core/delivery/marks')
type Queries = typeof import('../../src/core/db/event-queries')
type Ingest = typeof import('../../src/core/ingest')
type Plan = typeof import('../../src/core/export-plan')
type Sanitize = typeof import('../helpers/manual-replacements')
type DeliverMod = typeof import('../../src/core/delivery/deliver')
type RecordMod = typeof import('../../src/core/delivery/record')
type Retention = typeof import('../../src/core/retention')
type Ev = import('../../src/core/db/events').RedLogEvent
type Basis = import('../../src/core/export-plan').ExportSnapshot

const OP = { engagementId: 'eng-1', operatorId: 'op-1' }
const IN = '10.0.0.5'
const OUT = '10.9.9.9'
/** `IN` is in scope and `OUT` is not, so a row on each gives two withheld
 *  reasons once a mark withholds a command as well. */
const SCOPED = { targets: [IN], excludeTargets: [] }

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}
let getDB: () => import('better-sqlite3').Database
let L: Load
let M: Marks
let Q: Queries
let I: Ingest
let P: Plan
let S: Sanitize
let D: DeliverMod
let R: RecordMod
let retention: Retention
let eventBus: typeof import('../../src/core/event-bus').eventBus

/** Every row the project holds, newest first, both tiers. */
const stored = (): Ev[] => Q.queryEvents({ limit: 100_000 })

/** A command on `target`: start, one output chunk, end. Each command's text
 *  differs, because the chained tier drops a row whose
 *  (subtype, command, terminal) matches one written in the last 2 s. */
function command(commandId: string, target: string): string[] {
  const text = `nmap -sV ${commandId}`
  const rows = [
    I.ingestEvent('shell', {
      subtype: 'command_start', command: text, command_id: commandId,
      shell: 'zsh', terminalId: 't1', cwd: '/work'
    }, { ...OP, targetId: target, targetVia: 'explicit' }),
    I.ingestEvent('shell', {
      subtype: 'command_output', command_id: commandId, stdout: 'line\n', sequence: 1,
      shell: 'zsh', terminalId: 't1'
    }, { ...OP, targetId: target, targetVia: 'explicit' }),
    I.ingestEvent('shell', {
      subtype: 'command_end', command: text, command_id: commandId, exit_code: 0,
      duration_sec: 1, shell: 'zsh', terminalId: 't1', cwd: '/work',
      completeness: 'complete', output_disposition: 'captured'
    }, { ...OP, targetId: target, targetVia: 'explicit' })
  ]
  return rows.map((e) => {
    expect(e, 'a command row was not written').not.toBeNull()
    return (e as Ev).id
  })
}

/** An HTTP exchange: two rows in the logged tier. */
function exchange(flowId: string, target: string): string[] {
  const rows = [
    I.ingestEvent('scanner', {
      subtype: 'http_request_start', flow_id: flowId, method: 'GET', url: `https://${target}/`, host: target
    }, { ...OP, targetId: target, targetVia: 'explicit' }),
    I.ingestEvent('scanner', {
      subtype: 'http_response', flow_id: flowId, status: 200, url: `https://${target}/`, host: target
    }, { ...OP, targetId: target, targetVia: 'explicit' })
  ]
  return rows.map((e) => {
    expect(e, 'an HTTP row was not written').not.toBeNull()
    return (e as Ev).id
  })
}

/** A `system` row, in the chained tier. */
function systemRow(subtype: string): string {
  const e = I.ingestEvent('system', { subtype }, OP)
  expect(e, `the ${subtype} row was not written`).not.toBeNull()
  return (e as Ev).id
}

/** Deliver `rows` at `basis` and compute the record from the summary. */
function recordAt(basis: Basis, rows: Ev[]): { basis: DeliveryBasis; result: DeliveryResult } {
  const request = L.loadDeliveryRequest({ rows, basis, scope: SCOPED, includeOutOfScope: false })
  const items = [...D.deliver(request)]
  const summary = items[items.length - 1] as DeliverySummary
  return R.recordDelivery(request, summary)
}

const SHA256_OF_NOTHING = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

sqlite.describe('a delivery re-run at the same basis records the same thing (Spec 077 T022)', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-record-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    getDB = dbMod.getDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    L = await import('../../src/core/delivery/load')
    M = await import('../../src/core/delivery/marks')
    Q = await import('../../src/core/db/event-queries')
    I = await import('../../src/core/ingest')
    P = await import('../../src/core/export-plan')
    S = await import('../helpers/manual-replacements')
    D = await import('../../src/core/delivery/deliver')
    R = await import('../../src/core/delivery/record')
    retention = await import('../../src/core/retention')
    eventBus = (await import('../../src/core/event-bus')).eventBus
    if (eventBus.paused) eventBus.resume()
  })

  afterEach(() => {
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // ── 1. the same basis, more rows and more marks in between ───────────────

  it('gives the same record after more rows of both tiers, another mark and a withdrawal', () => {
    command('cmd-in', IN)
    command('cmd-out', OUT)
    // `cmd-out` is withheld by the mark below, and the mark is the reason that
    // is counted for it. A second command on the same host, with no mark, is
    // what is withheld as out of scope.
    command('cmd-out-2', OUT)
    exchange('f-1', IN)
    systemRow('session_start')
    M.writeDeliveryMark(
      { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'cmd-out' } },
      OP
    )

    const basis = P.takeExportSnapshot()
    const rowsAtBasis = stored()
    const first = recordAt(basis, rowsAtBasis)

    // The record is not trivial: something left, something was withheld for two
    // different reasons, and both digests are real.
    expect(first.result.delivered.chained).toBeGreaterThan(0)
    expect(first.result.delivered.logged).toBeGreaterThan(0)
    expect(first.result.withheld.chained.operatorExcluded).toBeGreaterThan(0)
    expect(first.result.withheld.chained.outOfScope).toBeGreaterThan(0)
    expect(first.result.selectedIdsSha256).not.toBe(SHA256_OF_NOTHING)
    expect(first.result.stubIdsSha256).not.toBe(SHA256_OF_NOTHING)
    expect(first.basis.chainHead).not.toBeNull()

    // More of both tiers, a mark that would withhold a row already delivered,
    // and a withdrawal of the mark that is in effect.
    command('cmd-in-2', IN)
    exchange('f-2', IN)
    systemRow('session_start')
    M.writeDeliveryMark(
      { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'cmd-in' } },
      OP
    )
    M.writeDeliveryMark(
      { decision: 'clear', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'cmd-out' } },
      OP
    )

    // The same basis and the same rows asked for.
    const second = recordAt(basis, rowsAtBasis)
    expect(second).toEqual(first)
  })

  // ── 2. the order the rows are asked for ──────────────────────────────────

  it('gives the same record when the same rows are asked for oldest first', () => {
    command('cmd-in', IN)
    command('cmd-out', OUT)
    exchange('f-1', IN)

    const basis = P.takeExportSnapshot()
    const rows = stored()
    const newestFirst = recordAt(basis, rows)
    const oldestFirst = recordAt(basis, [...rows].reverse())

    // The two orders really are two orders, so the comparison is not of a list
    // with itself.
    expect(rows.length).toBeGreaterThan(1)
    expect(rows[0].id).not.toBe(rows[rows.length - 1].id)
    expect(oldestFirst).toEqual(newestFirst)
  })

  // ── 3. a later basis is a different record ───────────────────────────────

  it('gives a different record at a later basis: the later rows and the later mark count', () => {
    command('cmd-in', IN)
    exchange('f-1', IN)

    const early = P.takeExportSnapshot()
    const earlyRecord = recordAt(early, stored())

    command('cmd-out', OUT)
    exchange('f-2', IN)
    M.writeDeliveryMark(
      { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'cmd-in' } },
      OP
    )

    const late = P.takeExportSnapshot()
    const lateRecord = recordAt(late, stored())

    expect(lateRecord).not.toEqual(earlyRecord)
    // The later basis is a later chain position, and it holds more rows.
    expect(late.chainedMaxRowId).toBeGreaterThan(early.chainedMaxRowId)
    expect(lateRecord.basis.chainHead).not.toEqual(earlyRecord.basis.chainHead)
    expect(lateRecord.result.withheld.chained.operatorExcluded)
      .toBeGreaterThan(earlyRecord.result.withheld.chained.operatorExcluded)
  })

  // ── 4. pinned: a sanitized value has no chain position ───────────────────

  it('pinned, not endorsed: sanitizing a delivered row after the basis changes `redacted` on a re-run', () => {
    // The sanitized value lives in `sanitized_events`, a side table with no
    // chain position, so a basis cannot bound it and `replacementsOf` sees the
    // sanitize that happened after the basis was taken. FR-053's
    // `system:redacted` row (a later phase) is what will put this on the chain.
    // This case states today's behaviour; it is not a claim that it is right.
    const withSpan = I.ingestEvent('shell', {
      subtype: 'command_start', command: 'grep -r SAMPLEWORD /work/notes', command_id: 'cmd-span',
      shell: 'zsh', terminalId: 't2', cwd: '/work',
      redactions: [{ field: 'command', start: 8, end: 18, pattern: 'denylist', hint: 'custom' }]
    }, { ...OP, targetId: IN, targetVia: 'explicit' })
    expect(withSpan, 'the row with a span was not written').not.toBeNull()

    const basis = P.takeExportSnapshot()
    const rows = stored()
    const before = recordAt(basis, rows)
    expect(before.result.redacted).toBe(0)

    S.sanitize({
      eventIds: [(withSpan as Ev).id],
      fields: ['command'],
      operatorId: OP.operatorId,
      engagementId: OP.engagementId
    })

    const after = recordAt(basis, rows)
    expect(after.result.redacted).toBe(1)
    // Nothing else in the record moved: the same rows left, and the same ids.
    expect(after.result.delivered).toEqual(before.result.delivered)
    expect(after.result.selectedIdsSha256).toBe(before.result.selectedIdsSha256)
    expect(after.basis).toEqual(before.basis)
  })

  // ── 5. pinned: a logged row removed by retention ─────────────────────────

  it('pinned, not endorsed: a logged row removed by retention after the basis changes `delivered.logged`', () => {
    // Retention deletes from `events_logged` by `created_at`, and a deleted row
    // is gone from the table the basis bounds — the basis names a rowid bound,
    // not a copy. So a re-run at the same basis has one row fewer in its
    // snapshot. This case asks for the row objects it read before the sweep, so
    // the removed row is still asked for and is counted `unanswered`; a caller
    // that read its rows again would not ask for it at all. Either way it is no
    // longer delivered. The sweep deletes nothing from the chained tier, so the
    // head and the chained counts stay as they were.
    command('cmd-in', IN)
    const [, response] = exchange('f-1', IN)
    const basis = P.takeExportSnapshot()
    const rows = stored()
    const before = recordAt(basis, rows)
    expect(before.result.delivered.logged).toBeGreaterThan(0)
    expect(before.result.delivered.chained).toBeGreaterThan(0)
    expect(before.basis.chainHead).not.toBeNull()
    const loggedBefore = before.result.delivered.logged

    // The retention key is `created_at`, so the row is backdated rather than
    // waited for.
    getDB().prepare('UPDATE events_logged SET created_at = ? WHERE id = ?')
      .run(Date.now() - 40 * 24 * 60 * 60 * 1000, response)
    const swept = retention.sweepLoggedTier({ keepDays: 30 }, OP)
    expect(swept.deleted, 'retention did not remove the backdated row').toBe(1)

    const after = recordAt(basis, rows)
    expect(after.result.delivered.logged).toBe(loggedBefore - 1)
    expect(after.result.withheld.logged.unanswered).toBe(before.result.withheld.logged.unanswered + 1)
    // The chained tier is not what retention touches.
    expect(after.result.delivered.chained).toBe(before.result.delivered.chained)
    expect(after.basis).toEqual(before.basis)
  })

  // ── 6. the gate, end to end ───────────────────────────────────────────────

  it('a real json export records what a re-run at its own chain head gives, after more rows and another mark', async () => {
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', `    - ${IN}`].join('\n'))
    const project: ProjectMeta = { id: 'eng-1', name: 'record', path: dir, createdAt: 1, lastOpened: 1 }
    command('cmd-in', IN)
    command('cmd-out', OUT)
    exchange('f-1', IN)
    systemRow('session_start')
    M.writeDeliveryMark(
      { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'cmd-in' } },
      OP
    )
    getDB().pragma('wal_checkpoint(TRUNCATE)')

    const { buildExportPlan } = await import('../../src/core/export-planning')
    const { runExportTask } = await import('../../src/main/services/export-runner')
    const { sealExportedFile } = await import('../../src/core/export-file-seal')
    const plan = buildExportPlan(project, { format: 'json' })
    const result = await runExportTask({ kind: 'events', project, plan, format: 'json', metadata: null, outDir: path.join(dir, 'exports') },
      undefined, ({ sha256 }) => sealExportedFile(
        'eng-1',
        { exportId: plan.id, format: plan.request.format, destination: 'folder', artifactSha256: sha256 },
        { chainHead: plan.chainHead, includeOutOfScope: plan.request.includeOutOfScope },
        plan.delivery
      ))
    if (!('artifactPath' in result)) throw new Error('artifact missing')

    const seals = getDB().prepare("SELECT data FROM events WHERE agent_type = 'system' AND subtype = 'export_sealed'").all() as Array<{ data: string }>
    expect(seals).toHaveLength(1)
    const stored_ = (JSON.parse(seals[0].data) as { delivery: DeliveryRecord }).delivery
    expect(stored_.basis.chainHead).not.toBeNull()
    // The record is not trivial: both tiers delivered, something withheld.
    expect(stored_.result.delivered.chained).toBeGreaterThan(0)
    expect(stored_.result.delivered.logged).toBeGreaterThan(0)
    expect(stored_.result.withheld.chained.operatorExcluded + stored_.result.withheld.chained.outOfScope).toBeGreaterThan(0)

    // After the export: more rows of both tiers, and a mark that would withhold a
    // row the export delivered.
    command('cmd-in-2', IN)
    exchange('f-2', IN)
    M.writeDeliveryMark(
      { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'cmd-in-2' } },
      OP
    )

    // The chain cut at the record's head; the logged tier at the plan's snapshot.
    const headRow = getDB().prepare('SELECT rowid AS r FROM events WHERE id = ?').get(stored_.basis.chainHead!.id) as { r: number }
    const cut = { ...plan.snapshot, chainedMaxRowId: headRow.r }
    const { deliverySelection } = await import('../../src/core/export-planning')
    const request = deliverySelection(plan.request, cut, plan.scopeSnapshot)
    const items = [...D.deliver(request)]
    const again = R.recordDelivery(request, items[items.length - 1] as DeliverySummary)

    const { artifactSha256, ...rest } = stored_.result
    expect(again.result).toEqual(rest)
    expect(again.basis).toEqual(stored_.basis)
    // The record also names the file that was published.
    expect(artifactSha256).toMatch(/^[0-9a-f]{64}$/)
  })
})
