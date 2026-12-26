// Spec 073 FR-031, FR-032 (T052): an archived project is read only in the
// storage layer, not only in the UI. Its database can be opened only through
// the read-only handle; on that handle no row is written by insertEvent or
// ingest, no config is saved, no sweep runs and the handoff directory is not
// drained; and the database and WAL keep their bytes, including WAL frames a
// killed writer never checkpointed.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from './helpers/requires'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-archive-home-'))
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, default: { ...actual, homedir: () => tmpHome }, homedir: () => tmpHome }
})

const sqlite = requires('better-sqlite3')

const archive = { ...(await import('../src/core/project-archive')), ...(await import('../src/core/project-archive-marker')) }
const pm = await import('../src/core/project-manager')
let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let ops: typeof import('../src/core/db/operators')
let ing: typeof import('../src/core/ingest')
let config: typeof import('../src/core/config')
let retention: typeof import('../src/core/retention')
let drain: typeof import('../src/core/spool-drain')
if (sqlite.ok) {
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ops = await import('../src/core/db/operators')
  ing = await import('../src/core/ingest')
  config = await import('../src/core/config')
  retention = await import('../src/core/retention')
  drain = await import('../src/core/spool-drain')
}

const ENG = 'eng-archive'
const OP = 'op-archive'
const id = { engagementId: ENG, operatorId: OP }

afterAll(() => { fs.rmSync(tmpHome, { recursive: true, force: true }) })

