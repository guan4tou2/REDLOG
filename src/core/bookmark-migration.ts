// D11, owner ruling 35: an old project's bookmarks become marks on the chain.
//
// A bookmark was a row of its own table, `bookmarks`, outside the hash chain:
// nothing signed it and anyone with the file could change it. When the project
// opens, each bookmark is written as one `marker` row through the door the
// operator's marks use, and the table is dropped.
//
// Nothing the bookmark held is cut, changed or defaulted: the title and note
// as stored, the url, the id and the whole captured context. Secrets detected in
// the title, note and url are marked with spans on `data.redactions`, as every
// mark's are (`redactFields`; the text itself stays), so those fields can be
// masked for export. What the bookmark captured under `bookmark.context` is
// nested and cannot be masked.
//
// Two times stay apart. `atTimestamp` is the bookmark's `created_at`, the
// moment it points at; the row's own `timestamp` is when it entered the chain.
// A context string that does not parse to an object is kept whole under
// `contextRaw`.
//
// The marks are not delivered until the operator says so: one `withhold` mark
// with reason `operator-excluded` names every new row, the same mark the
// inspector's 「不匯出」 toggle writes, so a later amendment of a migrated mark
// goes with it (Spec 077 S45) and nothing leaves by accident. A migrated mark
// is not deletable; the events table refuses a delete, and a correction is an
// amendment like any mark's.
//
// The rows, the mark rows and the DROP are one transaction. A throw anywhere
// rolls all of it back, the table stays with every row, and the next open tries
// again: a bookmark is never lost, and never written twice for a table that was
// dropped.

import { randomUUID } from 'node:crypto'
import { getDB } from './db/index'
import { invalidateChainHeadCache, resetEventCountCache } from './db/events'
import { ingestEvent } from './ingest'
import { redactFields } from './redaction'
import { MARKER_TEXT_FIELDS } from './marker-text'
import { MAX_MARK_IDS, writeDeliveryMark } from './delivery/marks'

/** What a bookmark captured when it was made. */
export interface MigratedBookmarkContext {
  browserUrl?: string
  browserTitle?: string
  externalIP?: string
  lastKnownExternalIP?: { address: string; readAt: number }
  lastCommand?: string
}

/** `data.bookmark` of a migrated mark. `contextRaw` is present only when the
 *  stored context was not a JSON object; `context` is then `{}`. */
export interface MigratedBookmark {
  id: string
  createdAt: number
  context: MigratedBookmarkContext
  contextRaw?: string
}

interface BookmarkRow {
  id: string
  title: string
  url: string | null
  note: string
  context: string
  created_at: number
}

function readContext(stored: string): { context: MigratedBookmarkContext; contextRaw?: string } {
  try {
    const parsed: unknown = JSON.parse(stored)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return { context: parsed as MigratedBookmarkContext }
  } catch { /* kept whole below */ }
  return { context: {}, contextRaw: stored }
}

/** How many bookmarks were written as marker rows, in how many delivery-mark
 *  rows. `null` when the project has no `bookmarks` table: every project made
 *  after the table was dropped, and every project already migrated. */
export function migrateBookmarksToMarks(
  who: { engagementId: string; operatorId: string }
): { bookmarks: number; marks: number } | null {
  const db = getDB()
  const table = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bookmarks'`).get()
  if (table === undefined) return null

  let count = 0
  let marks = 0
  try {
    db.transaction(() => {
      // Read inside the transaction: the rows read are the rows dropped.
      const stored = db.prepare('SELECT id, title, url, note, context, created_at FROM bookmarks ORDER BY created_at, rowid').all() as BookmarkRow[]
      count = stored.length
      const written: string[] = []
      for (const row of stored) {
        const bookmark: MigratedBookmark = { id: row.id, createdAt: row.created_at, ...readContext(row.context) }
        const event = ingestEvent('marker', redactFields({
          title: row.title,
          notes: row.note,
          ...(typeof row.url === 'string' && row.url !== '' ? { url: row.url } : {}),
          ...(typeof row.created_at === 'number' && Number.isFinite(row.created_at) && row.created_at > 0 ? { atTimestamp: row.created_at } : {}),
          bookmark
        }, MARKER_TEXT_FIELDS), { engagementId: who.engagementId, operatorId: who.operatorId, bypassPause: true })
        if (event === null) throw new Error(`bookmark migration: the record refused the bookmark ${row.id}`)
        written.push(event.id)
      }
      const chunks: string[][] = []
      for (let i = 0; i < written.length; i += MAX_MARK_IDS) chunks.push(written.slice(i, i + MAX_MARK_IDS))
      const batch = chunks.length > 1 ? randomUUID() : undefined
      for (const chunk of chunks) {
        writeDeliveryMark({
          decision: 'withhold',
          reason: 'operator-excluded',
          selector: { t: 'ids', ids: chunk, ...(batch === undefined ? {} : { batch }) }
        }, who)
      }
      marks = chunks.length
      db.exec('DROP TABLE bookmarks')
    })()
  } catch (error) {
    // A rollback is not seen by insertEvent's chain-head and count caches.
    invalidateChainHeadCache()
    resetEventCountCache()
    throw error
  }
  return { bookmarks: count, marks }
}
