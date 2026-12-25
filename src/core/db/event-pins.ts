import { dbReadOnly, getDB, getReadonlyDB } from './index'
import { PICKED_EXPORT_LIMIT } from '../export-plan'

// The operator's evidence basket: the rows they pinned to hand over together
// (UI v2 spec section 13.1).
//
// Stored as event_notes is, in a side table: events rows are immutable and
// hashed, and a pin added an hour later must not touch the row or the chain.
// A pin is private and never evidence. No export reads this table. Exporting
// the basket sends its ids as an explicit pick (`ExportSubset` kind
// 'picked'), and the pick goes through deliver() like any other selection, so
// a row marked "do not deliver" stays out even when it is pinned.

/** The basket holds no more than one export pick can carry. */
export const PIN_LIMIT = PICKED_EXPORT_LIMIT
/** Ids one call may change. */
export const PIN_BATCH_LIMIT = 1000

export type PinResult =
  | { ok: true; ids: string[] }
  | { ok: false; error: 'project-read-only' | 'invalid-request' | 'pin-limit' }

export function isPinId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

function hasPinTable(): boolean {
  return getReadonlyDB().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'event_pins'`).get() !== undefined
}

/** Every pinned id of a row still stored, oldest pin first. A pin of a row
 *  retention has since removed is not counted: the basket says what an
 *  export of it can find. An archived project from before the table existed
 *  has no table and no pins; reading must not need a write. */
export function getPinnedIds(): string[] {
  if (!hasPinTable()) return []
  const rows = getReadonlyDB().prepare(`SELECT p.event_id FROM event_pins p
    WHERE EXISTS (SELECT 1 FROM events e WHERE e.id = p.event_id)
       OR EXISTS (SELECT 1 FROM events_logged l WHERE l.id = p.event_id)
    ORDER BY p.created_at, p.event_id`).all() as Array<{ event_id: string }>
  return rows.map((r) => r.event_id)
}

/** Pin or unpin `ids`, and return the basket as it is after the change.
 *  Refused in a read-only project (an archived project or an imported
 *  bundle's view): read-only writes nothing, not even off the chain
 *  (DECISIONS 2026-12-25 section 4 item 1). Only ids of stored rows of
 *  either tier are pinned; an unknown id is skipped, never stored. */
export function setPinned(ids: unknown, pinned: unknown): PinResult {
  if (dbReadOnly()) return { ok: false, error: 'project-read-only' }
  if (!Array.isArray(ids) || typeof pinned !== 'boolean' || ids.length > PIN_BATCH_LIMIT || !ids.every(isPinId)) {
    return { ok: false, error: 'invalid-request' }
  }
  const unique = [...new Set(ids)]
  const db = getDB()
  if (!pinned) {
    const del = db.prepare('DELETE FROM event_pins WHERE event_id = ?')
    db.transaction(() => { for (const id of unique) del.run(id) })()
    return { ok: true, ids: getPinnedIds() }
  }
  const stored = db.prepare('SELECT 1 FROM events WHERE id = ? UNION ALL SELECT 1 FROM events_logged WHERE id = ? LIMIT 1')
  const already = db.prepare('SELECT 1 FROM event_pins WHERE event_id = ?')
  const fresh = unique.filter((id) => already.get(id) === undefined && stored.get(id, id) !== undefined)
  const count = (db.prepare('SELECT COUNT(*) AS n FROM event_pins').get() as { n: number }).n
  if (count + fresh.length > PIN_LIMIT) return { ok: false, error: 'pin-limit' }
  const now = Date.now()
  const insert = db.prepare('INSERT OR IGNORE INTO event_pins (event_id, created_at) VALUES (?, ?)')
  db.transaction(() => { for (const id of fresh) insert.run(id, now) })()
  return { ok: true, ids: getPinnedIds() }
}
