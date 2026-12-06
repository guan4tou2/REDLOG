// D11, owner ruling 35: an old project's bookmarks become marks on the chain.
//
// No current build makes the `bookmarks` table (initDB no longer does), so the
// cases create it here in the schema an older build gave it, seed it with plain
// SQL, migrate, and read the rows back from the chain.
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

  /** The table as builds before the Bookmarks page was removed created it. */
  const makeOldTable = (): void => {
    dbMod.getDB().exec(`
      CREATE TABLE bookmarks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        url TEXT,
        note TEXT NOT NULL DEFAULT '',
        context TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_bookmarks_ts ON bookmarks(created_at);`)
  }
  const seed = (...rows: Seed[]): void => {
    makeOldTable()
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

  it('1. a project a current build makes has no bookmarks table: null, nothing written', () => {
    expect(tableExists()).toBe(false)
    expect(migration.migrateBookmarksToMarks(WHO)).toBeNull()
    expect(markerRows()).toHaveLength(0)
    expect(markRows()).toHaveLength(0)
  })

  it('2. an empty table is dropped and writes nothing', () => {
    makeOldTable()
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

  it('4b. a secret in the note and url carries spans, the text is as stored, and plain text carries none', async () => {
    // Assembled at runtime, and long enough for the token scan to consider it:
    // no credential-shaped literal in the source.
    const secret = 'placeholder' + '-' + '0123456789abcdef'
    const redaction = await import('../src/core/redaction')
    const before = redaction.getRules()
    redaction.configureRedaction({ ...before, denylist: [secret] })
    try {
      const note = `creds ${secret} for the jump host`
      const url = `https://client.example/?k=${secret}`
      seed(
        { id: 'bk-secret', title: 'Jump host', url, note, context: '{}', createdAt: 1_700_000_001_000 },
        { id: 'bk-plain', title: 'Plain', url: 'https://client.example/', note: 'nothing to hide', context: '{}', createdAt: 1_700_000_002_000 }
      )
      migration.migrateBookmarksToMarks(WHO)
      const [withSecret, plain] = markerRows()
      expect(withSecret.data.notes).toBe(note)
      expect(withSecret.data.url).toBe(url)
      const spans = withSecret.data.redactions as Array<{ field: string; start: number; end: number }>
      const noteSpan = spans.find((x) => x.field === 'notes')
      expect(noteSpan, 'a span over the note').toBeDefined()
      expect(note.slice(noteSpan!.start, noteSpan!.end)).toBe(secret)
      const urlSpan = spans.find((x) => x.field === 'url')
      expect(urlSpan, 'a span over the url').toBeDefined()
      // The scan cuts a token at whitespace, so the span of a url may take the `k=` before it.
      expect(url.slice(urlSpan!.start, urlSpan!.end)).toContain(secret)
      expect('redactions' in plain.data).toBe(false)
    } finally {
      redaction.configureRedaction(before)
    }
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

  it('10b. a failure after rows were written: nothing is left, the table keeps its rows, and the retry verifies', async () => {
    seed(...THREE)
    // The database refuses the third marker row, so two rows are written
    // before the throw. No mock: the trigger is the database saying no.
    dbMod.getDB().exec(`
      CREATE TRIGGER refuse_third_marker BEFORE INSERT ON events
      WHEN NEW.agent_type = 'marker' AND (SELECT COUNT(*) FROM events WHERE agent_type = 'marker') >= 2
      BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`)
    // Seed the count cache first: an unseeded cache is not advanced by an insert, so it could not go stale.
    const events = await import('../src/core/db/events')
    events.getEventCount()
    expect(() => migration.migrateBookmarksToMarks(WHO)).toThrow(/refused by the test/)
    expect(markerRows()).toHaveLength(0)
    expect(markRows()).toHaveLength(0)
    expect(tableExists()).toBe(true)
    expect(oldRows()).toBe(3)
    // The count cache was reset by the catch: it agrees with the table.
    const counted = (dbMod.getDB().prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n
    expect(events.getEventCount()).toBe(counted)

    dbMod.getDB().exec('DROP TRIGGER refuse_third_marker')
    expect(migration.migrateBookmarksToMarks(WHO)).toEqual({ bookmarks: 3, marks: 1 })
    const chain = await import('../src/core/chain-anchor')
    const result = await chain.verifyChainFullAsync()
    expect(result.ok).toBe(true)
    expect(result.walked).toBe(4)
  })

  it('10c. the DROP fails after every marker was written: nothing is left, and the retry migrates once and verifies', async () => {
    seed(...THREE)
    const fk = dbMod.getDB().pragma('foreign_keys', { simple: true })
    expect(fk, 'the test needs foreign keys ON for DROP TABLE to fail').toBe(1)
    dbMod.getDB().exec('CREATE TABLE bk_ref (b TEXT REFERENCES bookmarks(id))')
    dbMod.getDB().prepare('INSERT INTO bk_ref (b) VALUES (?)').run('bk-a')
    expect(() => migration.migrateBookmarksToMarks(WHO)).toThrow()
    expect(markerRows()).toHaveLength(0)
    expect(markRows()).toHaveLength(0)
    expect(tableExists()).toBe(true)
    expect(oldRows()).toBe(3)

    dbMod.getDB().exec('DROP TABLE bk_ref')
    expect(migration.migrateBookmarksToMarks(WHO)).toEqual({ bookmarks: 3, marks: 1 })
    expect(markerRows()).toHaveLength(3)
    expect(markRows()).toHaveLength(1)
    const chain = await import('../src/core/chain-anchor')
    const result = await chain.verifyChainFullAsync()
    expect(result.ok).toBe(true)
    expect(result.walked).toBe(4)
  })

  it('10d. odd stored values: a NULL id and a text created_at migrate as stored, with no atTimestamp', () => {
    // SQLite keeps what it is given in a TEXT PRIMARY KEY (NULL allowed) and,
    // by type affinity, text that is not a number in an INTEGER column.
    dbMod.getDB().exec(`
      CREATE TABLE bookmarks (id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT, note TEXT NOT NULL DEFAULT '', context TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
      INSERT INTO bookmarks (id, title, url, note, context, created_at) VALUES (NULL, 'No id', NULL, '', '{}', 1700000001000);
      INSERT INTO bookmarks (id, title, url, note, context, created_at) VALUES ('bk-text-time', 'Text time', NULL, '', '{}', 'not a number');`)
    expect(migration.migrateBookmarksToMarks(WHO)).toEqual({ bookmarks: 2, marks: 1 })
    const rows = markerRows()
    expect(rows).toHaveLength(2)
    const noId = rows.find((e) => e.data.title === 'No id')!
    const textTime = rows.find((e) => e.data.title === 'Text time')!
    expect((noId.data.bookmark as { id: unknown }).id).toBeNull()
    expect(noId.data.atTimestamp).toBe(1_700_000_001_000)
    expect((textTime.data.bookmark as { createdAt: unknown }).createdAt).toBe('not a number')
    expect('atTimestamp' in textTime.data).toBe(false)
    const [mark] = understood()
    expect(mark.selector.t).toBe('ids')
    expect([...(mark.selector as { ids: string[] }).ids].sort()).toEqual(rows.map((e) => e.id).sort())
  })

  it('10e. a real bundle holds nothing of a migrated bookmark, and does hold an ordinary mark (control)', async () => {
    // exportBundle is the path that reads the delivery marks (deliverWholeProject
    // over the chain), so the withhold mark the migration wrote is what keeps
    // the rows out. Plain words and digits: nothing credential-shaped.
    const canary = { title: 'canarytitle4471', note: 'canarynote5582', url: 'https://canaryurl6693.example/', context: 'canarycontext7704' }
    seed({
      id: 'bk-canary', title: canary.title, url: canary.url, note: canary.note,
      context: JSON.stringify({ browserUrl: 'https://client.example/', lastCommand: canary.context }), createdAt: 1_700_000_001_000
    })
    migration.migrateBookmarksToMarks(WHO)
    const ingest = await import('../src/core/ingest')
    const ordinary = 'canaryordinary8815'
    expect(ingest.ingestEvent('marker', { title: ordinary, notes: '' }, { engagementId: WHO.engagementId, operatorId: WHO.operatorId })).not.toBeNull()

    const { exportBundle } = await import('../src/core/bundle-export')
    const { directScope } = await import('./helpers/delivered-fixtures')
    const outRoot = path.join(dir, 'out')
    const { outDir } = exportBundle(WHO.engagementId, { ...directScope(), outRoot })
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
      .flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
    const files = walk(outDir)
    expect(files.length).toBeGreaterThan(0)
    const everything = files.map((f) => fs.readFileSync(f).toString('latin1')).join('\n')
    for (const value of Object.values(canary)) expect(everything, `${value} must not be in the bundle`).not.toContain(value)
    expect(everything, 'the control mark is delivered').toContain(ordinary)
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
    expect(migration.migrateBookmarksToMarks(WHO)).toEqual({ bookmarks: count, marks: 2 })
    const written = understood().map((m) => m.selector as { t: 'ids'; ids: string[]; batch?: string })
    expect(written).toHaveLength(2)
    expect(typeof written[0].batch).toBe('string')
    expect(written[0].batch).toBe(written[1].batch)
    expect([...written[0].ids, ...written[1].ids]).toEqual(markerRows().map((e) => e.id))
    expect(written[0].ids).toHaveLength(marks.MAX_MARK_IDS)
  }, 30_000)

  it('14. a fresh project directory has no bookmarks table, so there is nothing to migrate', () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bookmark-fresh-'))
    try {
      dbMod.closeDB()
      dbMod.initDB(fresh)
      dbMod.bindDBEngagement('eng-1')
      expect(tableExists()).toBe(false)
      expect(migration.migrateBookmarksToMarks(WHO)).toBeNull()
    } finally {
      closeBodyIndex()
      dbMod.closeDB()
      fs.rmSync(fresh, { recursive: true, force: true })
    }
  })

  it('13. the chain still verifies after a migration', async () => {
    seed(...THREE)
    migration.migrateBookmarksToMarks(WHO)
    const chain = await import('../src/core/chain-anchor')
    const result = await chain.verifyChainFullAsync()
    expect(result.ok).toBe(true)
    expect(result.walked).toBe(4)
  })
})
