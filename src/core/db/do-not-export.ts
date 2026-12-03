import { getDB, getReadonlyDB } from './index'

// A shell command is two rows in `events` — `command_start` and `command_end`,
// same `data.command_id`, both carrying `data.command` — and its output is a
// third kind of row, `command_output`, written while it runs. The Timeline
// draws the pair as one mark anchored on the END row (the interval builder in
// the renderer's timeline lib). A mark is therefore a statement about the
// COMMAND, not about the row it was set on: the owner's ruling of 2026-12-03 is
// that both rows are left out of every export.
//
// Marking only the row the operator pressed on left the other one — with the
// command text on it — in every export, and a command marked while it ran had
// its `command_end` arrive afterwards unmarked.
//
// The output is not part of that ruling. Leaving out the output of a marked
// `command_end` was this function's rule before it, once the end row declared
// that output existed. The chunks are written during the run
// (hooks/redlog-relay.py, `_payload`) and only a `command_end` ever declares
// them, so a command marked while it ran exported what it had already printed,
// and one whose end never arrived (the shell was killed) kept exporting it.
// The chunks are therefore looked for whenever the marked row is a command
// row, without asking any row for a flag: the same rule, applied before the
// end arrives (docs/records/2026-12-03/DECISIONS.md §9 says who decided what).
//
// The table still stores the row the operator pressed on. Nothing new is
// stored and nothing goes on the hash chain: the command's other rows and its
// chunks are found by `data.command_id`, on idx_events_shell_command
// (db/index.ts), so this is one index seek per marked command, not a scan.
//
// The guard `json_type(...) = 'text'` is the id rule, not an index hint: an id
// is an id only when it is a JSON string, which is what db/stored-links.ts
// tests for too. The index applies because `= ?` on the indexed expression
// implies the index's own `IS NOT NULL`, which is how a partial index is
// matched; the plan is the same with the guard and without it.
//
// The key is `command_id` alone, as db/stored-links.ts and
// export-attachments.ts use it: rows that share an id are withheld together,
// which errs toward withholding.
//
// It covers `command_start`, `command_end` and `command_output` only. HTTP
// flows and derived rows (`loot`, `credential_use`, `scope_violation`) are not
// widened by this.

// Written once: the kind ratchet counts every literal kind comparison in `src/`,
// and both statements below ask the same question of the same two rows.
const SHELL_COMMAND_ROW = `agent_type = 'shell' AND subtype IN ('command_start', 'command_end')`
const COMMAND_ID_IS_TEXT = `json_type(data, '$.command_id') = 'text'`

/** The row the operator pressed on, when it is one of a command's two rows. */
const MARKED_COMMAND_ROW_SQL = `
  SELECT json_extract(data, '$.command_id') AS command_id
  FROM events
  WHERE id = ? AND ${SHELL_COMMAND_ROW} AND ${COMMAND_ID_IS_TEXT}`

/** Every row of the command `?` names. Shell rows are always in `events`
 *  (classifyTier, db/event-write.ts: only dns/scanner kinds are logged-tier). */
const COMMAND_ROWS_SQL = `
  SELECT id FROM events
  WHERE ${SHELL_COMMAND_ROW} AND json_extract(data, '$.command_id') = ? AND ${COMMAND_ID_IS_TEXT}`

/** A marked row, resolved: the command it belongs to, or the row on its own. */
interface MarkedCommand {
  /** Every row of the command, the marked row included. */
  rowIds: string[]
  /** The command's id, when the marked row is one of a command's rows. */
  commandId: string | null
}

/** The rows of the command `eventId` belongs to, itself included.
 *
 *  A row that is not a shell `command_start`/`command_end` with a text
 *  `command_id` is a command of one row: itself, and no output is looked for. */
function commandOf(eventId: string): MarkedCommand {
  const db = getReadonlyDB()
  const marked = db.prepare(MARKED_COMMAND_ROW_SQL).get(eventId) as { command_id: string | null } | undefined
  if (!marked?.command_id) return { rowIds: [eventId], commandId: null }
  const rows = db.prepare(COMMAND_ROWS_SQL).all(marked.command_id) as Array<{ id: string }>
  return { rowIds: rows.map((row) => row.id), commandId: marked.command_id }
}

/** The output of a marked command: rows of its own, with ids nobody flagged.
 *  Leaving them out of the set would export the very text the operator kept
 *  out. Every chunk of the command is taken, whether or not any row of it says
 *  more is coming: a foreground chunk is written during the run, and no row of
 *  a running command declares it. */
function outputChunksOf(commandId: string): string[] {
  const db = getReadonlyDB()
  const chunks: string[] = []
  for (const table of ['events', 'events_logged']) {
    const rows = db.prepare(
      `SELECT id FROM ${table} WHERE agent_type = 'shell' AND subtype = 'command_output'
         AND json_extract(data, '$.command_id') = ? AND (json_extract(data, '$.late') = 1 OR json_extract(data, '$.streamed') = 1)`
    ).all(commandId) as Array<{ id: string }>
    for (const row of rows) chunks.push(row.id)
  }
  return chunks
}

export function toggleDoNotExport(eventId: string): boolean {
  const db = getDB()
  const isMarked = db.prepare('SELECT 1 FROM do_not_export WHERE event_id = ?')
  const marked = commandOf(eventId).rowIds.filter((id) => isMarked.get(id))
  if (marked.length > 0) {
    // One transaction: the pair clears together or not at all.
    const clear = db.prepare('DELETE FROM do_not_export WHERE event_id = ?')
    db.transaction(() => { for (const id of marked) clear.run(id) })()
    return false
  }
  db.prepare('INSERT INTO do_not_export (event_id, created_at) VALUES (?, ?)').run(eventId, Date.now())
  return true
}

/** True when the command `eventId` belongs to is marked, from either of its rows. */
export function isDoNotExport(eventId: string): boolean {
  const isMarked = getReadonlyDB().prepare('SELECT 1 FROM do_not_export WHERE event_id = ?')
  return commandOf(eventId).rowIds.some((id) => !!isMarked.get(id))
}

/** Rows to leave out of an export: the marked rows, every row of a marked
 *  command, and the output of a marked command. */
export function getDoNotExportIds(): Set<string> {
  const marks = getReadonlyDB().prepare('SELECT event_id FROM do_not_export').all() as Array<{ event_id: string }>
  const ids = new Set<string>()
  // One chunk lookup per command: both of its rows can be marked (an older
  // build could leave that behind) and the answer is the same for both.
  const chunksOf = new Map<string, string[]>()
  for (const { event_id } of marks) {
    const command = commandOf(event_id)
    for (const id of command.rowIds) ids.add(id)
    if (!command.commandId) continue
    let chunks = chunksOf.get(command.commandId)
    if (!chunks) {
      chunks = outputChunksOf(command.commandId)
      chunksOf.set(command.commandId, chunks)
    }
    for (const id of chunks) ids.add(id)
  }
  return ids
}
