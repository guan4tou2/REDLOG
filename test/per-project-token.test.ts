import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'

// Per-project token isolation (docs/archive/DESIGN-OPEN-ITEMS.md §2, PRD A3): each
// engagement carries its own API secret, so a token from one project does not
// authenticate another and a finished engagement's token can be revoked
// independently. DB-backed, so it rides the native-module guard.
let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let api: typeof import('../src/core/api-server')
let ops: typeof import('../src/core/db/operators')
let dbAvailable = false

// Give this file its own HOME before api-server is imported.
//
// `api-server.ts` resolves the global sidecar once at module scope, from
// os.homedir(). Two things followed from letting that be the real home. The
// small one: vitest runs files in parallel, so any other file calling
// onApiProjectOpen() rewrote ~/.redlog/api-token between this file's write and
// its read, and the suite went red roughly one run in three — for a collision,
// not a defect. The larger one: `npm test` was reaching into the operator's
// actual ~/.redlog. It backed the token up and put it back, but a run killed
// partway through left a test token in place of the real one.
//
// Redirecting homedir() for this file fixes both. It has to happen before the
// import, which is why the import is dynamic and this block sits above it.
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tokhome-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

if (requires('better-sqlite3').ok) {
  const d =await import('../src/core/db/index')
  initDB = d.initDB; closeDB = d.closeDB
  api = await import('../src/core/api-server')
  ops = await import('../src/core/db/operators')
  dbAvailable = true
}

const describeDB = dbAvailable ? describe : describe.skip

// The sidecar, inside this file's own home — never the operator's.
const RC = path.join(FAKE_HOME, '.redlog')
const TOKEN_PATH = path.join(RC, 'api-token')
const readIf = (p: string): string | null => { try { return fs.readFileSync(p, 'utf8') } catch { return null } }

