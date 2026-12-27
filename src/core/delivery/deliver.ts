// `deliver`: the one place a row's delivery state becomes "leaves" or "does not
// leave" (Spec 077 FR-040).
//
// `deliveryOf` answers what one row's state is. This is the function that turns
// that answer into the stream an export writes: for each row it is given, the
// row itself when the state is `deliver`, a stub when the state is `withhold`
// and the row is chained, nothing at all when the row is logged, and one
// summary at the end. The caller provides the input rows, scope, marks and
// the mask for this export format.
//
// ── `ask` becomes `unanswered`, and only `unanswered` (FR-112) ──────────────
//
// An `ask` is the absence of a decision, and the operator can still answer it
// on the next export. FR-112 requires that it leave as its own reason and never
// be folded into `deliver`, `out-of-scope` or `operator-excluded`, so that every
// place that reports what was withheld counts it separately. Both of `ask`'s
// reasons (`undetermined` and `rule-scope-conflict`) arrive here as the one
// withheld reason `unanswered`, so the stub's four reason codes do not grow
// (FR-001).
//
// ── A logged row leaves no stub (FR-042 item 5) ─────────────────────────────
//
// The logged tier has no chain, so a withheld logged row has no position to
// hold: it is counted, and that is all. A chained row's stub carries `id`,
// `withheld`, `hash` and `prevHash`, plus `kind`, which is this stream's own
// tag, and nothing else of the row. FR-042 item 1 gives a stub in a bundle
// exactly the first four: no time, kind, operator, target or `data`.
//
// ── Why `snapshot` is not `rows` ────────────────────────────────────────────
//
// A mark is resolved per operation (FR-008), so a mark can reach a row through
// another row of its operation that was not asked for: a `terminal` mark whose
// bounds hold only a command's output chunk withholds the command. And a derived
// row answers from its source (FR-022 item 5), which may not be asked for
// either. `snapshot` is every row those two questions can reach; `rows` is what
// leaves. A row that is asked for and is not in `snapshot` has not been seen by
// the resolution, so it is asked about and leaves as `unanswered` (S22 item 8).
//
// ── What a delivered row is ─────────────────────────────────────────────────
//
// A delivered row is the row it was given, unless the operator sanitized a field
// of it or it carried a `rowId`. Then it is a copy with the sanitized values in
// place, the pointers of those fields gone, and no `rowId`; `redacted` says
// whether a value was replaced. The four file formats then apply the current
// masking policy. Both passes run only for rows that will be delivered.
//
// ── The two id digests (FR-113) ─────────────────────────────────────────────
//
// The summary carries `selectedIdsSha256` and `stubIdsSha256`, the two fields
// the delivery record's `result` takes from it: the ids of the rows that left,
// and the ids of the chained rows whose stubs left in their place. Both are
// taken by `idListSha256` (`record.ts`) over the ids sorted, so a delivery is
// the same delivery whatever order its rows arrived in. A withheld logged row
// is in neither: it has no stub (FR-042 item 5).
//
// ── Not in this slice ──────────────────────────────────────────────────────
//
// - Rules (FR-004 (3a) and (3b)).
// - The Edge Cases line that `system:delivery_rule` and `system:name_resolved`
//   are always delivered: nothing writes either row yet. `system:delivery_mark`
//   is done, in `state.ts` (`ownState`).
// - FR-040's other summary fields: `unredactable`, `reclassified`,
//   `policyVersion`, `rulesDigest`, `scopeSnapshot` and `mappingsDigest`. Each
//   arrives with the slice that can compute it. The two id digests are done
//   (above); the record they go into is `record.ts`'s (T022).
// - Reading rows or marks from the database. `load.ts` does that; this function
//   is handed both.

import type { EventTier } from '../db/event-types'
import { isLocalTrafficTarget, scopeListsLocalTraffic, type ScopePolicy } from '../scope-evaluator'
import { isSigningKeyChange, type ParsedMark } from './selectors'
import { KEY_CHANGE_FIELDS } from '../signer-keys'
import { resolveRules, type DeliveryRules } from './rules'
import { idListSha256 } from './record'
import { classifyTarget, resolveRecordedTargets } from './target'
import { atEventTargets, type ScopeHistory } from './scope-history'
import { applyReplacements, type Replacements } from './transitional-mask'
import { deliveryOf, resolveMarks, type DeliveryContext, type DeliveryRow, type DeliveryState, type MarkSummary } from './state'

/** A row as `deliver` reads it: what the state needs, the tier, and the two
 *  chain fields a stub copies. */
export type DeliverableRow = DeliveryRow & { tier: EventTier; hash?: string; prevHash?: string | null; rowId?: number }

export type DeliveredReason = Extract<DeliveryState, { state: 'deliver' }>['reason']
export type WithheldReason = Extract<DeliveryState, { state: 'withhold' }>['reason'] | 'unanswered'

