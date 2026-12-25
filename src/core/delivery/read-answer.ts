// What an API read hands `deliver` and takes back (Spec 077 T016, FR-113 item 1,
// FR-045).
//
// The API reads (`GET /api/events`, `/api/events/search`, `/api/http/flows`,
// `/api/deconflict`, `/api/http-body/:sha`, `POST /api/terminal/replay`,
// `GET /api/export/har`) read
// rows first and ask `deliver` about them afterwards. Each route block calls
// `deliver(` itself, which is what `test/delivery/single-exit.test.ts` reads;
// the two halves around that call are the same in every route and live here.
//
// ── The order is the point ────────────────────────────────────────────────
//
// `requestForRows` takes its snapshot AFTER the rows were read. A row read before
// the snapshot is in the snapshot, so `deliver` can answer about it. The other
// order would make a row written between the two `unanswered` and withhold it
// from the very answer that read it; and a search query is not bounded by a
// snapshot, so it can return such a row.
//
// A row written after the read is not asked about at all, and is not in the
// answer's `excluded`. Each call judges at its own snapshot; nothing is kept
// between requests.
//
// ── A read leaves its record in the answer, never on the chain (plan D24) ────
//
// `delivery` is `recordDelivery`'s `{ basis, result }`. The seal row of an export
// is a different thing (`export-file-seal.ts`).

import { takeExportSnapshot, type ExportScopeSnapshot, type ExportSnapshot } from '../export-plan'
import type { DeliverableRow, DeliveryItem, DeliveryRequest, DeliverySummary, ScopeBasis } from './deliver'
import { loadClosureRequest, loadDeliveryRequest } from './load'
import { recordDelivery, type ChainHead, type DeliveryBasis, type DeliveryResult } from './record'
import type { ScopeVersionRef } from '../scope-version'

/** The request, the chain head it was loaded at, and the snapshot it was worked
 *  out at (an export that writes the rows itself is bounded by the same one). */
export type LoadedDelivery<R extends DeliverableRow> = DeliveryRequest<R> & { chainHead: ChainHead | null; scopeVersion: ScopeVersionRef | null; scopeBasis: ScopeBasis; basis: ExportSnapshot }

/** `deliver`'s request for rows that were already read. Takes the snapshot now,
 *  after the read, and never asks for rows the caller did not choose: a read
 *  never includes out-of-scope rows this time.
 *
 *  The judging snapshot is the closure of the rows asked for (`closure.ts`): a
 *  read of 100 rows does not walk the project. `snapshot: 'whole'` keeps every
 *  row of the project, for the one read whose answer carries a count over all of
 *  them: the HAR file writes `deliver`'s whole summary, `marks` included, and
 *  seals those bytes, so its `marks.selectorsUnresolvable` must describe the
 *  project, as the planned HAR's does. */
export function requestForRows<R extends DeliverableRow>(
  rows: readonly R[], scope: ExportScopeSnapshot, options: { snapshot?: 'closure' | 'whole'; scopeBasis?: ScopeBasis } = {}
): LoadedDelivery<R> {
  const basis = takeExportSnapshot()
  const load = options.snapshot === 'whole' ? loadDeliveryRequest : loadClosureRequest
  return { ...load({ rows, basis, scope, includeOutOfScope: false, scopeBasis: options.scopeBasis }), basis }
}

/** What an API read answers with, besides the rows. */
export interface ReadAnswer<R> {
  /** The rows as `deliver` yields them, after the transitional mask. */
  rows: R[]
  /** How many rows were withheld: all four reasons, both tiers. */
  excluded: number
  /** `deliver`'s own summary, for a caller that writes a file from the rows. */
  summary: DeliverySummary
  delivery: { basis: DeliveryBasis; result: DeliveryResult }
}

/** Drains what `deliver(loaded)` yields into the answer. The caller passes the
 *  generator, so that the call to `deliver` stands in the route's own block. */
export function collectDelivery<R extends DeliverableRow>(loaded: LoadedDelivery<R>, items: Iterable<DeliveryItem<R>>): ReadAnswer<R> {
  const rows: R[] = []
  let summary: DeliverySummary | null = null
  for (const item of items) {
    if (item.kind === 'row') rows.push(item.row)
    else if (item.kind === 'summary') summary = item
  }
  if (!summary) throw new Error('collectDelivery: delivery gave no summary')
  const { withheld } = summary
  return {
    rows,
    summary,
    excluded: withheld.operatorExcluded + withheld.outOfScope + withheld.unanswered + withheld.cleared,
    delivery: recordDelivery(loaded, summary)
  }
}
