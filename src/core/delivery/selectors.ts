// A delivery mark's selector, and what it covers (Spec 077 FR-002, FR-003,
// FR-008; plan 「資料形狀」, D32).
//
// A mark is a decision plus a selector: the decision says deliver, withhold or
// clear, and the selector says which rows it is about. This module reads both
// out of stored data and answers, for one row, whether a selector covers it.
// It is pure: no database, no file system, no clock, no module state. What a
// mark MEANS — the priority order of FR-004 and how marks resolve per operation
// — is `deliveryOf`'s business, which is the next slice.
//
// Three answers, not two. `cannot-tell` exists because a selector this code
// cannot resolve must not be read as "no such mark": a `host` selector stores
// `sha256(salt ‖ normalised host)` and the salt (plan D30) does not exist yet,
// so every `host` selector is unresolvable today. A row it might cover is asked
// about (spec Edge Cases, S18), never quietly delivered.
//
// ── Markers and `system:*` rows ─────────────────────────────────────────────
//
// Only an id selector may cover them: `ids` and `flow_ids` (spec Edge Cases
// 「只有 id 型選擇器能扣下它們」). The spec states that rule in terms of Spec
// 072's kind families — `signals` and `record` are the families a time-range
// selector is not allowed to reach — and that registry does not exist yet. Until
// it does, `isMarkerOrSystem` below is the rule: two `agentType` comparisons,
// written once. Spec 072's `KindFamily` field is what replaces them, and this
// file's tests name the two kinds so the replacement has something to check
// against.
// The rule is narrower than the spec's: a row of the `signals` or `record`
// family that is neither a marker nor `system:*` is covered by a time-range
// selector here, and which kinds those are is not known until Spec 072 assigns
// families.
//
// ── "It is an AI row" ──────────────────────────────────────────────────────
//
// Asked of `activityClassification(row).provider !== null`, never of
// `agentType`: `provider` is the AI tool's own name for an AI row and null for
// everything else, so the answer cannot drift from the Activity page's.

import { activityClassification, operationKey } from '../activity-projection'
import type { JudgingData } from './judging-row'
import { KEY_CHANGE_SUBTYPE, keyChangeShapeProblem } from '../signer-keys'
import { isContentFreeGap } from '../gap-contract'

// plan.md 「資料形狀」. Closed union.
export type Selector =
  | { t: 'ids'; ids: string[]; batch?: string; query?: string }
  | { t: 'command_id'; commandId: string }
  | { t: 'terminal'; terminalId: string; from: number; to: number | null }
  | { t: 'ai_session'; sessionId: string; from?: number; to?: number }
  | { t: 'flow_ids'; flowIds: string[] }
  | { t: 'producer'; producer: string; from: number; to: number | null }
  | { t: 'host'; hostSaltedSha256: string; from?: number; to?: number }

export type MarkDecision = 'withhold' | 'deliver' | 'clear'
/** `pick`: the operator picked one automatic screenshot for export
 *  (`delivery:setExcluded`, owner ruling 2026-12-25 §3). A build from before
 *  #319 does not know it, reads the mark as not understood, and asks about the
 *  row: it holds the frame back rather than sending it. */
export type MarkReason = 'operator-excluded' | 'answer' | 'pick'

/** A mark, as the state function will take it. `order` is the mark's position
 *  among the marks (larger is later); where it comes from is the caller's
 *  business, and this module never reads a clock or a database for it. */
export interface Mark { order: number; decision: MarkDecision; reason: MarkReason; selector: Selector; note?: string }

export type ParsedMark =
  | { understood: true; mark: Mark }
  | { understood: false; order: number; selector: Selector | null }

/** The part of a stored row this module reads. A RedLogEvent satisfies it.
 *  `data`'s keys are listed in `judging-row.ts`, and reading another one does
 *  not compile. */
export interface SelectorRow {
  id: string; timestamp: number; engagementId: string; sessionId: string
  agentType: string; data: JudgingData
}

export type Coverage = 'covers' | 'does-not-cover' | 'cannot-tell'

/** The keys each `t` may carry. A key the shape does not list is not
 *  understood: a selector with a field this code does not know cannot be
 *  assumed to mean what the known fields say. */
const SHAPES: Record<Selector['t'], readonly string[]> = {
  ids: ['t', 'ids', 'batch', 'query'],
  command_id: ['t', 'commandId'],
  terminal: ['t', 'terminalId', 'from', 'to'],
  ai_session: ['t', 'sessionId', 'from', 'to'],
  flow_ids: ['t', 'flowIds'],
  producer: ['t', 'producer', 'from', 'to'],
  host: ['t', 'hostSaltedSha256', 'from', 'to']
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value) as unknown
  return proto === Object.prototype || proto === null
}

