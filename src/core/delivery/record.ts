// A delivery's record (Spec 077 FR-113 item 3, T022).
//
// FR-113 gives every delivery — a file export and a streamed read alike — a
// record with two halves: `basis`, the state of the project it was worked out
// from, and `result`, what left and what was held back. This module composes
// those two halves from what the delivery already knows: the chain head the
// request was loaded at, and the summary `deliver` ended with, and adds what
// the caller knows (which export, when, in what format, to what kind of place).
// It writes the record nowhere; see "Where the record is written".
//
// ── The two id digests ─────────────────────────────────────────────────────
//
// `selectedIdsSha256` is over the ids of every row that was delivered, both
// tiers; `stubIdsSha256` over the ids of every chained row that was withheld —
// the rows a stub is yielded for. A withheld logged row has no chain position
// to hold (FR-042 item 5), so it is counted and is in neither digest.
//
// Both are taken over the ids SORTED, whatever order the rows arrived in. The
// formats do not agree on that order: json, ndjson and timeline walk both tiers
// newest first (`export-events-file.ts`), a bundle walks each tier oldest first
// (`bundle-export.ts`). A digest over the order the rows leave would give one
// delivery two digests.
//
// The sort is by UTF-8 bytes, not by JavaScript's default order: the default
// compares UTF-16 code units, which differs for characters outside the BMP
// (U+FFFF sorts before U+1F600 in bytes and after it in code units). One way to
// get byte order out of the default sort is to map each id through
// `Buffer.from(id, 'utf8').toString('latin1')` — one character per byte — sort
// those, and feed them back as `latin1`.
//
// The hash is SHA-256 over each sorted id followed by one LF byte, lowercase
// hex; the empty list is the SHA-256 of no bytes. The same id given twice is
// hashed twice: it is the caller's list, and de-duplicating it would answer a
// question nobody asked.
//
// Event ids are `crypto.randomUUID()` values (`db/event-write.ts`), so they are
// ASCII and hold no LF. The definition is stated for any string so that a
// second implementation, if one is ever written, has nothing to guess. One
// limit: a string holding an unpaired surrogate has no UTF-8 form, and
// `Buffer.from` writes U+FFFD in its place, so two such ids hash alike.
//
// ── Where the record is written ────────────────────────────────────────────
//
// `deliveryRecord` puts the two halves together with `v`, `exportId`, `at`,
// `format`, `destination` and an optional `artifactSha256` (inside `result`).
// Four places carry it:
//
// - a json, ndjson, timeline or HAR export through `data:executeExportPlan`
//   writes it as the `delivery` of a `system:export_sealed` row, between the end
//   of the worker and the publication of the file (`export-file-seal.ts`,
//   Spec 077 ruling 25);
// - the HAR `GET /api/export/har` answers with is sealed the same way, with
//   destination `api`, before it is sent (ruling 29);
// - a bundle's own seal carries it, without `artifactSha256` because the seal is
//   inside the bundle (`bundle-export.ts`, rulings 26 and 29): the planned bundle
//   with destination `folder`, the direct bundle of `POST /api/export/bundle`
//   with `api`;
// - each file's own summary carries the record's `basis` (`export-events-file.ts`,
//   `har-export-stream.ts`).
//
// An API read (`read-answer.ts`) carries the same two halves in its answer and
// writes nothing to the chain (plan D24).
//
// ── Not in the record ──────────────────────────────────────────────────────
//
// The fields nothing can compute yet: `policyVersion`, `rulesDigest`,
// `mappingsDigest`, `unredactable` and `reclassified`. They are
// left out, not set to `0`, `''` or `null`: a field that is always zero reads
// as a measurement (spec revision S23 item 5).
//
// `scopeVersion` is the scope version the delivery's frozen scope belongs to
// (FR-116, `scope-version.ts`): `{ id, scopeHash }`, the id of the
// `config_changed` row whose `scope.effective.to` was in force at the basis and
// that scope's hash — the hash of the scope, not the row's chain hash. A file
// delivery never has `null` here: making the plan (or the direct API file) fails
// first. An API read carries `null` when the scope on disk is not the chain's
// last version; it does not write one (plan D24).
//
// `scopeBasis` is which scope the rows were judged by (FR-118): `current`, the
// frozen scope, or `at-event`, each row's scope at the time it happened. Every
// record made from now on carries it; one made before it has none, and read as
// `current`, which is what it was.
//
// Pure: no database, no file, no clock, no module state, no `JSON.stringify`.
// The caller reads the clock and gives `at`.

import { createHash } from 'node:crypto'
import type { DeliverySummary, ScopeBasis, WithheldCounts } from './deliver'
import type { ScopeVersionRef } from '../scope-version'

/** FR-114: the file declares filtering even if only logged rows were withheld. */
export function fileDeliverySummary(delivery: Omit<DeliverySummary, 'kind'> & { basis: DeliveryBasis }) {
  return { ...delivery, selection: Object.values(delivery.withheld).some(count => count > 0) ? 'filtered' : 'all' }
}

/** One LF byte, the separator `idListSha256` puts after each id. */
const LF = Buffer.from('\n', 'utf8')

/** The SHA-256 of the ids, sorted by their UTF-8 bytes, each followed by one
 *  LF byte; lowercase hex. The empty list is the SHA-256 of no bytes.
 *
 *  Never changes the list it is given: the sort is taken over a copy. */
