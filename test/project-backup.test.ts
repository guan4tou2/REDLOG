// Spec 073 FR-038, FR-039 (T056): a project backup is a consistent snapshot
// with a per-file SHA-256 manifest, taken from a closed project without
// changing its bytes, WAL frames a killed writer never checkpointed included;
// and a restore checks everything before it writes anything, never overwrites,
// and lands a project whose chain still verifies.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { afterAll, afterEach, beforeEach, expect, vi } from 'vitest'
import { requires } from './helpers/requires'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-backup-home-'))
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, default: { ...actual, homedir: () => tmpHome }, homedir: () => tmpHome }
})

const sqlite = requires('better-sqlite3')

const backup = await import('../src/core/project-backup')
const pm = await import('../src/core/project-manager')
const signing = await import('../src/core/signing')
const keyChange = await import('../src/core/signing-key-change')
let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let ops: typeof import('../src/core/db/operators')
let config: typeof import('../src/core/config')
let chain: typeof import('../src/core/chain-anchor')
if (sqlite.ok) {
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ops = await import('../src/core/db/operators')
  config = await import('../src/core/config')
  chain = await import('../src/core/chain-anchor')
}

const ENG = 'eng-backup'
const OP = 'op-backup'
const id = { engagementId: ENG, operatorId: OP }
const plenty = async (): Promise<number> => 100 * 1024 ** 3
const sha = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

afterAll(() => { fs.rmSync(tmpHome, { recursive: true, force: true }) })

const open = (): void => { db.initDB(project.path); db.bindDBEngagement(ENG) }
let project: ReturnType<typeof pm.createProject>