/** A non-empty string: an id is an id, and an empty one names nothing. */
function isId(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** `from` / `to` when present and a finite number. `null` is allowed only where
 *  the type says so, which each branch below states. */
function bound(value: unknown): number | undefined | false {
  if (value === undefined) return undefined
  return isFiniteNumber(value) ? value : false
}

function idList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  return value.every(isId) ? [...(value as string[])] : null
}

/** 64 lowercase hex characters: `sha256`'s own spelling, and nothing else. */
const SALTED_HASH = /^[0-9a-f]{64}$/

/** A selector read from stored data, or null when it is not understood. Never
 *  throws, whatever it is given. The answer is a fresh object holding only the
 *  fields the shape lists — never `raw` itself. */
export function parseSelector(raw: unknown): Selector | null {
  if (!isPlainObject(raw)) return null
  const t = raw.t
  if (typeof t !== 'string' || !Object.prototype.hasOwnProperty.call(SHAPES, t)) return null
  const shape = SHAPES[t as Selector['t']]
  // Closed shape: an unknown key means this code cannot say what the selector
  // means, so it says so instead of guessing.
  if (Object.keys(raw).some((key) => !shape.includes(key))) return null

  switch (t as Selector['t']) {
    case 'ids': {
      const ids = idList(raw.ids)
      if (ids === null) return null
      if (raw.batch !== undefined && typeof raw.batch !== 'string') return null
      if (raw.query !== undefined && typeof raw.query !== 'string') return null
      return {
        t: 'ids', ids,
        ...(raw.batch === undefined ? {} : { batch: raw.batch as string }),
        ...(raw.query === undefined ? {} : { query: raw.query as string })
      }
    }
    case 'command_id':
      return isId(raw.commandId) ? { t: 'command_id', commandId: raw.commandId } : null
    case 'flow_ids': {
      const flowIds = idList(raw.flowIds)
      return flowIds === null ? null : { t: 'flow_ids', flowIds }
    }
    case 'terminal': {
      if (!isId(raw.terminalId)) return null
      // `from` and `to` are both required here; `to` may be `null`, which is
      // what a terminal that has not ended has.
      const from = bound(raw.from)
      const to = raw.to === null ? null : bound(raw.to)
      if (from === undefined || from === false || to === undefined || to === false) return null
      return { t: 'terminal', terminalId: raw.terminalId, from, to }
    }
    case 'producer': {
      if (!isId(raw.producer)) return null
      const from = bound(raw.from)
      const to = raw.to === null ? null : bound(raw.to)
      if (from === undefined || from === false || to === undefined || to === false) return null
      return { t: 'producer', producer: raw.producer, from, to }
    }
    case 'ai_session': {
      if (!isId(raw.sessionId)) return null
      const from = bound(raw.from), to = bound(raw.to)
      if (from === false || to === false) return null
      return {
        t: 'ai_session', sessionId: raw.sessionId,
        ...(from === undefined ? {} : { from }),
        ...(to === undefined ? {} : { to })
      }
    }
    case 'host': {
      if (typeof raw.hostSaltedSha256 !== 'string' || !SALTED_HASH.test(raw.hostSaltedSha256)) return null
      const from = bound(raw.from), to = bound(raw.to)
      if (from === false || to === false) return null
      return {
        t: 'host', hostSaltedSha256: raw.hostSaltedSha256,
        ...(from === undefined ? {} : { from }),
        ...(to === undefined ? {} : { to })
      }
    }
  }
  return null
}

/** A mark read from the `data` of a stored `system:delivery_mark` row, or the
 *  part of it that could be read. Never throws.
 *
 *  The envelope carries keys this module does not own — `subtype`, `_ingest`,
 *  `_causes` — so extra keys are accepted there; only the selector's own shape
 *  is closed. When the envelope is not understood the selector is still
 *  returned, because the next slice needs to know which rows a mark it could
 *  not read was about: rows covered by an ignored selector are asked about, not
 *  delivered (spec Edge Cases). */
export function parseMark(data: unknown, order: number): ParsedMark {
  const selector = isPlainObject(data) ? parseSelector(data.selector) : null
  if (!isPlainObject(data) || selector === null) return { understood: false, order, selector }
  const { v, decision, reason, note } = data
  if (v !== 1) return { understood: false, order, selector }
  if (!isDecision(decision)) return { understood: false, order, selector }
  if (!isReason(reason)) return { understood: false, order, selector }
  if (note !== undefined && typeof note !== 'string') return { understood: false, order, selector }
  return {
    understood: true,
    mark: {
      order, decision, reason, selector,
      ...(note === undefined ? {} : { note })
    }
  }
}

