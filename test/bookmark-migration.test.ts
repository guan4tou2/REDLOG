// D11, owner ruling 35: an old project's bookmarks become marks on the chain.
//
// The `bookmarks` table still exists in this round (initDB makes it), so the
// cases seed it with plain SQL, migrate, and read the rows back from the chain.
// Delivery is asked of the real reading path: `isExcluded` (what
// `delivery:isExcluded` calls) and `buildExportPlan`, not a restated rule.
//
// Rows are real: a temp project, the real ingest door, the real chain. Nothing
// here starts the API server or a window.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'

const sqlite = requires('better-sqlite3')

const WHO = { engagementId: 'eng-1', operatorId: 'op' }

type Db = typeof import('../src/core/db/index')
type Migration = typeof import('../src/core/bookmark-migration')
type Marks = typeof import('../src/core/delivery/marks')
type Queries = typeof import('../src/core/db/event-queries')
type Exclusion = typeof import('./helpers/operator-exclusion')

let dir = ''
let dbMod: Db
let migration: Migration
let marks: Marks
let queries: Queries
let exclusion: Exclusion
let closeBodyIndex: () => void = () => {}

if (sqlite.ok) {
  dbMod = await import('../src/core/db/index')
  migration = await import('../src/core/bookmark-migration')
  marks = await import('../src/core/delivery/marks')
  queries = await import('../src/core/db/event-queries')
  exclusion = await import('./helpers/operator-exclusion')
  closeBodyIndex = (await import('../src/core/http-body-index')).closeHttpBodyIndex
}

interface Seed { id: string; title: string; url: string | null; note: string; context: string; createdAt: number }

const CONTEXT_ALL = JSON.stringify({
  browserUrl: 'https://client.example/admin',
  browserTitle: 'Admin',
  externalIP: '203.0.113.7',
  lastKnownExternalIP: { address: '203.0.113.9', readAt: 1_700_000_000_000 },
  lastCommand: 'nmap -sV client.example'
})

