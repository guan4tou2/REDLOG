import { getReadonlyDB } from './index'
import type { ActivitySnapshot } from '../activity-contract'

type Tier = 'events' | 'events_logged'

/** How many rows a tier holds up to `max`, and the last of them.
 *
 * `COUNT(*) … WHERE rowid <= ?` reads the table's own pages, every row with
 * its data: 200 to 250 ms a tier at 100k rows, on the main process, and a
 * search query asked it of both tiers two or three times (Windows 11,
 * docs/records/2026-12-24/WINDOWS-NATIVE-CHECKS.md §10). The whole tier is
 * counted without reading a row, and the rows past `max` are the few that
 * arrived since the snapshot was taken, so the difference is the same number
 * in under a millisecond. One statement, so the two counts are of one state
 * of the table. */
export function rowsThrough(db: ReturnType<typeof getReadonlyDB>, table: Tier, max?: number): { max: number; count: number } {
  if (max == null) return db.prepare(`SELECT COALESCE(MAX(rowid),0) AS max,COUNT(*) AS count FROM ${table}`).get() as { max: number; count: number }
  return db.prepare(`SELECT COALESCE((SELECT MAX(rowid) FROM ${table} WHERE rowid <= ?),0) AS max,
    (SELECT COUNT(*) FROM ${table}) - (SELECT COUNT(*) FROM ${table} WHERE rowid > ?) AS count`).get(max, max) as { max: number; count: number }
}

export function readActivitySnapshot(db: ReturnType<typeof getReadonlyDB>, old?: ActivitySnapshot): ActivitySnapshot {
  if (old && (!Number.isSafeInteger(old.chainedMaxRowId) || old.chainedMaxRowId < 0 || !Number.isSafeInteger(old.loggedMaxRowId) || old.loggedMaxRowId < 0 || !Number.isFinite(old.takenAt))) throw new Error('Invalid Activity dataset snapshot')
  const read = (table: Tier, max?: number): { max: number; count: number; tail: string | null } => {
    const row = rowsThrough(db, table, max)
    const tail = row.max ? (db.prepare(`SELECT id FROM ${table} WHERE rowid=?`).get(row.max) as { id: string }).id : null
    return { ...row, tail }
  }
  const chained = read('events', old?.chainedMaxRowId), logged = read('events_logged', old?.loggedMaxRowId)
  if (old && (chained.count !== old.chainedCount || logged.count !== old.loggedCount || chained.tail !== old.chainedTailId || logged.tail !== old.loggedTailId)) throw new Error('Activity dataset changed by retention; refresh the query')
  return old ?? { chainedMaxRowId: chained.max, loggedMaxRowId: logged.max, chainedCount: chained.count, loggedCount: logged.count, chainedTailId: chained.tail, loggedTailId: logged.tail, takenAt: Date.now() }
}