/** A `system:*` row. `isMarkerOrSystem` and `isDeliveryMark` ask it, and
 *  `state.ts` asks it of a `scope_cleared` row (ruling 24), so the comparison
 *  is written once. */
export function isSystemRow(row: SelectorRow): boolean {
  return row.agentType === 'system'
}

/** A `marker` row. `isMarkerOrSystem` asks it, and `state.ts` asks it of a
 *  mark's amendment and of the mark it amends (spec S45), so the comparison is
 *  written once. */
export function isMarkerRow(row: SelectorRow): boolean {
  return row.agentType === 'marker'
}

/** A marker or a `system:*` row: the two kinds only an id selector may cover.
 *  Spec 072's `KindFamily` replaces this; until that registry exists, these two
 *  comparisons are the rule. `state.ts` asks it too — of a derived row's
 *  source, and of a row a mark with no readable selector may cover — so it is
 *  exported. */
export function isMarkerOrSystem(row: SelectorRow): boolean {
  return isMarkerRow(row) || isSystemRow(row)
}

/** A `system:delivery_mark` row: the operator's decision itself. The reader
 *  (`marks.ts`) finds its rows with this, and `state.ts` uses it for the one
 *  rule about them: no mark changes a mark's own state. `agentType` is part of
 *  the question on purpose: an outside tool may post a `marker`, and a marker
 *  that carries this subtype is not a mark. */
export function isDeliveryMark(row: SelectorRow): boolean {
  return isSystemRow(row) && row.data.subtype === 'delivery_mark'
}

/** Spec 073 FR-039: a signing-key change. Every verifier moves the operator's
 *  key only at this row and reads it for what it says, so it is delivered
 *  whatever a mark, a rule or the scope would decide, and nothing rewrites it
 *  (`deliver.ts` maskDeliveredRow, `redact.ts` KIND_SUBTREE_ROOT_KEYS). It
 *  carries public keys, a fingerprint, a signature and a reason, no evidence;
 *  a row with any other field, or a reason no verifier knows, is not one. */
export function isSigningKeyChange(row: SelectorRow): boolean {
  return isSystemRow(row) && row.data.subtype === KEY_CHANGE_SUBTYPE
    && keyChangeShapeProblem(row.data as Record<string, unknown>) === null
}

/** #4, owner decision 2026-12-25: a capture gap is always exported, never
 *  scope-classified and never withheld by a mark. Only a row of exactly the
 *  gap contract's content-free shape (`gap-contract.ts`); any other gap row is
 *  judged like any other row. */
export function isContentFreeGapRow(row: SelectorRow): boolean {
  return isContentFreeGap(row.agentType, row.data)
}

/** Rule-change audit rows and marks accompany the evidence they describe. */
export function isDeliveryAudit(row: SelectorRow): boolean {
  return isDeliveryMark(row) || (isSystemRow(row) && row.data.subtype === 'delivery_rule')
}

/** `decision` and `reason` are read from stored data, so they are checked
 *  against the type's own members rather than a list kept beside it. */
function isDecision(value: unknown): value is MarkDecision {
  return value === 'withhold' || value === 'deliver' || value === 'clear'
}

function isReason(value: unknown): value is MarkReason {
  return value === 'operator-excluded' || value === 'answer' || value === 'pick'
}

/** The key `operationKey` gives every row of the command `commandId` names,
 *  asked of it rather than spelled again here: one answer to "which rows are one
 *  command". The row it is asked about is a stand-in that is certainly one of a
 *  command's rows — once `operationKey`'s arm is `command`, its key is
 *  `command_id` and nothing else, so the stand-in's other fields cannot change
 *  the answer. A scanner row that happens to carry the same `command_id` is not
 *  a command row, so it does not answer with this key. */
function commandKey(commandId: string): string {
  return operationKey({
    id: '', engagementId: 'stand-in', sessionId: 'stand-in',
    agentType: 'shell', data: { subtype: 'command_start', command_id: commandId, shell: 'sh', terminalId: 'stand-in' }
  })
}

/** Time bounds are on `row.timestamp` and are inclusive at both ends. A missing
 *  `from` or `to` and a `null` `to` are open, and a row that arrives late with
 *  its timestamp inside the bounds is covered like any other (spec Edge
 *  Cases). */
function insideBounds(bounds: { from?: number; to?: number | null }, timestamp: number): boolean {
  if (typeof bounds.from === 'number' && timestamp < bounds.from) return false
  if (typeof bounds.to === 'number' && timestamp > bounds.to) return false
  return true
}

