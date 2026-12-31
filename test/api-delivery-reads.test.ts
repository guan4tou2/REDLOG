// Spec 077 T016: the five API reads go through `deliver()`, and the HAR the API
// answers with leaves a seal (ruling 29).
//
// No port: the handler is called directly, the same harness as
// test/api-bundle-export-worker.test.ts. The project is real (a temp database,
// the real ingest door, the real marks); only the HTTP server is replaced.
//
// A row with no determined target is a question until the operator answers it, so
// each case answers for the rows it wants delivered with a `deliver` mark, and
// withholds the others with a `withhold` mark.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apireads-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
process.env.REDLOG_KEYS_DIR = path.join(FAKE_HOME, 'keys')

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void
let handler: Handler | null = null
vi.spyOn(http, 'createServer').mockImplementation(((h: Handler) => {
  handler = h
  return { listen: (_p: number, _h: string, cb: () => void) => { cb() }, address: () => ({ port: 6660 }), on: () => {}, close: () => {} }
}) as never)

// The seal writer, with a switch that makes it throw: the HAR route must send
// nothing when its seal cannot be written.
const control = vi.hoisted(() => ({ failSeal: null as string | null }))
vi.mock('../src/core/bundle-export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/bundle-export')>()
  return {
    ...actual,
    writeExportSeal: (engagementId: string, data: Record<string, unknown>) => {
      if (control.failSeal) throw new Error(control.failSeal)
      return actual.writeExportSeal(engagementId, data)
    }
  }
})

const { initDB, closeDB, getDB } = await import('../src/core/db/index')
const api = await import('../src/core/api-server')
const marks = await import('../src/core/delivery/marks')
const ops = await import('../src/core/db/operators')
const { ingest } = await import('../src/core/ingest')
const { insertEvent } = await import('../src/core/db/event-write')
const { DEFAULT_CONFIG, saveConfig } = await import('../src/core/config')

let dir = ''
let token = ''
const OP = { engagementId: 'eng', operatorId: 'op-primary' }

function call(method: string, url: string, body?: unknown): Promise<{ status: number; raw: Buffer; json: () => any }> {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage
  Object.assign(req, {
    method, url, socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:6660', authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
  })
  return new Promise((resolve) => {
    let status = 200
    const res = {
      headersSent: false, setHeader: () => {},
      writeHead(s: number) { status = s; this.headersSent = true; return this },
      end(data?: string | Buffer) { const raw = Buffer.from(data ?? ''); resolve({ status, raw, json: () => JSON.parse(raw.toString('utf8')) }) }
    } as unknown as http.ServerResponse
    handler!(req, res)
  })
}

const answer = (...ids: string[]): void => { marks.writeDeliveryMark({ decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids } }, OP) }
const withhold = (...ids: string[]): void => { marks.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids } }, OP) }
const configChanged = (): Array<{ id: string; data: Record<string, any> }> =>
  (getDB().prepare("SELECT id, data FROM events WHERE agent_type = 'system' AND subtype = 'config_changed' ORDER BY rowid").all() as Array<{ id: string; data: string }>)
    .map((row) => ({ id: row.id, data: JSON.parse(row.data) }))
const seals = (): Array<Record<string, any>> =>
  (getDB().prepare("SELECT data FROM events WHERE agent_type = 'system' AND subtype = 'export_sealed' ORDER BY rowid").all() as Array<{ data: string }>)
    .map((row) => JSON.parse(row.data))

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apireads-db-'))
  initDB(dir)
  ops.createOperator({ id: 'op-primary', name: 'Primary', token: ops.generateToken(), isPrimary: true })
  api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', operatorName: 'Primary' })
  await api.startApiServer(0)
  api.onApiProjectOpen()
  token = api.getApiToken()
})
afterAll(async () => {
  api.stopApiServer()
  // The body index sits beside the database and closeDB() does not close it.
  ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
  closeDB()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(FAKE_HOME, { recursive: true, force: true })
})

