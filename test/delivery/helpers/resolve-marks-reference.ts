// The plain `resolveMarks`: one pass over every row for every mark, as it was
// before the row index. Kept as the oracle for `resolve-marks-equivalence.test.ts`.
// When FR-008's meaning changes, both versions change in the same commit.
//
// Copied from `git show HEAD:src/core/delivery/state.ts` (the version before
// slice 4c); only the names `resolveMarksReference` and the imports differ.

import { operationKey } from '../../../src/core/activity-projection'
import {
  compileSelector, isMarkerOrSystem,
  type Coverage, type ParsedMark
} from '../../../src/core/delivery/selectors'
import type { DeliveryRow, MarkEffect, MarkResolution } from '../../../src/core/delivery/state'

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
 *  One pass over the rows per mark, as FR-005's projection will replace it. */
export function resolveMarksReference(marks: readonly ParsedMark[], rows: readonly DeliveryRow[]): MarkResolution {
  // 1. The rows of each operation.
  const operations = new Map<string, DeliveryRow[]>()
  for (const row of rows) {
    const key = operationKey(row)
    const list = operations.get(key)
    if (list === undefined) operations.set(key, [row])
    else list.push(row)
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
    for (const [key, list] of operations) {
      let operationCannotTell = false
      for (const row of list) {
        const answer = covers(askedAbout(row, terminals.get(key)))
        if (answer === 'cannot-tell') operationCannotTell = true
        if (answer !== 'does-not-cover') touched.add(key)
        coverage.set(row.id, answer)
      }
      if (operationCannotTell) anyCannotTell = true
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
    }
  }

  return {
    effectOn(row) {
      // 5. A row this resolution has not seen is never delivered on its say-so.
      return effectById.get(row.id) ?? 'ask'
    },
    summary: { marksNotUnderstood, selectorsNotUnderstood, selectorsUnresolvable }
  }
}
