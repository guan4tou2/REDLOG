// Spec 074 T030: GET /api/events/search runs its query in the query worker,
// as the app's search does (#19). The API must answer what it answered when
// the query ran on main: the same status and the same body for a hit, a miss,
// a refusal and each page, with a cursor from one path reading the next page
// in the other. A failure the worker's allowlist does not name reaches the
// script as a 500 without the error's text, never as an empty page.
//
// No port: the handler is called directly, as in test/api-delivery-reads.test.ts.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { Readable } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apisearch-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
process.env.REDLOG_KEYS_DIR = path.join(FAKE_HOME, 'keys')

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void
let handler: Handler | null = null
vi.spyOn(http, 'createServer').mockImplementation(((h: Handler) => {
  handler = h
  return { listen: (_p: number, _h: string, cb: () => void) => { cb() }, address: () => ({ port: 6660 }), on: () => {}, close: () => {} }
}) as never)

const { initDB, closeDB, getDB, bindDBEngagement } = await import('../src/core/db/index')
const api = await import('../src/core/api-server')
const marks = await import('../src/core/delivery/marks')
const ops = await import('../src/core/db/operators')
const { closeHttpBodyIndex } = await import('../src/core/http-body-index')
const { ProjectQueryService } = await import('../src/main/services/query-service')
const { EVENT_QUERY } = await import('../src/main/services/query-protocol')
const { seedBodySearchProject } = await import('./helpers/body-search-project')
import type { EventQueryRequest, EventQueryResult } from '../src/core/db/event-queries'

const SHAPE = { shell: 120, responses: 180, escapedEvery: 3, missing: 6, rareEvery: 40 }
let dir = ''
let token = ''
let service: InstanceType<typeof ProjectQueryService>
let workerReads = 0

/** What main hands the API (src/main/index.ts readProjectQuery): the worker's
 *  answer, or its allowed message, or the failure code. */
const workerSearch = async (request: EventQueryRequest): Promise<EventQueryResult> => {
  workerReads++
  const result = await service.query({ ...EVENT_QUERY, generation: 1, params: request, minSeq: 0 })
  if (!result.ok) throw new Error(result.message ?? result.error)
  return result.value
}

