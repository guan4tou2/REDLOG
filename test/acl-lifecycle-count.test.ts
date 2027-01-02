import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { requires } from './helpers/requires'
import { clearIcacls, failNextIcacls, icaclsCalls, installIcaclsRecorder } from './helpers/icacls'

// How many icacls processes each lifecycle step starts on Windows, and for
// which paths. Each one blocks the main process (the one that ingests) for as
// long as Windows takes to start it, up to a 5 s timeout. Project open used to
// restrict the mirrored ~/.redlog/api-token every time. It is now replaced
// through a temp file in ~/.redlog/credentials, which is owner-only and
// inheritable once per process, and narrowed itself only when the file there is
// not the one this process last wrote (src/core/fs-acl.ts isOwnWrite).
// ~/.redlog itself is never narrowed: it holds the projects. The lists are exact, so a new call
// on these paths has to be added here on purpose, and a protected path that
// stops being restricted fails here too.

// Read before any test here installs the record itself.
const installedBySetup = typeof (globalThis as Record<symbol, unknown>)[Symbol.for('redlog.test.icaclsRunner')] === 'function'

const sqlite = requires('better-sqlite3')
const listen = requires('listen')

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-acl-count-home-'))
process.env.HOME = HOME
process.env.USERPROFILE = HOME
const TOKEN = path.join(HOME, '.redlog', 'api-token')
const PORT = path.join(HOME, '.redlog', 'api-port')
const CRED_DIR = path.join(HOME, '.redlog', 'credentials')
const KEYS = process.env.REDLOG_KEYS_DIR!

let db: typeof import('../src/core/db/index')
let api: typeof import('../src/core/api-server')
if (sqlite.ok) {
  db = await import('../src/core/db/index')
  api = await import('../src/core/api-server')
}

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const realUser = process.env.USERNAME
const dirs: string[] = []
const project = (name: string): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `redlog-acl-${name}-`))
  dirs.push(d)
  return d
}

/** What `step` restricted, in order. */
function spawned(step: () => unknown): string[][] {
  clearIcacls()
  step()
  return icaclsCalls()
}

const ownerGrant = (target: string): string[] => [target, '/inheritance:r', '/grant:r', 'tester:(F)']
const inheritableGrant = (target: string): string[] => [target, '/inheritance:r', '/grant:r', 'tester:(OI)(CI)(F)']

function open(dir: string): void {
  api.onApiProjectClose()
  db.initDB(dir)
  api.onApiProjectOpen()
}

