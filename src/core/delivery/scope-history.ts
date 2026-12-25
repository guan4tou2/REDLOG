// The scope at the time of an event (Spec 077 FR-117), replayed from the scope
// versions on the chain (FR-115, `scope-version.ts`).
//
// Pure: the versions are read by the caller (`readScopeVersions`) and passed in,
// and nothing here reads the database or writes a row. The answer never changes
// the row's relation to the scope now (FR-021), and it is never written into the
// row (R16: re-judged, not redefined).
//
// A row is judged by the version in force at its stamped time: the last version
// whose timestamp is at or before the row's. The answer is `unknown` when
//
// 1. no version is in force yet (`no-version`). An existing project's first open
//    writes its first version, so every row recorded before that open is here.
//    The owner's ruling (B), 2026-12-25: the reader shows no label for these
//    rows, but they still count as unknown when delivering by the scope at the
//    time; the replay does not rebuild versions before the first one;
// 2. the row falls between a version and the next one, the next one says the
//    scope moved somewhere the chain did not see (`observed`, or a `from` that
//    is not the earlier version's `to`), and the two versions judge the row
//    differently (`gap`). When they judge it alike the answer stands: whatever
//    the scope was in between, it is the same at both ends;
// 3. the judgement itself asks (`ask`): no determined target, a name and an
//    address that disagree, an allow-list that is empty.
//
// The judgement is `classifyTarget`, the one delivery uses. FR-117 also names
// the name-to-address mappings observed before the row (FR-103); they are not on
// the chain yet (T060), so a version is judged on its lists alone, as the scope
// now is.

import type { ScopePolicy } from '../scope-evaluator'
import type { ScopeVersionRow } from '../scope-version'
import { classifyTarget, determinedTarget, resolveRecordedTargets, type SourceLookup, type TargetRelation, type TargetRow } from './target'

/** Whether the row was in scope at the time. */
export type ScopeThen = 'yes' | 'no' | 'unknown'

/** Why the answer is `unknown`. */
export type ScopeThenUnknown = 'no-version' | 'gap' | 'ask'

/** One replayed version: what it says, and whether the change to the next one
 *  happened where the chain could not see it. */
export interface ReplayedVersion {
  id: string
  timestamp: number
  hash: string
  policy: ScopePolicy
  /** The next version records a change the chain did not see between the two
   *  (an `observed` row, or a `from` other than this version's `to`). */
  gapAfter: boolean
}

/** The versions in chain order, ready to answer `scopeAtEvent`. */
export interface ScopeHistory {
  versions: readonly ReplayedVersion[]
}

/** The versions as `readScopeVersions` gives them, oldest first. */
export function replayScopeVersions(rows: readonly ScopeVersionRow[]): ScopeHistory {
  const versions: ReplayedVersion[] = rows.map((row, i) => {
    const next = rows[i + 1]
    return {
      id: row.id,
      timestamp: row.timestamp,
      hash: row.to.hash,
      policy: { targets: [...row.to.targets], excludeTargets: [...row.to.excludeTargets] },
      gapAfter: next !== undefined && (next.basis === 'observed' || next.from?.hash !== row.to.hash)
    }
  })
  return { versions }
}

/** The row against one scope, in the three words FR-117 uses. */
export function scopeThenUnder(row: TargetRow, policy: ScopePolicy, sourceOf?: SourceLookup): ScopeThen {
  const relation = classifyTarget(row, policy, sourceOf).relation
  return relation === 'in-scope' ? 'yes' : relation === 'out-of-scope' ? 'no' : 'unknown'
}

/** The index of the version in force at `timestamp`, or -1 before the first.
 *  The versions are in chain order and their stamps rise with it; the last one
 *  at or before the time is in force. */
function inForceAt(history: ScopeHistory, timestamp: number): number {
  let at = -1
  for (let i = 0; i < history.versions.length; i++) {
    if (history.versions[i].timestamp <= timestamp) at = i
    else break
  }
  return at
}

/** A row as the HTTP peer pairing reads it (`resolveRecordedTargets`), with the
 *  time it is judged at. */
type RecordedRow = Parameters<typeof resolveRecordedTargets>[1][number] & { timestamp: number }

/** How one version judges a row: the index of the version and the row. */
export type VersionJudge = (versionIndex: number, row: TargetRow) => TargetRelation