describe('the API reads go through deliver() (Spec 077 T016)', () => {
  it('GET /api/events and /api/events/search leave a withheld row out, count it in excluded, and carry the record', async () => {
    const target = 'delivery-read.test'
    const kept = (await call('POST', '/api/events', { target_id: target, data: { command: 'kept by the delivery read' } })).json().id as string
    const dropped = (await call('POST', '/api/events', { target_id: target, data: { command: 'withheld by the delivery read' } })).json().id as string
    answer(kept)
    withhold(dropped)

    const listed = (await call('GET', `/api/events?target_id=${target}&limit=1000`)).json()
    expect(listed.events.map((e: { id: string }) => e.id)).toEqual([kept])
    expect(listed.count).toBe(1)
    expect(listed.excluded).toBe(1)
    const { delivered, withheld } = listed.delivery.result
    expect(delivered.chained + delivered.logged).toBe(1)
    const counts = (tier: Record<string, number>): number => Object.values(tier).reduce((a, b) => a + b, 0)
    expect(counts(withheld.chained) + counts(withheld.logged)).toBe(1)
    // No scope version on the chain yet: a read says null, and it writes none
    // (FR-116, lookup only).
    expect(listed.delivery.basis).toMatchObject({ scopeVersion: null, includeOutOfScope: false })
    expect(configChanged()).toHaveLength(0)
    expect(listed.delivery.basis.chainHead).not.toBeNull()

    const found = (await call('GET', `/api/events/search?q=${encodeURIComponent('kept by the delivery read')}`)).json()
    expect(found.events.map((e: { id: string }) => e.id)).toEqual([kept])
    expect(found).toMatchObject({ count: 1, excluded: 0, hasMore: false })
    const hidden = (await call('GET', `/api/events/search?q=${encodeURIComponent('withheld by the delivery read')}`)).json()
    expect(hidden).toMatchObject({ count: 0, events: [], excluded: 1 })
  })

  it('GET /api/http-body/<sha> serves a body only while a delivered row still references it', async () => {
    const body = 'body-held-by-delivery'.padEnd(5000, '.')
    const row = ingest({
      agentType: 'scanner',
      data: { subtype: 'http_response', flow_id: 'body-flow', url: 'https://body.test/', status: 200, response_body: { data: body, encoding: 'text', size: body.length, sha256: '' } },
      engagementId: 'eng', operatorId: 'op-primary', targetId: 'body.test'
    }).event
    const ref = row?.data.response_body_ref as { sha256: string } | undefined
    if (!row || !ref) throw new Error('the body did not reach the body store')
    const get = () => call('GET', `/api/http-body/${ref.sha256}`)

    // No scope places the row: it is a question, so the body waits.
    const waiting = await get()
    expect(waiting.status).toBe(404)
    expect(waiting.json()).toEqual({ error: 'body not found' })

    answer(row.id)
    const served = await get()
    expect(served.status).toBe(200)
    expect(served.json()).toMatchObject({ encoding: 'text', file: `${ref.sha256}.body`, delivery: { basis: { includeOutOfScope: false } } })
    expect(served.json().data).toContain('body-held-by-delivery')

    withhold(row.id)
    expect((await get()).status).toBe(404)
  })

  it('GET /api/http-body/<sha> counts a reference whose index link has not landed yet', async () => {
    // Since Spec 074 T045 main only reads the index; the link of a new row
    // reaches it later. The route decides on every reference, linked or not.
    const index = await import('../src/core/http-body-index')
    const derived = await import('../src/core/derived-ops')
    const record = (name: string, body: string, encoding: 'text' | 'base64') => ingest({
      agentType: 'scanner',
      data: { subtype: 'http_response', flow_id: name, url: 'https://late.test/', status: 200,
        response_body: { data: encoding === 'text' ? body : Buffer.from(body).toString('base64'), encoding, size: body.length, sha256: '' } },
      ...OP, targetId: `${name}.test`
    }).event! as { id: string; data: Record<string, any> }
    const secret = 'late-link\npassword=late-link-secret\n'.padEnd(5000, '.')
    const plain = 'late-link-plain\n'.padEnd(5000, '-')
    const bytes = record('late-a', secret, 'base64'), held = record('late-c', plain, 'text')
    answer(bytes.id)
    withhold(held.id)
    const get = (row: { data: Record<string, any> }) => call('GET', `/api/http-body/${row.data.response_body_ref.sha256}`)
    const ops: unknown[] = []
    index.setHttpBodyIndexWriter(false)
    derived.setDerivedOpSink((op) => { ops.push(op) })
    try {
      const text = record('late-b', secret, 'text'), delivered = record('late-d', plain, 'text')
      expect(text.data.response_body_ref.sha256).toBe(bytes.data.response_body_ref.sha256)
      answer(text.id, delivered.id)
      expect(ops).toHaveLength(2)
      const masked = await get(text)
      expect(masked.status).toBe(200)
      expect(masked.raw.toString()).not.toContain('late-link-secret')
      expect((await get(delivered)).status).toBe(200)
    } finally {
      derived.setDerivedOpSink(null)
      index.setHttpBodyIndexWriter(null)
    }
  })

  it('masks text in the event list, search and authenticated body reads', async () => {
    const canary = ['captured', 'body', 'secret'].join('-')
    const body = ('needle-api-body\npassword=' + canary + '\n').padEnd(5000, '.')
    const row = ingest({
      agentType: 'scanner',
      data: {
        subtype: 'http_response', flow_id: 'redacted-read', status: 200,
        url: 'https://read.test/?api_key=' + canary,
        response_body: { data: body, encoding: 'text', size: body.length, sha256: '' }
      },
      ...OP,
      targetId: 'read.test'
    }).event!
    const ref = row.data.response_body_ref as { sha256: string }
    answer(row.id)
    for (const url of ['/api/events?target_id=read.test', '/api/events/search?q=needle-api-body']) {
      const reply = await call('GET', url)
      expect(reply.status).toBe(200)
      expect(reply.raw.toString()).not.toContain(canary)
      const event = reply.json().events.find((candidate: { id: string }) => candidate.id === row.id)
      expect(event.data.url).toContain('[REDACTED:')
      expect(event.data.response_body.data).toContain('[REDACTED:')
      expect(event.data).not.toHaveProperty('response_body_ref')
    }
    const route = `/api/http-body/${ref.sha256}`
    const text = (await call('GET', route)).json()
    expect(text.redacted).toBe(true)
    expect(text.data).toContain('[REDACTED:')
    expect(text.data).not.toContain(canary)
    const encoded = (await call('GET', route + '?encoding=base64')).json()
    expect(Buffer.from(encoded.data, 'base64').toString()).toBe(text.data)

    // A project can have the same bytes referenced as both text and binary.
    // A second delivered reference must never bypass the text mask.
    const twin = insertEvent('scanner', {
      subtype: 'http_response', flow_id: 'redacted-read-twin',
      response_body_ref: { ...ref, encoding: 'base64' }
    }, { ...OP, targetId: 'read-twin.test' })!
    answer(twin.id)
    expect((await call('GET', route)).json().data).toBe(text.data)
    withhold(row.id)
    expect((await call('GET', route + '?encoding=base64')).status).toBe(404)
  })

  it('does not serve the raw copy of terminal output when its bytes or the text beside it were masked', async () => {
    // The relay sends one chunk twice: cleaned text in `stdout`, the same bytes
    // raw in `output_body`, which ingest always stores as a base64 body.
    const canary = ['raw', 'terminal', 'canary'].join('-')
    const label = ['pass', 'word'].join('')
    const chunk = (subtype: string, target: string, text: string, raw: string) => {
      const row = ingest({
        agentType: 'shell',
        data: {
          subtype, command_id: `raw-${target}`, seq: 1, stream: 'stdout', bytes: Buffer.byteLength(raw), stdout: text,
          output_body: { data: Buffer.from(raw).toString('base64'), encoding: 'base64', size: Buffer.byteLength(raw), sha256: '' }
        },
        ...OP,
        targetId: target
      }).event!
      const ref = row.data.output_body_ref as { sha256: string; encoding: string }
      expect(ref.encoding).toBe('base64')
      answer(row.id)
      return { row, ref }
    }
    const listed = async (target: string, id: string) => {
      const reply = await call('GET', `/api/events?target_id=${target}`)
      expect(reply.raw.toString()).not.toContain(canary)
      return reply.json().events.find((candidate: { id: string }) => candidate.id === id)
    }
    const body = (sha256: string, encoding: string) => call('GET', `/api/http-body/${sha256}?encoding=${encoding}`)

    // The control: raw output with nothing to replace is still served, so the
    // 404s below are the mask and not a body this route cannot find.
    const plainText = 'needle-raw-plain: nothing to replace here\n'
    const plain = chunk('command_output', 'raw-plain.test', plainText, plainText)
    // The body index learns of a shell row's stored bytes when a search walks them.
    expect((await call('GET', '/api/events/search?q=needle-raw-plain')).status).toBe(200)
    expect((await listed('raw-plain.test', plain.row.id)).data.output_body_ref).toMatchObject({ sha256: plain.ref.sha256 })
    const served = await body(plain.ref.sha256, 'base64')
    expect(served.status).toBe(200)
    expect(Buffer.from(served.json().data, 'base64').toString()).toBe(plainText)

    // Text and raw hold the same value.
    const both = `needle-raw-both\n${label}=${canary}\n`
    const twin = chunk('command_output', 'raw-twin.test', both, both)
    const twinEvent = await listed('raw-twin.test', twin.row.id)
    expect(twinEvent.data.stdout).toContain('[REDACTED:')
    expect(twinEvent.data).not.toHaveProperty('output_body_ref')

    // A session's raw chunk can hold a value its text chunk does not.
    const alone = chunk('session_output', 'raw-alone.test', '', `${label}=${canary}-alone\n`)
    expect(await listed('raw-alone.test', alone.row.id)).not.toHaveProperty('data.output_body_ref')

    expect((await call('GET', '/api/events/search?q=needle-raw-both')).status).toBe(200)
    for (const ref of [twin.ref, alone.ref]) {
      for (const encoding of ['text', 'base64']) {
        const reply = await body(ref.sha256, encoding)
        expect(reply.status).toBe(404)
        expect(reply.raw.toString()).not.toContain(canary)
      }
    }
  })

  it('masks a replayable command and its captured text before returning either', async () => {
    const canary = ['captured', 'replay', 'secret'].join('-')
    const recordingId = 'rec-redacted'
    const cast = path.join(dir, 'casts', 'rec-redacted.cast')
    fs.mkdirSync(path.dirname(cast), { recursive: true })
    const start = Date.now()
    const meta = JSON.stringify({ version: 2, timestamp: Math.floor(start / 1000), width: 80, height: 24 }) + '\n'
    const chunk = JSON.stringify([0.1, 'o', `password=${canary}\n`]) + '\n'
    fs.writeFileSync(cast, meta + chunk)
    insertEvent('shell', {
      subtype: 'session_start', source: 'builtin-terminal', terminalId: 'term-mask', recordingId, castPath: cast
    }, OP)
    const end = insertEvent('shell', {
      subtype: 'command_end', source: 'builtin-terminal', terminalId: 'term-mask', recordingId,
      command: 'run --password=' + canary, exit_code: 0, duration_sec: 1,
      io: { off: Buffer.byteLength(meta), len: Buffer.byteLength(chunk) }
    }, OP)!
    answer(end.id)

    const reply = await call('POST', '/api/terminal/replay', { eventId: end.id })
    expect(reply.status).toBe(200)
    expect(reply.raw.toString()).not.toContain(canary)
    expect(reply.json().command).toContain('[REDACTED:')
    expect(reply.json().text).toContain('[REDACTED:')
    expect(reply.json().delivery.result.redacted).toBe(1)
    expect(fs.readFileSync(cast, 'utf8')).toContain(canary)
  })

  // #328: an end with no byte range is read by time. The window stops at the
  // previous command's end in the same recording, so it never takes in that
  // command's output, which may be withheld.
  const timedReplay = (recordingId: string, prevEndAt: (castMs: number) => number) => {
    const cast = path.join(dir, 'casts', `${recordingId}.cast`)
    fs.mkdirSync(path.dirname(cast), { recursive: true })
    const castMs = Math.floor((Date.now() - 10_000) / 1000) * 1000
    fs.writeFileSync(cast, [
      JSON.stringify({ version: 2, timestamp: castMs / 1000, width: 80, height: 24 }),
      JSON.stringify([1, 'o', 'PREVIOUS-COMMAND-OUTPUT\n']),
      JSON.stringify([5, 'o', 'THIS-COMMAND-OUTPUT\n'])
    ].join('\n') + '\n')
    const term = { source: 'builtin-terminal', terminalId: `term-${recordingId}`, recordingId }
    insertEvent('shell', { subtype: 'session_start', ...term, castPath: cast }, { ...OP, occurredAt: castMs })
    insertEvent('shell', { subtype: 'command_end', ...term, command: 'cat secret', exit_code: 0, duration_sec: 1 }, { ...OP, occurredAt: prevEndAt(castMs) })
    const end = insertEvent('shell', { subtype: 'command_end', ...term, command: 'id', exit_code: 0, duration_sec: 10 }, { ...OP, occurredAt: castMs + 6_000 })!
    answer(end.id)
    return call('POST', '/api/terminal/replay', { eventId: end.id })
  }

  it('POST /api/terminal/replay keeps a time-window read after the previous command\'s end', async () => {
    const reply = await timedReplay('rec-floor', (castMs) => castMs + 2_000)
    expect(reply.status).toBe(200)
    expect(reply.json().text).toContain('THIS-COMMAND-OUTPUT')
    expect(reply.json().text).not.toContain('PREVIOUS-COMMAND-OUTPUT')
  })

  it('POST /api/terminal/replay returns no output when the previous end leaves no window', async () => {
    const reply = await timedReplay('rec-empty', (castMs) => castMs + 6_000)
    expect(reply.status).toBe(200)
    expect(reply.json()).toMatchObject({ text: '', bytes: 0 })
  })

  it('POST /api/terminal/replay answers a withheld command_end like a missing one, and a delivered one goes on', async () => {
    const end = insertEvent('shell', {
      subtype: 'command_end', source: 'builtin-terminal', terminalId: 'term-1', recordingId: 'rec-1', command: 'whoami', exit_code: 0
    }, OP)!
    const replay = () => call('POST', '/api/terminal/replay', { eventId: end.id })

    // A row nobody has answered for is withheld; its answer is the missing row's.
    const withheld = await replay()
    expect(withheld.status).toBe(404)
    expect(withheld.json()).toEqual({ error: 'event not found' })

    // Delivered, it gets past the delivery and meets the next check: no cast file.
    answer(end.id)
    const delivered = await replay()
    expect(delivered.status).toBe(404)
    expect(delivered.json()).toEqual({ error: 'no cast file for this recording' })
  })

  // #328 follow-up. A replay slice is read from a byte range the producer
  // stamped, or from a time window; either can reach into a withheld command.
  // The check reads what the slice covers from the cast's frame times, and
  // refuses when a withheld command's rows fall inside it.
  describe('replay refuses a slice that carries a withheld command', () => {
    let n = 0
    /** A cast whose frames are `frames` ([seconds, text]), the session_start
     *  that names it, and a way to write command rows at cast times. */
    const recording = (frames: Array<[number, string]>) => {
      const recordingId = `rec-overlap-${++n}`
      const terminalId = `term-overlap-${n}`
      const cast = path.join(dir, 'casts', `${recordingId}.cast`)
      fs.mkdirSync(path.dirname(cast), { recursive: true })
      const castStartS = Math.floor(Date.now() / 1000) - 60
      const base = castStartS * 1000
      const meta = JSON.stringify({ version: 2, timestamp: castStartS, width: 80, height: 24 }) + '\n'
      const lines = frames.map(([t, text]) => JSON.stringify([t, 'o', text]) + '\n')
      fs.writeFileSync(cast, meta + lines.join(''))
      const offsetOf = (i: number): number => Buffer.byteLength(meta + lines.slice(0, i).join(''))
      const session = insertEvent('shell', { subtype: 'session_start', source: 'builtin-terminal', terminalId, recordingId, castPath: cast }, { ...OP, occurredAt: base })!
      answer(session.id)
      // A command id is an operation's key across the project, and a mark
      // spreads over every row that carries it: each recording has its own.
      const row = (subtype: string, atS: number, commandId: string, extra: Record<string, unknown> = {}, targetId?: string) =>
        insertEvent('shell', { subtype, source: 'builtin-terminal', terminalId, recordingId, command_id: `${recordingId}:${commandId}`, ...extra },
          { ...OP, occurredAt: base + atS * 1000, ...(targetId ? { targetId } : {}) })!
      /** The byte range of frames [from, to). */
      const range = (from: number, to: number) => ({ io: { stream: 'cast', ref: cast, off: offsetOf(from), len: offsetOf(to) - offsetOf(from) } })
      return { row, range }
    }
    const replay = (id: string) => call('POST', '/api/terminal/replay', { eventId: id })

    it('refuses a forged end whose range takes in a withheld command\'s start, and serves it once nothing is withheld', async () => {
      const r = recording([[1, 'NEIGHBOUR-OUTPUT\n'], [3, 'WITHHELD-OUTPUT\n']])
      const nStart = r.row('command_start', 0.9, 'n1', { command: 'ls' })
      const w = r.row('command_start', 2.5, 'w1', { command: 'cat secret' })
      // The forged end names its own command and stretches its range over W's.
      const forged = r.row('command_end', 3.5, 'n1', { command: 'ls', exit_code: 0, duration_sec: 2.6, ...r.range(0, 2) })
      answer(nStart.id, forged.id)
      withhold(w.id)
      const refused = await replay(forged.id)
      expect(refused.status).toBe(403)
      expect(refused.raw.toString()).not.toContain('WITHHELD-OUTPUT')
      answer(w.id)
      const served = await replay(forged.id)
      expect(served.status).toBe(200)
      expect(served.json().text).toContain('WITHHELD-OUTPUT')
    })

    it('refuses the time-window fallback the same way', async () => {
      const r = recording([[1, 'NEIGHBOUR-OUTPUT\n'], [3, 'WITHHELD-OUTPUT\n']])
      const nStart = r.row('command_start', 0.9, 'n1', { command: 'ls' })
      const w = r.row('command_start', 2.5, 'w1', { command: 'cat secret' })
      // No byte range: the window is the end's time back over its duration.
      const end = r.row('command_end', 3.5, 'n1', { command: 'ls', exit_code: 0, duration_sec: 3 })
      answer(nStart.id, end.id)
      withhold(w.id)
      const refused = await replay(end.id)
      expect(refused.status).toBe(403)
      expect(refused.raw.toString()).not.toContain('WITHHELD-OUTPUT')
    })

    // The tolerances widen the withheld command, not the slice. A withheld
    // command that starts in an honest neighbour's settle tail therefore
    // refuses the neighbour too: the tail's frames cannot be told apart from
    // the withheld command's first output. Accepted by the security review.
    it('refuses an honest command whose settle tail holds a withheld command\'s start', async () => {
      const r = recording([[1, 'HONEST-OUTPUT\n'], [1.2, 'HONEST-TAIL\n'], [3, 'WITHHELD-OUTPUT\n']])
      const tStart = r.row('command_start', 0.95, 't1', { command: 'id' })
      const tEnd = r.row('command_end', 1.1, 't1', { command: 'id', exit_code: 0, duration_sec: 0.15, ...r.range(0, 2) })
      const w = r.row('command_start', 1.15, 'w1', { command: 'cat secret' })
      answer(tStart.id, tEnd.id)
      withhold(w.id)
      expect((await replay(tEnd.id)).status).toBe(403)
    })

    it('serves an honest command when the withheld one starts past its settle tail', async () => {
      const r = recording([[1, 'HONEST-OUTPUT\n'], [1.2, 'HONEST-TAIL\n'], [3, 'WITHHELD-OUTPUT\n']])
      const tStart = r.row('command_start', 0.95, 't1', { command: 'id' })
      const tEnd = r.row('command_end', 1.1, 't1', { command: 'id', exit_code: 0, duration_sec: 0.15, ...r.range(0, 2) })
      const w = r.row('command_start', 2.9, 'w1', { command: 'cat secret' })
      answer(tStart.id, tEnd.id)
      withhold(w.id)
      const served = await replay(tEnd.id)
      expect(served.status).toBe(200)
      expect(served.json().text).toContain('HONEST-OUTPUT')
      expect(served.json().text).not.toContain('WITHHELD-OUTPUT')
    })

    // Review probe H1: a short withheld command in the slice's last 250 ms.
    it('refuses a slice whose last moments hold a short withheld command', async () => {
      const r = recording([[1, 'T-OUTPUT\n'], [1.2, 'SHORT-WITHHELD\n']])
      const tStart = r.row('command_start', 0.95, 't1', { command: 'id' })
      const tEnd = r.row('command_end', 1.25, 't1', { command: 'id', exit_code: 0, duration_sec: 0.3, ...r.range(0, 2) })
      const wStart = r.row('command_start', 1.15, 'w1', { command: 'cat secret' })
      const wEnd = r.row('command_end', 1.21, 'w1', { command: 'cat secret', exit_code: 0 })
      answer(tStart.id, tEnd.id)
      withhold(wStart.id, wEnd.id)
      const refused = await replay(tEnd.id)
      expect(refused.status).toBe(403)
      expect(refused.raw.toString()).not.toContain('SHORT-WITHHELD')
    })

    // Low: a row of the pane inside the recording's time that names no
    // recording, or the one before a rotation, is the recording's too.
    it('refuses for a withheld row of the pane that names another recording or none', async () => {
      for (const named of [{ recordingId: 'rec-before-rotation' }, { recordingId: undefined }]) {
        const r = recording([[1, 'NEIGHBOUR-OUTPUT\n'], [3, 'WITHHELD-OUTPUT\n']])
        const nStart = r.row('command_start', 0.9, 'n1', { command: 'ls' })
        const w = r.row('command_start', 2.5, 'w1', { command: 'cat secret', ...named })
        const end = r.row('command_end', 3.5, 'n1', { command: 'ls', exit_code: 0, duration_sec: 2.6, ...r.range(0, 2) })
        answer(nStart.id, end.id)
        withhold(w.id)
        expect((await replay(end.id)).status).toBe(403)
      }
    })

    it('lets a running withheld command block every later slice until it ends', async () => {
      const r = recording([[1, 'WITHHELD-OUTPUT\n'], [3, 'LATER-OUTPUT\n']])
      // W has started and not ended: it is open up to now.
      const w = r.row('command_start', 0.5, 'w1', { command: 'tail -f secret' })
      const lStart = r.row('command_start', 2.9, 'l1', { command: 'pwd' })
      const lEnd = r.row('command_end', 3.1, 'l1', { command: 'pwd', exit_code: 0, duration_sec: 0.2, ...r.range(1, 2) })
      answer(lStart.id, lEnd.id)
      withhold(w.id)
      const refused = await replay(lEnd.id)
      expect(refused.status).toBe(403)
      expect(refused.raw.toString()).not.toContain('LATER-OUTPUT')
    })

    // Review probe K1: an end row is the producer's word. One carrying W's
    // command_id does not end a command the operator left out: it runs until
    // its recording ends. (The operator's mark spreads to every row of the
    // operation, so the forged end is withheld with it.)
    it('keeps a do-not-export command open past a forged end that names it', async () => {
      const r = recording([[1, 'W-OUTPUT\n'], [3, 'W-LATER-OUTPUT\n']])
      const w = r.row('command_start', 0.5, 'w1', { command: 'tail -f secret' })
      const forged = r.row('command_end', 1.5, 'w1', { command: 'tail -f secret', exit_code: 0 })
      const lStart = r.row('command_start', 2.9, 'l1', { command: 'pwd' })
      const lEnd = r.row('command_end', 3.1, 'l1', { command: 'pwd', exit_code: 0, duration_sec: 0.2, ...r.range(1, 2) })
      answer(lStart.id, lEnd.id)
      withhold(w.id)
      expect(forged.data.command_id).toBe(w.data.command_id)
      const refused = await replay(lEnd.id)
      expect(refused.status).toBe(403)
      expect(refused.raw.toString()).not.toContain('W-LATER-OUTPUT')
    })

    // A left-out command whose start the store does not hold (only its end):
    // the end row still opens nothing, and the command runs until its
    // recording ends.
    it('keeps a do-not-export command open from an end row alone', async () => {
      const r = recording([[1, 'W-OUTPUT\n'], [3, 'W-LATER-OUTPUT\n']])
      const wEnd = r.row('command_end', 1.5, 'w1', { command: 'tail -f secret', exit_code: 0 })
      const lStart = r.row('command_start', 2.9, 'l1', { command: 'pwd' })
      const lEnd = r.row('command_end', 3.1, 'l1', { command: 'pwd', exit_code: 0, duration_sec: 0.2, ...r.range(1, 2) })
      answer(lStart.id, lEnd.id)
      withhold(wEnd.id)
      const refused = await replay(lEnd.id)
      expect(refused.status).toBe(403)
      expect(refused.raw.toString()).not.toContain('W-LATER-OUTPUT')
    })

    // Out of scope is the scope's answer, not the operator's: such a command
    // still ends at its end row (K1 stays a residual risk there, and needs W's
    // command_id).
    it('lets an out-of-scope command end at its end row', async () => {
      const outside = 'out.replay-test.example'
      const file = path.join(dir, 'config.yaml')
      const before = fs.existsSync(file) ? fs.readFileSync(file) : null
      saveConfig(dir, { ...DEFAULT_CONFIG, scope: { ...DEFAULT_CONFIG.scope, targets: ['in.replay-test.example'], excludeTargets: [outside] } })
      try {
        const r = recording([[1, 'W-OUTPUT\n'], [3, 'LATER-OUTPUT\n']])
        r.row('command_start', 0.5, 'w1', { command: 'curl outside' }, outside)
        const lStart = r.row('command_start', 2.9, 'l1', { command: 'pwd' })
        const lEnd = r.row('command_end', 3.1, 'l1', { command: 'pwd', exit_code: 0, duration_sec: 0.2, ...r.range(1, 2) })
        answer(lStart.id, lEnd.id)
        // Running, it blocks the later slice.
        expect((await replay(lEnd.id)).status).toBe(403)
        r.row('command_end', 1.5, 'w1', { command: 'curl outside', exit_code: 0 }, outside)
        const served = await replay(lEnd.id)
        expect(served.status).toBe(200)
        expect(served.json().text).toContain('LATER-OUTPUT')
      } finally {
        if (before) fs.writeFileSync(file, before)
        else fs.rmSync(file, { force: true })
      }
    })
  })

  it('GET /api/export/har seals the HAR it sends: one seal row naming the bytes, written before the answer', async () => {
    const target = 'har-seal.test'
    const headerValue = ['canary', 'har', 'header'].join('-')
    const cookieValue = ['canary', 'har', 'cookie'].join('-')
    const bodyValue = ['canary', 'har', 'body'].join('-')
    const queryValue = ['canary', 'har', 'query'].join('-')
    const ids: string[] = []
    for (const subtype of ['http_request_start', 'http_response']) {
      const r = await call('POST', '/api/events', {
        agent_type: 'scanner', target_id: target,
        data: {
          subtype, flow_id: 'har-seal-flow', method: 'GET',
          url: `https://${target}/sealed?%74oken=${queryValue}&page=2`, status: 200,
          ...(subtype === 'http_request_start' ? {
            request_headers: [['Authorization', headerValue]],
            cookies: [{ name: 'arbitrary', value: cookieValue }]
          } : { response_body: { data: 'x'.repeat(4200) + '\npassword=' + bodyValue, encoding: 'text' } })
        }
      })
      expect(r.status).toBe(201)
      ids.push(r.json().id)
    }
    answer(...ids)
    const before = seals().length

    // The directory THIS request made, not whatever else is in the temp directory: other files run in parallel.
    const made: string[] = []
    const real = fs.mkdtempSync.bind(fs)
    const spy = vi.spyOn(fs, 'mkdtempSync').mockImplementation(((prefix: string, ...rest: unknown[]) => {
      const dir = (real as (p: string, ...r: unknown[]) => string)(prefix, ...rest)
      if (path.basename(prefix) === 'redlog-har-') made.push(dir)
      return dir
    }) as never)
    let res: Awaited<ReturnType<typeof call>>
    try {
      res = await call('GET', `/api/export/har?target_id=${target}`)
    } finally {
      spy.mockRestore()
    }
    expect(res.status).toBe(200)
    expect(res.json().log.entries).toHaveLength(1)
    for (const value of [headerValue, cookieValue, bodyValue, queryValue]) expect(res.raw.toString()).not.toContain(value)
    const entry = res.json().log.entries[0]
    expect(entry.request.headers).toContainEqual({ name: 'Authorization', value: '[REDACTED:header]' })
    expect(entry.request.cookies).toContainEqual({ name: 'arbitrary', value: '[REDACTED:cookie]' })
    expect(entry.request.queryString).toContainEqual({ name: 'token', value: '[REDACTED:named]' })
    expect(entry.request.queryString).toContainEqual({ name: 'page', value: '2' })
    expect(entry.response.content.text).toMatch(/password=\[REDACTED:\w+\]$/)
    expect(res.json().log._redlog.delivery.redacted).toBe(2)

    const after = seals()
    expect(after).toHaveLength(before + 1)
    const { delivery, exportId } = after.at(-1)!
    expect(delivery).toMatchObject({ v: 1, exportId, format: 'har', destination: 'api' })
    expect(delivery.result.artifactSha256).toBe(createHash('sha256').update(res.raw).digest('hex'))
    // The file it was written to is gone.
    expect(made).toHaveLength(1)
    expect(fs.existsSync(made[0])).toBe(false)
  })

  it('GET /api/export/har leaves a withheld flow out of the HAR', async () => {
    const target = 'har-withheld.test'
    const ids: string[] = []
    for (const flow of ['har-kept-flow', 'har-dropped-flow']) {
      const r = await call('POST', '/api/events', {
        agent_type: 'scanner', target_id: target,
        data: { subtype: 'http_request_start', flow_id: flow, method: 'GET', url: `https://${target}/${flow}` }
      })
      ids.push(r.json().id)
    }
    answer(ids[0])
    withhold(ids[1])
    const text = (await call('GET', `/api/export/har?target_id=${target}`)).raw.toString('utf8')
    expect(text).toContain('har-kept-flow')
    expect(text).not.toContain('har-dropped-flow')
  })

  it('GET /api/export/har answers 500 and sends no HAR when its seal cannot be written', async () => {
    const before = seals().length
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    control.failSeal = 'seal-store-is-down'
    try {
      const res = await call('GET', '/api/export/har')
      expect(res.status).toBe(500)
      expect(res.json()).toEqual({ error: 'export failed' })
      expect(res.raw.toString('utf8')).not.toContain('"log"')
    } finally {
      control.failSeal = null
      logged.mockRestore()
    }
    expect(seals().length).toBe(before)
  })

  it('GET /api/config leaves the redaction lists out: a saved mask word is not delivered', async () => {
    const word = ['client', 'mask', 'canary'].join('-')
    const kept = ['allow', 'canary'].join('-')
    api.configureApi({
      engagementId: 'eng', operatorId: 'op-primary',
      configLoader: {
        getConfig: () => ({
          scope: { targets: ['kept.example'] },
          redaction: { denylist: [word, '/tenant-\\d+/'], allowlist: [kept], entropyThreshold: 4.5, minLength: 20 }
        }),
        getTargets: () => ['kept.example']
      }
    })
    const reply = await call('GET', '/api/config')
    expect(reply.status).toBe(200)
    expect(reply.json()).toEqual({ scope: { targets: ['kept.example'] } })
    expect(reply.raw.toString()).not.toContain(word)
    expect(reply.raw.toString()).not.toContain('tenant-')
    expect(reply.raw.toString()).not.toContain(kept)
  })

  it('GET /api/config leaves the project exclusion rules out: their pattern text and salt are not delivered', async () => {
    const pattern = ['*', 'withheld-bank', 'example'].join('.')
    const saltValue = ['rule', 'salt', 'canary'].join('-')
    api.configureApi({
      engagementId: 'eng', operatorId: 'op-primary',
      configLoader: {
        getConfig: () => ({
          scope: { targets: ['kept.example'] },
          delivery: { rules: [{ id: 'rule-1', action: 'withhold', match: { kind: 'host', pattern }, salt: saltValue, since: 1 }] }
        }),
        getTargets: () => ['kept.example']
      }
    })
    const reply = await call('GET', '/api/config')
    expect(reply.status).toBe(200)
    expect(reply.json()).toEqual({ scope: { targets: ['kept.example'] } })
    expect(reply.raw.toString()).not.toContain('withheld-bank')
    expect(reply.raw.toString()).not.toContain(saltValue)
  })

  it('GET /api/export/har?scope_basis=at-event seals a record that says so; current is the default; another value is a 400 (FR-118)', async () => {
    const lastSeal = (): Record<string, any> => seals().at(-1)!
    expect((await call('GET', '/api/export/har')).status).toBe(200)
    expect(lastSeal().delivery.basis.scopeBasis).toBe('current')
    expect((await call('GET', '/api/export/har?scope_basis=at-event')).status).toBe(200)
    expect(lastSeal().delivery.basis.scopeBasis).toBe('at-event')
    const before = seals().length
    const bad = await call('GET', '/api/export/har?scope_basis=then')
    expect(bad.status).toBe(400)
    expect(bad.json()).toEqual({ error: 'scope_basis must be current or at-event' })
    expect(seals()).toHaveLength(before)
  })

  it('a read names the scope version the HAR export put on the chain, and writes none itself (FR-116)', async () => {
    await call('GET', '/api/export/har')
    const versions = configChanged().filter((row) => row.data.changed?.['scope.effective'])
    expect(versions.length).toBeGreaterThan(0)
    const last = versions.at(-1)!
    const before = configChanged().length
    const listed = (await call('GET', '/api/events?limit=1')).json()
    expect(listed.delivery.basis.scopeVersion).toEqual({ id: last.id, scopeHash: last.data.changed['scope.effective'].to.hash })
    expect(configChanged()).toHaveLength(before)
  })
})
