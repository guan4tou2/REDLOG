// Spec 073 FR-039a (owner, 2026-12-25): quick_check on every open; a damaged
// database is never opened and never changed, except REINDEX when every
// problem is inside an index; recovery copies the readable rows into a new
// folder with a report, and the original keeps its bytes.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { requires } from './helpers/requires'

const sqlite = requires('better-sqlite3')
const Database = (await import('better-sqlite3')).default
const recover = await import('../src/core/project-recover')
const backup = await import('../src/core/project-backup')
const integrity = await import('../src/core/db/integrity')
const { isDbDamaged } = await import('../src/core/db-damaged')
const signing = await import('../src/core/signing')
const change = await import('../src/core/signing-key-change')
let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let ops: typeof import('../src/core/db/operators')
let chain: typeof import('../src/core/chain-anchor')
let config: typeof import('../src/core/config')
if (sqlite.ok) {
  config = await import('../src/core/config')
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ops = await import('../src/core/db/operators')
  chain = await import('../src/core/chain-anchor')
}

const ENG = 'eng-integrity'
const OP = 'op-integrity'
const ROWS = 400
const plenty = async (): Promise<number> => 100 * 1024 ** 3
const sha = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const PROJECT = { id: 'p-integrity', name: 'Integrity Lab', createdAt: 1 }

/** Every file of a folder with its SHA-256: what "never touch the original" is checked against. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const visit = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) visit(p)
      else out[p] = sha(path.join(dir, p))
    }
  }
  visit('')
  return out
}

/** Overwrite part of the `nth` leaf page of a table or index. A table page's
 *  header goes (its rows can no longer be read); an index page gets junk in
 *  its cells (quick_check names the tree). */
function damage(dbPath: string, name: string, nth: number, offset = name === 'events' ? 0 : 100): number {
  const d = new Database(dbPath, { readonly: true })
  const pages = d.prepare(`SELECT pageno FROM dbstat WHERE name = ? AND pagetype = 'leaf' ORDER BY pageno`).all(name) as Array<{ pageno: number }>
  const size = d.pragma('page_size', { simple: true }) as number
  d.close()
  const page = pages[nth].pageno
  const fd = fs.openSync(dbPath, 'r+')
  try { fs.writeSync(fd, Buffer.alloc(200, 0xa5), 0, 200, (page - 1) * size + offset) } finally { fs.closeSync(fd) }
  return page
}

/** An index leaf page whose damage REINDEX can undo. Not every one can: a
 *  REINDEX first clears the old tree, and clearing reads its cells, so junk in
 *  a cell (rather than in the cell pointers) fails it. Measured on 15 pages of
 *  a 20,000-row database: 14 of 15 undone with the pointers overwritten, 0 of
 *  15 with junk in the cells. */
function damageIndexRepairably(dbPath: string): void {
  for (let nth = 0; nth < 8; nth++) {
    const probe = `${dbPath}.probe`
    fs.copyFileSync(dbPath, probe)
    damage(probe, 'idx_events_ts', nth)
    const d = new Database(probe)
    let healed = false
    try { d.exec('REINDEX idx_events_ts'); healed = integrity.quickCheck(d).length === 0 } catch { healed = false } finally { d.close() }
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(probe + suffix, { force: true })
    if (healed) { damage(dbPath, 'idx_events_ts', nth); return }
  }
  throw new Error('no index page here is one REINDEX undoes')
}

