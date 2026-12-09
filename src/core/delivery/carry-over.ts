// Spec 077 ruling 31: an old project's 「不匯出」 marks move onto the chain.
//
// Builds v0.16.0 to v0.19.0 kept the operator's exclusions in a side table,
// `do_not_export (event_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL)`.
// The inspector's toggle writes delivery marks now and nothing reads that
// table, so a row it marks and a scope covers would be delivered. When the
// project opens, its marks are written as `system:delivery_mark` rows,
// `withhold` with reason `operator-excluded`, exactly as `delivery:setExcluded`
// writes one, and the table is dropped.
//
// The writes and the DROP are one transaction. A throw anywhere rolls all of it
// back, the table stays, and the next open tries again: a mark is never lost,
// and never written twice for a table that was dropped. The ids go in as the
// table holds them; a mark row carries no field that says where it came from
// (the shape is fixed, ruling 17, and an extra key reads as `understood:
// false`). An `event_id` that is not a non-empty string (`''`, or the NULL a
// TEXT PRIMARY KEY column without NOT NULL accepts) names no row and no
// selector can hold it, so it is skipped and counted: one refused id would
// otherwise hold back every mark in the table, on every open. Whether the row
// an id names exists is not asked; a mark about a row that is not there costs
// nothing.

import { randomUUID } from 'node:crypto'
import { getDB } from '../db/index'
import { invalidateChainHeadCache, resetEventCountCache } from '../db/events'
import { MAX_MARK_IDS, writeDeliveryMark } from './marks'

/** What was moved: how many ids, in how many mark rows. `null` when the project
 *  has no `do_not_export` table, which is every project made by a build that
 *  never had one and every project already carried over. `skipped` counts the
 *  table's ids that name no row (see the header). */
export function carryOverDoNotExport(
  who: { engagementId: string; operatorId: string }
): { ids: number; marks: number; skipped: number } | null {
  const db = getDB()
  const table = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'do_not_export'`).get()
  if (table === undefined) return null

  const stored = (db.prepare('SELECT event_id FROM do_not_export ORDER BY rowid').all() as Array<{ event_id: string | null }>)
    .map((row) => row.event_id)
  const ids = stored.filter((id): id is string => typeof id === 'string' && id !== '')
  const skipped = stored.length - ids.length
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += MAX_MARK_IDS) chunks.push(ids.slice(i, i + MAX_MARK_IDS))
  const batch = chunks.length > 1 ? randomUUID() : undefined

  try {
    db.transaction(() => {
      for (const chunk of chunks) {
        writeDeliveryMark({
          decision: 'withhold',
          reason: 'operator-excluded',
          selector: { t: 'ids', ids: chunk, ...(batch === undefined ? {} : { batch }) }
        }, who)
      }
      db.exec('DROP TABLE do_not_export')
    })()
  } catch (error) {
    // A rollback is not seen by insertEvent's chain-head and count caches.
    invalidateChainHeadCache()
    resetEventCountCache()
    throw error
  }
  return { ids: ids.length, marks: chunks.length, skipped }
}