describeDB('per-project token isolation', () => {
  let dirA: string
  let dirB: string
  beforeAll(() => {
    dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tokA-'))
    dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tokB-'))
    api.configureApi({ engagementId: 'A', operatorId: 'op', operatorName: 'Op' })
  })
  afterAll(() => {
    try { closeDB() } catch { /* */ }
    // No backup/restore dance any more — the home this wrote into is ours.
    fs.rmSync(dirA, { recursive: true, force: true })
    fs.rmSync(dirB, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  it('each project mints its own token, persisted in the project dir', () => {
    initDB(dirA); api.onApiProjectOpen()
    const tokenA = api.getApiToken()
    expect(tokenA).toBeTruthy()
    expect(fs.existsSync(path.join(dirA, 'api-token'))).toBe(true)

    initDB(dirB); api.onApiProjectOpen()
    const tokenB = api.getApiToken()
    expect(tokenB).toBeTruthy()
    expect(tokenB).not.toBe(tokenA)
    // The global sidecar mirrors whichever project is currently open (for the
    // shell hook / CLI, which read it every call).
    expect(readIf(TOKEN_PATH)).toBe(tokenB)
    // Spec 071 FR-078 (T043): a project made since the upgrade starts with a
    // token of the new shape, also mirrored to the operator credential's path.
    // api-token keeps the same value until T044 (owner, 2026-12-25).
    expect(tokenA.startsWith('rlo1.')).toBe(true)
    expect(tokenB.startsWith('rlo1.')).toBe(true)
    expect(readIf(path.join(RC, 'credentials', 'operator'))).toBe(`${tokenB}\n`)
  })

  it('re-opening a project restores its own token, and the other token no longer resolves', () => {
    initDB(dirA); api.onApiProjectOpen()
    const tokenA = api.getApiToken()
    // A's operator resolves A's token...
    expect(ops.resolveOperatorByToken(tokenA)?.isPrimary).toBe(true)

    // Capture B's token, then switch back to A: B's token must not resolve
    // against A's DB.
    initDB(dirB); api.onApiProjectOpen()
    const tokenB = api.getApiToken()
    initDB(dirA); api.onApiProjectOpen()
    expect(api.getApiToken()).toBe(tokenA)          // A restored from its file
    expect(ops.resolveOperatorByToken(tokenB)).toBeNull() // B's secret is dead here
  })

  // Settings can change the operator while the project stays open. The token
  // is the project's, not the operator's: it keeps working, and what arrives
  // with it is attributed to the new operator from then on.
  it('an operator changed while the project is open takes over the same token', () => {
    initDB(dirA); api.onApiProjectOpen()
    const token = api.getApiToken()
    api.setPrimaryOperator('op-2', 'Op Two')
    expect(api.getApiToken()).toBe(token)
    expect(ops.resolveOperatorByToken(token)).toMatchObject({ id: 'op-2', name: 'Op Two', isPrimary: true })
  })
  // A restored project's first open (review of #311). The restore leaves token
  // files out by name; a backup that spells the name another way (`API-TOKEN`
  // on APFS or NTFS) would still put a file where this reads `api-token`. The
  // first open after a restore replaces whatever is there, read-only or not,
  // and later opens keep the token it issued.
  it('the first open of a restored project replaces a token file the backup brought', () => {
    const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tokC-'))
    try {
      const planted = `rlo1.${'c4'.repeat(24)}`
      const note = path.join(dirC, 'restored-from.json')
      fs.writeFileSync(note, JSON.stringify({ restoredAt: 1, apiToken: 'pending' }))
      fs.writeFileSync(path.join(dirC, 'api-token'), planted, { mode: 0o400 })
      initDB(dirC); api.onApiProjectOpen()
      const token = api.getApiToken()
      expect(token).not.toBe(planted)
      expect(fs.readFileSync(path.join(dirC, 'api-token'), 'utf8')).toBe(token)
      expect(readIf(TOKEN_PATH)).toBe(token)
      expect(ops.resolveOperatorByToken(planted)).toBeNull()
      expect(JSON.parse(fs.readFileSync(note, 'utf8'))).toEqual({ restoredAt: 1, apiToken: 'issued' })

      initDB(dirC); api.onApiProjectOpen()
      expect(api.getApiToken()).toBe(token)
    } finally {
      try { closeDB() } catch { /* */ }
      fs.rmSync(dirC, { recursive: true, force: true })
    }
  })

  it('a project restored before the note said so, or never restored, keeps its token file', () => {
    const dirD = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tokD-'))
    try {
      fs.writeFileSync(path.join(dirD, 'restored-from.json'), JSON.stringify({ restoredAt: 1 }))
      initDB(dirD); api.onApiProjectOpen()
      const token = api.getApiToken()
      initDB(dirD); api.onApiProjectOpen()
      expect(api.getApiToken()).toBe(token)
      expect(JSON.parse(fs.readFileSync(path.join(dirD, 'restored-from.json'), 'utf8'))).toEqual({ restoredAt: 1 })
    } finally {
      try { closeDB() } catch { /* */ }
      fs.rmSync(dirD, { recursive: true, force: true })
    }
  })
  // When the project's token cannot be read or written, the token in memory
  // was the previous project's. Registered for this one, it opened both.
  const opensWithoutItsFile = (setup: (dir: string) => () => void): void => {
    initDB(dirA); api.onApiProjectOpen()
    const tokenA = api.getApiToken()
    const dirE = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tokE-'))
    const undo = setup(dirE)
    try {
      initDB(dirE); api.onApiProjectOpen()
      const token = api.getApiToken()
      expect(token).not.toBe(tokenA)
      expect(token.startsWith('rlo1.')).toBe(true)
      expect(ops.resolveOperatorByToken(tokenA)).toBeNull()
      expect(ops.resolveOperatorByToken(token)).toMatchObject({ isPrimary: true })
      expect(readIf(TOKEN_PATH)).toBe(token)
    } finally {
      undo()
      try { closeDB() } catch { /* */ }
      fs.rmSync(dirE, { recursive: true, force: true })
    }
    initDB(dirA); api.onApiProjectOpen()
    expect(api.getApiToken()).toBe(tokenA)
  }

  it('a project whose api-token is a directory gets a new token, not the previous project\'s', () => {
    opensWithoutItsFile((dir) => { fs.mkdirSync(path.join(dir, 'api-token')); return () => {} })
  })

  // A read-only project folder: the write of a new project's token fails. The
  // failure is injected so the case runs on Windows and as root too.
  it('a project whose token cannot be written gets a new token, not the previous project\'s', () => {
    opensWithoutItsFile((dir) => {
      const target = path.resolve(dir, 'api-token')
      const write = fs.writeFileSync
      const spy = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...rest) => {
        if (typeof file === 'string' && path.resolve(file) === target) throw Object.assign(new Error('injected: read-only folder'), { code: 'EACCES' })
        return (write as (...a: unknown[]) => void)(file, ...rest)
      })
      return () => spy.mockRestore()
    })
  })

  // The mode of an in-place write applied only when the file was created.
  it('a machine token file left 0644 is replaced, owner-only', () => {
    fs.mkdirSync(RC, { recursive: true })
    fs.writeFileSync(TOKEN_PATH, 'stale', { mode: 0o644 })
    fs.chmodSync(TOKEN_PATH, 0o644)
    const before = fs.statSync(TOKEN_PATH).ino
    initDB(dirA); api.onApiProjectOpen()
    expect(readIf(TOKEN_PATH)).toBe(api.getApiToken())
    if (process.platform !== 'win32') {
      expect(fs.statSync(TOKEN_PATH).mode & 0o777).toBe(0o600)
      expect(fs.statSync(TOKEN_PATH).ino).not.toBe(before) // replaced, not rewritten in place
    }
    expect(fs.readdirSync(RC).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })
})