/** The judgement FR-117 makes, with the relation it was made from: the version
 *  in force at the row's time judges it, and a gap after that version whose two
 *  ends disagree makes it `unknown`. `judge` is how a version judges a row:
 *  `classifyTarget` against the version's lists here and for the reader, and
 *  the same with the HTTP peer pairing for delivery (`atEventTargets`). One
 *  definition, so the reader and `scopeBasis: 'at-event'` cannot disagree. */
export function relationAtEvent(
  row: TargetRow & { timestamp: number }, history: ScopeHistory, judge: VersionJudge
): { then: ScopeThen; why: ScopeThenUnknown | null; version: string | null; relation: TargetRelation | null } {
  const { versions } = history
  const at = inForceAt(history, row.timestamp)
  if (at < 0) return { then: 'unknown', why: 'no-version', version: null, relation: null }
  const version = versions[at]
  const relation = judge(at, row)
  const then = thenOf(relation)
  if (then === 'unknown') return { then, why: 'ask', version: version.id, relation }
  if (version.gapAfter && at + 1 < versions.length && thenOf(judge(at + 1, row)) !== then) {
    return { then: 'unknown', why: 'gap', version: version.id, relation: null }
  }
  return { then, why: null, version: version.id, relation }
}

function thenOf(relation: TargetRelation): ScopeThen {
  return relation.relation === 'in-scope' ? 'yes' : relation.relation === 'out-of-scope' ? 'no' : 'unknown'
}

/** The answer and, when it is `unknown`, why; `version` is the id of the version
 *  the row was judged by, or null before the first one. */
export function scopeAtEventDetail(
  row: TargetRow & { timestamp: number }, history: ScopeHistory, sourceOf?: SourceLookup
): { then: ScopeThen; why: ScopeThenUnknown | null; version: string | null } {
  const { then, why, version } = relationAtEvent(row, history, (i, r) => classifyTarget(r, history.versions[i].policy, sourceOf))
  return { then, why, version }
}

/** FR-118, `scopeBasis: 'at-event'`: the relation `deliver` reads in place of
 *  the frozen scope's. `yes` and `no` are the version's own relation (in scope,
 *  out of scope, with what matched); `unknown` is a relation that is asked
 *  about: `unconfirmed` with the reason `scope-then-unknown`, or the version's
 *  own `ask` (no target, a conflict, an empty allow-list) as it is. A row
 *  before the first version is unknown (R34), never in scope. Each version's
 *  relation is the one delivery makes against those lists, HTTP peer pairing
 *  included (`resolveRecordedTargets`), worked out once per version. */
export function atEventTargets<R extends RecordedRow>(history: ScopeHistory, snapshot: readonly R[]): (row: R) => TargetRelation {
  const judges = new Map<number, (row: R) => TargetRelation>()
  const judge = (i: number, row: R): TargetRelation => {
    let of = judges.get(i)
    if (!of) {
      of = resolveRecordedTargets(history.versions[i].policy, snapshot)
      judges.set(i, of)
    }
    return of(row)
  }
  return (row) => {
    const at = relationAtEvent(row, history, (i, r) => judge(i, r as R))
    // In or out of scope, or the version's own `ask`: its relation as it is.
    if (at.relation) return at.relation
    const target = determinedTarget(row)
    return target
      ? { relation: 'unconfirmed', target: target.target, basis: target.basis, why: 'scope-then-unknown' }
      : { relation: 'no-target', why: 'none' }
  }
}

/** FR-117: whether the row was in scope at the time it happened. */
export function scopeAtEvent(row: TargetRow & { timestamp: number }, history: ScopeHistory, sourceOf?: SourceLookup): ScopeThen {
  return scopeAtEventDetail(row, history, sourceOf).then
}

/** What the reader's first line adds (FR-016, FR-117): a word only when the
 *  answer at the time differs from the answer now, and never for a row before
 *  the first version (ruling (B)). `out-of-scope-then` is 「當時範圍外」,
 *  `unknown-then` 「當時無法確認」. */
export function scopeThenLabel(
  row: TargetRow & { timestamp: number }, history: ScopeHistory, now: ScopePolicy, sourceOf?: SourceLookup
): 'out-of-scope-then' | 'unknown-then' | null {
  if (inForceAt(history, row.timestamp) < 0) return null
  const then = scopeAtEvent(row, history, sourceOf)
  if (then === scopeThenUnder(row, now, sourceOf)) return null
  return then === 'no' ? 'out-of-scope-then' : then === 'unknown' ? 'unknown-then' : null
}
