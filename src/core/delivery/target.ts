// A row's determined target, and where it stands in the scope (Spec 077
// FR-021, FR-022, FR-112).
//
// A determined target is a target the row provably has, taken from the closed
// list in FR-022 and from nothing else. What a row is about is not where it came
// from: the terminal it was typed in, the hostname of the machine that wrote it
// and the project's selected target are all facts about the operator's own
// position, and none of them is evidence about a target. `ingest.ts` says the
// same at the point it stamps the row — nothing but the writer's own target, the
// extractor's host, or a command's target gives a row one — and this module
// reads that stamp rather than re-deriving it, so the two cannot disagree.
//
// The first version: one face. `classifyScope` is asked about the target as a
// single string, which is all it takes today. T060 replaces the body with the
// name/address rules (FR-101) for projects that distinguish the two faces. Until T060, a project with no allow-list is
// `unconfirmed` here and `in_scope` in `classifyScope`; that difference is the
// point of this file, not an oversight in it.

import { operationKey } from '../activity-projection'
import { classifyScope, classifyScopeFaces, isAddressSubject, normalizeSubject, type ScopePolicy } from '../scope-evaluator'
import type { TargetVia } from '../ingest/stamp'
import type { JudgingData } from './judging-row'

/** How the row got the target it is classified by (FR-022 items 1 and 2). */
export type TargetBasis = 'explicit' | 'operator-selected' | 'extracted' | 'command' | 'session-command'

export type TargetRelation =
  | { relation: 'in-scope'; target: string; basis: TargetBasis; matchedBy: string }
  | { relation: 'out-of-scope'; target: string; basis: TargetBasis; excludedBy?: string }
  // `scope-then-unknown`: delivering by the scope at the time (FR-118), the
  // scope then cannot be told (`scope-history.ts`).
  | { relation: 'unconfirmed'; target: string; basis: TargetBasis; why: 'no-scope' | 'name-address-unconfirmed' | 'scope-then-unknown' }
  | { relation: 'conflict'; name: string; address: string; basis: TargetBasis }
  | { relation: 'no-target'; why: 'none' | 'not-understood' }

/** The part of a stored row this module reads. A RedLogEvent satisfies it.
 *  `data`'s keys are listed in `judging-row.ts`, and reading another one does
 *  not compile. */
export interface TargetRow { id: string; agentType?: string; targetId: string | null; data: JudgingData }

/** The row a derived row was made from, by id; undefined when the caller does not have it. */
export type SourceLookup = (id: string) => TargetRow | undefined

/** The five values `_ingest.target_via` can hold, as a record so the compiler
 *  fails if `TargetVia` grows a sixth and this runtime check is left behind. */
const VIAS: Record<TargetVia, true> = {
  explicit: true,
  'operator-selected': true,
  extracted: true,
  command: true,
  none: true
}

/** `DERIVED.producer` in `../ingest/stamp`. Spelled here rather than imported
 *  because that module imports the database, and this one reads a row and
 *  nothing else. */
const DERIVED_PRODUCER = 'derived'

type Determination =
  | { kind: 'target'; target: string; basis: TargetBasis }
  | { kind: 'no-target'; why: 'none' | 'not-understood' }

/** The answer from this row's own fields (FR-022 items 1 and 2). A row this
 *  code does not understand has no determined target: it is never guessed from
 *  `targetId` alone, because an unknown row is asked about, not assumed
 *  (FR-112). */
function fromFields(row: TargetRow): Determination {
  const stamp = row.data._ingest
  if (stamp === null || typeof stamp !== 'object' || Array.isArray(stamp)) return { kind: 'no-target', why: 'not-understood' }
  const via = (stamp as Record<string, unknown>).target_via
  if (typeof via !== 'string' || !Object.prototype.hasOwnProperty.call(VIAS, via)) return { kind: 'no-target', why: 'not-understood' }
  if (via === 'none') return { kind: 'no-target', why: 'none' }
  // A via this code understands and no target on the row: nothing is unknown
  // about the row, it simply has no target.
  const target = (typeof row.data.target_name === 'string' && normalizeSubject(row.data.target_name))
    || (typeof row.targetId === 'string' ? row.targetId.trim() : '')
  if (!target) return { kind: 'no-target', why: 'none' }
  const session = row.agentType === 'shell' && (row.data.subtype === 'session_output' || row.data.subtype === 'session_end')
  const basis: TargetBasis = via === 'command' && session ? 'session-command' : via as TargetBasis
  return { kind: 'target', target, basis }
}

/** Whether the pipeline made this row from another one (FR-022 item 5): the
 *  `derived` producer, which `ingest.ts` stamps on every companion. */
export function isDerivedRow(row: TargetRow): boolean {
  const stamp = row.data._ingest
  if (stamp === null || typeof stamp !== 'object' || Array.isArray(stamp)) return false
  return (stamp as Record<string, unknown>).producer === DERIVED_PRODUCER
}

/** The row a derived row was made from, when the caller can supply it. */
function sourceRow(row: TargetRow, sourceOf?: SourceLookup): TargetRow | undefined {
  if (!isDerivedRow(row)) return undefined
  const causes = row.data._causes
  if (!Array.isArray(causes) || typeof causes[0] !== 'string') return undefined
  return sourceOf?.(causes[0])
}

