// The kinds of marker an operator can write (Spec 081). A marker with no
// `category` is an ordinary marker, as every marker before this was. The one
// category is `cleanup`: something to undo before the test ends (an uploaded
// webshell, a created account, a changed setting). It is unrelated to the
// `cleanup:*` kinds, which record cleanup already done.
//
// Only the app writes a category (`marker:create`); every outside door
// refuses one (FR-002 to FR-004). A reader believes it only on a row the core
// stamped as written in-process (FR-006), so a row from an import, from before
// the stamp, or edited by hand does not join the list a client receives.

import { kindTagOf } from './kinds/tag'
import { isInProcessStamp } from './signer-keys'
import type { TargetVia } from './ingest/stamp'
import type { RedLogEvent } from './db/events'
import type { ExportSnapshot } from './export-plan'
import type Database from 'better-sqlite3'

export const MARKER_CATEGORIES = ['cleanup'] as const
/** How an in-process marker can have got its target (markers.ts markerTarget). */
const TARGET_VIAS: readonly TargetVia[] = ['none', 'operator-selected', 'explicit', 'extracted', 'command']
export type MarkerCategory = typeof MARKER_CATEGORIES[number]

export function isMarkerCategory(value: unknown): value is MarkerCategory {
  return typeof value === 'string' && (MARKER_CATEGORIES as readonly string[]).includes(value)
}

/** Does this outside write carry a category it may not? Any `category` key on
 *  a `marker` row, whatever its value: the field is the app's alone. */
export function externalMarkerCategory(agentType: string, data: Record<string, unknown>): boolean {
  return kindTagOf(agentType, data).startsWith('marker:') && Object.prototype.hasOwnProperty.call(data, 'category')
}

/** A row the cleanup list holds: a marker (not an amendment) with
 *  `category: "cleanup"`, stamped by the core as written in-process. A row
 *  without the stamp is not one: the category is newer than the stamp. */
export function isCleanupTodo(row: { agentType: string; data?: Record<string, unknown> | null }): boolean {
  const data = row.data ?? {}
  if (kindTagOf(row.agentType, data) !== 'marker:' || data.category !== 'cleanup') return false
  // The whole stamp ingestEvent writes for an in-process row, not only its
  // producer: a forged `_ingest` cannot pass by naming the producer.
  return isInProcessStamp(data._ingest, TARGET_VIAS)
}

/** The SQL name of isCleanupTodo on a project connection (db/index.ts). The
 *  query layer filters and labels to-dos with this function, so SQL never
 *  holds a second copy of the stamp rule, and the answer is only ever worked
 *  out here, in the main process, from the stored row. */
export const CLEANUP_TODO_SQL_FN = 'redlog_cleanup_todo_v1'

/** Registers CLEANUP_TODO_SQL_FN on a connection: 1 for a to-do, else 0. A
 *  payload that does not parse is not a to-do. `directOnly`: only a statement
 *  RedLog prepares may call it, never a trigger, view, index or generated
 *  column in the schema of a database someone else made (an import, a restore). */
export function registerCleanupTodoFunction(db: Database.Database): void {
  db.function(CLEANUP_TODO_SQL_FN, { deterministic: true, directOnly: true }, (agent: unknown, raw: unknown) => {
    let data: unknown
    try { data = JSON.parse(String(raw)) } catch { return 0 }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return 0
    return isCleanupTodo({ agentType: String(agent), data: data as Record<string, unknown> }) ? 1 : 0
  })
}

/** The predicate on a row: the bound category first, which SQLite checks
 *  cheaply on every row, then the whole rule on the few that pass. The CASE
 *  keeps one hand-edited row with invalid JSON from failing the whole read:
 *  json_extract raises on it, and AND does not promise to test json_valid first. */
export function cleanupTodoPredicate(col: (name: string) => string): { sql: string; params: unknown[] } {
  return {
    sql: `CASE WHEN json_valid(${col('data')}) THEN json_extract(${col('data')}, '$.category') END = ? AND ${CLEANUP_TODO_SQL_FN}(${col('agent_type')}, ${col('data')}) = 1`,
    params: [MARKER_CATEGORIES[0]]
  }
}

/** The cleanup export's rows (Spec 081 FR-008): the project's to-dos, then
 *  each one's amendments, which carry the latest title and notes, in snapshot
 *  order. `deliver` judges every row; the writer drops an amendment whose
 *  to-do it did not deliver. */
export function* iterateCleanupTodos(
  projectId: string, snapshot: ExportSnapshot,
  iterate: (snapshot: ExportSnapshot, filter: { agentType: string }) => IterableIterator<RedLogEvent>
): IterableIterator<RedLogEvent> {
  const todos = new Set<string>()
  for (const event of iterate(snapshot, { agentType: 'marker' })) {
    if (event.engagementId === projectId && isCleanupTodo(event)) todos.add(event.id)
  }
  for (const event of iterate(snapshot, { agentType: 'marker' })) {
    if (event.engagementId !== projectId) continue
    const markerId = event.data.markerId
    const amends = kindTagOf(event.agentType, event.data) === 'marker:amended' && typeof markerId === 'string' && todos.has(markerId)
    if (todos.has(event.id) || amends) yield event
  }
}
