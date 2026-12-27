// A row's delivery state: deliver, withhold, or ask (Spec 077 FR-001, FR-004,
// FR-008, FR-021, FR-022).
//
// Two questions, answered in this order. What do the operator's marks say about
// this row (`resolveMarks`, then `effectOn`)? And if they say nothing, where
// does the row's own target stand in the frozen scope of this export
// (`scopeState`)? `ownState` puts the two in FR-004's order, and `deliveryOf`
// adds the two things that are not a row's own business: a derived row takes its
// source's answer (FR-022 item 5, spec Edge Cases), and a mark's amendment takes
// the answer of the mark it amends (FR-021's last row, S45).
//
// ── A mark is about an operation, not a row (FR-008) ───────────────────────
//
// A withhold is a statement about a shell command, an HTTP exchange or an AI
// tool call, and the operator pressed it on one of that operation's rows. So
// marks are resolved per operation: the marks that touch an operation are
// collected, the latest of them is the only one in effect, and its decision is
// applied to the operation's rows. `clear` withdraws and nothing looks back
// past it (FR-004 (2) as amended by S18) — the earlier `withhold` does not come
// back when the projection is rebuilt, because it is not consulted at all.
//
// `deliver` is the one decision that does not spread: it applies to the rows
// its selector covers and to no others. The asymmetry is deliberate. Withholding
// one row too many is a conservative mistake; delivering one row too many is a
// leak.
//
// ── "Latest" is `order`, never time ────────────────────────────────────────
//
// A mark's position in the chain is the only order there is (FR-004, S19):
// timestamps can tie or run backwards with a source's clock, and the array the
// caller passes may be in any order at all. `order` is what this module reads.
//
// Nothing here opens the database, reads a clock, or keeps module state.

import { activityClassification, isScopeVerdict } from '../activity-projection'
import type { ScopePolicy } from '../scope-evaluator'
import { isScopeClearedRecord } from '../scope-observation-standing'
import { tunnelsInCommand } from '../tunnel-command'
import { candidateRows, compileSelector, indexRows, isContentFreeGapRow, isDeliveryAudit, isMarkerOrSystem, isSigningKeyChange, isMarkerRow, isSystemRow, type Coverage, type ParsedMark, type SelectorRow } from './selectors'
import { classifyTarget, isDerivedRow, type TargetRow } from './target'
import type { RuleDecision } from './rules'
import { kindOf } from '../kinds/registry'

/** FR-001's three states. `deliver()` turns `ask` into `unanswered`. */
export type DeliveryState =
  | { state: 'deliver'; reason: 'in-scope' | 'answer' | 'rule' | 'included-this-export' }
  | { state: 'withhold'; reason: 'operator-excluded' | 'out-of-scope' | 'cleared' }
  /** An automatic screenshot nobody picked (`isAutomaticScreenshot`). The reason
   *  is the operator's: they turned the capture on, and those frames stay local
   *  unless picked. The flag lets the summary count them on their own; a stub
   *  carries the reason alone. */
  | { state: 'withhold'; reason: 'operator-excluded'; automatic: true }
  | { state: 'ask'; reason: 'undetermined' }
  | { state: 'ask'; reason: 'target-conflict'; name: string; address: string }
  | Extract<RuleDecision, { state: 'ask' }>

/** A stored row, as much of it as this module reads. A RedLogEvent satisfies it. */
export type DeliveryRow = TargetRow & SelectorRow & { createdAt?: number }

/** What the marks say about one row, before rules and scope are asked. */
export type MarkEffect = 'withhold' | 'deliver' | 'ask' | 'none'

/** What the marks could not be read as, for the reading service's `health()`
 *  (spec Edge Cases: an app that meets data it does not understand counts it and
 *  carries on). */
