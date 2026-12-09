// A delivery mark: the one form the operator's decision takes (Spec 077 FR-002,
// FR-003; plan D1, 「資料形狀」).
//
// The owner ruled on 2026-12-04 (Q14, answer A) that every "do not include in
// delivery" and every withdrawal is one permanently chained
// `system:delivery_mark` row, delivered with the bundle. Plan D1 gives the
// reasons for that form: not a column on the row it is about (rows are
// immutable), not a mutable side table (a withdrawal would leave no trace), and
// not a logged-tier row (a recipient could not verify when the operator
// decided). It is a row of its own, in the chain, and `deliveryOf` computes the
// state from it.
//
// This module is the row's writer and its reader, and nothing else:
//
//   writeDeliveryMark  one row, refused unless the reader will understand it
//                      exactly as written
//   writeAnswerMarks   the rows of one answer to a question group, in one
//                      transaction
//   readDeliveryMarks  every such row of the open project, in chain order
//
// It does not decide what a mark means (`state.ts`), does not resolve a selector
// against rows (`selectors.ts`), and does not check that the rows a selector
// names exist: a mark may be written about a row that arrives later, and a mark
// about a row this project does not hold is still the operator's decision.
//
// ── Why the writer parses its own output ───────────────────────────────────
//
// The writer and the reader are two pieces of code that must agree about one
// stored shape, and the chain is append-only: a row written in a shape the
// reader does not understand cannot be fixed later, only superseded. So the
// writer builds the data, reads it back through `parseMark` — the reader's own
// function — and refuses to write anything it would not read. `parseMark` is
// called with `order: 0` there: the order is the reader's business and the
// guard is not asking about it.
//
// ── What is refused, and why each refusal is a throw ───────────────────────
//
// A mark that covers nothing, or that names more rows than one row may carry,
// is not written at all rather than written and ignored: the chain is the
// evidence, and a row that says nothing is a row a reviewer has to explain.
// FR-003's split into several rows linked by `batch` is `writeAnswerMarks`,
// the answer to a question group; `writeDeliveryMark` itself still refuses a
// selector that is too large.
//
// ── Where it is called from ────────────────────────────────────────────────
//
// The inspector's 「不匯出」 toggle (ruling 28, Q25) writes through
// `writeDeliveryMark` and asks `isExcluded` for its state, both over the
// `delivery:*` IPC channels in `src/main/ipc/data-export.ts`. The mark is
// written through the same write point the operator's markers use
// (`src/main/ipc/markers.ts`, `ingestEvent`), which is the door below. The
// reader's other caller is the loader that builds `deliver`'s request (T013,
// T014); its name is in `scripts/architecture-allowlist.json` until that lands.

import { randomUUID } from 'node:crypto'
import { ingestEvent } from '../ingest'
import { getDB, getReadonlyDB } from '../db/index'
import { invalidateChainHeadCache, resetEventCountCache } from '../db/events'
import type { ExportSnapshot } from '../export-plan'
import { rowToEvent, type RedLogEvent } from '../db/event-types'
import { judgingRow, type JudgingRow } from './judging-row'
import {
  isDeliveryMark, parseMark, parseSelector,
  type MarkDecision, type MarkReason, type ParsedMark, type Selector
} from './selectors'
import { deliveryOf, resolveMarks, type DeliveryRow } from './state'

/** What a caller asks for. The stored row is built from this and from nothing
 *  else: there is no `note`, because nothing in Phase 1 or 2 writes one. */
export interface DeliveryMarkInput {
  decision: MarkDecision
  reason: MarkReason
  selector: Selector
}

/** The most ids one mark row may name (FR-003). A selector over more rows is
 *  split into several rows linked by `batch` (`writeAnswerMarks`); the writer
 *  itself refuses one, rather than writing a row the reader would accept but the
 *  spec does not. */
export const MAX_MARK_IDS = 5000

/** An `ids` selector as S14 requires it stored: no `query`. The query string is
 *  how the operator found the rows, and a mark is always delivered — so a
 *  withhold mark that kept it would put the operator's search terms in the
 *  bundle. `deliver` and `clear` keep it: they say a row is included, which is
 *  not a statement about content the recipient should not see. */