sqlite.describe('icacls calls per lifecycle step on Windows', () => {
  beforeAll(() => {
    // Load the native module as this platform before pretending to be win32.
    db.initDB(project('warm'))
    db.closeDB()
  })
  beforeEach(() => {
    // A fresh record and an empty memo: each test starts as a new process.
    installIcaclsRecorder()
    Object.defineProperty(process, 'platform', { value: 'win32' })
    process.env.USERNAME = 'tester'
    api.configureApi({ engagementId: 'E', operatorId: 'op', operatorName: 'Op' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', realPlatform)
    if (realUser === undefined) delete process.env.USERNAME
    else process.env.USERNAME = realUser
  })
  afterAll(() => {
    try { db.closeDB() } catch { /* */ }
    for (const d of [...dirs, HOME]) fs.rmSync(d, { recursive: true, force: true })
  })

  it('create, then switch: the mirrored token once, then nothing on an open', () => {
    const a = project('a'), b = project('b')
    // First project: its token, the mirror, the keys directory, the operator's key.
    // FR-078 (Spec 071 T043): the operator credential's mirror sits in a
    // directory made owner-only and inheritable once per process; the mirror
    // inherits it.
    // ~/.redlog itself is never narrowed (it holds the projects). The mirrored
    // token is written through ~/.redlog/credentials, narrowed once per process
    // and inheritable, and renamed into place; the token file is narrowed
    // itself only when it is not one this process wrote (here, the first).
    expect(spawned(() => open(a))).toEqual([
      ownerGrant(path.join(a, 'api-token')), inheritableGrant(CRED_DIR), ownerGrant(TOKEN),
      inheritableGrant(KEYS), ownerGrant(path.join(KEYS, 'op.key'))
    ])
    // A second project: only its own new token.
    expect(spawned(() => open(b))).toEqual([path.join(b, 'api-token')].map(ownerGrant))
    // Switching between projects that exist starts no process at all.
    expect(spawned(() => open(a))).toEqual([])
    expect(spawned(() => open(b))).toEqual([])
    expect(spawned(() => open(a))).toEqual([])
  })

  it('a new operator on an open project: only its key', () => {
    const a = project('op')
    open(a)
    expect(spawned(() => api.setPrimaryOperator('op-2', 'Op Two'))).toEqual([path.join(KEYS, 'op-2.key')].map(ownerGrant))
  })

  // The token is replaced on every open, each time by a new file. One this
  // process wrote was made in ~/.redlog/credentials, carries its owner-only
  // entry across the rename and starts no icacls, however many switches.
  it('the token files this process wrote start no icacls across switches', () => {
    const a = project('own-a'), b = project('own-b')
    open(a); open(b)
    for (let i = 0; i < 3; i++) {
      const before = fs.statSync(TOKEN, { bigint: true }).ino
      expect(spawned(() => open(a))).toEqual([])
      expect(fs.statSync(TOKEN, { bigint: true }).ino).not.toBe(before)
      expect(spawned(() => open(b))).toEqual([])
    }
  })

  // On NTFS a file moved in from elsewhere on the same volume keeps its own
  // ACL instead of inheriting. One this process did not write is narrowed.
  it('a token file moved in from elsewhere is restricted after the next replace', () => {
    const a = project('moved')
    open(a)
    const elsewhere = path.join(project('elsewhere'), 'api-token')
    fs.writeFileSync(elsewhere, 'moved in')
    fs.renameSync(elsewhere, TOKEN)
    expect(spawned(() => open(a))).toEqual([TOKEN].map(ownerGrant))
    expect(spawned(() => open(a))).toEqual([])
  })

  // The skip rests on ~/.redlog/credentials having been narrowed in this
  // process. When that fails, the token file is narrowed itself.
  it('a token written while credentials could not be narrowed is narrowed itself', () => {
    const a = project('creds-failed')
    open(a)
    installIcaclsRecorder() // a new process
    clearIcacls()
    failNextIcacls()
    const calls = spawned(() => open(a))
    expect(calls[0]).toEqual(inheritableGrant(CRED_DIR)) // the one that failed
    expect(calls.slice(1, 2)).toEqual([ownerGrant(TOKEN)])
    expect(fs.readFileSync(TOKEN, 'utf8')).toBe(api.getApiToken())
  })

  it('a mirrored token file replaced since is restricted again on the next open', () => {
    const a = project('replaced')
    open(a)
    fs.rmSync(TOKEN)
    fs.writeFileSync(TOKEN, 'someone else wrote this')
    expect(spawned(() => open(a))).toEqual([TOKEN].map(ownerGrant))
  })

  listen.it('app start restricts the token and the port; the first open of an existing project then starts none', async () => {
    const a = project('start')
    open(a)
    installIcaclsRecorder() // a new process
    clearIcacls()
    await api.startApiServer(0)
    try {
      expect(icaclsCalls()).toEqual([inheritableGrant(CRED_DIR), ownerGrant(TOKEN), ownerGrant(PORT)])
      expect(spawned(() => open(a))).toEqual([])
    } finally {
      api.stopApiServer()
    }
  })
})

describe('the record this file counts on', () => {
  it('is installed by test/setup.ts for every file', () => {
    expect(installedBySetup, 'test/setup.ts must call installIcaclsRecorder(), or every suite that opens a project spawns icacls on Windows').toBe(true)
  })
})