export interface MarkSummary {
  /** Marks with `understood === false`. */
  marksNotUnderstood: number
  /** Of those, the ones whose selector is null: nothing is known about what
   *  they cover, so the operations they may cover are asked about. */
  selectorsNotUnderstood: number
  /** Marks whose selector answered `cannot-tell` for at least one row. */
  selectorsUnresolvable: number
}

export interface MarkResolution {
  effectOn(row: DeliveryRow): MarkEffect
  /** The mark in effect on this row is the pick `delivery:setExcluded` writes:
   *  a `deliver` mark with reason `pick` naming this one row by id, in no
   *  batch (owner ruling 2026-12-25 §3). A mark over a producer, terminal,
   *  host, time range or several ids covers rows nobody looked at one by one,
   *  and an `answer` is a question group's, so neither counts. Absent reads as
   *  false. */
  pickedOne?(row: DeliveryRow): boolean
  summary: MarkSummary
}

export interface DeliveryContext {
  /** The frozen scope snapshot of this export. */
  scope: ScopePolicy
  /** The request's "include out of scope this time" (FR-004, R9). */
  includeOutOfScope: boolean
  /** FR-004 (1): the operator cleared this row's content. */
  isCleared: (id: string) => boolean
  marks: MarkResolution
  ruleOf?: (id: string) => RuleDecision | undefined
  targetOf?: (row: DeliveryRow) => ReturnType<typeof classifyTarget>
  /** The row a derived row was made from. */
  sourceOf: (id: string) => DeliveryRow | undefined
  /** In a `picked` export, whether the operator pinned this row. A pin is a
   *  pick of an automatic screenshot; it changes nothing else. */
  isPinned?: (id: string) => boolean
}

/** A row's terminal, when it has one it can be asked about: an id is an id, and
 *  an empty one names nothing (as `selectors.ts` reads ids). */
function terminalOfRow(row: DeliveryRow): string | undefined {
  const terminal = row.data.terminalId
  return typeof terminal === 'string' && terminal !== '' ? terminal : undefined
}

/** The earliest row of an operation that has a terminal, by `timestamp` and then
 *  by `id` — the operation's terminal. A `command_output` chunk carries no
 *  `terminalId` (`hooks/redlog-relay.py` `_payload`), so a `terminal` selector
 *  would answer `does-not-cover` for it and a command marked by a time range
 *  would keep delivering its output (tasks T011, the slice 3b note). */
function operationTerminal(rows: readonly DeliveryRow[]): string | undefined {
  let best: DeliveryRow | undefined
  for (const row of rows) {
    if (terminalOfRow(row) === undefined) continue
    if (best === undefined || row.timestamp < best.timestamp
      || (row.timestamp === best.timestamp && row.id < best.id)) best = row
  }
  return best === undefined ? undefined : terminalOfRow(best)
}

/** The row a selector is asked about: the row itself when it has a terminal,
 *  otherwise a copy carrying its operation's terminal. Never the row that was
 *  given — a selector is a question, and asking it must not edit the evidence. */
function askedAbout(row: DeliveryRow, operationTerminalId: string | undefined): DeliveryRow {
  if (terminalOfRow(row) !== undefined || operationTerminalId === undefined) return row
  return { ...row, data: { ...row.data, terminalId: operationTerminalId } }
}

/** What the marks say about every row of `rows` (FR-008).
 *
 *  `rows` is every row the caller will ask about, together with every other row
 *  of their operations: a mark is resolved per operation, so the rows of an
 *  operation must arrive together or the answer depends on which rows the
 *  caller happened to have.
 *
 *  A selector that names rows, flows or a command is asked only about those
 *  rows; a selector bounded by time (`terminal`, `ai_session`, `producer`,
 *  `host`) is asked about every row. FR-005's projection replaces this
 *  function. */
