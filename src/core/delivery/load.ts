// `deliver`'s request, built from the project (Spec 077 T013 (a)).
//
// `deliver` is pure: it is handed the rows asked for, the snapshot its answers
// are worked out from, the marks and the scope. Nothing built that request from
// the database. This module does: it reads the rows of a request. `marks.ts`
// reads the delivery marks, and the rows a mark names or a row's source.
//
// It has no caller yet. The export planning and the API reads are its callers
// (T014–T016), and they merge together with the answering screen; until then
// `test/delivery/load.test.ts` is its only caller.
//
// ── What it freezes, and what it does not ─────────────────────────────────
//
// `basis` is the position of the two tiers, taken with `takeExportSnapshot()`.
// The snapshot is every row at or before it, so a delivery worked out at a basis
// is the same delivery later: rows written after it are not in the snapshot, and
// a row asked for that is not in the snapshot leaves as `unanswered` rather than
// as a guess. The marks are read at the same basis, so a decision made after it
// does not reach back into it.
//
// The request also carries `chainHead`: the last chained row at the basis, its
// `id` and `hash`. It is the `basis.chainHead` of the delivery record (FR-113,
// `record.ts`), and it is found while the snapshot is paged — the rows
// `queryEventsPage` hands back still carry their tier, `rowId` and `hash`
// before `judgingRow` cuts them down, so this adds no read. A basis that names
// no chained row the read returned is a basis that does not match the project,
// and it throws rather than producing a record of a state that never existed.
//
// Two things are NOT frozen by `basis`, and they are open points for the
// delivery record (T022), not decided here:
//
//   a. The sanitized values. `manualReplacementsOf` reads `delivery_replacements`, a
//      side table with no chain position, so a value the operator sanitizes
//      after `basis` changes a re-run at the same `basis`. The rows and the
//      marks are frozen; the replacements are not.
//   b. A logged row that retention removes after `basis`. The snapshot is read
//      from the tables as they are now, so a logged row that is gone is no
//      longer in a re-run's snapshot, and a row asked for that was in it leaves
//      as `unanswered`.
//
// ── Why the snapshot is cut down ──────────────────────────────────────────
//
// The snapshot is every row of the project, so each row is passed through
// `judgingRow` and carries only the fields the judging code reads. That is safe
// only because `SelectorRow['data']` and `TargetRow['data']` are `JudgingData`,
// so a read of any other key does not compile, and because
// `test/delivery/judging-row.test.ts` holds the two shared files that read
// `data` untyped. `judging-row.ts` lists the keys and which file reads each.
//
// Pure apart from the two reads it makes: no module state, no clock, no
// `JSON.stringify`.

import { getPinnedIds } from '../db/event-pins'
import type { ActivityDeliveryState } from '../activity-contract'
import { activityClassification } from '../activity-projection'
import { compileSelector, parseSelector, type Selector } from './selectors'
import { queryEventById, queryEventsPage } from '../db/event-queries'
import { rowToEvent } from '../db/event-types'
import { getProjectDir, getReadonlyDB } from '../db/index'
import { takeExportSnapshot, type ExportSnapshot } from '../export-plan'
import { manualReplacementsOf } from './replacements'
import type { ScopePolicy } from '../scope-evaluator'
import { deliveryClosure, type ClosureLookup, type OperationRefs } from './closure'
import { deliveryContext, type DeliverableRow, type DeliveryRequest, type ScopeBasis } from './deliver'
import { judgingRow, type JudgingRow } from './judging-row'
import { readDeliveryMarks } from './marks'
import { deliveryOf, isAutomaticScreenshot, type DeliveryState } from './state'
import type { ChainHead } from './record'
import { readScopeVersions, scopeVersionAt, type ScopeVersionRef } from '../scope-version'
import { replayScopeVersions, scopeThenLabel, type ScopeHistory } from './scope-history'
import { readDeliveryPolicy } from './rule-store'
import { shellRuleDirectory, type DeliveryRules } from './rules'

/** The page size of the snapshot read. A page that says there is more and hands
 *  back no cursor, or the same cursor again, throws: a snapshot is never
 *  returned short. */
const PAGE = 512

