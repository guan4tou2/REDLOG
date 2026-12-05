// The rows an answer about some asked rows can depend on (Spec 077 T016, slice
// D5b).
//
// `DeliveryRequest.snapshot` says what is enough: the rows asked for, the other
// rows of their operations, and the rows their derived rows were made from. The
// export keeps the whole project; an API read takes this smaller set, so a read
// of 100 rows does not walk a project of 60,000.
//
// ── The closure ───────────────────────────────────────────────────────────
//
//   (a) every row asked for;
//   (b) for each row of (a) whose `data._causes[0]` names a row, that row — one
//       hop, as `state.ts` `sourceOf` and `target.ts` `sourceRow` follow one hop
//       and never ask the source for its own source;
//   (c) every row that shares `operationKey` with a row of (a) or (b): marks are
//       resolved per operation (`resolveMarks`), and a derived row's answer
//       reads its source's mark effect, which is its source's operation.
//
// What reads the snapshot, and that each read stays inside this set, is listed
// in `.task-report.md` of the slice and pinned by
// `test/delivery/closure.property.test.ts`, which holds `deliver` over the
// closure equal to `deliver` over the whole project.
//
// The one thing it does NOT keep equal is `summary.marks.selectorsUnresolvable`,
// a count over every row of the snapshot (a `host` selector answers `cannot-tell`
// for each row inside its bounds). It is carried by the HAR file's delivery
// summary only, and the HAR route keeps the whole snapshot (`read-answer.ts`).
//
// Pure: the rows come through `lookup`; no database, no clock, no module state.

import { operationKey } from '../activity-projection'
import type { JudgingRow } from './judging-row'

/** The ids an operation's rows can be found by. A lookup may answer with more
 *  rows than share an operation with them (a looser key is fine); the closure
 *  keeps exactly the rows `operationKey` groups together. */
export interface OperationRefs {
  commandIds: string[]
  flowIds: string[]
  toolUseIds: string[]
}

export interface ClosureLookup {
  /** The rows with these ids. A row that is not there is not returned. */
  rowsById(ids: readonly string[]): JudgingRow[]
  /** Every row that carries one of these ids in `command_id`, `flow_id` or
   *  `tool_use_id`, at least; any extra rows are dropped by the closure. */
  rowsOfOperations(refs: OperationRefs): JudgingRow[]
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** The row (b) names: `data._causes[0]`, the one id the judging code follows. */
function sourceIdOf(row: JudgingRow): string | undefined {
  const causes = row.data._causes
  return Array.isArray(causes) ? stringOf(causes[0]) : undefined
}

/** The asked rows, their sources, and every row of their operations. In no
 *  particular order, and each id once. */
export function deliveryClosure(asked: readonly JudgingRow[], lookup: ClosureLookup): JudgingRow[] {
  const byId = new Map<string, JudgingRow>()
  for (const row of asked) byId.set(row.id, row)

  // (b)
  const wanted = new Set<string>()
  for (const row of asked) {
    const id = sourceIdOf(row)
    if (id !== undefined && !byId.has(id)) wanted.add(id)
  }
  if (wanted.size > 0) {
    for (const row of lookup.rowsById([...wanted])) byId.set(row.id, row)
  }

  // (c)
  const keys = new Set<string>()
  const refs: OperationRefs = { commandIds: [], flowIds: [], toolUseIds: [] }
  const seen = { command: new Set<string>(), flow: new Set<string>(), tool: new Set<string>() }
  for (const row of byId.values()) {
    keys.add(operationKey(row))
    const command = stringOf(row.data.command_id), flow = stringOf(row.data.flow_id), tool = stringOf(row.data.tool_use_id)
    if (command !== undefined && !seen.command.has(command)) { seen.command.add(command); refs.commandIds.push(command) }
    if (flow !== undefined && !seen.flow.has(flow)) { seen.flow.add(flow); refs.flowIds.push(flow) }
    if (tool !== undefined && !seen.tool.has(tool)) { seen.tool.add(tool); refs.toolUseIds.push(tool) }
  }
  if (refs.commandIds.length + refs.flowIds.length + refs.toolUseIds.length > 0) {
    for (const row of lookup.rowsOfOperations(refs)) {
      if (!byId.has(row.id) && keys.has(operationKey(row))) byId.set(row.id, row)
    }
  }
  return [...byId.values()]
}