export function resolveMarks(marks: readonly ParsedMark[], rows: readonly DeliveryRow[]): MarkResolution {
  // 1. The rows of each operation.
  const index = indexRows(rows)
  const operations = index.byOperation
  const keyOf = new Map<DeliveryRow, string>()
  // Two rows may share an id; the answer recorded for an id is the one its last
  // row gave, in the order the rows of the operations are walked.
  const lastOfId = new Map<string, DeliveryRow>()
  for (const [key, list] of operations) {
    for (const row of list) {
      keyOf.set(row, key)
      lastOfId.set(row.id, row)
    }
  }

  // 2. Each operation's terminal, and the row each selector will be asked about.
  const terminals = new Map<string, string | undefined>()
  for (const [key, list] of operations) terminals.set(key, operationTerminal(list))

  /** The mark in effect for one operation, its position in the chain, what it
   *  answered for each of the operation's rows, and whether any of them was
   *  `cannot-tell`. */
  interface InEffect { mark: ParsedMark; order: number; covers: Map<string, Coverage>; cannotTell: boolean }
  const inEffect = new Map<string, InEffect>()

  let marksNotUnderstood = 0
  let selectorsNotUnderstood = 0
  let selectorsUnresolvable = 0

  for (const mark of marks) {
    // The two fields a mark carries whichever way it was read: its position in
    // the chain, and the selector it named (which may be none).
    const order = mark.understood ? mark.mark.order : mark.order
    const selector = mark.understood ? mark.mark.selector : mark.selector
    if (!mark.understood) marksNotUnderstood++

    // 3a. A selector this code cannot read at all. Nothing is known about what
    //     it covers, and a row an unreadable mark may cover is asked about, not
    //     delivered — so it touches every operation that is not a marker's or a
    //     `system:*` row's own (only an id selector may cover those).
    if (selector === null) {
      selectorsNotUnderstood++
      for (const [key, list] of operations) {
        if (list.every(isMarkerOrSystem)) continue
        const current = inEffect.get(key)
        if (current === undefined || order > current.order) {
          inEffect.set(key, { mark, order, covers: new Map(), cannotTell: false })
        }
      }
      continue
    }

    // 3b. A selector that can be asked. It touches an operation when at least
    //     one row of that operation does not answer `does-not-cover`.
    const covers = compileSelector(selector)
    const coverage = new Map<string, Coverage>()
    const touched = new Set<string>()
    let anyCannotTell = false
    for (const row of candidateRows(selector, index)) {
      const key = keyOf.get(row)!
      const answer = covers(askedAbout(row, terminals.get(key)))
      if (answer === 'does-not-cover') continue
      if (answer === 'cannot-tell') anyCannotTell = true
      touched.add(key)
      // Sparse: a missing entry reads as `does-not-cover`. Only the row that is
      // last for its id writes, as it did when every row wrote.
      if (lastOfId.get(row.id) === row) coverage.set(row.id, answer)
    }
    if (anyCannotTell) selectorsUnresolvable++
    for (const key of touched) {
      const current = inEffect.get(key)
      if (current === undefined || order > current.order) {
        inEffect.set(key, {
          mark, order, covers: coverage,
          cannotTell: operations.get(key)!.some((row) => coverage.get(row.id) === 'cannot-tell')
        })
      }
    }
  }

  // 4. The effect of the one mark in effect, per row of each operation.
  const effectById = new Map<string, MarkEffect>()
  const pickedIds = new Set<string>()
  for (const [key, list] of operations) {
    const effective = inEffect.get(key)
    if (effective === undefined) {
      for (const row of list) effectById.set(row.id, 'none')
      continue
    }
    const { mark, covers, cannotTell } = effective
    // A mark this code could not read, or one whose selector could not be
    // resolved for a row of this operation, is asked about — whatever its
    // decision says, including `clear`. A selector that cannot be resolved must
    // not be read as "no such mark" (spec Edge Cases, S18).
    if (!mark.understood || cannotTell) {
      for (const row of list) effectById.set(row.id, 'ask')
      continue
    }
    const decision = mark.mark.decision
    if (decision === 'withhold') {
      // Every row of the operation, including the ones it does not cover.
      for (const row of list) effectById.set(row.id, 'withhold')
    } else if (decision === 'clear') {
      for (const row of list) effectById.set(row.id, 'none')
    } else {
      // `deliver` applies to the rows it covers, and does not spread.
      for (const row of list) effectById.set(row.id, covers.get(row.id) === 'covers' ? 'deliver' : 'none')
      // A pick is the one shape `delivery:setExcluded` writes: reason `pick`,
      // one id, no batch. A question-group answer written before #319, when
      // an automatic frame could be asked about, has reason `answer` and is
      // not one, whatever it covers (security review of 655eecd9, M1).
      const sel = mark.mark.selector
      if (mark.mark.reason === 'pick' && sel?.t === 'ids' && sel.ids.length === 1 && sel.batch === undefined) {
        for (const row of list) if (covers.get(row.id) === 'covers') pickedIds.add(row.id)
      }
    }
  }

  return {
    effectOn(row) {
      // 5. A row this resolution has not seen is never delivered on its say-so.
      return effectById.get(row.id) ?? 'ask'
    },
    pickedOne(row) { return pickedIds.has(row.id) && effectById.get(row.id) === 'deliver' },
    summary: { marksNotUnderstood, selectorsNotUnderstood, selectorsUnresolvable }
  }
}