sqlite.describe('project backup and restore (FR-038, FR-039)', () => {
  let dest = ''
  let keys = ''
  const prevKeys = process.env.REDLOG_KEYS_DIR
  const sourceBytes = (): Record<string, string> => Object.fromEntries(
    // Not -shm: it is SQLite's index of the WAL, rebuilt by every connection,
    // read-only ones included, and holds no row.
    ['timeline.db', 'timeline.db-wal', 'config.yaml', 'screenshots/shot.png']
      .map((f) => [f, sha(path.join(project.path, ...f.split('/')))]))
  const restoreDeps = (over: Partial<Parameters<typeof backup.restoreBackup>[1]> = {}): Parameters<typeof backup.restoreBackup>[1] => ({
    projectsRoot: pm.projectsRoot(),
    engagementInUse: () => false,
    readIdentity: config.readProjectIdentity,
    localPublicKey: signing.readOperatorPublicKey,
    createLocalKey: (id) => signing.generateOperatorKeyPair(id).publicKey,
    availableBytes: plenty,
    ...over
  })
  async function made(): Promise<string> {
    const r = await backup.backupProject(project.path, project, dest, { appVersion: 'test', availableBytes: plenty, now: Date.UTC(2026, 11, 25, 9, 30) })
    // Every platform, Windows included: no case here skips, so a backup that
    // cannot be made on one (EPERM on fsync, #258) fails every test there.
    expect(r, `backup on ${process.platform}`).toMatchObject({ ok: true })
    return (r as { path: string }).path
  }

  beforeEach(() => {
    fs.rmSync(path.join(tmpHome, '.redlog'), { recursive: true, force: true })
    dest = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-backup-dest-'))
    keys = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-backup-keys-'))
    process.env.REDLOG_KEYS_DIR = keys
    project = pm.createProject('Backup Lab')
    fs.writeFileSync(path.join(project.path, 'config.yaml'), `engagement:\n  id: ${ENG}\noperator:\n  id: ${OP}\n  name: P\n`)
    // A writer that is killed: its last commits are WAL frames that no
    // checkpoint moved into the database file. The project is closed, and
    // this is what is on disk.
    const writer = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-backup-writer-'))
    db.initDB(writer)
    db.bindDBEngagement(ENG)
    ops.createOperator({ id: OP, name: 'P', token: ops.generateToken(), isPrimary: true })
    db.getDB().pragma('wal_autocheckpoint = 0')
    for (let i = 0; i < 6; i++) events.insertEvent('marker', { subtype: 'note', text: `row ${i}` }, id)
    for (const name of ['timeline.db', 'timeline.db-wal', 'timeline.db-shm']) fs.copyFileSync(path.join(writer, name), path.join(project.path, name))
    db.closeDB()
    fs.rmSync(writer, { recursive: true, force: true })
    fs.writeFileSync(path.join(project.path, 'screenshots', 'shot.png'), crypto.randomBytes(4096))
    fs.mkdirSync(path.join(project.path, 'browser-profile'))
    fs.writeFileSync(path.join(project.path, 'browser-profile', 'Cookies'), 'session=secret')
    fs.writeFileSync(path.join(project.path, 'cast-index.db'), 'derived')
  })
  afterEach(() => {
    db.closeDB()
    for (const d of [dest, keys]) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
  })

  sqlite.it('the fixture holds rows only in a WAL that was never checkpointed', () => {
    expect(fs.statSync(path.join(project.path, 'timeline.db-wal')).size).toBeGreaterThan(0)
  })

  sqlite.it('snapshots the WAL rows, lists every file with its SHA-256, and leaves the source bytes as they were', async () => {
    const before = sourceBytes()
    const dir = await made()
    expect(sourceBytes()).toEqual(before)
    expect(path.basename(dir)).toBe(`${project.id}-backup-20261225-093000Z`)

    const read = backup.readBackupManifest(dir)
    expect(read.ok).toBe(true)
    const manifest = (read as { manifest: import('../src/core/project-backup').BackupManifest }).manifest
    expect(manifest.secrets).toEqual({ signingKeys: 'not-included', apiToken: 'not-included' })
    expect(manifest.files.map((f) => f.path).sort()).toEqual(['config.yaml', 'screenshots/shot.png', 'timeline.db'])
    for (const f of manifest.files) expect(sha(path.join(dir, ...f.path.split('/')))).toBe(f.sha256)
    expect(Object.fromEntries(manifest.excluded.map((e) => [e.path, e.reason]))).toMatchObject({
      'timeline.db-wal': 'in-snapshot', 'timeline.db-shm': 'in-snapshot', 'cast-index.db': 'derived', 'browser-profile': 'browser-profile'
    })
    // No key file and no token went in: nothing under ~/.redlog is copied.
    expect(fs.readdirSync(dir).sort()).toEqual(['config.yaml', backup.BACKUP_MANIFEST, 'screenshots', 'timeline.db'])

    // The snapshot is one file holding every row, WAL frames included.
    db.initDB(dir)
    expect((db.getDB().prepare(`SELECT COUNT(*) AS n FROM events WHERE agent_type = 'marker'`).get() as { n: number }).n).toBe(6)
    db.closeDB()
  })

  sqlite.it('refuses before writing when the space is short or unknown, and leaves no partial folder', async () => {
    const short = await backup.backupProject(project.path, project, dest, { appVersion: 't', availableBytes: async () => 1024 })
    expect(short).toMatchObject({ ok: false, reason: 'no-space' })
    const unknown = await backup.backupProject(project.path, project, dest, { appVersion: 't', availableBytes: async () => null })
    expect(unknown).toMatchObject({ ok: false, reason: 'space-unknown' })
    expect(fs.readdirSync(dest)).toEqual([])
  })

  sqlite.it('restores to a new folder with the same bytes, and the chain verifies with the key in the database', async () => {
    const dir = await made()
    const backupBytes = Object.fromEntries(fs.readdirSync(dir).filter((f) => f !== 'screenshots').map((f) => [f, sha(path.join(dir, f))]))
    pm.deleteProject(project.id)
    expect(fs.existsSync(project.path)).toBe(false)

    const r = await backup.restoreBackup(dir, restoreDeps())
    expect(r).toMatchObject({ ok: true, path: project.path, files: 3, signingKey: { kind: 'unchanged' } })
    expect(pm.adoptRestoredProject(project)?.id).toBe(project.id)
    expect(pm.listProjectEntries().map((p) => p.id)).toContain(project.id)
    expect(sha(path.join(project.path, 'screenshots', 'shot.png'))).toBe(sha(path.join(dir, 'screenshots', 'shot.png')))
    expect(JSON.parse(fs.readFileSync(path.join(project.path, backup.RESTORED_FROM), 'utf8')).from).toBe(path.resolve(dir))
    // The backup folder is only read.
    expect(Object.fromEntries(fs.readdirSync(dir).filter((f) => f !== 'screenshots').map((f) => [f, sha(path.join(dir, f))]))).toEqual(backupBytes)

    db.initDB(project.path)
    db.bindDBEngagement(ENG)
    const before = await chain.verifyChainFullAsync()
    expect(before).toMatchObject({ ok: true, walked: 6 })
    expect(before.signedCount).toBe(6)
    // A new row after the restore is signed with the same key and verifies.
    expect(events.insertEvent('marker', { subtype: 'note', text: 'after restore' }, id)).not.toBeNull()
    const after = await chain.verifyChainFullAsync()
    expect(after).toMatchObject({ ok: true, walked: 7, signedCount: 7 })
    db.closeDB()
  })

  sqlite.it('refuses an existing engagement or folder, a changed file and a short disk before writing anything', async () => {
    const dir = await made()
    const root = pm.projectsRoot()
    const listing = (): string[] => fs.readdirSync(root).sort()

    // The project is still there: same folder.
    expect(await backup.restoreBackup(dir, restoreDeps())).toMatchObject({ ok: false, reason: 'folder-exists' })
    pm.deleteProject(project.id)
    const before = listing()

    expect(await backup.restoreBackup(dir, restoreDeps({ engagementInUse: (e) => e === ENG }))).toMatchObject({ ok: false, reason: 'engagement-exists', detail: ENG })
    expect(await backup.restoreBackup(dir, restoreDeps({ availableBytes: async () => 10 }))).toMatchObject({ ok: false, reason: 'no-space' })
    expect(await backup.restoreBackup(dir, restoreDeps({ availableBytes: async () => null }))).toMatchObject({ ok: false, reason: 'space-unknown' })

    // One flipped byte in an attachment.
    const shot = path.join(dir, 'screenshots', 'shot.png')
    const bytes = fs.readFileSync(shot)
    bytes[100] ^= 0xff
    fs.writeFileSync(shot, bytes)
    expect(await backup.restoreBackup(dir, restoreDeps())).toMatchObject({ ok: false, reason: 'hash-mismatch', detail: expect.stringContaining('screenshots/shot.png') })
    bytes[100] ^= 0xff
    fs.writeFileSync(shot, bytes)

    // A file the manifest does not list is not what it says either: a missing one.
    fs.rmSync(path.join(dir, 'config.yaml'))
    expect(await backup.restoreBackup(dir, restoreDeps())).toMatchObject({ ok: false, reason: 'hash-mismatch', detail: expect.stringContaining('config.yaml') })

    expect(listing()).toEqual(before)
  })

  // Spec 073 FR-039 (owner, 2026-12-25): on another computer the restore adds
  // that computer's key for the same operator id; the old rows keep theirs.
  for (const kind of ['none', 'different'] as const) {
    sqlite.it(`on a computer with ${kind === 'none' ? 'no key' : 'a different key'} for the operator, adds a key entry and every row still verifies`, async () => {
      const dir = await made()
      pm.deleteProject(project.id)
      const oldKey = signing.readOperatorPublicKey(OP)!
      const otherComputer = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-backup-keys-other-'))
      process.env.REDLOG_KEYS_DIR = otherComputer
      signing.resetSigningCache()
      try {
        const preexisting = kind === 'different' ? signing.generateOperatorKeyPair(OP).publicKey : null
        const r = await backup.restoreBackup(dir, restoreDeps({ now: Date.now() + 1000 }))
        expect(r.ok).toBe(true)
        const newKey = signing.readOperatorPublicKey(OP)!
        expect(newKey).not.toBe(oldKey)
        if (preexisting) expect(newKey).toBe(preexisting)
        const fingerprint = crypto.createHash('sha256').update(Buffer.from(newKey, 'base64')).digest('hex')
        // The restore names the new key's fingerprint, to be compared out of
        // band, and records it beside the copy.
        expect((r as { signingKey: unknown }).signingKey).toEqual({
          kind: 'added', operatorId: OP, publicKey: newKey, fingerprint, previousFingerprint: crypto.createHash('sha256').update(Buffer.from(oldKey, 'base64')).digest('hex'), endorsed: false, created: kind === 'none'
        })
        const recordFile = path.join(project.path, backup.RESTORED_FROM)
        expect(JSON.parse(fs.readFileSync(recordFile, 'utf8')).signingKey).toMatchObject({ kind: 'added', publicKey: newKey, fingerprint })

        // The first open, as startProject does it: the change row before any other.
        open()
        expect(keyChange.applyRestoredKeyChange(project.path, ENG, signing.readOperatorPublicKey)).toMatchObject({ fingerprint, endorsed: false })
        expect(JSON.parse(fs.readFileSync(recordFile, 'utf8')).signingKey).toMatchObject({ eventId: expect.any(String), at: expect.any(Number) })
        // A second open writes nothing.
        expect(keyChange.applyRestoredKeyChange(project.path, ENG, signing.readOperatorPublicKey)).toBeNull()
        expect(ops.operatorKeyHistory(OP).map((k) => k.publicKey)).toEqual([oldKey, newKey])
        // The change is a chained row signed by the new key; the walk reads
        // the periods from it and names it as not endorsed.
        const walk = await chain.verifyChainFullAsync()
        expect(walk).toMatchObject({ ok: true, walked: 7, signedCount: 7, unendorsedSignedCount: 0 })
        expect(walk.keyChanges).toEqual([expect.objectContaining({ operatorId: OP, fingerprint, endorsed: false, reason: 'restore-other-computer' })])
        expect(events.insertEvent('marker', { subtype: 'note', text: 'on the other computer' }, id)).not.toBeNull()
        expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: true, walked: 8, signedCount: 8, unendorsedSignedCount: 1 })
        db.closeDB()
      } finally {
        fs.rmSync(otherComputer, { recursive: true, force: true })
        process.env.REDLOG_KEYS_DIR = keys
        signing.resetSigningCache()
      }
    })
  }

  // The re-review's M-new: a pending change whose row is not written refuses
  // the open (startProject lets this throw, and stops the project), so this
  // computer signs nothing before the change that names its key.
  for (const failure of ['key-mismatch', 'not-written'] as const) {
    sqlite.it(`a pending key change that cannot be written (${failure}) refuses the open and writes no row`, async () => {
      const dir = await made()
      pm.deleteProject(project.id)
      const other = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-backup-keys-mnew-'))
      const third = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-backup-keys-third-'))
      const useKeys = (d: string): void => { process.env.REDLOG_KEYS_DIR = d; signing.resetSigningCache() }
      try {
        useKeys(other)
        expect(await backup.restoreBackup(dir, restoreDeps({ now: Date.now() + 1000 }))).toMatchObject({ ok: true, signingKey: { kind: 'added' } })
        if (failure === 'key-mismatch') {
          // The folder moved on to a third computer before its first open.
          useKeys(third)
          signing.generateOperatorKeyPair(OP)
        } else {
          // The key's public half is there and its private half is not.
          fs.rmSync(path.join(other, `${OP}.key`))
          signing.resetSigningCache()
        }
        open()
        const count = (): number => (db.getDB().prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n
        const before = count()
        expect(() => keyChange.applyRestoredKeyChange(project.path, ENG, signing.readOperatorPublicKey)).toThrow(`[signing-key-change] ${failure}:`)
        expect(count()).toBe(before)
        expect(ops.operatorKeyHistory(OP)).toHaveLength(1)
        const record = JSON.parse(fs.readFileSync(path.join(project.path, backup.RESTORED_FROM), 'utf8'))
        expect(record.signingKey.eventId).toBeUndefined()
        db.closeDB()
      } finally {
        for (const d of [other, third]) fs.rmSync(d, { recursive: true, force: true })
        useKeys(keys)
      }
    })
  }

  sqlite.it('the open refusal reads the same in the renderer as it is thrown', async () => {
    const { keyChangeRefusal, keyChangeRefusalMessage } = await import('../src/core/key-change-refused')
    // Electron prefixes the message it carries across IPC.
    for (const why of ['key-mismatch', 'not-written'] as const) {
      expect(keyChangeRefusal(`Error invoking remote method 'project:open': Error: ${keyChangeRefusalMessage(why, 'x')}`)).toBe(why)
    }
    expect(keyChangeRefusal('database is locked')).toBeNull()
  })

  sqlite.it('back on the first computer after the second (M1): the first key gets a new period and every row verifies', async () => {
    const first = keys
    const second = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-backup-keys-second-'))
    const useKeys = (dir: string): void => { process.env.REDLOG_KEYS_DIR = dir; signing.resetSigningCache() }
    try {
      const keyA = signing.readOperatorPublicKey(OP)!
      const there = await made()
      pm.deleteProject(project.id)
      useKeys(second)
      expect(await backup.restoreBackup(there, restoreDeps({ now: Date.now() + 1000 }))).toMatchObject({ ok: true, signingKey: { kind: 'added' } })
      expect(pm.adoptRestoredProject(project)).not.toBeNull()
      const keyB = signing.readOperatorPublicKey(OP)!
      open()
      keyChange.applyRestoredKeyChange(project.path, ENG, signing.readOperatorPublicKey)
      events.insertEvent('marker', { subtype: 'note', text: 'on the second computer' }, id)
      db.closeDB()
      const back = await backup.backupProject(project.path, project, dest, { appVersion: 'test', availableBytes: plenty, now: Date.now() + 2000 })
      expect(back).toMatchObject({ ok: true })
      pm.deleteProject(project.id)
      useKeys(first)
      const r = await backup.restoreBackup((back as { path: string }).path, restoreDeps({ now: Date.now() + 3000 }))
      expect(r).toMatchObject({ ok: true, signingKey: { kind: 'added', publicKey: keyA, created: false, endorsed: false } })
      open()
      expect(keyChange.applyRestoredKeyChange(project.path, ENG, signing.readOperatorPublicKey)).toMatchObject({ publicKey: keyA })
      expect(ops.operatorKeyHistory(OP).map((k) => k.publicKey)).toEqual([keyA, keyB, keyA])
      const walk = await chain.verifyChainFullAsync()
      expect(walk).toMatchObject({ ok: true, walked: 9, signedCount: 9 })
      expect(walk.keyChanges.map((c) => c.endorsed)).toEqual([false, false])
      db.closeDB()
    } finally {
      fs.rmSync(second, { recursive: true, force: true })
      useKeys(keys)
    }
  })

  sqlite.it('a key that cannot be made refuses the restore with its own reason and leaves nothing', async () => {
    const dir = await made()
    pm.deleteProject(project.id)
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-backup-keys-fail-'))
    process.env.REDLOG_KEYS_DIR = other
    signing.resetSigningCache()
    try {
      const r = await backup.restoreBackup(dir, restoreDeps({ createLocalKey: () => { throw new Error('the key directory is not writable') } }))
      expect(r).toMatchObject({ ok: false, reason: 'signing-key-failed' })
      expect(fs.existsSync(project.path)).toBe(false)
      expect(fs.readdirSync(pm.projectsRoot()).filter((n) => n.startsWith('.restore-'))).toEqual([])
    } finally {
      fs.rmSync(other, { recursive: true, force: true })
      process.env.REDLOG_KEYS_DIR = keys
      signing.resetSigningCache()
    }
  })

  sqlite.it('a folder without a valid manifest is not a backup, and a manifest cannot name a path outside it', async () => {
    const dir = await made()
    pm.deleteProject(project.id)
    const file = path.join(dir, backup.BACKUP_MANIFEST)
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const bad of ['../escape', '/abs', 'a/../b', 'a\\b', 'C:x']) {
      fs.writeFileSync(file, JSON.stringify({ ...manifest, files: [...manifest.files, { path: bad, bytes: 0, sha256: '0'.repeat(64) }] }))
      expect(await backup.restoreBackup(dir, restoreDeps())).toMatchObject({ ok: false, reason: 'not-a-backup' })
    }
    fs.writeFileSync(file, JSON.stringify({ ...manifest, format: backup.BACKUP_FORMAT + 1 }))
    expect(await backup.restoreBackup(dir, restoreDeps())).toMatchObject({ ok: false, reason: 'format-newer' })
    expect(await backup.restoreBackup(dest, restoreDeps())).toMatchObject({ ok: false, reason: 'not-a-backup' })
    expect(fs.existsSync(project.path)).toBe(false)
  })

  sqlite.it('signingNeed: a chain without a key, or with this computer\'s key, needs nothing', () => {
    expect(backup.signingNeed(null, null)).toBe('none')
    expect(backup.signingNeed(undefined, null)).toBe('none')
    expect(backup.signingNeed('k', 'k')).toBe('none')
    expect(backup.signingNeed('k', null)).toBe('create')
    expect(backup.signingNeed('k', 'j')).toBe('add')
  })
})