function call(url: string): Promise<{ status: number; json: () => any }> {
  const req = Readable.from([]) as unknown as http.IncomingMessage
  Object.assign(req, { method: 'GET', url, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:6660', authorization: `Bearer ${token}` } })
  return new Promise((resolve) => {
    let status = 200
    const res = {
      headersSent: false, setHeader: () => {},
      writeHead(s: number) { status = s; this.headersSent = true; return this },
      end(data?: string | Buffer) { const raw = Buffer.from(data ?? '').toString('utf8'); resolve({ status, json: () => JSON.parse(raw) }) }
    } as unknown as http.ServerResponse
    handler!(req, res)
  })
}
const search = (q: string, extra = '') => `/api/events/search?q=${encodeURIComponent(q)}${extra}`

/** The response on main and through the worker. A sealed cursor is random
 *  each time, so it is compared by presence; each is returned to page on. */
async function both(url: string) {
  api.configureApi({ engagementId: 'project', operatorId: 'op-primary', eventSearch: null })
  const direct = await call(url)
  api.configureApi({ engagementId: 'project', operatorId: 'op-primary', eventSearch: workerSearch })
  const worker = await call(url)
  const body = (r: { json: () => any }) => { const { nextCursor, ...rest } = r.json(); return { ...rest, nextCursor: nextCursor ? 'sealed' : nextCursor } }
  return { direct: { status: direct.status, body: body(direct) }, worker: { status: worker.status, body: body(worker) }, cursors: [direct.json().nextCursor, worker.json().nextCursor] as Array<string | null> }
}

requires('better-sqlite3').describe('GET /api/events/search in the query worker', () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apisearch-db-'))
    initDB(dir)
    bindDBEngagement('project')
    seedBodySearchProject(SHAPE)
    ops.createOperator({ id: 'op-primary', name: 'Primary', token: ops.generateToken(), isPrimary: true })
    // Every seeded row delivered, so the pages carry rows rather than only an
    // excluded count.
    const ids = (getDB().prepare('SELECT id FROM events UNION ALL SELECT id FROM events_logged').all() as Array<{ id: string }>).map(r => r.id)
    marks.writeDeliveryMark({ decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids } }, { engagementId: 'project', operatorId: 'op-primary' })
    api.configureApi({ engagementId: 'project', operatorId: 'op-primary', operatorName: 'Primary' })
    await api.startApiServer(0)
    api.onApiProjectOpen()
    token = api.getApiToken()
    service = new ProjectQueryService()
    service.start({ projectDir: dir, engagementId: 'project', generation: 1 }, new AbortController().signal)
  })
  afterAll(async () => {
    await service.stop()
    api.configureApi({ engagementId: 'project', operatorId: 'op-primary', eventSearch: null })
    api.stopApiServer()
    closeHttpBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  it('answers each search, refusal and page with the status and body main gave', async () => {
    let hits = 0
    for (const url of [search('nmap', '&limit=5'), search('RAREBODYWORD'), search('urltoken3', '&limit=3'), search('nothingmatchesthis'),
      search('x'), search('status:500'), search('nmap', '&limit=-1'), search('nmap', '&cursor=!!'), search('"unclosed')]) {
      const { direct, worker } = await both(url)
      expect(worker, url).toEqual(direct)
      hits += direct.body.events?.length ?? 0
    }
    expect(hits).toBeGreaterThan(0)
    // The four URLs that pass the checks reached the worker; the refusals did not.
    expect(workerReads).toBe(4)

    // The next page: each path's cursor read by the other.
    const first = await both(search('nmap', '&limit=5'))
    expect(first.direct.body.hasMore).toBe(true)
    for (const cursor of first.cursors) {
      const next = await both(search('nmap', `&limit=5&cursor=${cursor}`))
      expect(next.direct.status).toBe(200)
      expect(next.worker).toEqual(next.direct)
    }
    // A cursor from another query: the refusal the store gives, word for word.
    const stale = await both(search('urltoken3', `&limit=5&cursor=${first.cursors[0]}`))
    expect(stale.direct).toEqual({ status: 500, body: { error: 'Search failed', detail: 'Search query changed; refresh the query', nextCursor: undefined } })
    expect(stale.worker).toEqual(stale.direct)
  })

  it('reads rows written after its last search', async () => {
    getDB().prepare(`INSERT INTO events_logged (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at)
      VALUES ('api-live',9999999,'project','capture','operator','shell','command_end','host',?,9999999)`).run(JSON.stringify({ subtype: 'command_end', command: 'apilivetoken' }))
    marks.writeDeliveryMark({ decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: ['api-live'] } }, { engagementId: 'project', operatorId: 'op-primary' })
    const { direct, worker } = await both(search('apilivetoken'))
    expect(direct.body.events.map((e: { id: string }) => e.id)).toEqual(['api-live'])
    expect(worker).toEqual(direct)
  })

  it('answers a failed worker read with a 500 that names no internal error', async () => {
    api.configureApi({ engagementId: 'project', operatorId: 'op-primary', eventSearch: async () => { throw new Error('failed') } })
    expect(await call(search('nmap'))).toMatchObject({ status: 500 })
    expect((await call(search('nmap'))).json()).toEqual({ error: 'Search failed', detail: 'failed' })
    // A project that closed under the search.
    api.configureApi({ engagementId: 'project', operatorId: 'op-primary', eventSearch: workerSearch })
    const stopped = new ProjectQueryService()
    const previous = service
    service = stopped
    try {
      const r = await call(search('nmap'))
      expect(r.status).toBe(500)
      expect(r.json()).toEqual({ error: 'Search failed', detail: 'project-changed' })
    } finally { service = previous }
  })
})