sqlite.describe('an old project\'s bookmarks become marks on the chain (ruling 35)', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bookmark-migration-'))
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
  })
  afterEach(() => {
    closeBodyIndex()
    dbMod.closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const seed = (...rows: Seed[]): void => {
    const insert = dbMod.getDB().prepare('INSERT INTO bookmarks (id, title, url, note, context, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    dbMod.getDB().transaction(() => { for (const r of rows) insert.run(r.id, r.title, r.url, r.note, r.context, r.createdAt) })()
  }
  const tableExists = (): boolean =>
    dbMod.getDB().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bookmarks'`).get() !== undefined
  const oldRows = (): number =>
    (dbMod.getDB().prepare('SELECT COUNT(*) AS n FROM bookmarks').get() as { n: number }).n
  // The marker filter also returns the system rows that are marks about markers; the kind is asked again here.
  const markerRows = () => queries.queryEvents({ filter: { agentType: 'marker' }, limit: 20_000, order: 'oldest' })
    .filter((e) => e.agentType === 'marker')
  const markRows = () => queries.queryEvents({ filter: { agentType: 'system' }, limit: 20_000, order: 'oldest' })
    .filter((e) => e.data.subtype === 'delivery_mark')
  const understood = () => marks.readDeliveryMarks().map((entry) => {
    if (!entry.understood) throw new Error('a mark row was not understood')
    return entry.mark
  })

  /** Three bookmarks, inserted out of order. (c) repeats (a)'s title, note and url. */
  const THREE: Seed[] = [
    { id: 'bk-b', title: 'No link', url: null, note: '', context: '{}', createdAt: 1_700_000_002_000 },
    { id: 'bk-c', title: 'Admin panel', url: 'https://client.example/admin', note: 'check the cookie flags', context: '{}', createdAt: 1_700_000_003_000 },
    { id: 'bk-a', title: 'Admin panel', url: 'https://client.example/admin', note: 'check the cookie flags', context: CONTEXT_ALL, createdAt: 1_700_000_001_000 }
  ]

  it('1. a project with no bookmarks table: null, nothing written', () => {
    dbMod.getDB().exec('DROP TABLE bookmarks')
    expect(migration.migrateBookmarksToMarks(WHO)).toBeNull()
    expect(markerRows()).toHaveLength(0)
    expect(markRows()).toHaveLength(0)
  })

  it('2. an empty table is dropped and writes nothing', () => {
    expect(migration.migrateBookmarksToMarks(WHO)).toEqual({ bookmarks: 0, marks: 0 })
    expect(tableExists()).toBe(false)
    expect(markerRows()).toHaveLength(0)
    expect(markRows()).toHaveLength(0)
  })

  it('3. every field is kept, the two times stay apart, and a repeated bookmark is not deduplicated', () => {
    seed(...THREE)
    const before = Date.now()
    expect(migration.migrateBookmarksToMarks(WHO)).toEqual({ bookmarks: 3, marks: 1 })
    const rows = markerRows()
    expect(rows).toHaveLength(3)
    const byCreated = [...THREE].sort((x, y) => x.createdAt - y.createdAt)
    byCreated.forEach((bk, i) => {
      const e = rows[i]
      expect(e.data.title).toBe(bk.title)
      expect(e.data.notes).toBe(bk.note)
      if (bk.url === null) expect('url' in e.data).toBe(false)
      else expect(e.data.url).toBe(bk.url)
      expect(e.data.atTimestamp).toBe(bk.createdAt)
      expect(e.data.bookmark).toEqual({ id: bk.id, createdAt: bk.createdAt, context: JSON.parse(bk.context) })
      expect('subtype' in e.data).toBe(false)
      expect('_causes' in e.data).toBe(false)
      expect(e.targetId ?? null).toBeNull()
      expect(e.timestamp, 'the row is timed when it entered the chain, not when the bookmark was made').toBeGreaterThanOrEqual(before)
      expect(e.timestamp).not.toBe(bk.createdAt)
    })
  })

  it('4. nothing is cut or trimmed', () => {
    const title = 'T'.repeat(300)
    const note = `  ${'n'.repeat(20_000)}\n `
    seed({ id: 'bk-long', title, url: null, note, context: '{}', createdAt: 1_700_000_000_000 })
    migration.migrateBookmarksToMarks(WHO)
    const [e] = markerRows()
    expect(e.data.title).toBe(title)
    expect(e.data.notes).toBe(note)
  })

  it('5. a context that is not an object is kept whole under contextRaw', () => {
    const odd = ['not json {', '[1,2]', '42', 'null']
    seed(...odd.map((context, i) => ({ id: `bk-${i}`, title: `t${i}`, url: null, note: '', context, createdAt: 1_700_000_000_000 + i })))
    migration.migrateBookmarksToMarks(WHO)
    const rows = markerRows()
    expect(rows).toHaveLength(4)
    odd.forEach((context, i) => {
      expect(rows[i].data.bookmark).toEqual({ id: `bk-${i}`, createdAt: 1_700_000_000_000 + i, context: {}, contextRaw: context })
    })
  })

  it('6. one withhold mark, operator-excluded, names the new rows in order', () => {
    seed(...THREE)
    migration.migrateBookmarksToMarks(WHO)
    const ids = markerRows().map((e) => e.id)
    expect(markRows()).toHaveLength(1)
    expect(understood()).toEqual([
      { order: 0, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids } }
    ])
  })

  it('7. no migrated mark is delivered: excluded by the reading path, and left out of an export plan', async () => {
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - client.example'].join('\n'))
    const { buildExportPlan } = await import('../src/core/export-planning')
    const { ingestEvent } = await import('../src/core/ingest')
    const plan = () => buildExportPlan({ id: 'eng-1', name: 'p', path: dir, createdAt: 1, lastOpened: 1 } as never, { format: 'json' })
    const control = ingestEvent('marker', { title: 'written the ordinary way', notes: '' }, { ...WHO, bypassPause: true })!
    expect(plan().selectedEventIds, 'the control: an ordinary mark is selected').toContain(control.id)

    seed(...THREE)
    migration.migrateBookmarksToMarks(WHO)
    const ids = markerRows().filter((e) => e.id !== control.id).map((e) => e.id)
    expect(ids).toHaveLength(3)
    expect(exclusion.excludedAmong(ids)).toEqual([...ids].sort())
    expect(exclusion.excludedAmong([control.id])).toEqual([])
    const after = plan()
    for (const id of ids) expect(after.selectedEventIds).not.toContain(id)
    expect(after.selectedEventIds).toContain(control.id)
    expect(after.counts.operatorExcluded).toBe(3)
  })

  it('8. a migrated mark is corrected by amendment, and the amendment is not delivered either', async () => {
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - client.example'].join('\n'))
    seed(...THREE)
    migration.migrateBookmarksToMarks(WHO)
    const [first] = markerRows()
    const { amendMarker } = await import('../src/core/marker-amend')
    const result = amendMarker(first.id, { notes: 'x' }, WHO)
    expect(result.ok).toBe(true)
    const amendment = (result as { ok: true; event: { id: string; data: Record<string, unknown> } }).event
    expect(amendment.data._causes).toEqual([first.id])
    expect(exclusion.excludedAmong([amendment.id])).toEqual([amendment.id])
    const { buildExportPlan } = await import('../src/core/export-planning')
    const plan = buildExportPlan({ id: 'eng-1', name: 'p', path: dir, createdAt: 1, lastOpened: 1 } as never, { format: 'json' })
    expect(plan.selectedEventIds).not.toContain(first.id)
    expect(plan.selectedEventIds).not.toContain(amendment.id)
    expect(plan.counts.operatorExcluded).toBe(4)
  })

  it('9. once: the table is gone and a second call writes nothing', () => {
    seed(...THREE)
    migration.migrateBookmarksToMarks(WHO)
    expect(tableExists()).toBe(false)
    const markers = markerRows().length
    const markCount = markRows().length
    expect(migration.migrateBookmarksToMarks(WHO)).toBeNull()
    expect(markerRows()).toHaveLength(markers)
    expect(markRows()).toHaveLength(markCount)
  })

  it('10. another project\'s who: it throws, nothing is left, the table is whole, and the right who then migrates once', () => {
    seed(...THREE)
    expect(() => migration.migrateBookmarksToMarks({ engagementId: 'other-project', operatorId: 'op' })).toThrow()
    expect(markerRows()).toHaveLength(0)
    expect(markRows()).toHaveLength(0)
    expect(tableExists()).toBe(true)
    expect(oldRows()).toBe(3)

    expect(migration.migrateBookmarksToMarks(WHO)).toEqual({ bookmarks: 3, marks: 1 })
    expect(tableExists()).toBe(false)
    expect(markerRows()).toHaveLength(3)
    expect(markRows()).toHaveLength(1)
  })

  it('11. recording paused: every row is still written', async () => {
    const { eventBus } = await import('../src/core/event-bus')
    eventBus.pause('ui')
    try {
      seed(...THREE)
      expect(migration.migrateBookmarksToMarks(WHO)).toEqual({ bookmarks: 3, marks: 1 })
      expect(markerRows()).toHaveLength(3)
    } finally {
      eventBus.resume('ui')
    }
  })

  it('12. more than MAX_MARK_IDS bookmarks: two mark rows, one batch, every id once', () => {
    const count = marks.MAX_MARK_IDS + 1
    seed(...Array.from({ length: count }, (_, i) => ({ id: `bk-${i}`, title: `t${i}`, url: null, note: '', context: '{}', createdAt: 1_700_000_000_000 + i })))
    const started = Date.now()
    expect(migration.migrateBookmarksToMarks(WHO)).toEqual({ bookmarks: count, marks: 2 })
    console.log(`[bookmark-migration] ${count} bookmarks migrated in ${Date.now() - started} ms`)
    const written = understood().map((m) => m.selector as { t: 'ids'; ids: string[]; batch?: string })
    expect(written).toHaveLength(2)
    expect(typeof written[0].batch).toBe('string')
    expect(written[0].batch).toBe(written[1].batch)
    expect([...written[0].ids, ...written[1].ids]).toEqual(markerRows().map((e) => e.id))
    expect(written[0].ids).toHaveLength(marks.MAX_MARK_IDS)
  }, 30_000)

  it('13. the chain still verifies after a migration', async () => {
    seed(...THREE)
    migration.migrateBookmarksToMarks(WHO)
    const chain = await import('../src/core/chain-anchor')
    const result = await chain.verifyChainFullAsync()
    expect(result.ok).toBe(true)
    expect(result.walked).toBe(4)
  })
})