describe('archive and unarchive in the project index (FR-031)', () => {
  beforeEach(() => { fs.rmSync(path.join(tmpHome, '.redlog'), { recursive: true, force: true }) })

  it('writes the marker and the index, refuses the open project, and unarchive removes both', () => {
    const p = pm.createProject('Closed Lab')
    expect(pm.archiveProject(p.id, p.id, '9.9.9')).toBeNull()
    expect(archive.isProjectArchived(p.path)).toBe(false)

    const archived = pm.archiveProject(p.id, null, '9.9.9')
    expect(archived?.archivedAt).toEqual(expect.any(Number))
    expect(archive.readArchiveMarker(p.path)).toEqual({ archivedAt: archived!.archivedAt, appVersion: '9.9.9' })
    const index = JSON.parse(fs.readFileSync(path.join(tmpHome, '.redlog', 'projects.json'), 'utf8')) as { recent: Array<{ id: string; archivedAt?: number }> }
    expect(index.recent.find((e) => e.id === p.id)?.archivedAt).toBe(archived!.archivedAt)
    expect(pm.listProjectEntries().find((e) => e.id === p.id)?.archivedAt).toBe(archived!.archivedAt)

    expect(pm.unarchiveProject(p.id, p.id, '9.9.9')).toBeNull()
    const back = pm.unarchiveProject(p.id, null, '9.9.9')
    expect(back?.archivedAt).toBeUndefined()
    expect(archive.isProjectArchived(p.path)).toBe(false)
    expect(pm.listProjectEntries().find((e) => e.id === p.id)?.archivedAt).toBeUndefined()

    // Both actions are recorded in the project folder, even after the marker went.
    const log = fs.readFileSync(path.join(p.path, archive.ARCHIVE_LOG), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action: string })
    expect(log.map((l) => l.action)).toEqual(['archived', 'unarchived'])
  })

  // Windows: another process holding the marker open makes its removal fail
  // (EPERM). Seen on Windows 11: the project stayed archived, and the log, which
  // is written first, said it had been unarchived
  // (docs/records/2026-12-25/WINDOWS-NATIVE-CHECKS.md).
  it('an unarchive that cannot remove the marker leaves the project archived, and the log says it failed', () => {
    const p = pm.createProject('Held Marker')
    pm.archiveProject(p.id, null, '9.9.9')
    const marker = path.join(p.path, archive.ARCHIVE_MARKER)
    const rm = fs.rmSync
    const spy = vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
      if (String(target) === marker) throw Object.assign(new Error(`EPERM, Permission denied: '${marker}'`), { code: 'EPERM' })
      rm(target, options)
    })
    try { expect(() => pm.unarchiveProject(p.id, null, '9.9.9')).toThrow(/EPERM/) } finally { spy.mockRestore() }

    expect(archive.isProjectArchived(p.path)).toBe(true)
    expect(pm.listProjectEntries().find((e) => e.id === p.id)?.archivedAt).toBeDefined()
    const text = fs.readFileSync(path.join(p.path, archive.ARCHIVE_LOG), 'utf8')
    const log = text.trim().split('\n').map((l) => JSON.parse(l) as { action: string; code?: string })
    expect(log.map((l) => l.action)).toEqual(['archived', 'unarchived', 'unarchive-failed'])
    expect(log[2].code).toBe('EPERM')
    // A code, never the path the error names.
    expect(text).not.toContain(p.path)
    expect(text).not.toContain('Permission denied')

    // Once the marker can be removed the unarchive goes through.
    expect(pm.unarchiveProject(p.id, null, '9.9.9')?.archivedAt).toBeUndefined()
    expect(archive.isProjectArchived(p.path)).toBe(false)
  })

  it('an archive that cannot write the marker leaves the project as it was, and the log says it failed', () => {
    const p = pm.createProject('No Marker')
    const write = fs.writeFileSync
    const open = fs.openSync
    const refuse = (target: unknown): boolean => path.dirname(String(target)) === p.path && path.basename(String(target)).includes(archive.ARCHIVE_MARKER)
    const spies = [
      vi.spyOn(fs, 'writeFileSync').mockImplementation((target, ...rest) => { if (refuse(target)) throw Object.assign(new Error('EACCES: permission denied, open'), { code: 'EACCES' }); (write as (...a: unknown[]) => void)(target, ...rest) }),
      vi.spyOn(fs, 'openSync').mockImplementation((target, ...rest) => { if (refuse(target)) throw Object.assign(new Error('EACCES: permission denied, open'), { code: 'EACCES' }); return (open as (...a: unknown[]) => number)(target, ...rest) })
    ]
    try { expect(() => pm.archiveProject(p.id, null, '9.9.9')).toThrow(/EACCES/) } finally { for (const s of spies) s.mockRestore() }
    expect(archive.isProjectArchived(p.path)).toBe(false)
    const log = fs.readFileSync(path.join(p.path, archive.ARCHIVE_LOG), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action: string; code?: string })
    expect(log.map((l) => l.action)).toEqual(['archived', 'archive-failed'])
    expect(log[1].code).toBe('EACCES')
  })

  it('the marker wins over the index when they disagree', () => {
    const a = pm.createProject('Marker Only')
    const b = pm.createProject('Index Only')
    fs.writeFileSync(path.join(a.path, archive.ARCHIVE_MARKER), JSON.stringify({ archivedAt: 123, appVersion: 'x' }))
    const indexPath = path.join(tmpHome, '.redlog', 'projects.json')
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as { recent: Array<{ id: string; archivedAt?: number }> }
    index.recent.find((e) => e.id === b.id)!.archivedAt = 456
    fs.writeFileSync(indexPath, JSON.stringify(index))
    const listed = Object.fromEntries(pm.listProjectEntries().map((e) => [e.id, e.archivedAt]))
    expect(listed[a.id]).toBe(123)
    expect(listed[b.id]).toBeUndefined()
  })

  it('an unreadable marker still archives the project', () => {
    const p = pm.createProject('Garbled')
    fs.writeFileSync(path.join(p.path, archive.ARCHIVE_MARKER), 'not json')
    expect(pm.listProjectEntries().find((e) => e.id === p.id)?.archivedAt).toEqual(expect.any(Number))
  })
})