sqlite.describe('the database check on open and recovery into a copy (FR-039a)', () => {
  let project = ''
  let dest = ''
  let keysA = ''
  let keysB = ''
  const prevKeys = process.env.REDLOG_KEYS_DIR
  const useKeys = (dir: string): void => { process.env.REDLOG_KEYS_DIR = dir; signing.resetSigningCache() }
  const dbPath = (): string => path.join(project, 'timeline.db')

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 25, 9), toFake: ['Date'] })
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-integrity-'))
    dest = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-integrity-dest-'))
    keysA = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-integrity-ka-'))
    keysB = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-integrity-kb-'))
    useKeys(keysA)
    db.initDB(project)
    db.bindDBEngagement(ENG)
    ops.ensurePrimaryOperator(OP, 'Integrity', ops.generateToken())
    const write = (n: number, label: string): void => {
      for (let i = 0; i < n; i++) {
        vi.setSystemTime(Date.now() + 1000)
        events.insertEvent('shell', { subtype: 'command_start', command: `${label} ${i} ${'x'.repeat(600)}` }, { operatorId: OP, engagementId: ENG })
      }
    }
    write(ROWS / 2, 'first key')
    // A signing-key change in the middle, as a restore on another computer writes it.
    useKeys(keysB)
    signing.generateOperatorKeyPair(OP)
    vi.setSystemTime(Date.now() + 60_000)
    change.recordSigningKeyChange({ operatorId: OP, engagementId: ENG, publicKey: signing.readOperatorPublicKey(OP)!, reason: 'restore-other-computer' })
    write(ROWS / 2, 'second key')
    fs.writeFileSync(path.join(project, 'config.yaml'), `engagement:\n  id: ${ENG}\noperator:\n  id: ${OP}\n  name: I\n`)
    db.getDB().pragma('wal_checkpoint(TRUNCATE)')
    db.closeDB()
  })
  afterEach(() => {
    vi.useRealTimers()
    db.closeDB()
    for (const d of [project, dest, keysA, keysB]) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
    signing.resetSigningCache()
  })

  sqlite.it('REINDEX is chosen only when every problem is inside an index', () => {
    const d = new Database(dbPath(), { readonly: true })
    try {
      const root = (name: string): number => (d.prepare('SELECT rootpage FROM sqlite_schema WHERE name = ?').get(name) as { rootpage: number }).rootpage
      const idx = root('idx_events_ts')
      const table = root('events')
      expect(integrity.damagedIndexes(d, [`Tree ${idx} page 9 cell 1: x`, 'Multiple uses for byte 3 of page 9'])).toEqual(['idx_events_ts'])
      expect(integrity.damagedIndexes(d, [`Tree ${idx} page 9 cell 1: x`, `Tree ${table} page 12 cell 0: x`])).toBeNull()
      expect(integrity.damagedIndexes(d, [`Tree ${idx} page 9 cell 1: x`, 'Multiple uses for byte 3 of page 10'])).toBeNull()
      expect(integrity.damagedIndexes(d, [`Tree ${idx} page 9 cell 1: x`, 'Page 77: never used'])).toBeNull()
      expect(integrity.damagedIndexes(d, ['SQLITE_CORRUPT: database disk image is malformed'])).toBeNull()
      expect(integrity.damagedIndexes(d, [])).toBeNull()
    } finally { d.close() }
  })

  sqlite.it('a sound database opens with nothing written about it', async () => {
    db.initDB(project)
    expect(fs.existsSync(path.join(project, integrity.INTEGRITY_LOG))).toBe(false)
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: true })
  })

  sqlite.it('a damaged index is rebuilt in place, recorded, and the project opens with every row and its chain', async () => {
    const before = sha(dbPath())
    damageIndexRepairably(dbPath())
    // Every handle is closed before the next open: Windows refuses to unlink
    // or replace a file that a handle still holds (EBUSY).
    const probe = new Database(dbPath(), { readonly: true })
    try { expect(integrity.quickCheck(probe)).not.toEqual([]) } finally { probe.close() }
    db.initDB(project)
    db.bindDBEngagement(ENG)
    const log = fs.readFileSync(path.join(project, integrity.INTEGRITY_LOG), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(log).toEqual([expect.objectContaining({ action: 'reindex', indexes: ['idx_events_ts'], ok: true, after: [] })])
    expect(log[0].before[0]).toMatch(/^Tree \d+ page \d+/)
    expect(integrity.quickCheck(db.getDB())).toEqual([])
    expect((db.getDB().prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n).toBe(ROWS + 1)
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: true, walked: ROWS + 1 })
    expect(sha(dbPath())).not.toBe(before)
  })

  sqlite.it('a damaged table refuses the open, writable or archived, and leaves the database bytes as they were', () => {
    damage(dbPath(), 'events', 5)
    const before = sha(dbPath())
    let message = ''
    try { db.initDB(project) } catch (e) { message = (e as Error).message }
    expect(isDbDamaged(message)).toBe(true)
    expect(message).toContain('timeline.db failed its integrity check')
    expect(() => db.getDB()).toThrow('Database not initialized')
    expect(sha(dbPath())).toBe(before)
    expect(fs.existsSync(path.join(project, integrity.INTEGRITY_LOG))).toBe(false)
    expect(() => db.openArchivedProjectDB(project, ENG)).toThrow('[db-damaged]')
    expect(sha(dbPath())).toBe(before)
  })

  sqlite.it('an index REINDEX cannot rebuild refuses the open, with the attempt recorded and the database bytes as they were', () => {
    damage(dbPath(), 'idx_events_ts', 0, 3000)
    const before = sha(dbPath())
    expect(() => db.initDB(project)).toThrow('[db-damaged]')
    expect(sha(dbPath())).toBe(before)
    const log = fs.readFileSync(path.join(project, integrity.INTEGRITY_LOG), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(log).toEqual([expect.objectContaining({ action: 'reindex', indexes: ['idx_events_ts'], ok: false })])
  })

  sqlite.it('an archived project with a damaged index is refused, not reindexed', () => {
    damage(dbPath(), 'idx_events_ts', 0)
    const before = sha(dbPath())
    expect(() => db.openArchivedProjectDB(project, ENG)).toThrow('[db-damaged]')
    expect(sha(dbPath())).toBe(before)
    expect(fs.existsSync(path.join(project, integrity.INTEGRITY_LOG))).toBe(false)
  })

  sqlite.it('recovery copies the readable rows into a new folder with a report, and the original keeps every byte', async () => {
    damage(dbPath(), 'events', 5)
    const original = tree(project)
    const r = await recover.recoverProject(project, PROJECT, dest, { appVersion: 'test', availableBytes: plenty })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(tree(project)).toEqual(original)
    expect(path.basename(r.path)).toMatch(/^p-integrity-recovered-\d{8}-\d{6}Z$/)
    expect(fs.readdirSync(dest)).toEqual([path.basename(r.path)])

    const report = r.report
    expect(JSON.parse(fs.readFileSync(path.join(r.path, recover.RECOVERY_REPORT), 'utf8'))).toEqual(report)
    expect(report.quickCheck.length).toBeGreaterThan(0)
    const ev = report.tables.find((t) => t.name === 'events')!
    const lost = ev.unreadable.reduce((n, u) => n + (u.to! - u.from + 1), 0)
    expect(ev.unreadable.length).toBe(1)
    expect(lost).toBeGreaterThan(0)
    expect(ev.kept + lost).toBe(ROWS + 1)
    // One break, where the unreadable rows were; the rows on each side verify.
    expect(report.chain).toMatchObject({ walked: ev.kept, breaks: [{ kind: 'missing-link' }] })
    // The key change is in a part that was kept, and the cache agrees.
    expect(report.keyChanges).toMatchObject({ kept: [{ operatorId: OP, fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) }], inCache: 1, missing: 0 })
    expect(report.files).toEqual({ copied: 1, unreadable: [] })
    expect(report.tables.find((t) => t.name === 'operators')).toMatchObject({ kept: 1, unreadable: [] })

    // The copy is sound, has the kept rows in their rowids and its full-text index.
    const copy = new Database(path.join(r.path, 'timeline.db'), { readonly: true })
    try {
      expect(integrity.quickCheck(copy)).toEqual([])
      expect((copy.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n).toBe(ev.kept)
      expect((copy.prepare(`SELECT COUNT(*) AS n FROM events_fts WHERE events_fts MATCH 'second'`).get() as { n: number }).n).toBeGreaterThan(0)
      expect(copy.pragma('journal_mode', { simple: true })).toBe('delete')
    } finally { copy.close() }

    // It is a backup folder: its manifest lists every file with its hash,
    // the report included, so a restore can make it a project.
    const manifest = backup.readBackupManifest(r.path)
    expect(manifest.ok).toBe(true)
    if (manifest.ok) {
      expect(manifest.manifest.files.map((f) => f.path).sort()).toEqual(['config.yaml', recover.RECOVERY_REPORT, 'timeline.db'])
      for (const f of manifest.manifest.files) expect(sha(path.join(r.path, f.path))).toBe(f.sha256)
    }
    expect(fs.existsSync(path.join(r.path, '.work'))).toBe(false)

    // "Restore from backup" makes it a project, on this computer once the
    // operator has dealt with the original (here: no engagement in use).
    const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-integrity-projects-'))
    try {
      const restored = await backup.restoreBackup(r.path, {
        projectsRoot: projects, engagementInUse: () => false, readIdentity: config.readProjectIdentity,
        localPublicKey: signing.readOperatorPublicKey, createLocalKey: (op) => signing.generateOperatorKeyPair(op).publicKey, availableBytes: plenty
      })
      expect(restored).toMatchObject({ ok: true, signingKey: { kind: 'unchanged' } })
      if (restored.ok) expect(fs.existsSync(path.join(restored.path, recover.RECOVERY_REPORT))).toBe(true)
    } finally { fs.rmSync(projects, { recursive: true, force: true }) }
  })

  sqlite.it('recovery of a sound database keeps every row and finds no break', async () => {
    const r = await recover.recoverProject(project, PROJECT, dest, { appVersion: 'test', availableBytes: plenty })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.report.quickCheck).toEqual([])
    expect(r.report.tables.find((t) => t.name === 'events')).toMatchObject({ kept: ROWS + 1, unreadable: [] })
    expect(r.report.chain).toEqual({ walked: ROWS + 1, breaks: [] })
  })

  sqlite.it('recovery refuses before it writes: no space, a folder in the way, no database', async () => {
    expect(await recover.recoverProject(project, PROJECT, dest, { appVersion: 'test', availableBytes: async () => 10 })).toMatchObject({ ok: false, reason: 'no-space' })
    expect(await recover.recoverProject(project, PROJECT, dest, { appVersion: 'test', availableBytes: async () => null })).toMatchObject({ ok: false, reason: 'space-unknown' })
    const now = Date.now()
    fs.mkdirSync(path.join(dest, `p-integrity-recovered-${backup.stamp(now)}`))
    expect(await recover.recoverProject(project, PROJECT, dest, { appVersion: 'test', availableBytes: plenty, now })).toMatchObject({ ok: false, reason: 'exists' })
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-integrity-empty-'))
    try {
      expect(await recover.recoverProject(empty, PROJECT, dest, { appVersion: 'test', availableBytes: plenty })).toMatchObject({ ok: false, reason: 'no-database' })
    } finally { fs.rmSync(empty, { recursive: true, force: true }) }
    expect(fs.readdirSync(dest)).toEqual([`p-integrity-recovered-${backup.stamp(now)}`])
  })
})
