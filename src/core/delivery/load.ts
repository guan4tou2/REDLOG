// `deliver`'s request, built from the project (Spec 077 T013 (a)).
//
// `deliver` is pure: it is handed the rows asked for, the snapshot its answers
// are worked out from, the marks and the scope. Nothing built that request from
// the database. This module does, and it is the only file under
// `src/core/delivery/` that reads the database.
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
//   a. The sanitized values. `getSanitizedFields` reads `sanitized_events`, a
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

import { queryEventsPage } from '../db/event-queries'
import type { ExportSnapshot } from '../export-plan'
import { getSanitizedFields } from '../sanitize'
import type { ScopePolicy } from '../scope-evaluator'
import type { DeliverableRow, DeliveryRequest } from './deliver'
import { judgingRow, type JudgingRow } from './judging-row'
import { readDeliveryMarks } from './marks'
import type { ChainHead } from './record'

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
  includeOutOfScope: boolean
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

/** `deliver`'s request for the rows asked for, as the project stood at `basis`,
 *  and the last chained row at that basis. */
export function loadDeliveryRequest<R extends DeliverableRow>(
  input: DeliveryLoadInput<R>
): DeliveryRequest<R> & { chainHead: ChainHead | null } {
  const { rows: snapshot, chainHead } = readSnapshot(input.basis)
  return {
    rows: input.rows,
    snapshot,
    marks: readDeliveryMarks(input.basis),
    scope: input.scope,
    includeOutOfScope: input.includeOutOfScope,
    // Nothing writes a cleared row yet: "clear content" is T083 (US10). Until it
    // does, no row is cleared, and this reads no `data` key to guess one.
    isCleared: () => false,
    replacementsOf: (id) => getSanitizedFields(id),
    chainHead
  }
}