sqlite.describe('the read-only session of an archived project (FR-032)', () => {
  let project = ''
  let spool = ''
  let keys = ''
  const prevKeys = process.env.REDLOG_KEYS_DIR
  const sha = (file: string): string | null => fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null
  const bytes = (): { db: string | null; wal: string | null } => ({ db: sha(path.join(project, 'timeline.db')), wal: sha(path.join(project, 'timeline.db-wal')) })
  const count = (): number => (db.getDB().prepare('SELECT (SELECT COUNT(*) FROM events) + (SELECT COUNT(*) FROM events_logged) AS n').get() as { n: number }).n

  beforeEach(() => {
    const writerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-archive-writer-'))
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-archive-project-'))
    spool = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-archive-spool-'))
    keys = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-archive-keys-'))
    process.env.REDLOG_KEYS_DIR = keys
    // A writer that is killed: its last commits are WAL frames no checkpoint
    // ever moved into the database file. The copy taken while it is still open
    // is what a kill -9 leaves on disk.
    db.initDB(writerDir)
    db.bindDBEngagement(ENG)
    ing._resetIngest()
    ops.createOperator({ id: OP, name: 'P', token: ops.generateToken(), isPrimary: true })
    db.getDB().pragma('wal_autocheckpoint = 0')
    for (let i = 0; i < 5; i++) events.insertEvent('marker', { subtype: 'note', text: `before archive ${i}` }, id)
    for (const name of ['timeline.db', 'timeline.db-wal', 'timeline.db-shm']) fs.copyFileSync(path.join(writerDir, name), path.join(project, name))
    db.closeDB()
    fs.rmSync(writerDir, { recursive: true, force: true })
    fs.writeFileSync(path.join(project, 'config.yaml'), 'engagement:\n  id: eng-archive\n')
    archive.writeArchiveMarker(project, 'test')
  })
  afterEach(() => {
    db.closeDB()
    for (const d of [project, spool, keys]) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
  })

  sqlite.it('the fixture has WAL content that was never checkpointed', () => {
    expect(fs.statSync(path.join(project, 'timeline.db-wal')).size).toBeGreaterThan(0)
  })

  sqlite.it('the database cannot be opened for writing, and the attempt changes nothing', () => {
    const before = bytes()
    expect(() => db.initDB(project)).toThrow(archive.ProjectArchivedError)
    expect(bytes()).toEqual(before)
    expect(fs.existsSync(path.join(project, 'http-bodies'))).toBe(false)
  })

  sqlite.it('reads every row, WAL frames included, and writes none through insertEvent, ingest or SQLite', () => {
    const before = bytes()
    db.openArchivedProjectDB(project, ENG)
    expect(db.dbReadOnly()).toBe(true)
    const rows = db.getDB().prepare(`SELECT COUNT(*) AS n FROM events WHERE agent_type = 'marker'`).get() as { n: number }
    expect(rows.n).toBe(5)
    const n = count()

    // insertEvent: every kind, the pause-exempt ones included.
    expect(events.insertEvent('marker', { subtype: 'note', text: 'after archive' }, id)).toBeNull()
    expect(events.insertEvent('system', { subtype: 'config_changed' }, id)).toBeNull()
    // ingest, the door the API and the spool drain use.
    const r = ing.ingest({ agentType: 'shell', data: { subtype: 'command_start', command: 'nmap 10.0.0.1', terminalId: 't1', pid: 1 }, ...id })
    expect(r).toEqual({ event: null, skipped: 'project-archived', companions: [] })
    // Anything that goes around both: SQLite refuses the write itself.
    expect(() => db.getDB().prepare(`DELETE FROM events_logged`).run()).toThrow(/readonly/i)

    expect(count()).toBe(n)
    db.closeDB()
    expect(bytes()).toEqual(before)
  })

  sqlite.it('refuses config writes, every sweep, and the handoff drain', () => {
    db.openArchivedProjectDB(project, ENG)
    const configBytes = fs.readFileSync(path.join(project, 'config.yaml'))
    expect(() => config.saveConfig(project, config.loadConfig(project))).toThrow(archive.ProjectArchivedError)
    expect(() => config.prepareOpenConfig(project)).toThrow(archive.ProjectArchivedError)
    expect(fs.readFileSync(path.join(project, 'config.yaml'))).toEqual(configBytes)

    const keepAll = { retention: { casts: { keepDays: 1, maxBytes: 1 }, screenshots: { keepDays: 1, maxBytes: 1 }, httpBodies: { maxBytes: 1 }, loggedTier: { keepDays: 1 } } }
    expect(retention.sweepRetention(keepAll as never, id)).toEqual({ cast: 0, screenshots: 0, agentTranscripts: 0, httpBodies: 0 })
    expect(retention.sweepLoggedTier({ keepDays: 1 }, id).deleted).toBe(0)
    expect(retention.sweepBodyStore(keepAll as never, id).evicted).toBe(0)
    expect(retention.sweepArtifactStore('cast', keepAll as never, id).evicted).toBe(0)
    expect(retention.cleanLargeSidecars([], Date.now(), id).removed).toBe(0)

    const file = path.join(spool, '0001.json')
    fs.writeFileSync(file, JSON.stringify({ agent_type: 'shell', data: { command: 'whoami' }, _identity: id }))
    expect(drain.drainSpoolOnce(spool, id)).toBeNull()
    expect(fs.existsSync(file)).toBe(true)
  })

  sqlite.it('unarchive restores the ordinary open: rows are written again', () => {
    archive.removeArchiveMarker(project, 'test')
    db.initDB(project)
    db.bindDBEngagement(ENG)
    expect(db.dbReadOnly()).toBe(false)
    expect(events.insertEvent('marker', { subtype: 'note', text: 'after unarchive' }, id)).not.toBeNull()
  })
})