function withoutQuery(selector: Extract<Selector, { t: 'ids' }>): Selector {
  const { t, ids, batch } = selector
  return { t, ids, ...(batch === undefined ? {} : { batch }) }
}

/** One chained `system:delivery_mark` row, or a throw.
 *
 *  `who` is the project and the operator the row is written under, the same two
 *  values `src/main/ipc/markers.ts` passes for a marker. `system` is exempt from
 *  the recording pause (`PAUSE_EXEMPT_AGENT_TYPES`) and `system:delivery_mark`
 *  is not in `LOGGED_TIER`, so the row is chained and lands while paused; both
 *  are asserted in `test/delivery/marks.test.ts` rather than assumed here. */
export function writeDeliveryMark(
  input: DeliveryMarkInput,
  who: { engagementId: string; operatorId: string }
): RedLogEvent {
  // 1. The selector must be one this code understands, read through the reader's
  //    own parser. A selector with a key the shape does not list is refused: a
  //    field this code does not know cannot be assumed to mean what the known
  //    fields say. The stored selector is the parsed object, never the caller's.
  const parsed = parseSelector(input.selector)
  if (parsed === null) {
    throw new TypeError('writeDeliveryMark: the selector is not one this build understands')
  }

  // 2. A mark that covers nothing is never put in the chain.
  if (parsed.t === 'ids' && parsed.ids.length === 0) {
    throw new RangeError('writeDeliveryMark: an ids selector with no ids covers nothing')
  }
  if (parsed.t === 'flow_ids' && parsed.flowIds.length === 0) {
    throw new RangeError('writeDeliveryMark: a flow_ids selector with no flow ids covers nothing')
  }

  // 3. One row carries at most MAX_MARK_IDS ids. The split into a `batch` is
  //    T018's; until then the limit is a refusal, and the message names it.
  if (parsed.t === 'ids' && parsed.ids.length > MAX_MARK_IDS) {
    throw new RangeError(
      `writeDeliveryMark: an ids selector may name at most ${MAX_MARK_IDS} ids, not ${parsed.ids.length}`
    )
  }

  // 4. S14: a withhold mark never carries the query string.
  const selector = input.decision === 'withhold' && parsed.t === 'ids' ? withoutQuery(parsed) : parsed

  // 5. Exactly the five keys the shape names. `subtype` is in the literal so the
  //    writer inventory (test/kinds/inventory.ts) reads the kind from the source
  //    rather than from an annotation.
  const data = { subtype: 'delivery_mark', v: 1, decision: input.decision, reason: input.reason, selector }

  // 6. The guard: the writer and the reader agree, or nothing is written.
  if (!parseMark(data, 0).understood) {
    throw new Error('writeDeliveryMark: the row would not be readable as a delivery mark')
  }

  // 7. The door the operator's markers use. A null return means nothing was
  //    written. For a `system` row the case that exists today is a `who` that
  //    names a project other than the open one: `ingest` refuses a row for
  //    another engagement. The pause and the duplicate window do not apply to
  //    this kind. The null is not swallowed: the caller asked for a decision to
  //    be recorded, and it was not.
  const event = ingestEvent('system', data, { engagementId: who.engagementId, operatorId: who.operatorId })
  if (event === null) {
    throw new Error('writeDeliveryMark: the row was not written')
  }
  return event
}

/** The operator's answer to one question group (FR-026): one `answer` mark over
 *  the group's ids, or — past `MAX_MARK_IDS` — several, in the order the ids
 *  were given, each carrying the same `batch` (FR-003). One chunk carries no
 *  `batch`. Returns how many mark rows were written, or null when a write was
 *  refused, in which case none is kept.
 *
 *  The writes are one better-sqlite3 transaction: `ingestEvent` is synchronous,
 *  so a refusal part-way rolls the earlier chunks back instead of leaving half
 *  an answer. A rollback is not seen by `insertEvent`'s chain-head and count
 *  caches, so both are dropped on that path, as `scope-recompute-run.ts` does. */