export function idListSha256(ids: readonly string[]): string {
  // One character per byte, so the default sort (which compares UTF-16 code
  // units) compares the UTF-8 bytes, unsigned, one by one.
  const ordered = ids.map((id) => Buffer.from(id, 'utf8').toString('latin1')).sort()
  const hash = createHash('sha256')
  for (const id of ordered) hash.update(Buffer.from(id, 'latin1')).update(LF)
  return hash.digest('hex')
}

/** The last chained row at a basis: the row whose `rowId` is
 *  `basis.chainedMaxRowId`. `null` when the basis has no chained row yet. */
export interface ChainHead {
  id: string
  hash: string
}

/** The state a delivery was worked out from (FR-113 `basis`). The other
 *  `basis` fields FR-113 lists are not here yet: see "Not in the record" above. */
export interface DeliveryBasis {
  chainHead: ChainHead | null
  scopeVersion: ScopeVersionRef | null
  scopeBasis: ScopeBasis
  includeOutOfScope: boolean
}

/** What the basis is read from: the chain head and the scope version the
 *  delivery was loaded at, and the request's "include out of scope this time". */
export interface DeliveryLoaded {
  chainHead: ChainHead | null
  scopeVersion: ScopeVersionRef | null
  /** Absent: `current`, the only basis the app's Export menu uses (R26). */
  scopeBasis?: ScopeBasis
  includeOutOfScope: boolean
}

/** The basis alone, for a caller that has no summary to put beside it. Copies
 *  the head, so it shares nothing mutable with `loaded`. */
export function deliveryBasis(loaded: DeliveryLoaded): DeliveryBasis {
  return {
    chainHead: loaded.chainHead === null ? null : { id: loaded.chainHead.id, hash: loaded.chainHead.hash },
    // `== null`: a caller in a test may build `loaded` without the field.
    scopeVersion: loaded.scopeVersion == null ? null : { id: loaded.scopeVersion.id, scopeHash: loaded.scopeVersion.scopeHash },
    scopeBasis: loaded.scopeBasis ?? 'current',
    includeOutOfScope: loaded.includeOutOfScope
  }
}

/** The chain head a delivery record names: the project's, for an export of
 *  the whole project. A subset (picked events, a selection, a session, a time
 *  range, the cleanup list) is not that chain, and its file should not name a
 *  row that is not in it, so the record has none. Every event-file format,
 *  HAR and the local seal of the exported file go by it. */
export function exportChainHead(plan: { chainHead: ChainHead | null; request: { subset: { kind: string } } }): ChainHead | null {
  return plan.request.subset.kind === 'all' ? plan.chainHead : null
}

/** What left and what was held back (FR-113 `result`), from the summary. */
export interface DeliveryResult {
  delivered: { chained: number; logged: number }
  withheld: { chained: WithheldCounts; logged: WithheldCounts }
  redacted: number
  selectedIdsSha256: string
  stubIdsSha256: string
}

/** The record's two computable halves, from the request that was loaded and the
 *  summary the delivery ended with.
 *
 *  `loaded` is anything carrying the three things the basis needs: the chain
 *  head and the scope version `loadDeliveryRequest` found, and the request's
 *  "include out of scope this time". The returned objects share nothing mutable
 *  with `summary` or with `loaded`: the counts, the head and the version are
 *  copied. */
export function recordDelivery(
  loaded: DeliveryLoaded,
  summary: DeliverySummary
): { basis: DeliveryBasis; result: DeliveryResult } {
  const { chained, logged } = summary.tiers
  return {
    basis: deliveryBasis(loaded),
    result: {
      delivered: { chained: chained.delivered, logged: logged.delivered },
      withheld: {
        chained: { ...chained.withheld },
        logged: { ...logged.withheld }
      },
      redacted: summary.redacted,
      selectedIdsSha256: summary.selectedIdsSha256,
      stubIdsSha256: summary.stubIdsSha256
    }
  }
}

/** Where a delivery went, as a category and never a path: a path is the
 *  operator's, and a record that leaves the machine must not carry it. */
export type DeliveryDestination = 'folder' | 'api' | `exporter:${string}`

/** FR-113's `delivery`: one delivery's whole record. `result.artifactSha256` is
 *  the SHA-256 of the file that was published, when there is one outside the
 *  record. */
export interface DeliveryRecord {
  v: 1
  exportId: string
  /** ISO 8601, UTC. */
  at: string
  format: string
  destination: DeliveryDestination
  basis: DeliveryBasis
  result: DeliveryResult & { artifactSha256?: string }
}

/** The whole record of a delivery that has an id, a time, a format and a kind of
 *  destination. `artifactSha256` is left out of `result` when it is not given. */
export function deliveryRecord(
  parts: {
    exportId: string
    at: string
    format: string
    destination: DeliveryDestination
    artifactSha256?: string
  },
  loaded: DeliveryLoaded,
  summary: DeliverySummary
): DeliveryRecord {
  const { basis, result } = recordDelivery(loaded, summary)
  return {
    v: 1,
    exportId: parts.exportId,
    at: parts.at,
    format: parts.format,
    destination: parts.destination,
    basis,
    result: parts.artifactSha256 === undefined ? result : { ...result, artifactSha256: parts.artifactSha256 }
  }
}
