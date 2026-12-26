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