export interface DeliveryLoadInput<R extends DeliverableRow> {
  /** The rows asked for, in the order they are to leave. */
  rows: Iterable<R>
  /** The positions of the two tiers this delivery is worked out at. */
  basis: ExportSnapshot
  /** The frozen scope of this delivery. The caller freezes it. */
  scope: ScopePolicy
  rules?: DeliveryRules
  includeOutOfScope: boolean
  /** FR-118: judge by the scope now (the default) or by the scope at the time
   *  of each row, replayed from the versions at `basis`. */
  scopeBasis?: ScopeBasis
  /** The ids a `picked` export names (#322's evidence basket). Those pinned
   *  now become `pinnedIds`, a pick of an automatic screenshot (lead decision
   *  on #319); every other judgement stands. */
  pickedIds?: readonly string[]
}

/** What FR-118 adds to a request: the basis, and for `at-event` the scope
 *  versions on the chain at the delivery's basis (none written after it). */
function scopeBasisOf(input: { basis: ExportSnapshot; scopeBasis?: ScopeBasis }): { scopeBasis: ScopeBasis; scopeHistory?: ScopeHistory } {
  const scopeBasis = input.scopeBasis ?? 'current'
  return scopeBasis === 'at-event'
    ? { scopeBasis, scopeHistory: replayScopeVersions(readScopeVersions(input.basis.chainedMaxRowId)) }
    : { scopeBasis }
}

/** Every row at or before `basis`, both tiers, each cut down to what the
 *  judging code reads, and the last chained row at the basis.
 *
 *  A `JudgingRow` is a `DeliveryRow`: it carries every field the judging code
 *  reads and nothing else, which is all `snapshot` is for. The tier and the
 *  chain fields belong to the rows asked for, not to this — but the head is read
 *  here, from the whole row before it is cut down, so finding it costs no second
 *  read. */
function readSnapshot(basis: ExportSnapshot): { rows: JudgingRow[]; chainHead: ChainHead | null } {
  const out: JudgingRow[] = []
  let head: ChainHead | null = null
  let cursor: string | null = null
  for (;;) {
    const page = queryEventsPage({ snapshot: basis, cursor, limit: PAGE })
    for (const row of page.items) {
      if (row.tier === 'chained' && row.rowId === basis.chainedMaxRowId) {
        if (typeof row.hash !== 'string') {
          throw new Error('loadDeliveryRequest: the basis names no chained row')
        }
        head = { id: row.id, hash: row.hash }
      }
      out.push(judgingRow(row))
    }
    if (!page.hasMore) break
    if (page.nextCursor === null || page.nextCursor === cursor) {
      throw new Error('loadDeliveryRequest: the read did not finish')
    }
    cursor = page.nextCursor
  }
  // A basis with no chained row yet has no head. A basis that names one the
  // read did not return does not describe this project.
  if (basis.chainedMaxRowId > 0 && head === null) {
    throw new Error('loadDeliveryRequest: the basis names no chained row')
  }
  return { rows: out, chainHead: head }
}

/** The ids of `ids` that are in the evidence basket now. Only those count as
 *  pins: a picked request naming rows nobody pinned is not a bulk pick
 *  (security review of 0656674f). Asked whenever a request is loaded, at build
 *  and again at execution, so a pin removed in between changes the delivered
 *  set, and the plan's digest check refuses the export. */
function pinnedAmong(ids: readonly string[]): ReadonlySet<string> {
  const pinned = new Set(getPinnedIds())
  return new Set(ids.filter((id) => pinned.has(id)))
}

/** `deliver`'s request for the rows asked for, as the project stood at `basis`,
 *  and the last chained row at that basis. */
export function loadDeliveryRequest<R extends DeliverableRow>(
  input: DeliveryLoadInput<R>
): DeliveryRequest<R> & { chainHead: ChainHead | null; scopeVersion: ScopeVersionRef | null; scopeBasis: ScopeBasis } {
  const { rows: snapshot, chainHead } = readSnapshot(input.basis)
  return {
    ...scopeBasisOf(input),
    rows: input.rows,
    snapshot,
    marks: readDeliveryMarks(input.basis),
    scope: input.scope,
    rules: input.rules ?? readDeliveryPolicy(getProjectDir()).rules,
    includeOutOfScope: input.includeOutOfScope,
    ...(input.pickedIds ? { pinnedIds: pinnedAmong(input.pickedIds) } : {}),
    // Nothing writes a cleared row yet: "clear content" is T083 (US10). Until it
    // does, no row is cleared, and this reads no `data` key to guess one.
    isCleared: () => false,
    replacementsOf: (id) => manualReplacementsOf(id),
    chainHead,
    // FR-116: the version the frozen scope belongs to at the basis, or null.
    scopeVersion: scopeVersionAt(input.basis.chainedMaxRowId, input.scope)
  }
}

