// C3.2: Settings rotates the open project's operator token. From then on the
// old value is refused, and so is the project's legacy value from before the
// FR-078 upgrade (owner, 2026-12-26, option A). No grace period. Synthetic
// tokens; a real listener and a real project database.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-rotate-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

let api: typeof import('../src/core/api-server')
let db: typeof import('../src/core/db/index')
let operators: typeof import('../src/core/db/operators')
let creds: typeof import('../src/core/credentials')
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  db = await import('../src/core/db/index')
  api = await import('../src/core/api-server')
  operators = await import('../src/core/db/operators')
  creds = await import('../src/core/credentials')
  dbAvailable = true
}
const listen = requires('listen')
const describeDB = dbAvailable ? listen.describe : describe.skip

const RC = path.join(FAKE_HOME, '.redlog')
const API_TOKEN = path.join(RC, 'api-token')
const MIRROR = path.join(RC, 'credentials', 'operator')
// Obviously fake values of the old shape (64 hex).
const OLD_A = 'a1'.repeat(32)
const OLD_B = 'b2'.repeat(32)

describeDB('operator token rotation (C3.2)', () => {
  let base: string
  const dirs: Record<string, string> = {}
  let seq = 0

  const call = (method: string, route: string, token: string, body?: unknown) => fetch(`${base}${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const post = (token: string) => call('POST', '/api/events', token, { agent_type: 'shell', data: { subtype: 'command_start', command: `id -u #${++seq}`, command_id: `c-rot-${seq}` } })
  const projectToken = (name: string): string => fs.readFileSync(path.join(dirs[name], 'api-token'), 'utf8').trim()
  const oldProject = (name: string, token: string): void => {
    dirs[name] = fs.mkdtempSync(path.join(os.tmpdir(), `redlog-rotate-${name}-`))
    fs.writeFileSync(path.join(dirs[name], 'api-token'), token, { mode: 0o600 })
  }
  const open = (name: string): string => {
    api.onApiProjectClose()
    db.initDB(dirs[name])
    api.configureApi({ engagementId: `eng-${name}`, operatorId: 'op-primary', operatorName: 'Primary', testHooks: false })
    api.onApiProjectOpen()
    return api.getApiToken()
  }

  beforeAll(async () => {
    oldProject('a', OLD_A)
    oldProject('b', OLD_B)
    db.initDB(dirs.a)
    api.configureApi({ engagementId: 'eng-a', operatorId: 'op-primary', operatorName: 'Primary', testHooks: false })
    const port = await api.startApiServer(0)
    base = `http://127.0.0.1:${port}`
  })

  afterAll(async () => {
    api.stopApiServer()
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    db.closeDB()
    for (const d of Object.values(dirs)) fs.rmSync(d, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  it('refuses the old operator token and the legacy value at once, and the new token does everything', async () => {
    open('b') // project b gets its own legacy entry, which a's rotation leaves alone
    const before = open('a')
    expect((await post(before)).status).toBe(201)
    expect((await post(OLD_A)).status).toBe(201) // the legacy value appends before the rotation

    const r = api.rotateOperatorToken()
    expect(r).toMatchObject({ ok: true, revokedLegacy: 1, projectFile: path.join(dirs.a, 'api-token'), machineFile: API_TOKEN })
    const after = api.getApiToken()
    expect(after).not.toBe(before)
    expect(after.startsWith('rlo1.')).toBe(true)

    expect((await post(before)).status).toBe(401)
    expect((await call('GET', '/api/status', before)).status).toBe(401)
    expect((await post(OLD_A)).status).toBe(401)
    expect((await call('GET', '/api/whoami', OLD_A)).status).toBe(401)
    expect(creds.verifyLegacyToken(OLD_A, 'eng-a')).toBeNull()

    expect((await post(after)).status).toBe(201)
    expect((await call('GET', '/api/status', after)).status).toBe(200)
    expect(operators.resolveOperatorByToken(after)?.id).toBe('op-primary')
    expect(operators.resolveOperatorByToken(before)).toBeNull()

    // Every file a reader takes the token from holds the new value.
    expect(projectToken('a')).toBe(after)
    expect(fs.readFileSync(API_TOKEN, 'utf8')).toBe(after)
    expect(fs.readFileSync(MIRROR, 'utf8')).toBe(`${after}\n`)
    // The response names the files, never the value.
    expect(JSON.stringify(r)).not.toContain(after)
  })

  it('a reopen keeps the rotated token and does not bring the legacy value back', async () => {
    const rotated = api.getApiToken()
    expect(open('a')).toBe(rotated)
    expect((await post(OLD_A)).status).toBe(401)
    expect((await post(rotated)).status).toBe(201)
  })

  it('leaves another project\'s legacy value alone', async () => {
    expect(creds.verifyLegacyToken(OLD_B, 'eng-b')).toMatchObject({ class: 'legacy', project: 'eng-b' })
    open('b')
    expect((await post(OLD_B)).status).toBe(201)
    open('a')
  })

  it('a second rotation has no legacy value left to revoke', () => {
    expect(api.rotateOperatorToken()).toMatchObject({ ok: true, revokedLegacy: 0 })
  })

  // The registry write is made to fail at its rename, so this runs on every
  // OS (a chmod'ed folder stops nothing on Windows or for root).
  it('changes nothing when the legacy value cannot be revoked', async () => {
    oldProject('c', 'c3'.repeat(32))
    const token = open('c')
    const registry = path.resolve(RC, 'credentials', 'registry.json')
    const rename = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.resolve(String(to)) === registry) throw Object.assign(new Error('injected: registry not writable'), { code: 'EROFS' })
      return rename(from, to)
    })
    try {
      expect(api.rotateOperatorToken()).toMatchObject({ ok: false, error: 'failed' })
    } finally {
      spy.mockRestore()
    }
    expect(api.getApiToken()).toBe(token)
    expect(projectToken('c')).toBe(token)
    expect(fs.readFileSync(API_TOKEN, 'utf8')).toBe(token)
    expect((await post(token)).status).toBe(201)
    expect((await post('c3'.repeat(32))).status).toBe(201)
    open('a')
  })

  // A restored project (#311): the first open replaces the token file the
  // backup brought and marks the note issued. A rotation after that works as
  // in any project, and the next open keeps the rotated token, since the note
  // no longer says pending.
  it('rotates a restored project after its first open issued a token', async () => {
    const planted = `rlo1.${'d5'.repeat(24)}`
    dirs.r = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-rotate-r-'))
    const note = path.join(dirs.r, 'restored-from.json')
    fs.writeFileSync(note, JSON.stringify({ restoredAt: 1, apiToken: 'pending' }))
    fs.writeFileSync(path.join(dirs.r, 'api-token'), planted, { mode: 0o600 })
    const issued = open('r')
    expect(issued).not.toBe(planted)
    expect(JSON.parse(fs.readFileSync(note, 'utf8')).apiToken).toBe('issued')

    const r = api.rotateOperatorToken()
    expect(r).toMatchObject({ ok: true })
    const fresh = api.getApiToken()
    expect(fresh).not.toBe(issued)
    expect(projectToken('r')).toBe(fresh)
    expect((await post(issued)).status).toBe(401)
    expect((await post(planted)).status).toBe(401)
    expect((await post(fresh)).status).toBe(201)

    expect(open('r')).toBe(fresh)
    expect(JSON.parse(fs.readFileSync(note, 'utf8')).apiToken).toBe('issued')
    open('a')
  })

  it('refuses with no project open', () => {
    api.onApiProjectClose()
    expect(api.rotateOperatorToken()).toEqual({ ok: false, error: 'no-project' })
    open('a')
  })
})
