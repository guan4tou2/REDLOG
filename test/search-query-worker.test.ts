import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { bindDBEngagement, closeDB, getDB, initDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { executeEventQuery, type EventQueryRequest, type EventQueryResult } from '../src/core/db/event-queries'
import { querySourceSessions, type SourceSessionPage, type SourceSessionRequest } from '../src/core/source-sessions'
import { parseQuery } from '../src/core/query/contract'
import { ProjectQueryService } from '../src/main/services/query-service'
import { EVENT_QUERY, SOURCE_SESSIONS } from '../src/main/services/query-protocol'
import { seedBodySearchProject } from './helpers/body-search-project'
import { requires } from './helpers/requires'

// #19: the search (`events:runQuery`) and the source Session catalogue
// (`events:sourceSessions`) moved from the main thread into the query worker.
// The worker must answer what the direct call answers on the same rows:
// items, paging, body coverage, the source Sessions and their sources. A
// cursor from one reads the next page in the other. A read the worker cannot
// answer comes back as a failure, never as an empty page.

const SHAPE = { shell: 120, responses: 180, escapedEvery: 3, missing: 6, rareEvery: 40 }

function parsed(text: string) {
  const outcome = parseQuery(text)
  if (!outcome.ok) throw new Error(outcome.reason)
  return outcome.parsed
}
/** Without the time each snapshot was taken, which two calls never share. */
const timeless = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, v) => key === 'takenAt' ? 0 : v))
const search = ({ nextCursor: _cursor, ...rest }: EventQueryResult) => timeless(rest)
const sessions = ({ nextCursor: _cursor, ...rest }: SourceSessionPage) => timeless(rest)

