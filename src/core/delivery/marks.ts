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
// FR-003's split into several rows linked by `batch` is the answer for a
// selector that is too large, and it is not built here — it arrives with the
// first caller that can produce that many: T018's "every row of the current
// filter" selection.
//
// ── Nothing here is wired to a surface ─────────────────────────────────────
//
// No IPC channel, no preload method, no UI control calls either function yet.
// The transitional answer (tasks T010) is that the mark is written by the main
// process through the same write point the operator's markers use
// (`src/main/ipc/markers.ts`, `ingestEvent`), which is the door below. Both
// names are in `scripts/architecture-allowlist.json` until their callers land:
// the exclusion control (T018) for the writer, and the loader that builds
// `deliver`'s request (T013, T014) for the reader.

import { ingestEvent } from '../ingest'
import { queryEventsPage } from '../db/event-queries'
import { getReadonlyDB } from '../db/index'
import type { ExportSnapshot } from '../export-plan'
import type { RedLogEvent } from '../db/event-types'
import {
  isDeliveryMark, parseMark, parseSelector,
  type MarkDecision, type MarkReason, type ParsedMark, type Selector
} from './selectors'

/** What a caller asks for. The stored row is built from this and from nothing
 *  else: there is no `note`, because nothing in Phase 1 or 2 writes one. */
export interface DeliveryMarkInput {
  decision: MarkDecision
  reason: MarkReason
  selector: Selector
}

/** The most ids one mark row may name (FR-003). A selector over more rows is
 *  split into several rows linked by `batch`; that split is T018's, and until it
 *  exists the writer refuses rather than writing a row the reader would accept
 *  but the spec does not. */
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
 *  `queryEventsPage` is the read, so this file adds no SQL. Its page size is
 *  `limit`, 200 by default, and it stops there: so this pages until the read
 *  says there is no more. A project with more marks than one page must not lose
 *  the older ones, and `test/delivery/marks.test.ts` stores more than a page to
 *  prove it does not.
 *
 *  Rows that are not marks are dropped as each page arrives, so what is held is
 *  the marks and not every `system` row of the project. The read itself still
 *  visits every chained `system` row; a read that asks for one subtype is not
 *  built here.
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
 *  A read that does not finish throws. A page that says there is more and hands
 *  back no cursor, or the same cursor again, used to end the loop quietly — and
 *  a mark that is not read is a row that leaves.
 */
export function readDeliveryMarks(basis?: ExportSnapshot): ParsedMark[] {
  const rows: RedLogEvent[] = []
  let cursor: string | null = null
  for (;;) {
    const page = queryEventsPage({ agentType: 'system', tier: 'chained', cursor, snapshot: basis })
    for (const row of page.items) {
      if (isDeliveryMark(row)) rows.push(row)
    }
    if (!page.hasMore) break
    if (page.nextCursor === null || page.nextCursor === cursor) {
      throw new Error('readDeliveryMarks: the read did not finish')
    }
    cursor = page.nextCursor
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