// The common case: the writer closed cleanly, so the project holds only
// timeline.db, with no -wal or -shm beside it. Opening it read-only, reading
// every row and closing it must leave the folder exactly as it was: no file
// added (a -wal or -shm made by the open is a write), and the database's
// bytes and modification time unchanged.
// The folder names: a plain one, and one whose path a `file:` URI has to
// encode (space, `#`, `%`, non-ASCII; `?` cannot be in a Windows file name, so
// test/sqlite-uri.test.ts has it).
describe.each(['redlog-archive-clean-', 'redlog archive #1 % 封存 '])('an archived project a writer closed cleanly, opened read-only (FR-032), in "%s"', (prefix) => {
  let project = ''
  let keys = ''
  const prevKeys = process.env.REDLOG_KEYS_DIR
  const listing = (): Record<string, { size: number; mtimeMs: number; sha256: string }> => Object.fromEntries(
    fs.readdirSync(project).filter((name) => fs.statSync(path.join(project, name)).isFile()).sort().map((name) => {
      const file = path.join(project, name)
      const st = fs.statSync(file)
      return [name, { size: st.size, mtimeMs: st.mtimeMs, sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }]
    }))
  const markers = (): number => (db.getDB().prepare(`SELECT COUNT(*) AS n FROM events WHERE agent_type = 'marker'`).get() as { n: number }).n

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    keys = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-archive-clean-keys-'))
    process.env.REDLOG_KEYS_DIR = keys
    db.initDB(project)
    db.bindDBEngagement(ENG)
    ing._resetIngest()
    ops.createOperator({ id: OP, name: 'P', token: ops.generateToken(), isPrimary: true })
    for (let i = 0; i < 5; i++) events.insertEvent('marker', { subtype: 'note', text: `closed cleanly ${i}` }, id)
    db.closeDB()
    fs.writeFileSync(path.join(project, 'config.yaml'), 'engagement:\n  id: eng-archive\n')
    archive.writeArchiveMarker(project, 'test')
  })
  afterEach(() => {
    db.closeDB()
    for (const d of [project, keys]) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
  })

  sqlite.it('the fixture has no -wal or -shm: the writer checkpointed and removed them', () => {
    expect(fs.existsSync(path.join(project, 'timeline.db'))).toBe(true)
    expect(fs.existsSync(path.join(project, 'timeline.db-wal'))).toBe(false)
    expect(fs.existsSync(path.join(project, 'timeline.db-shm'))).toBe(false)
  })

  sqlite.it('opening, reading every row and closing adds no file and changes no byte or time', () => {
    const before = listing()
    db.openArchivedProjectDB(project, ENG)
    expect(db.dbReadOnly()).toBe(true)
    expect(markers()).toBe(5)
    expect(db.getDB().prepare('SELECT * FROM events_logged').all().length).toBeGreaterThanOrEqual(0)
    // While it is open, too: a -shm made at open and removed at close is a write.
    expect(Object.keys(listing())).toEqual(Object.keys(before))
    db.closeDB()
    expect(listing()).toEqual(before)
  })

  sqlite.it('the hash walk\'s own handle on the archived session (openReadOnlyDB) adds no file either', () => {
    const before = listing()
    db.openArchivedProjectDB(project, ENG)
    const walk = db.openReadOnlyDB()
    expect((walk.prepare(`SELECT COUNT(*) AS n FROM events WHERE agent_type = 'marker'`).get() as { n: number }).n).toBe(5)
    expect(Object.keys(listing())).toEqual(Object.keys(before))
    walk.close()
    db.closeDB()
    expect(listing()).toEqual(before)
  })

  sqlite.it('the query worker\'s open (openReadonlyProjectDB), told by main it is archived, adds no file and changes no byte or time', () => {
    const before = listing()
    db.openReadonlyProjectDB(project, ENG, { archived: true })
    expect(db.dbReadOnly()).toBe(true)
    expect(markers()).toBe(5)
    expect(db.getReadonlyDB()).toBe(db.getDB())
    expect(Object.keys(listing())).toEqual(Object.keys(before))
    db.closeDB()
    expect(listing()).toEqual(before)
  })

  // The marker alone is not enough: main has to say so too, since a writer
  // may have the file. The export worker's frozen open says nothing, so it is
  // the normal read-only open; the database keeps its bytes all the same.
  sqlite.it('the marker without main\'s flag, and the export worker\'s frozen open, are the normal read-only open', () => {
    const before = listing()
    const kept = (): unknown => listing()['timeline.db']
    db.openReadonlyProjectDB(project, ENG)
    expect(markers()).toBe(5)
    expect(fs.existsSync(path.join(project, 'timeline.db-shm'))).toBe(true)
    db.closeDB()
    expect(kept()).toEqual(before['timeline.db'])
    db.openFrozenProjectDB(project, ENG)
    expect(markers()).toBe(5)
    expect(fs.existsSync(path.join(project, 'timeline.db-shm'))).toBe(true)
    db.getDB().exec('ROLLBACK')
    db.closeDB()
    expect(kept()).toEqual(before['timeline.db'])
  })

  sqlite.it('a -wal without a frame (header only, or empty) is left as it is and no -shm is made', () => {
    const wal = path.join(project, 'timeline.db-wal')
    for (const bytes of [Buffer.alloc(0), Buffer.alloc(32, 7)]) {
      fs.writeFileSync(wal, bytes)
      const before = listing()
      db.openArchivedProjectDB(project, ENG)
      expect(markers()).toBe(5)
      db.closeDB()
      expect(listing()).toEqual(before)
    }
  })
})