/** FR-022 item 4 (S9, T061): a recorded command that sets up a pivot — `ssh -D`,
 *  `sshuttle -r`, `chisel client`, a ligolo-ng agent's `-connect`. Read by the
 *  tunnel reader the Timeline uses (`tunnelsInCommand`), in the row's own shell
 *  syntax, so a line it refuses, or reads as no such tunnel, is not one. */
function isRecordedPivotSetup(row: DeliveryRow): boolean {
  const classification = activityClassification(row)
  if (classification.action !== 'command' || classification.provider !== null) return false
  return tunnelsInCommand(row.data.command, row.data.shell).some((t) =>
    (t.tool === 'ssh' && t.kind === 'dynamic')
    || (t.tool === 'ligolo-ng' && t.kind === 'agent' && t.via !== null)
    || t.tool === 'sshuttle'
    || (t.tool === 'chisel' && t.via !== null))
}

/** FR-021: where the row's own target stands in the frozen scope.
 *
 *  `systemPass` is the table's last row: a marker or a `system:*` row is
 *  delivered whatever its target. A derived row with no source is judged with
 *  `systemPass` false: a scope verdict names the host it is about, and it must
 *  not pass as "a system row is delivered" (spec S22).
 *
 *  `classifyTarget` is called without its source lookup on purpose. This module
 *  decides what a derived row inherits (`deliveryOf`); leaving that to
 *  `target.ts` as well would be two answers to one question. */
function scopeState(row: DeliveryRow, systemPass: boolean, context: DeliveryContext): DeliveryState {
  if (systemPass && isMarkerOrSystem(row)) return { state: 'deliver', reason: 'in-scope' }

  const relation = context.targetOf?.(row) ?? classifyTarget(row, context.scope)
  if (relation.relation === 'conflict') return { state: 'ask', reason: 'target-conflict', name: relation.name, address: relation.address }
  if (relation.relation === 'in-scope') return { state: 'deliver', reason: 'in-scope' }
  if (relation.relation === 'out-of-scope') {
    // FR-021: these recorded activities still require an answer even when
    // the target is outside the allow-list or explicitly excluded.
    if (row.agentType === 'dns' || isRecordedPivotSetup(row)) return { state: 'ask', reason: 'undetermined' }
    return context.includeOutOfScope
      ? { state: 'deliver', reason: 'included-this-export' }
      : { state: 'withhold', reason: 'out-of-scope' }
  }
  // `unconfirmed` (a project with no allow-list) and `no-target` are both asked
  // about: unknown is neither in scope nor out of it (FR-112).
  return { state: 'ask', reason: 'undetermined' }
}