export function writeAnswerMarks(
  ids: readonly string[],
  decision: MarkDecision,
  who: { engagementId: string; operatorId: string },
  reason: MarkReason = 'answer'
): number | null {
  if (ids.length === 0) return null
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += MAX_MARK_IDS) chunks.push(ids.slice(i, i + MAX_MARK_IDS))
  const batch = chunks.length > 1 ? randomUUID() : undefined
  try {
    getDB().transaction(() => {
      for (const chunk of chunks) {
        writeDeliveryMark({
          decision,
          reason,
          selector: { t: 'ids', ids: chunk, ...(batch === undefined ? {} : { batch }) }
        }, who)
      }
    })()
    return chunks.length
  } catch {
    invalidateChainHeadCache()
    resetEventCountCache()
    return null
  }
}

/** Every `system:delivery_mark` row of the open project, in chain order, as
 *  `parseMark` reads it.
 *
 *  Order is the row's position in the chain, and nothing else. `rowId` is the
 *  row's insertion order in the chained table, so sorting by it ascending gives
 *  the order the rows were written — which is the order the operator decided in.
 *  `createdAt` is deliberately not consulted: a clock can step backwards between
 *  two marks (a host whose time is corrected, a source's own clock), and then
 *  "the latest mark" resolved by time is the earlier decision. `order` below is
 *  that position among the marks, counted from 0, and it is what `state.ts`
 *  resolves "the latest mark" by.
 *
 *  The chained tier only. FR-002 makes a mark a chained row, and plan D1 rejects
 *  a logged-tier mark by name: a recipient could not verify when the operator
 *  decided. Reading the logged tier as well would answer a question about a row
 *  that must not exist, and would order two tables' `rowId`s against each other,
 *  which is not a chain position at all.
 *
 *  One statement reads them: the chained rows whose `agent_type` is `system` and
 *  whose `subtype` column is `delivery_mark`. The kinds are bound parameters, as
 *  `deliveryMarkSince` binds them, and the `(agent_type, subtype)` index answers
 *  it, so the read costs the number of marks and not the number of `system` rows
 *  (a project holds one scope verdict per flagged row). The basis is applied to
 *  the rows after, not in the statement: with `rowid <= ?` in it (or an ORDER BY
 *  rowid) the planner prefers `idx_events_type` and walks every `system` row up
 *  to the basis, which is the read this replaces. The marks are few; the ones
 *  above the basis are read and dropped.
 *
 *  The column is a copy of `data.subtype` written by the one insert
 *  (`event-write.ts`, from the same object whose JSON is stored) and by
 *  the backfill of an older project (`db/index.ts`, `json_extract(data,
 *  '$.subtype')`), and the append-only trigger forbids an UPDATE of either, so a
 *  row has `data.subtype === 'delivery_mark'` exactly when its column says so.
 *  `isDeliveryMark` still asks each row it gets back, on `data`.
 *
 *  A row this build cannot read is returned as `understood: false` with whatever
 *  of it could be read, never dropped: a mark nobody understands is a decision
 *  that was made, and the rows it may cover are asked about (`state.ts`).
 *
 *  `basis` bounds the read to the marks at or before that position, so a
 *  delivery worked out at a basis sees the decisions that existed then and not
 *  the ones made after. `order` is the mark's index after sorting by `rowId`,
 *  so a mark's `order` is the same number with and without the marks that come
 *  after it: the delivery record (T022) depends on that.
 *
 *  A read that fails throws and is not caught here: a mark that is not read is
 *  a row that leaves.
 */
export function readDeliveryMarks(basis?: ExportSnapshot): ParsedMark[] {
  const found = getReadonlyDB().prepare(
    'SELECT *, rowid AS _row FROM events WHERE agent_type = ? AND subtype = ?'
  ).all('system', 'delivery_mark') as Array<Record<string, unknown>>
  const rows: RedLogEvent[] = []
  for (const raw of found) {
    if (basis !== undefined && Number(raw._row) > basis.chainedMaxRowId) continue
    const row = rowToEvent({ ...raw, tier: 'chained' })
    if (isDeliveryMark(row)) rows.push(row)
  }

  rows.sort((a, b) => (a.rowId ?? 0) - (b.rowId ?? 0))
  return rows.map((row, order) => parseMark(row.data, order))
}

