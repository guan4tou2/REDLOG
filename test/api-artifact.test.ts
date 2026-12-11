import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'

// POST /api/artifact (D36, ruling 91): the route `redlog attach` calls. A real
// server and a real temp project: what is checked is the row the terminal's
// file becomes.

// api-server.ts resolves the global sidecar from os.homedir() at import; give
// this file its own HOME first (see api-server.test.ts).
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-artifact-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let api: typeof import('../src/core/api-server')
let queryEvents: typeof import('../src/core/db/events').queryEvents
let dbAvailable = false

if (requires('better-sqlite3').ok) {
  const dbMod = await import('../src/core/db/index')
  initDB = dbMod.initDB
  closeDB = dbMod.closeDB
  api = await import('../src/core/api-server')
  queryEvents = (await import('../src/core/db/events')).queryEvents
  dbAvailable = true
}

const listen = requires('listen')
const describeDB = dbAvailable ? listen.describe : describe.skip

describeDB('POST /api/artifact', () => {
  let tmpDir: string
  let outside: string
  let base: string
  let headers: Record<string, string>

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-artifact-'))
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-artifact-loot-'))
    fs.writeFileSync(path.join(tmpDir, 'config.yaml'), 'engagement:\n  id: eng-1\noperator:\n  id: op-primary\n')
    initDB(tmpDir)
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary' })
    const port = await api.startApiServer(0)
    api.onApiProjectOpen()
    base = `http://127.0.0.1:${port}`
    headers = { Authorization: `Bearer ${api.getApiToken()}`, 'Content-Type': 'application/json' }
  })

  afterAll(async () => {
    api.stopApiServer()
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    closeDB()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  const post = (body: unknown) => fetch(`${base}/api/artifact`, { method: 'POST', headers, body: JSON.stringify(body) })
  const rows = () => queryEvents({ agentType: 'file_transfer' }) as unknown as Array<{ operatorId: string; data: Record<string, unknown> }>

  it('copies the file, answers 201 with what was stored, and writes a terminal-sourced row', async () => {
    const file = path.join(outside, 'scan.nmap')
    fs.writeFileSync(file, 'twelve bytes')
    const r = await post({ path: file, terminal_id: 'term-1' })
    expect(r.status).toBe(201)
    const answer = await r.json() as Record<string, unknown>
    expect(answer).toMatchObject({ size: 12, duplicate: false })
    expect(String(answer.stored)).toMatch(/^artifacts\/[0-9a-f]{12}-scan\.nmap$/)
    expect(String(answer.sha256)).toMatch(/^[0-9a-f]{64}$/)
    expect(typeof answer.event_id).toBe('string')
    expect(fs.readFileSync(path.join(tmpDir, String(answer.stored)), 'utf8')).toBe('twelve bytes')
    const added = rows().filter((row) => row.data.terminalId === 'term-1')
    expect(added).toHaveLength(1)
    expect(added[0].data).toMatchObject({ subtype: 'artifact_added', source: 'terminal', terminalId: 'term-1', size: 12, sha256: answer.sha256 })
    expect(added[0].operatorId).toBe('op-primary')
    // The row says which door it came through, as every row this API writes does.
    expect(added[0].data._ingest).toMatchObject({ door: 'legacy-api' })
  })

  it('says duplicate when the same bytes are attached again', async () => {
    const file = path.join(outside, 'again.txt')
    fs.writeFileSync(file, 'same bytes')
    expect((await (await post({ path: file })).json() as { duplicate: boolean }).duplicate).toBe(false)
    expect((await (await post({ path: file })).json() as { duplicate: boolean }).duplicate).toBe(true)
  })

  it('a relative path is 400 and nothing is read', async () => {
    const r = await post({ path: 'scan.nmap' })
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ error: 'path must be an absolute path' })
  })

  it.each([{}, { path: '' }, { path: 5 }, { path: `/${'a'.repeat(4096)}` }])('a path of %j is 400', async (body) => {
    expect((await post(body)).status).toBe(400)
  })

  it('a terminal_id that is not a string of at most 200 characters is 400', async () => {
    const file = path.join(outside, 'tid.txt')
    fs.writeFileSync(file, 'x')
    expect((await post({ path: file, terminal_id: 7 })).status).toBe(400)
    expect((await post({ path: file, terminal_id: 't'.repeat(201) })).status).toBe(400)
  })

  it('an unknown field is 400 and writes nothing', async () => {
    const file = path.join(outside, 'unknown.txt')
    fs.writeFileSync(file, 'x')
    const before = rows().length
    const r = await post({ path: file, source: 'operator' })
    expect(r.status).toBe(400)
    expect(rows()).toHaveLength(before)
  })

  it('a directory is 400 not-a-file', async () => {
    const r = await post({ path: outside })
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ error: 'not a regular file', code: 'not-a-file' })
  })

  it('an empty file is 400 empty, and nothing is copied or recorded', async () => {
    const file = path.join(outside, 'empty.txt')
    fs.writeFileSync(file, '')
    const before = rows().length
    const stored = fs.readdirSync(path.join(tmpDir, 'artifacts')).length
    const r = await post({ path: file })
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ error: 'the file is empty', code: 'empty' })
    expect(rows()).toHaveLength(before)
    expect(fs.readdirSync(path.join(tmpDir, 'artifacts'))).toHaveLength(stored)
  })

  it('a missing file is 400 unreadable', async () => {
    const r = await post({ path: path.join(outside, 'nope.txt') })
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ error: 'the file could not be read', code: 'unreadable' })
  })

  it('without a token it is 401', async () => {
    const r = await fetch(`${base}/api/artifact`, { method: 'POST', body: '{}' })
    expect(r.status).toBe(401)
  })
})