/** FR-004's order for one row, from its own fields: cleared, then the mark in
 *  effect, then the scope. */
function ownState(row: DeliveryRow, systemPass: boolean, context: DeliveryContext): DeliveryState {
  if (context.isCleared(row.id)) return { state: 'withhold', reason: 'cleared' }
  // Spec Edge Cases: marks and rule changes accompany delivered evidence.
  // An annotation cannot withhold an audit row even if it names its id.
  const effect = isDeliveryAudit(row) ? 'none' : context.marks.effectOn(row)
  if (effect === 'withhold') return { state: 'withhold', reason: 'operator-excluded' }
  // Owner ruling 2026-12-25 §3 (and on #319 for the old command and idle
  // captures): a frame nobody asked for leaves only when the operator picked
  // that one frame — a `deliver` mark naming its id. Not a
  // rule, not its target's scope, not "include out of scope this time", not
  // a mark over a producer, terminal, host or time range, and never `ask`
  // (a mark this build cannot read included), so answering a question group
  // cannot take it either. Checked before `ask` for that reason.
  if (isAutomaticScreenshot(row)) {
    // Or pinned, and this is the export of the pins (#322): the basket is
    // built one row at a time. Not under a mark the reader cannot resolve.
    const picked = effect === 'deliver' && context.marks.pickedOne?.(row) === true
    const pinned = effect !== 'ask' && context.isPinned?.(row.id) === true
    if (!picked && !pinned) {
      return { state: 'withhold', reason: 'operator-excluded', automatic: true }
    }
    // Picked. The pick says "this frame is evidence", not "deliver it past
    // the scope": a withhold rule and an out-of-scope target still hold it
    // back, as they would a manual screenshot. It is not asked about — the
    // pick is the answer, and asking again would ask for the same pick.
    const rule = context.ruleOf?.(row.id)
    if (rule?.state === 'withhold') return rule
    const relation = context.targetOf?.(row) ?? classifyTarget(row, context.scope)
    if (relation.relation === 'out-of-scope') {
      return context.includeOutOfScope
        ? { state: 'deliver', reason: 'included-this-export' }
        : { state: 'withhold', reason: 'out-of-scope' }
    }
    return { state: 'deliver', reason: 'answer' }
  }
  if (effect === 'ask') return { state: 'ask', reason: 'undetermined' }
  if (effect === 'deliver') return { state: 'deliver', reason: 'answer' }
  return context.ruleOf?.(row.id) ?? scopeState(row, systemPass, context)
}

/** The triggers of a screenshot someone asked for, and the only ones a
 *  standard export delivers without a pick (owner ruling on #319, 2026-12-25).
 *  An allowlist, so a trigger nobody listed here is excluded by default.
 *  Every value the app has written, from its git history:
 *  - `manual`: the shortcut, the palette, a marker
 *  - `paste`: a clipboard image
 *  - `api`: `POST /api/screenshot`
 *  - `periodic`: the timer (this change, and before 2026-11-18)
 *  - `command`, `idle`: on command end and on idle, before 2026-11-18
 *  - `mcp`: the app-hosted MCP server, 2026-07-28 to 2026-08-23 (an agent's
 *    request, not the operator's) */
export const DELIBERATE_SCREENSHOT_TRIGGERS: readonly string[] = ['manual', 'paste', 'api']

/** A file the screenshot agent wrote for a trigger outside
 *  `DELIBERATE_SCREENSHOT_TRIGGERS` (it names every file `<ts>_<trigger>.jpg`
 *  or `<ts>_<trigger>-<n>.jpg`, `<ts>` an ISO time with `:` and `.` as `-`).
 *  Owner ruling 2026-12-25 §3 and on #319: such a file leaves only with a
 *  delivered row that names it, never as an unattributed file — one written
 *  after the export's snapshot, or left by a crash between the write and the
 *  row, has no row that delivers it. A name of that shape with an unknown
 *  trigger is excluded too; a name of another shape is not the agent's and is
 *  judged as before. */
