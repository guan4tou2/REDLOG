// @vitest-environment jsdom
//
// #4 R08: the disk under `timeline.db` fills while the app is recording. The
// real ENOSPC run (e2e/disk-full-preservation.spec.ts) needs a small mounted
// volume and runs on darwin only, so CI never saw a write to the timeline fail.
//
// Here the failure is SQLite's own: `max_page_count` is set to the database's
// current size on the app's own connection, so the next write that needs a
// page fails with a genuine SQLITE_FULL ("database or disk is full") and an
// automatic rollback, the same error a full disk gives. The event goes through
// the real API server and ingest into the real database. What must hold:
//
//   - the producer is told the write failed (a 5xx, which the proxy and the
//     shell hooks treat as "spool and say so"), never a 2xx;
//   - nothing of the refused event is in the record, and what was there
//     before is still readable and its chain still verifies;
//   - Capture Health says writing is broken while it is, and after space is
//     back and the verdict recovers it still says the session had a failure;
//   - the Capture Health card shows that line.
//
// Not covered: a full disk under the spool directory or under the body store,
// and whether a gap record can be written at all on a full disk (#4 §3 does
// not require it).
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { I18nProvider } from '../src/renderer/src/i18n'
import { CaptureHealthCard } from '../src/renderer/src/components/CaptureHealth'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-dbfull-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

let db: typeof import('../src/core/db/index') | null = null
let api: typeof import('../src/core/api-server') | null = null
let health: typeof import('../src/core/capture-health') | null = null
let chain: typeof import('../src/core/chain-anchor') | null = null
if (requires('better-sqlite3').ok) {
  db = await import('../src/core/db/index')
  api = await import('../src/core/api-server')
  health = await import('../src/core/capture-health')
  chain = await import('../src/core/chain-anchor')
}
const listen = requires('listen')
const describeDB = db ? listen.describe : describe.skip

afterEach(() => cleanup())

/** POST one event the way a producer does; the status and body it got back. */
function post(port: number, token: string, payload: unknown): Promise<{ status: number; body: string }> {
  const body = JSON.stringify(payload)
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/events', method: 'POST', headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)
    } }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { text += c })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

describeDB('a full disk under timeline.db (SQLITE_FULL)', () => {
  let projectDir: string
  let port: number
  let token: string

  beforeAll(async () => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-dbfull-'))
    db!.initDB(projectDir)
    api!.configureApi({ engagementId: 'eng-full', operatorId: 'op-primary', operatorName: 'Primary' })
    port = await api!.startApiServer(0)
    api!.onApiProjectOpen()
    token = api!.getApiToken()
  })
  afterAll(async () => {
    api!.stopApiServer()
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    db!.closeDB()
    fs.rmSync(projectDir, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  const command = (name: string, size = 0) => ({ agent_type: 'shell', data: {
    subtype: 'command_end', command: name, terminal_id: `full-${name}`, exit_code: 0,
    // Enough bytes that the row needs pages the capped database does not have.
    ...(size ? { output: 'x'.repeat(size) } : {})
  } })
  const rowsFor = (name: string): number =>
    (db!.getDB().prepare(`SELECT COUNT(*) AS n FROM events WHERE json_extract(data, '$.command') = ?`).get(name) as { n: number }).n
  const total = (): number => (db!.getDB().prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n

  it('refuses the write with a 5xx, keeps what was there, says so in Capture Health, and still says it after recovery', async () => {
    const conn = db!.getDB()
    for (let i = 0; i < 3; i++) expect((await post(port, token, command(`before-${i}`))).status).toBe(201)
    expect(rowsFor('before-0')).toBe(1)
    const rowsBefore = total()
    const start = health!.getCaptureHealth(Date.now() + 10_000)
    expect(start.dbErrorTotal).toBe(0)

    // The disk is full: the database may not grow by one page.
    const normalMax = conn.pragma('main.max_page_count', { simple: true }) as number
    conn.pragma(`main.max_page_count=${conn.pragma('main.page_count', { simple: true })}`)
    const refused: Array<{ status: number; body: string }> = []
    for (let i = 0; i < 3; i++) refused.push(await post(port, token, command(`during-${i}`, 64 * 1024)))
    // Told it failed, every time, and not with a dedup/pause answer a producer
    // would take as "no need to retry".
    expect(refused.map(r => r.status)).toEqual([500, 500, 500])
    expect(refused.map(r => r.body).join('')).not.toMatch(/"id"/)
    // Nothing of the refused events, and nothing lost of what was there.
    for (let i = 0; i < 3; i++) expect(rowsFor(`during-${i}`)).toBe(0)
    expect(total()).toBe(rowsBefore)
    expect(rowsFor('before-2')).toBe(1)

    // While it is failing: the verdict is dark and the failure is named.
    const now = Date.now() + 10_000
    const failing = health!.getCaptureHealth(now)
    expect(failing.verdict).toBe('dark')
    expect(failing.lastDbError).toMatchObject({ source: 'api-event-write' })
    expect(failing.lastDbError!.message).toMatch(/database or disk is full/)
    expect(failing.dbErrorTotal).toBe(3)
    expect(failing.dbErrorFirstAt).not.toBeNull()

    // Space is back: the next event is written and the record verifies whole.
    conn.pragma(`main.max_page_count=${normalMax}`)
    expect((await post(port, token, command('after', 64 * 1024))).status).toBe(201)
    expect(rowsFor('after')).toBe(1)
    expect(total()).toBe(rowsBefore + 1)
    const verified = await chain!.verifyChainFullAsync()
    expect(verified.ok, JSON.stringify(verified)).toBe(true)

    // A minute on, "is writing broken now" has cleared; "this session had
    // write failures" has not.
    const later = health!.getCaptureHealth(now + 120_000)
    expect(later.lastDbError).toBeUndefined()
    expect(later.verdict).not.toBe('dark')
    expect(later.dbErrorTotal).toBe(3)
    expect(later.dbErrorFirstAt).toBe(failing.dbErrorFirstAt)

    // And the card says it, from the payload the app computes.
    localStorage.setItem('redlog-locale', 'en')
    ;(window as unknown as { redlog: unknown }).redlog = { config: { get: async () => ({}), save: async () => true } }
    const { container } = render(<I18nProvider>{/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <CaptureHealthCard capture={later as any} onNavigate={() => {}} onRefresh={() => {}} /></I18nProvider>)
    expect(container.querySelector('[data-testid="capture-db-gaps"]')?.textContent).toMatch(/3 write failure\(s\) this session.*the record has gaps/)
  })
})