export interface DeliveryRequest<R extends DeliverableRow> {
  /** The rows asked for, in the order they are to leave. */
  rows: Iterable<R>
  /** The rows the answers are worked out from: every row asked for, the other
   *  rows of their operations, and the rows their derived rows were made from.
   *  The export snapshot is always enough. A row here may carry only the fields
   *  the judging code reads (`judging-row.ts`). */
  snapshot: readonly DeliveryRow[]
  marks: readonly ParsedMark[]
  rules?: DeliveryRules
  scope: ScopePolicy
  includeOutOfScope: boolean
  /** FR-118: which scope a row's relation is judged by. `current` (the default)
   *  is `scope`, the frozen snapshot. `at-event` is the scope in force when the
   *  row happened, replayed from `scopeHistory` (FR-117): `yes` is in scope,
   *  `no` out of scope, `unknown` asked about. Rules and the counts read the
   *  same relation. */
  scopeBasis?: ScopeBasis
  /** The scope versions on the chain at the basis; needed for `at-event`. */
  scopeHistory?: ScopeHistory
  isCleared: (id: string) => boolean
  /** What the operator's sanitize action stored for a row, by field. Asked only
   *  for rows that are delivered. */
  replacementsOf: (id: string) => Replacements
  redact?: DeliveryMask
  /** The ids of a `picked` export (#322's evidence basket): the operator
   *  pinned each one, and a pin is a pick of an automatic screenshot (lead
   *  decision on #319). Only that; every other judgement stands. */
  pinnedIds?: ReadonlySet<string>
}

export type DeliveryMask = <R extends DeliverableRow>(row: R) => R

/** FR-118: the scope a delivery judges by. */
export type ScopeBasis = 'current' | 'at-event'

function withoutKeyChangeFields(replacements: Replacements): Replacements {
  return Object.fromEntries(Object.entries(replacements).filter(([field]) => !(KEY_CHANGE_FIELDS as readonly string[]).includes(field)))
}

/** Apply manual replacements before the current policy (Spec 077 S48). */
export function maskDeliveredRow<R extends DeliverableRow>(
  row: R, replacements: Replacements, redact?: DeliveryMask
): { row: R; changed: boolean } {
  // Spec 073 FR-039: the fields of a signing-key change leave as they were
  // written; a value replaced in one would fail its hash, signature and
  // fingerprint. Any other field is masked as in any row (redact.ts leaves the
  // same five alone).
  const masked = applyReplacements(row, isSigningKeyChange(row) ? withoutKeyChangeFields(replacements) : replacements)
  if (!redact) return masked
  let redacted = redact(masked.row)
  if (masked.changed && Object.hasOwn(redacted.data, 'redactions')) {
    const data: Record<string, unknown> = { ...redacted.data }
    delete data.redactions
    redacted = { ...redacted, data }
  }
  return { row: redacted, changed: masked.changed || redacted !== masked.row }
}

export interface DeliveredRow<R> { kind: 'row'; row: R; reason: DeliveredReason; redacted: boolean }
export interface Stub { kind: 'stub'; id: string; withheld: WithheldReason; hash: string | null; prevHash: string | null }
export interface WithheldCounts { operatorExcluded: number; outOfScope: number; unanswered: number; cleared: number }
export interface DeliverySummary {
  kind: 'summary'
  delivered: number
  withheld: WithheldCounts
  includedOutOfScope: number
  /** Delivered rows whose answer is the operator's: a `deliver` mark (`answer`) or
   *  a rule (`rule`). Both tiers. Not in `in-scope`, and not in
   *  `includedOutOfScope`: the three are disjoint (ruling 30). */
  deliveredByDecision: number
  /** Delivered rows that are in scope by judgement (`in-scope`) and whose target
   *  is one of this machine's own addresses (D39). Present only when above 0. */
  localInScope?: number
  /** Of the withheld rows, the automatic screenshots nobody picked (owner ruling
   *  2026-12-25 §3); they are also in `withheld.operatorExcluded`. Present only
   *  when above 0. In memory and in the export preview only: the bundle's
   *  manifest keeps its four withheld counts. */
  automaticScreenshots?: number
  redacted: number
  tiers: Record<EventTier, { delivered: number; withheld: WithheldCounts }>
  marks: MarkSummary
  /** The ids of every delivered row, both tiers, sorted by their UTF-8 bytes
   *  and hashed (FR-113 `result.selectedIdsSha256`). */
  selectedIdsSha256: string
  /** The same over the ids of every withheld chained row — the rows a stub was
   *  yielded for (FR-113 `result.stubIdsSha256`). */
  stubIdsSha256: string
}
export type DeliveryItem<R> = DeliveredRow<R> | Stub | DeliverySummary

function emptyWithheld(): WithheldCounts {
  return { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 }
}

function emptyTiers(): Record<EventTier, { delivered: number; withheld: WithheldCounts }> {
  return {
    chained: { delivered: 0, withheld: emptyWithheld() },
    logged: { delivered: 0, withheld: emptyWithheld() }
  }
}

function countWithheld(counts: WithheldCounts, reason: WithheldReason): void {
  switch (reason) {
    case 'operator-excluded': counts.operatorExcluded += 1; break
    case 'out-of-scope': counts.outOfScope += 1; break
    case 'unanswered': counts.unanswered += 1; break
    case 'cleared': counts.cleared += 1; break
  }
}