/** What a selector covers, built once and asked per row. A mark with 5000 ids is
 *  asked about every row of a project, so the lists become `Set`s here and not
 *  on each call. */
export function compileSelector(selector: Selector): (row: SelectorRow) => Coverage {
  switch (selector.t) {
    case 'ids': {
      const ids = new Set(selector.ids)
      return (row) => (ids.has(row.id) ? 'covers' : 'does-not-cover')
    }
    case 'flow_ids': {
      const flowIds = new Set(selector.flowIds)
      return (row) => (typeof row.data.flow_id === 'string' && flowIds.has(row.data.flow_id) ? 'covers' : 'does-not-cover')
    }
    case 'command_id': {
      const key = commandKey(selector.commandId)
      return (row) => (operationKey(row) === key ? 'covers' : 'does-not-cover')
    }
    case 'terminal':
      return (row) => (isMarkerOrSystem(row) ? 'does-not-cover'
        : row.data.terminalId === selector.terminalId && insideBounds(selector, row.timestamp)
          ? 'covers' : 'does-not-cover')
    case 'ai_session':
      return (row) => (isMarkerOrSystem(row) || activityClassification(row).provider === null ? 'does-not-cover'
        : row.data.session_id === selector.sessionId && insideBounds(selector, row.timestamp)
          ? 'covers' : 'does-not-cover')
    case 'producer':
      return (row) => {
        if (isMarkerOrSystem(row)) return 'does-not-cover'
        const stamp = row.data._ingest
        const producer = isPlainObject(stamp) ? stamp.producer : undefined
        return producer === selector.producer && insideBounds(selector, row.timestamp) ? 'covers' : 'does-not-cover'
      }
    case 'host':
      // A `host` selector cannot be resolved in this slice: it stores
      // `sha256(salt ‖ normalised host)` and the salt (plan D30) does not exist
      // yet. A selector that cannot be resolved must not be read as "no such
      // mark" (spec Edge Cases, S18), so every row it might be about is
      // `cannot-tell`. That is wider than the spec's 「帶主機的列」, because
      // which field is "the host" is decided with the rules (T033); nothing
      // writes a `host` selector until then.
      return (row) => (isMarkerOrSystem(row) || !insideBounds(selector, row.timestamp) ? 'does-not-cover' : 'cannot-tell')
  }
}

/** The rows of one resolution, by the three fields a selector can name
 *  directly. Built once, read by every mark. */
export interface RowIndex<R extends SelectorRow> {
  all: readonly R[]
  byId: ReadonlyMap<string, readonly R[]>
  byFlowId: ReadonlyMap<string, readonly R[]>
  byOperation: ReadonlyMap<string, readonly R[]>
}

function pushTo<R>(map: Map<string, R[]>, key: string, row: R): void {
  const list = map.get(key)
  if (list === undefined) map.set(key, [row])
  else list.push(row)
}

/** Each map holds a list because nothing here assumes ids are unique. */
export function indexRows<R extends SelectorRow>(rows: readonly R[]): RowIndex<R> {
  const byId = new Map<string, R[]>()
  const byFlowId = new Map<string, R[]>()
  const byOperation = new Map<string, R[]>()
  for (const row of rows) {
    pushTo(byId, row.id, row)
    if (typeof row.data.flow_id === 'string') pushTo(byFlowId, row.data.flow_id, row)
    pushTo(byOperation, operationKey(row), row)
  }
  return { all: rows, byId, byFlowId, byOperation }
}

function rowsNamedBy<R extends SelectorRow>(keys: readonly string[], map: ReadonlyMap<string, readonly R[]>): R[] {
  const out: R[] = []
  for (const key of new Set(keys)) {
    const list = map.get(key)
    if (list !== undefined) out.push(...list)
  }
  return out
}

/** The rows a selector may answer anything but `does-not-cover` for. Never
 *  fewer than that; the selector itself is still asked about each of them.
 *  A selector bounded by time is about every row, so it gets every row. */
export function candidateRows<R extends SelectorRow>(selector: Selector, index: RowIndex<R>): Iterable<R> {
  switch (selector.t) {
    case 'ids':
      return rowsNamedBy(selector.ids, index.byId)
    case 'flow_ids':
      return rowsNamedBy(selector.flowIds, index.byFlowId)
    case 'command_id':
      return index.byOperation.get(commandKey(selector.commandId)) ?? []
    case 'terminal':
    case 'ai_session':
    case 'producer':
    case 'host':
      return index.all
  }
}