requires('better-sqlite3').describe('the search and the source Session catalogue in the query worker', () => {
  let dir: string
  let service: ProjectQueryService
  async function worker<T>(reply: Promise<{ ok: true; value: T } | { ok: false; error: string }>): Promise<T> {
    const result = await reply
    if (!result.ok) throw new Error(`worker read failed: ${result.error}`)
    return result.value
  }
  const ask = (request: EventQueryRequest) => worker(service.query({ ...EVENT_QUERY, generation: 1, params: request, minSeq: 0 }))
  const askSessions = (request: SourceSessionRequest) => worker(service.query({ ...SOURCE_SESSIONS, generation: 1, params: request, minSeq: 0 }))

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-search-worker-'))
    initDB(dir)
    bindDBEngagement('project')
    seedBodySearchProject(SHAPE)
    service = new ProjectQueryService()
    service.start({ projectDir: dir, engagementId: 'project', generation: 1, archived: false }, new AbortController().signal)
  })
  afterEach(async () => {
    await service.stop()
    closeHttpBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('answers every search, and its next page, as the direct call does', async () => {
    for (const text of ['nmap', 'RAREBODYWORD', 'urltoken3']) {
      const request: EventQueryRequest = { parsed: parsed(text), filter: {}, limit: 25 }
      // Direct first: on main the text search brings the body index up to
      // date, as main's catch-up does in the app before the worker reads it.
      const direct = executeEventQuery(request)
      const remote = await ask(request)
      expect(search(remote), text).toEqual(search(direct))
      expect(remote.items.length, text).toBeGreaterThan(0)
      expect(remote.bodyCoverage, text).toBeDefined()
      if (remote.nextCursor) {
        const next = { ...request, cursor: remote.nextCursor }
        expect(search(await ask(next)), `${text} page 2`).toEqual(search(executeEventQuery(next)))
      }
    }
  })

  it('reads rows written after its last read', async () => {
    const request: EventQueryRequest = { parsed: parsed('livetoken'), filter: {}, limit: 50 }
    expect((await ask(request)).items).toEqual([])
    const insert = getDB().prepare(`INSERT INTO events_logged (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at)
      VALUES (?,?,'project','capture','operator','scanner','http_request_start','host',?,?)`)
    getDB().transaction(() => {
      for (let i = 0; i < 12; i++) insert.run(`live-${i}`, 9_000_000 + i, JSON.stringify({ subtype: 'http_request_start', flow_id: `live${i}`, url: `http://live.test/livetoken/${i}` }), 9_000_000 + i)
    })()
    const after = await ask(request)
    expect(after.items.length).toBe(12)
    expect(search(after)).toEqual(search(executeEventQuery(request)))
  })

  it('answers the source Session catalogue, and its next page, as the direct call does', async () => {
    // AI Sessions as test/source-session-query.test.ts writes them: 12 of
    // them across two sources, so a page of 5 has a next page.
    const add = getDB().prepare(`INSERT INTO events (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at,hash)
      VALUES (?,?,'project','binding','operator','agent','assistant_message','host',?,?,'fixture-hash')`)
    getDB().transaction(() => {
      for (let i = 0; i < 36; i++) {
        const ts = 8_000_000 + i
        add.run(`say-${i}`, ts, JSON.stringify({ subtype: 'assistant_message', agent: i % 2 ? 'codex' : 'claude-code', session_id: `sess-${i % 12}`, full: 'x' }), ts)
      }
    })()
    let seen = 0
    for (const request of [
      { projectId: 'project', kind: 'agent', limit: 5 },
      { projectId: 'project', kind: 'agent', provider: 'codex', limit: 5 },
      { projectId: 'project', kind: 'agent', query: 'sess-1', limit: 5 },
      { projectId: 'project', kind: 'shell', limit: 5 }
    ] satisfies SourceSessionRequest[]) {
      const direct = querySourceSessions(request)
      const remote = await askSessions(request)
      expect(sessions(remote), JSON.stringify(request)).toEqual(sessions(direct))
      seen += remote.items.length
      if (remote.nextCursor) {
        const next = { ...request, cursor: remote.nextCursor }
        expect(sessions(await askSessions(next)), `${JSON.stringify(request)} page 2`).toEqual(sessions(querySourceSessions(next)))
      }
    }
    expect(seen).toBeGreaterThan(0)
  })

  it('answers a read it cannot make with a failure, not an empty answer', async () => {
    const badSearch = { parsed: {}, filter: {}, limit: 10 } as unknown as EventQueryRequest
    expect(() => executeEventQuery(badSearch)).toThrow()
    expect(await service.query({ ...EVENT_QUERY, generation: 1, params: badSearch, minSeq: 0 })).toEqual({ ok: false, error: 'failed' })
    const badSessions = { projectId: 'project', kind: 'nothing' } as unknown as SourceSessionRequest
    expect(() => querySourceSessions(badSessions)).toThrow()
    expect(await service.query({ ...SOURCE_SESSIONS, generation: 1, params: badSessions, minSeq: 0 })).toEqual({ ok: false, error: 'failed', message: 'Invalid source Session request' })
    expect(await service.query({ ...EVENT_QUERY, generation: 1, params: null as never, minSeq: 0 })).toEqual({ ok: false, error: 'bad-request' })
  })

  it('passes through the refusals Search shows, and nothing else', async () => {
    const first = await ask({ parsed: parsed('nmap'), filter: {}, limit: 5 })
    expect(first.nextCursor).toBeTruthy()
    const refused = async (request: EventQueryRequest) => {
      let direct = ''
      try { executeEventQuery(request) } catch (error) { direct = (error as Error).message }
      expect(direct).not.toBe('')
      return { direct, remote: await service.query({ ...EVENT_QUERY, generation: 1, params: request, minSeq: 0 }) }
    }
    // A cursor from another query, and one that cannot be read: the messages main threw before.
    for (const request of [
      { parsed: parsed('urltoken3'), filter: {}, limit: 5, cursor: first.nextCursor },
      { parsed: parsed('nmap'), filter: {}, limit: 5, cursor: '!!' }
    ]) {
      const { direct, remote } = await refused(request)
      expect(remote).toEqual({ ok: false, error: 'failed', message: direct })
    }
    // A TypeError from a malformed request is not on the list: no message.
    expect(await service.query({ ...EVENT_QUERY, generation: 1, params: { parsed: {}, filter: {}, limit: 1 } as never, minSeq: 0 })).toEqual({ ok: false, error: 'failed' })
  })
})
