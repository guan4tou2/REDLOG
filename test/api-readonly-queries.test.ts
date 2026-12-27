// C4.1: the read-only routes `redlog-cli` pages through (`target`, `loot`,
// `http`). Every one is a new exit or a new page of one, so each
// case checks the same three things: what the delivery withholds stays out, a
// value the delivery mask replaces never leaves raw, and a page says whether it
// is the whole answer (Constitution IV). A refused request is a 400, never an
// empty page (Constitution VI).
//
// No port: the handler is called directly, the harness of
// test/api-delivery-reads.test.ts. The project is real (a temp database, the
// real ingest door, the real marks and config); only the HTTP server is
// replaced.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { Readable } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-roq-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
process.env.REDLOG_KEYS_DIR = path.join(FAKE_HOME, 'keys')

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void
let handler: Handler | null = null
vi.spyOn(http, 'createServer').mockImplementation(((h: Handler) => {
  handler = h
  return { listen: (_p: number, _h: string, cb: () => void) => { cb() }, address: () => ({ port: 6660 }), on: () => {}, close: () => {} }
}) as never)

const { initDB, closeDB } = await import('../src/core/db/index')
const api = await import('../src/core/api-server')
const marks = await import('../src/core/delivery/marks')
const ops = await import('../src/core/db/operators')
const { ingest } = await import('../src/core/ingest')
const { DEFAULT_CONFIG, saveConfig } = await import('../src/core/config')

let dir = ''
let token = ''
const OP = { engagementId: 'eng', operatorId: 'op-primary' }
const T0 = Date.UTC(2026, 11, 24, 9, 0, 0)
const CANARY = ['roq', 'canary', 'secret'].join('-')

function call(method: string, url: string): Promise<{ status: number; raw: string; json: () => any }> {
  const req = Readable.from([]) as unknown as http.IncomingMessage
  Object.assign(req, { method, url, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:6660', authorization: `Bearer ${token}` } })
  return new Promise((resolve) => {
    let status = 200
    const res = {
      headersSent: false, setHeader: () => {},
      writeHead(s: number) { status = s; this.headersSent = true; return this },
      end(data?: string | Buffer) { const raw = Buffer.from(data ?? '').toString('utf8'); resolve({ status, raw, json: () => JSON.parse(raw) }) }
    } as unknown as http.ServerResponse
    handler!(req, res)
  })
}

const withhold = (...ids: string[]): void => { marks.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids } }, OP) }
function put(agentType: string, data: Record<string, unknown>, targetId: string, at: number): string {
  const event = ingest({ agentType, data, ...OP, targetId, occurredAt: at }).event
  if (!event) throw new Error(`${agentType} was not stored`)
  return event.id
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-roq-db-'))
  initDB(dir)
  ops.createOperator({ id: 'op-primary', name: 'Primary', token: ops.generateToken(), isPrimary: true })
  saveConfig(dir, { ...DEFAULT_CONFIG, scope: { ...DEFAULT_CONFIG.scope, targets: ['*.roq.test', 'roq.test', '10.9.8.7'] } })
  api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', operatorName: 'Primary' })
  await api.startApiServer(0)
  api.onApiProjectOpen()
  token = api.getApiToken()
})
afterAll(async () => {
  api.stopApiServer()
  ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
  closeDB()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(FAKE_HOME, { recursive: true, force: true })
})

describe('GET /api/events pages with a cursor', () => {
  it('says hasMore and hands a cursor; the next page continues; a bad cursor is a 400', async () => {
    const target = 'page.roq.test'
    const ids = [0, 1, 2].map((i) => put('external', { subtype: 'note', text: `page row ${i}` }, target, T0 + i * 1000))
    const first = await call('GET', `/api/events?target_id=${target}&limit=2`)
    expect(first.status).toBe(200)
    const one = first.json()
    expect(one.events.map((e: { id: string }) => e.id)).toEqual([ids[2], ids[1]])
    expect(one.hasMore).toBe(true)
    expect(typeof one.nextCursor).toBe('string')
    const two = (await call('GET', `/api/events?target_id=${target}&limit=2&cursor=${encodeURIComponent(one.nextCursor)}`)).json()
    expect(two.events.map((e: { id: string }) => e.id)).toEqual([ids[0]])
    expect(two).toMatchObject({ hasMore: false, nextCursor: null })
    const bad = await call('GET', `/api/events?target_id=${target}&cursor=not-a-cursor`)
    expect(bad.status).toBe(400)
    expect(bad.json().error).toMatch(/cursor/i)
  })
})