/** The one place the totals are added up, from `tiers`, so the two cannot
 *  disagree with what the rows were counted into. */
function summarise(
  tiers: Record<EventTier, { delivered: number; withheld: WithheldCounts }>,
  includedOutOfScope: number,
  deliveredByDecision: number,
  localInScope: number,
  automaticScreenshots: number,
  redacted: number,
  marks: MarkSummary,
  deliveredIds: readonly string[],
  stubIds: readonly string[]
): DeliverySummary {
  const { chained, logged } = tiers
  return {
    kind: 'summary',
    delivered: chained.delivered + logged.delivered,
    withheld: {
      operatorExcluded: chained.withheld.operatorExcluded + logged.withheld.operatorExcluded,
      outOfScope: chained.withheld.outOfScope + logged.withheld.outOfScope,
      unanswered: chained.withheld.unanswered + logged.withheld.unanswered,
      cleared: chained.withheld.cleared + logged.withheld.cleared
    },
    includedOutOfScope,
    deliveredByDecision,
    ...(localInScope > 0 ? { localInScope } : {}),
    ...(automaticScreenshots > 0 ? { automaticScreenshots } : {}),
    redacted,
    tiers,
    marks,
    selectedIdsSha256: idListSha256(deliveredIds),
    stubIdsSha256: idListSha256(stubIds)
  }
}

/** The marks resolved against the snapshot, and the one context every row of
 *  this request is asked about. `deliver` and `questionGroups` both use it. */
export function deliveryContext<R extends DeliverableRow>(request: DeliveryRequest<R>): DeliveryContext {
  const resolution = resolveMarks(request.marks, request.snapshot)
  const byId = new Map<string, DeliveryRow>()
  for (const row of request.snapshot) byId.set(row.id, row)
  if (request.scopeBasis === 'at-event' && !request.scopeHistory) throw new Error('deliver: scopeBasis at-event needs the scope history')
  const targetOf = request.scopeBasis === 'at-event'
    ? atEventTargets(request.scopeHistory!, request.snapshot)
    : resolveRecordedTargets(request.scope, request.snapshot)
  return {
    scope: request.scope,
    includeOutOfScope: request.includeOutOfScope,
    isCleared: request.isCleared,
    marks: resolution,
    targetOf,
    ruleOf: request.rules && resolveRules(request.rules, request.scope, request.snapshot, targetOf),
    sourceOf: (id) => byId.get(id),
    ...(request.pinnedIds ? { isPinned: (id: string) => request.pinnedIds!.has(id) } : {})
  }
}

export function* deliver<R extends DeliverableRow>(request: DeliveryRequest<R>): Generator<DeliveryItem<R>, void, void> {
  // Once, before the first row: the marks resolved against every row they can
  // reach, and the one context every row is asked about.
  const context = deliveryContext(request)

  const tiers = emptyTiers()
  let includedOutOfScope = 0
  let deliveredByDecision = 0
  let localInScope = 0
  let automaticScreenshots = 0
  // Asked once: with no local address in scope, no row below can be an in-scope
  // local row, and the target of each delivered row is not resolved a second time.
  const countLocal = scopeListsLocalTraffic(request.scope.targets)
  let redacted = 0
  // The two lists the record's digests are taken over. Ids, not rows: the rows
  // themselves are yielded and must not be held on to.
  const deliveredIds: string[] = []
  const stubIds: string[] = []

  for (const row of request.rows) {
    const state = deliveryOf(row, context)

    if (state.state === 'deliver') {
      tiers[row.tier].delivered += 1
      deliveredIds.push(row.id)
      if (state.reason === 'included-this-export') includedOutOfScope += 1
      else if (state.reason === 'answer' || state.reason === 'rule') deliveredByDecision += 1
      if (countLocal && state.reason === 'in-scope') {
        const relation = context.targetOf?.(row) ?? classifyTarget(row, context.scope)
        if (relation.relation === 'in-scope' && isLocalTrafficTarget(relation.target)) localInScope += 1
      }
      const masked = maskDeliveredRow(row, request.replacementsOf(row.id), request.redact)
      if (masked.changed) redacted += 1
      const item: DeliveredRow<R> = { kind: 'row', row: masked.row, reason: state.reason, redacted: masked.changed }
      yield item
      continue
    }

    const withheld: WithheldReason = state.state === 'withhold' ? state.reason : 'unanswered'
    countWithheld(tiers[row.tier].withheld, withheld)
    if (state.state === 'withhold' && 'automatic' in state) automaticScreenshots += 1
    // A logged row has no chain position to hold (FR-042 item 5).
    if (row.tier === 'logged') continue
    stubIds.push(row.id)
    const stub: Stub = {
      kind: 'stub',
      id: row.id,
      withheld,
      hash: row.hash ?? null,
      prevHash: row.prevHash ?? null
    }
    yield stub
  }

  yield summarise(tiers, includedOutOfScope, deliveredByDecision, localInScope, automaticScreenshots, redacted, context.marks.summary, deliveredIds, stubIds)
}
