import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { closeHttpBodyIndex, httpBodyIndexProgress, startHttpBodyIndexCatchUp } from '../src/core/http-body-index'
import { executeEventQuery } from '../src/core/db/event-queries'
import { queryActivityPage } from '../src/core/db/activity-queries'
import { parseQuery } from '../src/core/query/contract'
import { LARGE_SHAPE, seedBodySearchProject } from './helpers/body-search-project'
import type { ActivityPage, ActivityRequest } from '../src/core/activity-contract'
import { ProjectQueryService } from '../src/main/services/query-service'
import { ACTIVITY_PAGE, EVENT_QUERY, SOURCE_SESSIONS } from '../src/main/services/query-protocol'
import { querySourceSessions } from '../src/core/source-sessions'

// Opt-in (REDLOG_PERF=1): what each read a large project asks for costs the
// thread that calls it, on a synthetic ~200k-row project (LARGE_SHAPE). The
// reads are the ones #19/#23 name: the saved-content catch-up that starts on
// open, the first text search, the first Activity page, the Activity page
// after live rows arrived and an Activity text search. Each is timed on this
// thread by a 10 ms ticker; a synchronous read is one stall as long as the
// call. The search, the source Session catalogue and the Activity reads run
// twice, through the query worker and on this thread, so one run gives both
// numbers at the same load.
// Exports are measured by test/export-workflow-perf.test.ts.
const LIVE_ROWS = Number(process.env.REDLOG_PERF_LIVE_ROWS ?? 2_000)

function parsed(text: string) {
  const outcome = parseQuery(text)
  if (!outcome.ok) throw new Error(outcome.reason)
  return outcome.parsed
}

async function stall<T>(run: () => T | Promise<T>): Promise<{ result: T; totalMs: number; maxStallMs: number }> {
  // The longest gap between two 10 ms ticks, less the 10 ms. A tick that
  // cannot run is a stall whatever holds the thread; perf_hooks'
  // monitorEventLoopDelay is not used because its own timer is starved too
  // and then reports nothing.
  let previous = performance.now(), worst = 0
  const tick = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - previous - 10); previous = now }, 10)
  const start = performance.now()
  // A sync call blocks the loop for its whole length; time the call itself too.
  const pending = run()
  const longest = performance.now() - start
  const result = await pending
  await new Promise(resolve => setTimeout(resolve, 20))
  clearInterval(tick)
  const totalMs = performance.now() - start - 20
  return { result, totalMs: Math.round(totalMs), maxStallMs: Math.round(Math.max(longest, worst)) }
}

type ActivityRead = (request: ActivityRequest) => Promise<ActivityPage>

/** The first Activity page (the projection built from nothing), the page
 *  after LIVE_ROWS more rows (its catch-up) and a text search. */
async function activityReads(read: ActivityRead, tag: string): Promise<Record<string, unknown>> {
  const request: ActivityRequest = { projectId: 'project', parsed: parsed('') }
  const out: Record<string, unknown> = {}
  const first = await stall(() => read(request))
  out.firstPage = { totalMs: first.totalMs, maxStallMs: first.maxStallMs, groups: first.result.totalGroups }
  const insert = getDB().prepare(`INSERT INTO events_logged (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at)
    VALUES (?,?,'project','capture','operator','scanner',?,'host',?,?)`)
  getDB().transaction(() => {
    for (let i = 0; i < LIVE_ROWS; i++) {
      const ts = 9_000_000 + i
      insert.run(`live-${tag}-${i}`, ts, 'http_request_start', JSON.stringify({ subtype: 'http_request_start', flow_id: `live-${tag}-${i}`, method: 'GET', url: `http://live.test/${i}` }), ts)
    }
  })()
  const live = await stall(() => read(request))
  out.liveCatchUp = { liveRows: LIVE_ROWS, totalMs: live.totalMs, maxStallMs: live.maxStallMs, groups: live.result.totalGroups }
  expect(live.result.totalGroups).toBe(first.result.totalGroups + LIVE_ROWS)
  const text = await stall(() => read({ ...request, parsed: parsed('RAREBODYWORD') }))
  out.textSearch = { totalMs: text.totalMs, maxStallMs: text.maxStallMs, groups: text.result.totalGroups }
  return out
}