// ── The closure read (Spec 077 T016, slice D5b) ───────────────────────────
//
// `loadDeliveryRequest` walks the whole project. An API read asks about a few
// rows, and `closure.ts` says which rows its answers can depend on; this reads
// those and nothing else. Every row is bounded by `basis` (each tier's max
// rowid) and cut down by `judgingRow`, as in the whole read.
//
// Statements, per read (a chunk is 500 ids; each is `id`-keyed or keyed by the
// operation's own id):
//   asked rows       events, events_logged            `id` primary key
//   sources          events, events_logged            `id` primary key (only when a row names one)
//   command rows     events        idx_events_shell_command (`command_id`, partial index terms repeated)
//                    events_logged idx_events_logged_type_ts (`agent_type`) — NOT on a `command_id` index:
//                                  shell rows are all chained, so this finds none; it is read anyway
//   HTTP flow rows   events_logged idx_events_logged_http_flow, idx_events_logged_stream_flows
//                                  (the subtype lists repeated verbatim, as `har-export-stream.ts` does)
//                    events        idx_events_type (`agent_type`) — NOT on a `flow_id` index: scanner rows
//                                  are logged, so this filters few rows; it is read anyway
//   tool-call rows   events        idx_events_tool_use (`tool_use_id`, partial index term repeated)
//                    events_logged idx_events_logged_agent_subtype_ts (`agent_type`, `subtype`) — NOT on
//                                  a `tool_use_id` index (db/index.ts: deliberately none on this tier)
//   chain head       events        `rowid`
//
// The four statements that name an operation's own index say so with
// `INDEXED BY`. Repeating the partial index's terms makes the index usable; it
// does not make the planner take it, and with `rowid <= ?` beside them it took
// the `agent_type` index instead and evaluated `json_extract` on every row of
// that type. Measured on a 198,000-row project (108,000 HTTP rows, 90,000
// chained), for the 200 rows of one Timeline page: 886 ms for the HTTP flow
// read and 329 ms for the command read, on the main process, per page shown
// (docs/records/2026-12-23/PERF-19-BUNDLE-PLAN-SINGLE-PASS.md §5).
//
// A statement above that is not keyed by an id reads more rows than it keeps:
// the closure filters what it returns by `operationKey`, so the rows of an
// operation are exactly the ones `operationKey` groups together and not the
// ones a looser SQL key happens to match.

/** Ids per `IN (...)` list. */
const ID_CHUNK = 500

type Tier = 'chained' | 'logged'
const TABLE: Record<Tier, string> = { chained: 'events', logged: 'events_logged' }

function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += ID_CHUNK) out.push(list.slice(i, i + ID_CHUNK))
  return out
}