describe('a live project\'s read-only opens stay the normal ones (a writer has the file)', () => {
  let project = ''
  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-live-readonly-'))
    db.initDB(project)
  })
  afterEach(() => {
    db.closeDB()
    fs.rmSync(project, { recursive: true, force: true })
  })

  // An immutable reader would take no lock and could miss the writer's commits.
  sqlite.it('openReadOnlyDB sees a row the writer commits after it opened', () => {
    db.getDB().exec('CREATE TABLE probe (a INTEGER)')
    const reader = db.openReadOnlyDB()
    const count = (): number => (reader.prepare('SELECT COUNT(*) AS n FROM probe').get() as { n: number }).n
    expect(count()).toBe(0)
    db.getDB().prepare('INSERT INTO probe (a) VALUES (1)').run()
    expect(count()).toBe(1)
    reader.close()
  })

  sqlite.it('openReadonlyProjectDB told it is archived, on a project with no marker, sees a later commit too', async () => {
    db.getDB().exec('CREATE TABLE probe (a INTEGER)')
    db.closeDB()
    const Database = (await import('better-sqlite3')).default
    const writer = new Database(path.join(project, 'timeline.db'))
    try {
      db.openReadonlyProjectDB(project, ENG, { archived: true })
      const count = (): number => (db.getDB().prepare('SELECT COUNT(*) AS n FROM probe').get() as { n: number }).n
      expect(count()).toBe(0)
      writer.prepare('INSERT INTO probe (a) VALUES (1)').run()
      expect(count()).toBe(1)
    } finally {
      db.closeDB()
      writer.close()
    }
  })
})