export function isAutomaticShotFile(name: string): boolean {
  const m = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_([a-z]+)(-\d+)?\.jpg$/.exec(name)
  return m !== null && !DELIBERATE_SCREENSHOT_TRIGGERS.includes(m[1])
}

/** A screenshot nobody asked for: a file name `isAutomaticShotFile` knows, or
 *  a trigger outside
 *  `DELIBERATE_SCREENSHOT_TRIGGERS`, anything that is not a string included.
 *  A row with no trigger at all is judged as before: every revision of the
 *  app's writer stores one (from 158600f0 on), so such a row was posted by an
 *  outside tool to `POST /api/events`, the same act as `api`. */
export function isAutomaticScreenshot(row: DeliveryRow): boolean {
  if (kindOf(row)?.export.attachment !== 'screenshot') return false
  // The file's name is the agent's and outweighs the row's own trigger, so a
  // row that says `manual` over a periodic file cannot deliver it (security
  // review of 655eecd9, Low 4).
  for (const v of [row.data.filename, row.data.filePath]) {
    if (typeof v === 'string' && isAutomaticShotFile(v.split(/[\\/]/).pop() ?? '')) return true
  }
  if (row.data.trigger === undefined || row.data.trigger === null) return false
  return !(typeof row.data.trigger === 'string' && DELIBERATE_SCREENSHOT_TRIGGERS.includes(row.data.trigger))
}

/** A derived row: one the pipeline made from another (a companion, a loot row),
 *  or a scope verdict — which a recompute writes with the `in-process` producer
 *  (`src/core/scope-recompute-run.ts:291–312`), so the producer alone does not
 *  find it. */
function isDerived(row: DeliveryRow): boolean {
  return isDerivedRow(row) || isScopeVerdict(row)
}

/** A `system:scope_cleared` row: the recompute withdrawing a violation. It
 *  names the host whose flag was withdrawn (`target`, `description`), so it
 *  goes with that host — delivered in scope, withheld out of it, included when
 *  this export includes out-of-scope rows — and not with the `system:*` rows
 *  that always leave. Ruling 24 (spec 077 Q21). The violation it withdraws
 *  already goes with its source command, as a derived row. */
function isScopeCleared(row: DeliveryRow): boolean {
  return isSystemRow(row) && isScopeClearedRecord(row.data)
}

/** The row a derived row was made from, when it has one this module may follow:
 *  `_causes[0]` names a row the caller can supply, and that row is not a marker
 *  or a `system:*` row. */
function sourceOf(row: DeliveryRow, context: DeliveryContext): DeliveryRow | undefined {
  const causes = row.data._causes
  if (!Array.isArray(causes) || typeof causes[0] !== 'string') return undefined
  const source = context.sourceOf(causes[0])
  if (source === undefined || isMarkerOrSystem(source)) return undefined
  return source
}

/** A mark's amendment: a `marker` row of subtype `amended`, which
 *  `marker-amend.ts` writes when the operator changes a mark's title or notes. */
function isAmendment(row: DeliveryRow): boolean {
  return isMarkerRow(row) && row.data.subtype === 'amended'
}

/** The mark an amendment amends, when this module may follow it: `_causes[0]`
 *  names a row the caller can supply, and that row is a `marker` that is not
 *  itself an amendment. `_causes[0]`, not `markerId`: `JudgingData` carries the
 *  first and not the second. One hop — the mark is never asked for its source. */
function markOf(amendment: DeliveryRow, context: DeliveryContext): DeliveryRow | undefined {
  const causes = amendment.data._causes
  if (!Array.isArray(causes) || typeof causes[0] !== 'string') return undefined
  const mark = context.sourceOf(causes[0])
  if (mark === undefined || !isMarkerRow(mark) || isAmendment(mark)) return undefined
  return mark
}

