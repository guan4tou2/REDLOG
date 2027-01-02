// #306: a shell's outbox lags, so what was typed in a pause can reach
// POST /api/events after the resume. It is not recorded. The other side stays
// as ruled (owner, 2026-11-13 and 2027-01-02): what arrives during a pause is
// refused, whatever time it claims.
// Real server and database; the POSTs are synthetic.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { requires } from './helpers/requires'

// api-server.ts reads the global sidecar location from os.homedir() at module
// scope (same isolation as test/api-events-legacy-mapping.test.ts).
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apihome-pause-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

const sqlite = requires('better-sqlite3')
const listen = requires('listen')

let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let api: typeof import('../src/core/api-server')
let ing: typeof import('../src/core/ingest')
let bus: typeof import('../src/core/event-bus')
let drainSpoolOnce: typeof import('../src/core/spool-drain').drainSpoolOnce
if (sqlite.ok && listen.ok) {
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  api = await import('../src/core/api-server')
  ing = await import('../src/core/ingest')
  bus = await import('../src/core/event-bus')
  drainSpoolOnce = (await import('../src/core/spool-drain')).drainSpoolOnce
}

const ENG = 'eng-pause-live'
const OP = 'op-pause-live'
const id = { engagementId: ENG, operatorId: OP }
const SEC = 1000
const PAUSED = { ok: true, recording: false, skipped: 'recording paused' }

const describeApi = sqlite.ok ? listen.describe : sqlite.describe