it.skipIf(process.env.REDLOG_PERF !== '1')('main-thread stalls on a ~200k-row project', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-stall-200k-'))
  const report: Record<string, unknown> = { platform: process.platform, arch: process.arch, node: process.version, loadavg: os.loadavg().map(n => n.toFixed(2)) }
  try {
    initDB(dir)
    const seedStart = performance.now()
    seedBodySearchProject(LARGE_SHAPE)
    report.rows = (getDB().prepare('SELECT (SELECT COUNT(*) FROM events)+(SELECT COUNT(*) FROM events_logged) AS n').get() as { n: number }).n
    report.seedMs = Math.round(performance.now() - seedStart)

    // Each slice timed where it runs: the default schedule (setImmediate),
    // with a clock around the turn.
    const slices: number[] = []
    const timed = (run: () => void) => setImmediate(() => { const start = performance.now(); run(); slices.push(performance.now() - start) })
    report.bodyIndexCatchUp = await stall(() => new Promise<void>((resolve, reject) => {
      startHttpBodyIndexCatchUp(dir, { isCurrent: () => true, onError: reject, schedule: timed })
      const poll = setInterval(() => { if (httpBodyIndexProgress(dir).rows === 0) { clearInterval(poll); resolve() } }, 25)
    })).then(({ totalMs, maxStallMs }) => {
      const sorted = [...slices].sort((a, b) => a - b), at = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0)
      return { totalMs, maxStallMs, slices: sorted.length, p50SliceMs: at(0.5), p99SliceMs: at(0.99), maxSliceMs: Math.round(sorted.at(-1) ?? 0), over50: sorted.filter(ms => ms > 50).length }
    })

    // The Activity reads, first through the query worker as the app makes
    // them (Spec 074 T031), then called on this thread as main made them
    // before. Each path builds its own projection on its own connection.
    const service = new ProjectQueryService()
    service.start({ projectDir: dir, engagementId: 'project', generation: 1, archived: false }, new AbortController().signal)
    const viaWorker: ActivityRead = async request => {
      const result = await service.query({ ...ACTIVITY_PAGE, generation: 1, params: request, minSeq: 0 })
      if (!result.ok) throw new Error(result.error)
      return result.value
    }
    const ask = async <T>(reply: Promise<{ ok: true; value: T } | { ok: false; error: string }>): Promise<T> => {
      const result = await reply
      if (!result.ok) throw new Error(result.error)
      return result.value
    }
    // The first text search and the shell source Session catalogue (#19),
    // through the worker and then on this thread, as main made them before.
    const searchRequest = { parsed: parsed('RAREBODYWORD'), filter: {}, limit: 100 }
    const sessionsRequest = { projectId: 'project', kind: 'shell' as const, limit: 50 }
    try {
      const search = await stall(() => ask(service.query({ ...EVENT_QUERY, generation: 1, params: searchRequest, minSeq: 0 })))
      const sessions = await stall(() => ask(service.query({ ...SOURCE_SESSIONS, generation: 1, params: sessionsRequest, minSeq: 0 })))
      report.worker = {
        firstTextSearch: { totalMs: search.totalMs, maxStallMs: search.maxStallMs, hits: search.result.items.length },
        sourceSessions: { totalMs: sessions.totalMs, maxStallMs: sessions.maxStallMs, total: sessions.result.total },
        ...await activityReads(viaWorker, 'worker')
      }
    } finally { await service.stop() }
    const search = await stall(() => executeEventQuery(searchRequest))
    const sessions = await stall(() => querySourceSessions(sessionsRequest))
    report.mainThread = {
      firstTextSearch: { totalMs: search.totalMs, maxStallMs: search.maxStallMs, hits: search.result.items.length },
      sourceSessions: { totalMs: sessions.totalMs, maxStallMs: sessions.maxStallMs, total: sessions.result.total },
      ...await activityReads(async request => queryActivityPage(request), 'main')
    }

    console.log('MAIN_THREAD_STALL_200K ' + JSON.stringify(report))
    if (process.env.REDLOG_PERF_REPORT) fs.writeFileSync(process.env.REDLOG_PERF_REPORT, JSON.stringify(report, null, 2))
  } finally { closeHttpBodyIndex(); closeDB(); fs.rmSync(dir, { recursive: true, force: true }) }
}, Number(process.env.REDLOG_PERF_TIMEOUT_MS ?? 600_000))