/** The judging rows these statements return, bounded by `basis`. */
function closureLookup(basis: ExportSnapshot): ClosureLookup {
  const db = getReadonlyDB()
  const max: Record<Tier, number> = { chained: basis.chainedMaxRowId, logged: basis.loggedMaxRowId }
  const read = (tier: Tier, where: string, params: unknown[], index?: string): JudgingRow[] => {
    const rows = db.prepare(`SELECT *, rowid AS _row FROM ${TABLE[tier]}${index ? ` INDEXED BY ${index}` : ''} WHERE rowid <= ? AND ${where}`)
      .all(max[tier], ...params) as Array<Record<string, unknown>>
    return rows.map((row) => judgingRow(rowToEvent({ ...row, tier })))
  }
  const marks = (list: readonly unknown[]): string => list.map(() => '?').join(',')

  return {
    rowsById(ids) {
      const out: JudgingRow[] = []
      for (const chunk of chunks(ids)) {
        for (const tier of ['chained', 'logged'] as const) out.push(...read(tier, `id IN (${marks(chunk)})`, chunk))
      }
      return out
    },
    rowsOfOperations(refs: OperationRefs) {
      const out: JudgingRow[] = []
      for (const chunk of chunks(refs.commandIds)) {
        const list = marks(chunk)
        out.push(...read('chained', `agent_type = 'shell' AND json_extract(data, '$.command_id') IS NOT NULL AND json_extract(data, '$.command_id') IN (${list})`, chunk, 'idx_events_shell_command'))
        out.push(...read('logged', `agent_type = 'shell' AND json_extract(data, '$.command_id') IN (${list})`, chunk))
      }
      for (const chunk of chunks(refs.flowIds)) {
        const list = marks(chunk)
        // The two lists repeat the partial indexes' own terms (db/index.ts), or
        // SQLite does not use them.
        out.push(...read('logged', `agent_type = 'scanner' AND subtype IN ('http_request_start', 'http_response') AND json_extract(data, '$.flow_id') IN (${list})`, chunk, 'idx_events_logged_http_flow'))
        out.push(...read('logged', `agent_type = 'scanner' AND subtype IN ('http_response_chunk', 'ws_message', 'websocket_end', 'http_error', 'tcp_message', 'tcp_end') AND json_extract(data, '$.flow_id') IN (${list})`, chunk, 'idx_events_logged_stream_flows'))
        out.push(...read('chained', `agent_type = 'scanner' AND json_extract(data, '$.flow_id') IN (${list})`, chunk))
      }
      for (const chunk of chunks(refs.toolUseIds)) {
        const list = marks(chunk)
        out.push(...read('chained', `json_extract(data, '$.tool_use_id') IS NOT NULL AND json_extract(data, '$.tool_use_id') IN (${list})`, chunk, 'idx_events_tool_use'))
        out.push(...read('logged', `agent_type = 'agent' AND json_extract(data, '$.tool_use_id') IN (${list})`, chunk))
      }
      return out
    }
  }
}

/** The chained row at `basis.chainedMaxRowId`, read directly. The whole read
 *  found it while paging; this is one statement. The same two throws. */
function readChainHead(basis: ExportSnapshot): ChainHead | null {
  if (!(basis.chainedMaxRowId > 0)) return null
  const row = getReadonlyDB().prepare('SELECT id, hash FROM events WHERE rowid = ?').get(basis.chainedMaxRowId) as
    { id: string; hash: unknown } | undefined
  if (row === undefined || typeof row.hash !== 'string') {
    throw new Error('loadClosureRequest: the basis names no chained row')
  }
  return { id: row.id, hash: row.hash }
}

/** `loadDeliveryRequest`'s answer with a snapshot of the closure of the rows
 *  asked for (`closure.ts`) instead of the whole project. For a read that
 *  carries nothing of the snapshot's whole-project counts: see the note in
 *  `closure.ts` on `selectorsUnresolvable`. */
export function loadClosureRequest<R extends DeliverableRow>(
  input: DeliveryLoadInput<R>
): DeliveryRequest<R> & { chainHead: ChainHead | null; scopeVersion: ScopeVersionRef | null; scopeBasis: ScopeBasis } {
  const rows = [...input.rows]
  const lookup = closureLookup(input.basis)
  // (a) as the project holds them at the basis: a row asked for that is not
  // there leaves as `unanswered`, as it does over the whole read.
  const asked = lookup.rowsById(rows.map((row) => row.id))
  return {
    ...scopeBasisOf(input),
    rows,
    snapshot: deliveryClosure(asked, lookup),
    marks: readDeliveryMarks(input.basis),
    scope: input.scope,
    rules: input.rules ?? readDeliveryPolicy(getProjectDir()).rules,
    includeOutOfScope: input.includeOutOfScope,
    isCleared: () => false,
    replacementsOf: (id) => manualReplacementsOf(id),
    chainHead: readChainHead(input.basis),
    scopeVersion: scopeVersionAt(input.basis.chainedMaxRowId, input.scope)
  }
}

function operatorExcluded(state: DeliveryState): boolean {
  return state.state === 'withhold' && state.reason === 'operator-excluded'
}

function activitySelector<T extends Selector['t']>(
  kind: T, input: Record<string, unknown>, rows: JudgingRow[]
): Extract<Selector, { t: T }> | undefined {
  const selector = parseSelector({ t: kind, ...input })
  if (selector?.t !== kind) return undefined
  const covers = compileSelector(selector)
  if (!rows.every(row => covers(row) === 'covers')) return undefined
  return selector as Extract<Selector, { t: T }>
}

