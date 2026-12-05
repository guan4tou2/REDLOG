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
    expect(listed.delivery.basis).toMatchObject({ scopeVersion: null, includeOutOfScope: false })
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

  it('GET /api/export/har seals the HAR it sends: one seal row naming the bytes, written before the answer', async () => {
    const target = 'har-seal.test'
    const ids: string[] = []
    for (const subtype of ['http_request_start', 'http_response']) {
      const r = await call('POST', '/api/events', {
        agent_type: 'scanner', target_id: target,
        data: { subtype, flow_id: 'har-seal-flow', method: 'GET', url: `https://${target}/sealed`, status: 200 }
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
})
