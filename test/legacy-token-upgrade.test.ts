// Spec 071 T043 (FR-078), as the owner scoped it on 2026-12-25 (option B):
// on its first open after the upgrade a project's token from before is
// registered as `legacy` for that project, the project gets a new operator
// token, and the operator token is mirrored to ~/.redlog/credentials/operator.
// ~/.redlog/api-token keeps holding the operator token; it moves to the
// machine-level `legacy` credential with T044, not here.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-legacyup-'))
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
const REGISTRY = path.join(RC, 'credentials', 'registry.json')
// Obviously fake values of the old shape (64 hex).
const OLD_A = 'a1'.repeat(32)
const OLD_B = 'b2'.repeat(32)
const OLD_C = 'c3'.repeat(32)

describeDB('the project token upgrade (Spec 071 T043, FR-078)', () => {
  let base: string
  const dirs: Record<string, string> = {}

  const call = (method: string, route: string, token: string, body?: unknown) => fetch(`${base}${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const projectToken = (name: string): string => fs.readFileSync(path.join(dirs[name], 'api-token'), 'utf8').trim()
  /** A project made by a version before the upgrade: its token file only. */
  const oldProject = (name: string, token: string): void => {
    dirs[name] = fs.mkdtempSync(path.join(os.tmpdir(), `redlog-legacyup-${name}-`))
    fs.writeFileSync(path.join(dirs[name], 'api-token'), token, { mode: 0o600 })
  }
  const open = (name: string): string => {
    api.onApiProjectClose()
    db.initDB(dirs[name])
    api.configureApi({ engagementId: `eng-${name}`, operatorId: 'op-primary', operatorName: 'Primary', testHooks: false })
    api.onApiProjectOpen()
    return api.getApiToken()
  }
  const legacyEntries = (): Array<{ project?: string; class: string }> =>
    (JSON.parse(fs.readFileSync(REGISTRY, 'utf8')) as { credentials: Array<{ project?: string; class: string }> }).credentials
      .filter((e) => e.class === 'legacy')

  beforeAll(async () => {
    oldProject('a', OLD_A)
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

  it('demotes the old token, mints a new operator token and mirrors it; api-token still holds the operator token', () => {
    const token = open('a')
    expect(token).not.toBe(OLD_A)
    expect(token.startsWith('rlo1.')).toBe(true)
    expect(projectToken('a')).toBe(token)
    expect(fs.readFileSync(API_TOKEN, 'utf8')).toBe(token)
    expect(fs.readFileSync(MIRROR, 'utf8')).toBe(`${token}\n`)
    if (process.platform !== 'win32') {
      expect(fs.statSync(MIRROR).mode & 0o777).toBe(0o600)
      expect(fs.statSync(path.dirname(MIRROR)).mode & 0o777).toBe(0o700)
    }
    expect(operators.resolveOperatorByToken(token)?.id).toBe('op-primary')
    expect(operators.resolveOperatorByToken(OLD_A)).toBeNull()
    expect(creds.verifyLegacyToken(OLD_A, 'eng-a')).toMatchObject({ class: 'legacy', producer: 'legacy', project: 'eng-a' })
    // The registry keeps the old value's digest, never the value.
    expect(fs.readFileSync(REGISTRY, 'utf8')).not.toContain(OLD_A)
    expect(creds.handoffMacKey(creds.verifyLegacyToken(OLD_A, 'eng-a')!.id, 1, Date.now())).toBeNull()
  })

  it('the old token keeps appending to its project and loses read, control and export', async () => {
    const operator = open('a')
    const posted = await call('POST', '/api/events', OLD_A, { agent_type: 'shell', data: { subtype: 'command_start', command: 'id -u', command_id: 'c-legacy-1' } })
    expect(posted.status).toBe(201)
    expect(Object.keys(await posted.json() as object).sort()).toEqual(['id', 'timestamp'])
    expect((await call('POST', '/api/marker', OLD_A, { title: 'from an old hook' })).status).toBe(201)
    for (const [m, r] of [['GET', '/api/status'], ['GET', '/api/recording'], ['GET', '/api/events'], ['POST', '/api/recording'], ['GET', '/api/export/har'], ['GET', '/api/operators']]) {
      expect((await call(m, r, OLD_A, m === 'POST' ? {} : undefined)).status, `${m} ${r}`).toBe(403)
    }
    const who = await (await call('GET', '/api/whoami', OLD_A)).json() as { credential?: { class: string } }
    expect(who.credential?.class).toBe('legacy')
    // The new operator token does everything the old one did.
    expect((await call('GET', '/api/status', operator)).status).toBe(200)
    expect((await call('GET', '/api/recording', operator)).status).toBe(200)
  })

  it('a reopen changes nothing: same operator token, one legacy entry for the project', () => {
    const first = api.getApiToken()
    expect(open('a')).toBe(first)
    expect(open('a')).toBe(first)
    expect(legacyEntries().filter((e) => e.project === 'eng-a')).toHaveLength(1)
  })

  it('another project: its own old token is demoted for it only, and is unknown (401) against the first', async () => {
    oldProject('b', OLD_B)
    const tokenB = open('b')
    expect(tokenB.startsWith('rlo1.')).toBe(true)
    expect(creds.verifyLegacyToken(OLD_B, 'eng-b')?.project).toBe('eng-b')
    // Only the open project's entry counts.
    expect(creds.verifyLegacyToken(OLD_A, 'eng-b')).toBeNull()
    expect((await call('POST', '/api/events', OLD_A, { agent_type: 'shell', data: { subtype: 'command_start', command: 'id -g', command_id: 'c-legacy-2' } })).status).toBe(401)
    expect((await call('GET', '/api/whoami', OLD_A)).status).toBe(401)
    expect((await call('POST', '/api/events', OLD_B, { agent_type: 'shell', data: { subtype: 'command_start', command: 'id -n', command_id: 'c-legacy-3' } })).status).toBe(201)
  })

  it('a new project starts with a token of the new shape and demotes nothing', () => {
    dirs.n = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-legacyup-n-'))
    const before = legacyEntries().length
    const token = open('n')
    expect(token.startsWith('rlo1.')).toBe(true)
    expect(open('n')).toBe(token)
    expect(legacyEntries().length).toBe(before)
  })

  it('a crash after the registration is finished on the next open', () => {
    oldProject('c', OLD_C)
    // As if the last open registered the old value and died before writing.
    expect(creds.registerLegacyToken(OLD_C, 'eng-c')).toEqual({ registered: true, matches: true })
    const token = open('c')
    expect(token.startsWith('rlo1.')).toBe(true)
    expect(projectToken('c')).toBe(token)
    expect(legacyEntries().filter((e) => e.project === 'eng-c')).toHaveLength(1)
  })

  it('a registry that cannot be read leaves the token as the operator\'s, and the next open upgrades', () => {
    const old = 'd4'.repeat(32)
    oldProject('d', old)
    const saved = fs.readFileSync(REGISTRY, 'utf8')
    fs.writeFileSync(REGISTRY, 'not json', { mode: 0o600 })
    try {
      expect(open('d')).toBe(old)
      expect(projectToken('d')).toBe(old)
      expect(operators.resolveOperatorByToken(old)?.id).toBe('op-primary')
    } finally {
      fs.writeFileSync(REGISTRY, saved, { mode: 0o600 })
    }
    const token = open('d')
    expect(token.startsWith('rlo1.')).toBe(true)
    expect(creds.verifyLegacyToken(old, 'eng-d')?.project).toBe('eng-d')
  })

  it('a new token that cannot be written leaves the old one the operator\'s, and the next open finishes', () => {
    const old = 'f6'.repeat(32)
    oldProject('w', old)
    const file = path.join(dirs.w, 'api-token')
    fs.chmodSync(file, 0o400)
    try {
      expect(open('w')).toBe(old)
      expect(projectToken('w')).toBe(old)
      expect(operators.resolveOperatorByToken(old)?.id).toBe('op-primary')
      expect(fs.readFileSync(API_TOKEN, 'utf8')).toBe(old)
    } finally {
      fs.chmodSync(file, 0o600)
    }
    const token = open('w')
    expect(token.startsWith('rlo1.')).toBe(true)
    expect(operators.resolveOperatorByToken(old)).toBeNull()
    expect(creds.verifyLegacyToken(old, 'eng-w')?.project).toBe('eng-w')
  })

  it('a restored file whose token is not the demoted one stays the operator\'s', () => {
    const restored = 'e5'.repeat(32)
    fs.writeFileSync(path.join(dirs.a, 'api-token'), restored, { mode: 0o600 })
    expect(open('a')).toBe(restored)
    expect(creds.verifyLegacyToken(OLD_A, 'eng-a')?.project).toBe('eng-a')
    expect(creds.verifyLegacyToken(restored, 'eng-a')).toBeNull()
  })

  it('a revoked legacy entry no longer authenticates', async () => {
    open('b')
    const registry = JSON.parse(fs.readFileSync(REGISTRY, 'utf8')) as { credentials: Array<{ project?: string; revoked_at?: number }> }
    for (const e of registry.credentials) if (e.project === 'eng-b') e.revoked_at = Date.now()
    fs.writeFileSync(REGISTRY, JSON.stringify(registry), { mode: 0o600 })
    expect(creds.verifyLegacyToken(OLD_B, 'eng-b')).toBeNull()
    expect((await call('POST', '/api/events', OLD_B, { agent_type: 'shell', data: { subtype: 'command_start', command: 'id -a', command_id: 'c-legacy-4' } })).status).toBe(401)
  })

  it('refuses to demote a value of a new shape', () => {
    expect(() => creds.registerLegacyToken('rlo1.' + 'f'.repeat(64), 'eng-x')).toThrow()
    expect(() => creds.registerLegacyToken('rlc1.x', 'eng-x')).toThrow()
    expect(() => creds.registerLegacyToken(OLD_A, '../escape')).toThrow()
  })
})