/** Freeze one closure for the entire selection so replies and related
 * command output share a decision and the status agrees with file delivery. */
export function activitySelectionStatus(ids: readonly string[]): {
  excluded: boolean; excludedIds: string[]; ruleLocked: boolean; directory: string | null; state?: ActivityDeliveryState
  /** One row only: the word the reader adds when the scope at the time differs
   *  from the scope now (FR-117; none before the first version, ruling (B)). */
  scopeThen?: 'out-of-scope-then' | 'unknown-then'
  command?: Extract<Selector, { t: 'command_id' }>
  aiSession?: Extract<Selector, { t: 'ai_session' }>
  terminalRange?: Extract<Selector, { t: 'terminal' }>
} | null {
  const basis = takeExportSnapshot()
  const lookup = closureLookup(basis)
  const events = lookup.rowsById(ids)
  if (events.length !== ids.length) return null
  const { rules, scope } = readDeliveryPolicy(getProjectDir())
  const context = deliveryContext({
    rows: [], snapshot: deliveryClosure(events, lookup), marks: readDeliveryMarks(basis), rules, scope,
    includeOutOfScope: false, isCleared: () => false, replacementsOf: () => ({})
  })
  const excludedIds: string[] = []
  let state: ActivityDeliveryState | undefined
  for (const row of events) {
    const result = deliveryOf(row, context)
    if (operatorExcluded(result)) excludedIds.push(row.id)
    if (events.length === 1) state = result.state === 'withhold' ? result.reason : result.state
  }
  // FR-016, FR-117: the scope at the time, replayed from the chain's versions,
  // for the one row the reader shows. Read only; it changes no answer above.
  const scopeThen = events.length === 1
    ? scopeThenLabel(events[0], replayScopeVersions(readScopeVersions()), scope, (id) => lookup.rowsById([id])[0]) ?? undefined
    : undefined
  const excluded = excludedIds.length === events.length
  const marksOnly = { ...context, ruleOf: undefined }
  const first = events[0]
  const command = activitySelector('command_id', { commandId: first.data.command_id }, events)
  const aiSession = activitySelector('ai_session', { sessionId: first.data.session_id }, events)
  let from = first.timestamp
  let to = from
  for (const row of events) {
    from = Math.min(from, row.timestamp)
    to = Math.max(to, row.timestamp)
  }
  const terminalRange = events.every(row => activityClassification(row).action === 'command')
    ? activitySelector('terminal', { terminalId: first.data.terminalId, from, to }, events)
    : undefined
  return {
    excluded,
    excludedIds,
    ruleLocked: excluded && events.every(row => !operatorExcluded(deliveryOf(row, marksOnly))),
    directory: shellRuleDirectory(events), state, ...(scopeThen && { scopeThen }), command, aiSession, terminalRange
  }
}

/** Whether the marks and rules, as they stand now, withhold this row as
 *  `operator-excluded` (FR-008). The inspector can clear a manual decision
 *  even if an exclusion applies again afterward, hence `ruleLocked`.
 *
 *  Always over the row's closure, also in a project with no rules. A shorter
 *  read (the asked row and the rows an `ids` selector names) used to answer
 *  for that case, and it could not see a mark that reaches the row through
 *  another row of its operation: a `terminal` mark covering an ssh session's
 *  rows withheld the command at export, and this said the command was not
 *  excluded (review of ruling 56, 2026-12-10). The closure is the set
 *  `closure.property.test.ts` holds equal to the whole project. */
export function exclusionStatus(id: string): { excluded: boolean; ruleLocked: boolean; automatic: boolean } {
  const { rules, scope } = readDeliveryPolicy(getProjectDir())
  const event = queryEventById(id)
  if (!event) return { excluded: false, ruleLocked: false, automatic: false }
  // An automatic screenshot is excluded until picked; the switch's "off" is the
  // pick (`delivery:setExcluded`).
  const automatic = isAutomaticScreenshot(event)
  const basis = takeExportSnapshot()
  const context = deliveryContext(loadClosureRequest({ rows: [event], basis, rules, scope, includeOutOfScope: false }))
  const excluded = operatorExcluded(deliveryOf(event, context))
  const ruleLocked = excluded && !operatorExcluded(deliveryOf(event, { ...context, ruleOf: undefined }))
  return { excluded, ruleLocked, automatic }
}