/** Whether a delivery mark was written after `basis`: a chained
 *  `system:delivery_mark` row whose rowid is above `basis.chainedMaxRowId`. An
 *  export plan is worked out at its basis, so a decision made since then means
 *  the plan no longer describes what would leave. One indexed probe,
 *  not a read of the chain: SQLite answers the agent type and the rowid bound
 *  from `idx_events_type` (the index carries the rowid) and filters the few
 *  `system` rows above the basis on `subtype`, the denormalized copy of
 *  `data.subtype` that `isDeliveryMark` reads. */
export function deliveryMarkSince(basis: ExportSnapshot): boolean {
  const row = getReadonlyDB().prepare(
    'SELECT 1 AS found FROM events WHERE agent_type = ? AND subtype = ? AND rowid > ? LIMIT 1'
  ).get('system', 'delivery_mark', basis.chainedMaxRowId)
  return row !== undefined
}

/** Rows per `IN (...)` list. SQLite's variable limit is far higher; this keeps
 *  one statement small. */
const ID_CHUNK = 500

/** The rows with these ids, either tier, cut down to what the judging code
 *  reads. Two statements per chunk of ids (chained, then logged), each an
 *  `id` primary-key lookup. */
function judgingRowsById(ids: readonly string[]): JudgingRow[] {
  const db = getReadonlyDB()
  const out: JudgingRow[] = []
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK)
    const list = chunk.map(() => '?').join(',')
    for (const [table, tier] of [['events', 'chained'], ['events_logged', 'logged']] as const) {
      const rows = db.prepare(`SELECT *, rowid AS _row FROM ${table} WHERE id IN (${list})`)
        .all(...chunk) as Array<Record<string, unknown>>
      for (const row of rows) out.push(judgingRow(rowToEvent({ ...row, tier })))
    }
  }
  return out
}

/** Whether the marks, as they stand now, withhold this row as
 *  `operator-excluded` (FR-008): the answer `deliveryOf` gives, so a `withhold`
 *  on a command's `command_end` is also the answer for its `command_start`.
 *
 *  It reads the marks and the rows they can reach the asked row through, and
 *  nothing else: the system marks (`readDeliveryMarks`), then in one pass by
 *  `id` the asked row and every row an `ids` selector names, then — only when
 *  the asked row is a derived row — its source. A selector that matches on the
 *  row's own fields (`command_id`, `flow_ids`, `terminal`, …) is asked about the
 *  asked row itself. No statement scans `events` whole, and the project is never
 *  loaded: one click stays cheap on a large project.
 *
 *  Scope plays no part: only `operator-excluded` is reported, and a row that is
 *  withheld for another reason, or not withheld, is `false`. */
export function isExcluded(eventId: string): boolean {
  const marks = readDeliveryMarks()
  const named = new Set<string>([eventId])
  for (const entry of marks) {
    const selector = entry.understood ? entry.mark.selector : entry.selector
    if (selector?.t === 'ids') for (const id of selector.ids) named.add(id)
  }
  const rows = judgingRowsById([...named])
  const asked = rows.find((row) => row.id === eventId)
  if (asked === undefined) return false

  const byId = new Map<string, DeliveryRow>(rows.map((row) => [row.id, row]))
  const causes = asked.data._causes
  const sourceId = Array.isArray(causes) && typeof causes[0] === 'string' ? causes[0] : undefined
  if (sourceId !== undefined && !byId.has(sourceId)) {
    for (const row of judgingRowsById([sourceId])) byId.set(row.id, row)
  }

  const answer = deliveryOf(asked, {
    scope: { targets: [], excludeTargets: [] },
    includeOutOfScope: false,
    isCleared: () => false,
    marks: resolveMarks(marks, [...byId.values()]),
    sourceOf: (id) => byId.get(id)
  })
  return answer.state === 'withhold' && answer.reason === 'operator-excluded'
}
