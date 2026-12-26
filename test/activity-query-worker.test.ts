import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { bindDBEngagement, closeDB, getDB, initDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { queryActivityMatchingIds, queryActivityMembers, queryActivityPage } from '../src/core/db/activity-queries'
import { parseQuery } from '../src/core/query/contract'
import type { ActivityMembersPage, ActivityPage, ActivityRequest } from '../src/core/activity-contract'
import { ProjectQueryService } from '../src/main/services/query-service'
import { ACTIVITY_MATCHING_IDS, ACTIVITY_MEMBERS, ACTIVITY_PAGE, type QueryParams } from '../src/main/services/query-protocol'
import { seedBodySearchProject } from './helpers/body-search-project'
import { requires } from './helpers/requires'

// Spec 074 T031 (#19): the Activity reads moved from the main thread into the
// query worker's heavy lane. The worker must answer exactly what the direct
// call answers on the same rows: groups, totals, previews, matches, body
// coverage, members and the ids an exclusion marks. A cursor from one reads
// the next page in the other. A read the worker cannot answer comes back as a
// failure, never as an empty page.

const SHAPE = { shell: 120, responses: 180, escapedEvery: 3, missing: 6, rareEvery: 40 }

function parsed(text: string) {
  const outcome = parseQuery(text)
  if (!outcome.ok) throw new Error(outcome.reason)
  return outcome.parsed
}
/** Without the time each snapshot was taken (the page's and its body
 *  coverage's), which two calls never share, and the cursor that carries it. */
const timeless = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, v) => key === 'takenAt' ? 0 : v))
const page = ({ nextCursor: _cursor, ...rest }: ActivityPage) => timeless(rest)
const members = ({ nextCursor: _cursor, ...rest }: ActivityMembersPage) => timeless(rest)

requires('better-sqlite3').describe('Activity reads in the query worker', () => {
  let dir: string
  let service: ProjectQueryService
  const ask = <K extends 'activityPage' | 'activityMembers' | 'activityMatchingIds'>(spec: { kind: K; lane: 'heavy' }, params: QueryParams[K]) =>
    service.query({ ...spec, generation: 1, params, minSeq: 0 })
  async function worker<T>(reply: Promise<{ ok: true; value: T } | { ok: false; error: string }>): Promise<T> {
    const result = await reply
    if (!result.ok) throw new Error(`worker read failed: ${result.error}`)
    return result.value
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-activity-worker-'))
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

  it('answers every page, its members and its matching ids as the direct call does', async () => {
    for (const text of ['', 'nmap', 'RAREBODYWORD', 'urltoken3']) {
      const request: ActivityRequest = { projectId: 'project', parsed: parsed(text), limit: 25 }
      // Direct first: on main the text search brings the body index up to
      // date, as main's catch-up does in the app before the worker reads it.
      const direct = queryActivityPage(request)
      const remote = await worker(ask(ACTIVITY_PAGE, request))
      expect(page(remote), text).toEqual(page(direct))
      expect(remote.items.length, text).toBeGreaterThan(0)
      if (remote.nextCursor) {
        const next = { ...request, cursor: remote.nextCursor }
        expect(page(await worker(ask(ACTIVITY_PAGE, next))), `${text} page 2`).toEqual(page(queryActivityPage(next)))
      }
      const ref = remote.items[0]
      const detail = { ...request, ref: { projectId: ref.projectId, key: ref.key, id: ref.id }, snapshot: remote.snapshot, limit: 5, matchesFirst: true }
      expect(members(await worker(ask(ACTIVITY_MEMBERS, detail))), `${text} members`).toEqual(members(queryActivityMembers(detail)))
      const shown = { ...request, snapshot: remote.snapshot }
      expect(await worker(ask(ACTIVITY_MATCHING_IDS, { request: shown, matchKey: remote.matchKey })), `${text} ids`)
        .toEqual(queryActivityMatchingIds(shown, remote.matchKey))
    }
  })

  it('catches up on rows written after its last read, as the direct call does', async () => {
    const request: ActivityRequest = { projectId: 'project', parsed: parsed(''), limit: 10 }
    const before = await worker(ask(ACTIVITY_PAGE, request))
    const insert = getDB().prepare(`INSERT INTO events_logged (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at)
      VALUES (?,?,'project','capture','operator','scanner','http_request_start','host',?,?)`)
    getDB().transaction(() => {
      for (let i = 0; i < 40; i++) insert.run(`live-${i}`, 9_000_000 + i, JSON.stringify({ subtype: 'http_request_start', flow_id: `live${i}`, url: `http://live.test/${i}` }), 9_000_000 + i)
    })()
    const after = await worker(ask(ACTIVITY_PAGE, request))
    expect(after.totalGroups).toBe(before.totalGroups + 40)
    expect(page(after)).toEqual(page(queryActivityPage(request)))
  })

  it('answers a read it cannot make with a failure, not an empty page', async () => {
    const request: ActivityRequest = { projectId: 'project', parsed: parsed(''), limit: 10, cursor: 'not-a-cursor' }
    expect(() => queryActivityPage(request)).toThrow()
    // The refusal the reader acts on comes through as it is (query-protocol READ_MESSAGES).
    expect(await ask(ACTIVITY_PAGE, request)).toEqual({ ok: false, error: 'failed', message: 'Invalid Activity cursor or changed query/project' })
    expect(await service.query({ ...ACTIVITY_PAGE, generation: 1, params: null as never, minSeq: 0 })).toEqual({ ok: false, error: 'bad-request' })
  })
})