/** A mark's amendment goes with the mark it amends (spec S45, ruling 36).
 *
 *  FR-021's last row delivers a marker whatever its target, and a delivery mark
 *  covers a marker only through an id selector that names the original row. The
 *  amendment is another `marker` row, so without this a mark that was withheld
 *  and then amended would deliver its new title and notes. The order is the
 *  derived row's: the amendment's own clearing and withhold first, then the
 *  mark's clearing and withhold (a `deliver` on the amendment does not overrule
 *  them), then the amendment's own `ask` and `deliver`, then the mark's own
 *  state. A mark that cannot be found is asked about, never "a marker is
 *  delivered". */
function amendmentState(amendment: DeliveryRow, context: DeliveryContext): DeliveryState {
  if (context.isCleared(amendment.id)) return { state: 'withhold', reason: 'cleared' }
  const own = context.marks.effectOn(amendment)
  if (own === 'withhold') return { state: 'withhold', reason: 'operator-excluded' }
  const mark = markOf(amendment, context)
  if (mark === undefined) return { state: 'ask', reason: 'undetermined' }
  if (context.isCleared(mark.id)) return { state: 'withhold', reason: 'cleared' }
  if (context.marks.effectOn(mark) === 'withhold') return { state: 'withhold', reason: 'operator-excluded' }
  if (own === 'ask') return { state: 'ask', reason: 'undetermined' }
  if (own === 'deliver') return { state: 'deliver', reason: 'answer' }
  return ownState(mark, true, context)
}

/** FR-001's state for one row (FR-004, FR-008, FR-021, FR-022).
 *
 *  A mark's amendment goes with its mark (`amendmentState`). A derived row
 *  takes its source's answer, one hop only: the source is asked for its own
 *  fields and never for *its* source, so a chain of derivations cannot loop.
 *  The order is FR-004's, with the source's `withhold` placed before this row's
 *  own `ask` and `deliver` — a command that is withheld takes its derived rows
 *  with it (US3 scenario 3), and a `deliver` on the derived row does not
 *  overrule it. The order for a derived row is the coordinator's
 *  reading, recorded as spec S22; the spec's own text says only that a derived
 *  row has its source's state. */
export function deliveryOf(row: DeliveryRow, context: DeliveryContext): DeliveryState {
  // Spec 073 FR-039: without the signing-key change the verifiers cannot tell
  // which key signed the rows after it, so a stub in its place fails every one
  // of them. Here and not in ownState, which is also asked about a derived
  // row's source: a row derived from a key change gets no pass from it.
  if (isSigningKeyChange(row)) return { state: 'deliver', reason: 'in-scope' }
  // #4: a content-free capture gap tells the recipient "not recording here";
  // no scope, mark or clearing takes it out.
  if (isContentFreeGapRow(row)) return { state: 'deliver', reason: 'in-scope' }
  if (isAmendment(row)) return amendmentState(row, context)
  if (!isDerived(row)) return ownState(row, !isScopeCleared(row), context)

  const source = sourceOf(row, context)
  // No source: judged by its own target, and never as "a system row is
  // delivered" — a verdict row names the host it is about.
  if (source === undefined) return ownState(row, false, context)

  if (context.isCleared(row.id)) return { state: 'withhold', reason: 'cleared' }
  const own = context.marks.effectOn(row)
  if (own === 'withhold') return { state: 'withhold', reason: 'operator-excluded' }
  if (context.marks.effectOn(source) === 'withhold') return { state: 'withhold', reason: 'operator-excluded' }
  if (own === 'ask') return { state: 'ask', reason: 'undetermined' }
  if (own === 'deliver') return { state: 'deliver', reason: 'answer' }
  return ownState(source, false, context)
}