describe('GET /api/http/flows (new exit)', () => {
  it('answers flows through deliver(): masked, withheld flows left out, a cursor for the rest', async () => {
    const target = 'web.roq.test'
    const flow = (id: string, url: string, at: number): string[] => [
      put('scanner', { subtype: 'http_request_start', flow_id: id, method: 'GET', url, host: target, port: 443 }, target, at),
      put('scanner', { subtype: 'http_response', flow_id: id, url, host: target, status: 200, content_type: 'text/plain' }, target, at + 10)
    ]
    flow('roq-flow-a', `https://${target}/a?api_key=${CANARY}`, T0 + 10_000)
    flow('roq-flow-b', `https://${target}/b`, T0 + 20_000)
    const hidden = flow('roq-flow-c', `https://${target}/c`, T0 + 30_000)
    withhold(...hidden)

    const all = await call('GET', `/api/http/flows?target_id=${target}`)
    expect(all.status).toBe(200)
    expect(all.raw).not.toContain(CANARY)
    const body = all.json()
    const flows = new Set(body.events.map((e: { data: { flow_id: string } }) => e.data.flow_id))
    expect([...flows].sort()).toEqual(['roq-flow-a', 'roq-flow-b'])
    expect(body.excluded).toBe(2)
    expect(body.delivery).toBeDefined()
    const masked = body.events.find((e: { data: { flow_id: string; subtype: string } }) => e.data.flow_id === 'roq-flow-a' && e.data.subtype === 'http_request_start')
    expect(masked.data.url).toContain('[REDACTED:')

    // `limit` bounds the rows read; a page says whether more rows follow, and
    // following the cursors reads every delivered flow once.
    const page = (await call('GET', `/api/http/flows?target_id=${target}&limit=1`)).json()
    expect(page.scanned).toBe(1)
    expect(page.hasMore).toBe(true)
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const next = (await call('GET', `/api/http/flows?target_id=${target}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).json()
      seen.push(...next.events.map((e: { id: string }) => e.id))
      cursor = next.nextCursor
    } while (cursor)
    expect(seen.sort()).toEqual(body.events.map((e: { id: string }) => e.id).sort())
  })

  it('filters by method, status and host, and refuses what it cannot read instead of answering empty', async () => {
    const target = 'web.roq.test'
    const ok = (await call('GET', `/api/http/flows?target_id=${target}&method=GET&status=2&host=${target}`)).json()
    expect(ok.events.length).toBeGreaterThan(0)
    const none = (await call('GET', `/api/http/flows?target_id=${target}&method=POST`)).json()
    expect(none).toMatchObject({ count: 0, events: [], hasMore: false })
    // The filters read the delivered rows: a masked value cannot be found by filtering on it.
    const oracle = (await call('GET', `/api/http/flows?target_id=${target}&q=${CANARY}`)).json()
    expect(oracle).toMatchObject({ count: 0, events: [] })
    for (const bad of ['cursor=nope', 'status=abc', 'limit=0', 'target=x', 'since=yesterday']) {
      const res = await call('GET', `/api/http/flows?${bad}`)
      expect(res.status, bad).toBe(400)
      expect(typeof res.json().error, bad).toBe('string')
    }
  })
})

describe('a cursor reveals nothing about the rows it points past', () => {
  const opened = (cursor: string): string => Buffer.from(cursor.split('.')[0] ?? '', 'base64url').toString('latin1') + Buffer.from(cursor, 'base64url').toString('latin1')

  it('a page that ends on a withheld row hands back a cursor without its time, row or tier, and the cursor still pages', async () => {
    const target = 'sealed.roq.test'
    const kept = put('external', { subtype: 'note', text: 'kept under the cursor' }, target, T0 + 50_000)
    const hidden = put('external', { subtype: 'note', text: 'withheld past the cursor' }, target, T0 + 51_234)
    withhold(hidden)
    for (const route of [`/api/events?target_id=${target}&limit=1`, `/api/http/flows?target_id=web.roq.test&limit=1`]) {
      const page = (await call('GET', route)).json()
      expect(page.hasMore, route).toBe(true)
      const cursor: string = page.nextCursor
      const { decodeCursor } = await import('../src/core/query-page')
      expect(decodeCursor(cursor), route).toBeNull()
      expect(opened(cursor), route).not.toMatch(/"ts"|"row"|"tier"|chained|logged/)
      expect(opened(cursor), route).not.toContain(String(T0 + 51_234))
      expect(opened(cursor), route).not.toContain(String(T0 + 30_010))
    }
    const first = (await call('GET', `/api/events?target_id=${target}&limit=1`)).json()
    expect(first.events).toEqual([])
    const second = (await call('GET', `/api/events?target_id=${target}&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).json()
    expect(second.events.map((e: { id: string }) => e.id)).toEqual([kept])
  })

  it('a cursor that was changed, or one in the old readable shape, is a 400 that says to start the query again', async () => {
    const page = (await call('GET', '/api/events?target_id=sealed.roq.test&limit=1')).json()
    const cursor: string = page.nextCursor
    const flipped = cursor.slice(0, -2) + (cursor.at(-2) === 'A' ? 'B' : 'A') + cursor.at(-1)
    const { encodeCursor } = await import('../src/core/query-page')
    const readable = encodeCursor({ ts: T0 + 51_234, row: 1, tier: 'chained' })
    for (const bad of [flipped, readable]) {
      for (const route of ['/api/events?target_id=sealed.roq.test', '/api/http/flows?target_id=web.roq.test']) {
        const res = await call('GET', `${route}&cursor=${encodeURIComponent(bad)}`)
        expect(res.status, route).toBe(400)
        expect(res.json().error, route).toMatch(/again without the cursor/)
      }
    }
  })
})
