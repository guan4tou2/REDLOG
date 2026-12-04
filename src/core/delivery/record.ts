// The two parts of a delivery's record that can be computed today (Spec 077
// FR-113 item 3, T022 first half).
//
// FR-113 gives every delivery — a file export and a streamed read alike — a
// record with two halves: `basis`, the state of the project it was worked out
// from, and `result`, what left and what was held back. This module composes
// those two halves from what the delivery already knows: the chain head the
// request was loaded at, and the summary `deliver` ended with. It writes the
// record nowhere; the callers that produce a file or a response add the rest of
// the fields and put it where it belongs.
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
// ── Not in this slice ──────────────────────────────────────────────────────
//
// - Writing the record anywhere: no `system:export_sealed` field, no new row,
//   no verifier change, no API response field, no export-plan fingerprint.
// - `v`, `exportId`, `at`, `format`, `destination` and `artifactSha256`: the
//   callers add them when they exist.
// - The fields nothing can compute yet: `policyVersion`, `rulesDigest`,
//   `mappingsDigest`, `scopeBasis`, `unredactable` and `reclassified`. They are
//   left out, not set to `0`, `''` or `null`: a field that is always zero reads
//   as a measurement (spec revision S23 item 5). `scopeVersion` is the one
//   exception, because S19 says what it is before Phase 10: `null`.
//
// Pure: no database, no file, no clock, no module state, no `JSON.stringify`.

import { createHash } from 'node:crypto'
import type { DeliverySummary, WithheldCounts } from './deliver'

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

/** The state a delivery was worked out from (FR-113 `basis`).
 *
 *  `scopeVersion` is `null` until Phase 10 puts the scope version on the chain
 *  (FR-115, S19). The other `basis` fields FR-113 lists are not here yet: see
 *  "Not in this slice" above. */
export interface DeliveryBasis {
  chainHead: ChainHead | null
  scopeVersion: null
  includeOutOfScope: boolean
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
 *  `loaded` is anything carrying the two things the basis needs from the
 *  project: the chain head `loadDeliveryRequest` found, and the request's
 *  "include out of scope this time". The returned objects share nothing mutable
 *  with `summary` or with `loaded`: the counts and the head are copied. */
export function recordDelivery(
  loaded: { chainHead: ChainHead | null; includeOutOfScope: boolean },
  summary: DeliverySummary
): { basis: DeliveryBasis; result: DeliveryResult } {
  const { chained, logged } = summary.tiers
  return {
    basis: {
      chainHead: loaded.chainHead === null ? null : { id: loaded.chainHead.id, hash: loaded.chainHead.hash },
      scopeVersion: null,
      includeOutOfScope: loaded.includeOutOfScope
    },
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