function determine(row: TargetRow, sourceOf?: SourceLookup): Determination {
  // A row from a remote hook (`_ingest.producer` `remote:<name>`) needs no
  // branch of its own: the remote machine is the operator's own, so its name is
  // never read as a target and only the row's own fields can give one
  // (FR-022 item 6).
  //
  // A derived row takes its source row's answer (FR-022 item 5). The source is
  // read from its own fields and never asked for its own source, so a chain of
  // derivations cannot loop and a second hop cannot happen.
  const source = sourceRow(row, sourceOf)
  if (source) return fromFields(source)
  return fromFields(row)
}

/** The target this row provably has, or null. A derived row answers with its
 *  source's target when the caller can supply that row (FR-022 item 5). */
export function determinedTarget(row: TargetRow, sourceOf?: SourceLookup): { target: string; basis: TargetBasis } | null {
  const d = determine(row, sourceOf)
  return d.kind === 'target' ? { target: d.target, basis: d.basis } : null
}

/** Where the row's determined target stands in the scope (FR-021).
 *
 *  A project with no allow-list is `unconfirmed`, not in scope. `classifyScope`
 *  answers `no-scope` with distance `in_scope`, which the investigation filter
 *  reads as "nothing is out of scope here" — true for a filter, false for
 *  delivery, where a target nobody has declared anything about is asked about
 *  (FR-112 item 1). A declared exclusion is out of scope: the operator already
 *  said so (FR-021). */
export function classifyTarget(row: TargetRow, scope: ScopePolicy, sourceOf?: SourceLookup): TargetRelation {
  const d = determine(row, sourceOf)
  if (d.kind === 'no-target') return { relation: 'no-target', why: d.why }

  const fields = sourceRow(row, sourceOf)?.data ?? row.data
  const recorded = typeof fields.target_name === 'string' ? normalizeSubject(fields.target_name) : ''
  if (recorded) {
    const literalAddress = isAddressSubject(recorded) ? recorded : undefined
    const name = literalAddress === undefined ? recorded : undefined
    const direct = fields.server_addr_via === 'direct' && typeof fields.server_addr === 'string'
      && isAddressSubject(fields.server_addr) ? normalizeSubject(fields.server_addr) : undefined
    // A connection through an upstream proxy only has evidence for the
    // address typed into the request itself, never for the proxy's peer.
    const address = direct ?? literalAddress
    const faces = classifyScopeFaces(name, address, scope)
    const item = { target: name ?? address ?? d.target, basis: d.basis }
    if (faces.status === 'conflict') return { relation: 'conflict', name: faces.name, address: faces.address, basis: d.basis }
    if (faces.status === 'in-scope') return { relation: 'in-scope', ...item, matchedBy: faces.matchedBy }
    if (faces.status === 'excluded') return { relation: 'out-of-scope', ...item, excludedBy: faces.matchedBy }
    if (faces.status === 'out-of-scope') return { relation: 'out-of-scope', ...item }
    return { relation: 'unconfirmed', ...item, why: faces.status === 'no-scope' ? 'no-scope' : 'name-address-unconfirmed' }
  }

  const c = classifyScope(d.target, scope)
  if (c.status === 'in-scope') return { relation: 'in-scope', target: d.target, basis: d.basis, matchedBy: c.matchedBy as string }
  if (c.status === 'excluded') return { relation: 'out-of-scope', target: d.target, basis: d.basis, excludedBy: c.matchedBy as string }
  if (c.status === 'no-scope') return { relation: 'unconfirmed', target: d.target, basis: d.basis, why: 'no-scope' }
  return { relation: 'out-of-scope', target: d.target, basis: d.basis }
}


/** A response can establish its connection's peer after a request row has
 * landed. Use the confirmed evidence across that HTTP exchange at the same
 * delivery snapshot. Keep the most restrictive decision if peers differ. */
export function resolveRecordedTargets(scope: ScopePolicy, rows: readonly (TargetRow & { agentType: string; engagementId: string; sessionId: string })[]) {
  const rank: Record<TargetRelation['relation'], number> = {
    'conflict': 5, 'out-of-scope': 4, 'unconfirmed': 3, 'in-scope': 2, 'no-target': 1
  }
  const paired = new Map<string, TargetRelation>()
  for (const row of rows) {
    if (row.data.server_addr_via !== 'direct' || typeof row.data.server_addr !== 'string'
      || typeof row.data.target_name !== 'string' || !isAddressSubject(row.data.server_addr)) continue
    const key = operationKey(row)
    if (!key.startsWith('["act1","http",')) continue
    const next = classifyTarget(row, scope)
    const current = paired.get(key)
    if (!current || rank[next.relation] > rank[current.relation]) paired.set(key, next)
  }
  return (row: (typeof rows)[number]): TargetRelation => {
    if (paired.size > 0 && typeof row.data.flow_id === 'string') {
      const confirmed = paired.get(operationKey(row))
      if (confirmed) return confirmed
    }
    return classifyTarget(row, scope)
  }
}