describeApi('an event delivered across a pause boundary (#306)', () => {
  let dir = ''
  let keys = ''
  let base = ''
  let token = ''
  let T0 = 0
  const prevKeys = process.env.REDLOG_KEYS_DIR

  beforeAll(async () => {
    keys = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pause-live-keys-'))
    process.env.REDLOG_KEYS_DIR = keys
  })
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pause-live-'))
    T0 = Date.now()
    vi.useFakeTimers({ now: T0, toFake: ['Date'] })
    db.initDB(dir)
    db.bindDBEngagement(ENG)
    ing._resetIngest()
    api.configureApi({ engagementId: ENG, operatorId: OP, operatorName: 'Pause' })
    const port = await api.startApiServer(0)
    api.onApiProjectOpen()
    base = `http://127.0.0.1:${port}`
    token = api.getApiToken()
    events.insertEvent('system', { subtype: 'session_start' }, id)
  })
  afterEach(async () => {
    if (bus.eventBus.paused) bus.eventBus.resume('ui')
    vi.useRealTimers()
    api.stopApiServer()
    // Windows cannot remove a directory that still holds an open database.
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    db.closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  afterAll(() => {
    for (const d of [keys, FAKE_HOME]) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
  })

  const at = (ms: number): void => { vi.setSystemTime(T0 + ms) }
  const pause = (ms: number): void => { at(ms); bus.eventBus.pause('ui'); events.insertEvent('system', { subtype: 'recording_paused', source: 'ui' }, id) }
  const resume = (ms: number): void => { at(ms); bus.eventBus.resume('ui'); events.insertEvent('system', { subtype: 'recording_resumed', source: 'ui' }, id) }
  const shell = (command: string, observed: number, extra: Record<string, unknown> = {}): Record<string, unknown> =>
    ({ agent_type: 'shell', _identity: id, data: { subtype: 'command_start', command, terminalId: `t-${command}`, pid: 7, source_timestamp: T0 + observed, ...extra } })
  const deliver = async (body: Record<string, unknown>): Promise<{ status: number; json: unknown }> => {
    const res = await fetch(`${base}/api/events`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json() }
  }
  const rows = (): string[] => (db.getDB().prepare(`SELECT subtype, data FROM events WHERE agent_type = 'shell' ORDER BY rowid`).all() as Array<{ subtype: string; data: string }>)
    .map((r) => `${r.subtype} ${(JSON.parse(r.data) as { command: string }).command}`)

  // ── The end of a pause ────────────────────────────────────────────────────

  it('typed just before Resume, delivered just after: not recorded', async () => {
    pause(10 * SEC)
    resume(20 * SEC)
    at(21 * SEC)
    expect(await deliver(shell('cat private', 19 * SEC))).toEqual({ status: 200, json: PAUSED })
    // Its end names the command too, and comes from after the pause.
    expect(await deliver(shell('cat private', 20.5 * SEC, { subtype: 'command_end', duration_sec: 1.5, exit_code: 0 }))).toEqual({ status: 200, json: PAUSED })
    expect(rows()).toEqual([])
  })

  it('typed at the moment of Resume or after it: recorded', async () => {
    pause(10 * SEC)
    resume(20 * SEC)
    at(21 * SEC)
    expect((await deliver(shell('id', 20 * SEC))).status).toBe(201)
    expect(rows()).toEqual(['command_start id'])
  })

  it('typed in an earlier pause, delivered after a later one: not recorded; typed between the two: recorded', async () => {
    pause(10 * SEC); resume(20 * SEC); pause(30 * SEC); resume(40 * SEC)
    at(41 * SEC)
    expect((await deliver(shell('in the first pause', 15 * SEC))).json).toEqual(PAUSED)
    expect((await deliver(shell('between', 25 * SEC))).status).toBe(201)
    expect(rows()).toEqual(['command_start between'])
  })

  it('the resume row is not written yet: the pause this session ended still counts', async () => {
    pause(10 * SEC)
    at(20 * SEC)
    bus.eventBus.resume('ui')
    at(21 * SEC)
    expect((await deliver(shell('in the pause', 19 * SEC))).json).toEqual(PAUSED)
    expect((await deliver(shell('after it', 20.5 * SEC))).status).toBe(201)
    expect(rows()).toEqual(['command_start after it'])
  })

  it('typed in the pause, and its end names only whole seconds: the end is refused with its start', async () => {
    pause(10 * SEC)
    at(19.8 * SEC)
    // One start arrives during the pause, one after the resume.
    await deliver(shell('cat one', 19.7 * SEC, { command_id: 'c-one' }))
    resume(20 * SEC)
    at(21 * SEC)
    await deliver(shell('cat two', 19.8 * SEC, { command_id: 'c-two' }))
    for (const [command, command_id] of [['cat one', 'c-one'], ['cat two', 'c-two']]) {
      expect((await deliver(shell(command, 20.3 * SEC, { subtype: 'command_end', command_id, duration_sec: 0, exit_code: 0 }))).json).toEqual(PAUSED)
    }
    expect(rows()).toEqual([])
  })

  it('typed before the pause, its start refused on arrival: an end from after the resume is judged by its own times', async () => {
    pause(10 * SEC)
    at(11 * SEC)
    await deliver(shell('sleep 12', 9 * SEC, { command_id: 'c-long' }))
    resume(20 * SEC)
    at(21 * SEC)
    expect((await deliver(shell('sleep 12', 21 * SEC, { subtype: 'command_end', command_id: 'c-long', duration_sec: 12, exit_code: 0 }))).status).toBe(201)
  })

  it('its start was spooled and refused by the drain: the end that reaches the API is refused too', async () => {
    const spool = path.join(dir, 'pending')
    fs.mkdirSync(spool)
    pause(10 * SEC)
    fs.writeFileSync(path.join(spool, '0001.json'), JSON.stringify(shell('cat private', 19.8 * SEC, { command_id: 'c-spooled' })))
    resume(20 * SEC)
    drainSpoolOnce(spool, id)
    at(21 * SEC)
    expect((await deliver(shell('cat private', 20.3 * SEC, { subtype: 'command_end', command_id: 'c-spooled', duration_sec: 0, exit_code: 0 }))).json).toEqual(PAUSED)
    expect(rows()).toEqual([])
  })

  it('a streamed command that ran across a whole pause keeps its end; one typed in the pause does not', async () => {
    at(8 * SEC)
    await deliver(shell('nmap 10.0.0.5', 8 * SEC, { command_id: 'c-nmap' }))
    pause(10 * SEC)
    resume(20 * SEC)
    at(25 * SEC)
    const end = (command: string, duration_sec: number, output: number): Record<string, unknown> =>
      shell(command, 25 * SEC, { subtype: 'command_end', output_streamed: true, output_started_at: T0 + output, duration_sec, exit_code: 0 })
    expect((await deliver(end('nmap 10.0.0.5', 17, 9 * SEC))).status).toBe(201)
    expect((await deliver(end('cat private', 10, 21 * SEC))).json).toEqual(PAUSED)
    expect(rows()).toEqual(['command_start nmap 10.0.0.5', 'command_end nmap 10.0.0.5'])
  })

  it('no usable source time: judged by arrival alone', async () => {
    pause(10 * SEC)
    resume(20 * SEC)
    at(21 * SEC)
    expect((await deliver(shell('no time', 0, { source_timestamp: undefined }))).status).toBe(201)
    expect((await deliver(shell('seconds', 0, { source_timestamp: Math.floor((T0 + 15 * SEC) / 1000) }))).status).toBe(201)
  })

  // ── The start of a pause: as ruled ────────────────────────────────────────

  it('typed just before Pause, delivered during it: refused', async () => {
    pause(10 * SEC)
    at(11 * SEC)
    expect(await deliver(shell('nmap 10.0.0.5', 9 * SEC))).toEqual({ status: 200, json: PAUSED })
    expect(rows()).toEqual([])
  })

  it('typed just before Pause, delivered after Resume: recorded', async () => {
    pause(10 * SEC)
    resume(20 * SEC)
    at(21 * SEC)
    expect((await deliver(shell('nmap 10.0.0.5', 9 * SEC))).status).toBe(201)
    expect(rows()).toEqual(['command_start nmap 10.0.0.5'])
  })
})
