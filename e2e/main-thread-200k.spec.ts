import { test, expect, type ElectronApplication } from '@playwright/test'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { launchWithTempHome, makeTempHome, openTestProject, REPO_ROOT } from './helpers'
import { parseQuery } from '../src/core/query/contract'

/**
 * C3.1 (#19, #23) item 3: the main-process worst delay of the real app on a
 * ~200k-row project. Opt-in; it is run by .github/workflows/perf-200k.yml and
 * is not part of the e2e suite:
 *
 *   REDLOG_PERF_ELECTRON=1 npx playwright test e2e/main-thread-200k.spec.ts --reporter=line
 *
 *   REDLOG_PERF_ELECTRON   opt-in: unset skips the test
 *   REDLOG_PERF_ROWS       rows to write (default 200000): a third chained
 *                          shell rows, two thirds logged HTTP request/response
 *                          pairs whose responses carry a ~4 KB body
 *   REDLOG_PERF_KEEP_INDEX 1 keeps the body index written during the seed;
 *                          default: delete it, so the open walks every row
 *                          (an open after an index upgrade)
 *   REDLOG_PERF_OUT_DIR    default test-results/perf-200k
 *
 * The rows go in through the API, the door a capture uses, so the chain is
 * real. Then the app quits, starts again on the same home and opens the
 * project. A 10 ms timer in the main process records the worst delay (the
 * longest gap between ticks, less 10 ms) for each phase: the open with its
 * body index catch-up, the first text search and the first Activity page.
 * Nothing is asserted about the numbers; they are written to a JSON file.
 */
const enabled = process.env.REDLOG_PERF_ELECTRON === '1'
const ROWS = Number(process.env.REDLOG_PERF_ROWS ?? 200_000)
const OUT_DIR = process.env.REDLOG_PERF_OUT_DIR ?? join(REPO_ROOT, 'test-results', 'perf-200k')
test.skip(!enabled, 'opt-in: set REDLOG_PERF_ELECTRON=1')

/** About 4 KB of JSON. Every third body is written with its non-ASCII text
 *  as \uXXXX escapes, as test/helpers/body-search-project.ts writes them:
 *  only such a body (or a saved one) is in the body index's source rows, so
 *  these are what the open's catch-up walks. Every 6700th body carries a rare
 *  word to search for. */
function body(n: number): string {
  const items = Array.from({ length: 40 }, (_, i) => ({ id: n * 100 + i, name: `項目${i}`, note: 'common words fill this body' }))
  const text = JSON.stringify({ n, items, ...(n % 6700 === 0 ? { rare: 'RAREBODYWORD' } : {}) })
  return n % 3 === 0 ? text.replace(/[^\x00-\x7f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) : text
}

async function seed(tmpHome: string): Promise<{ rows: number; seedMs: number; seedResets: number }> {
  const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()}`
  const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
  let written = 0, resets = 0
  const post = async (agentType: string, data: Record<string, unknown>): Promise<void> => {
    // A connection the server reset (ECONNRESET, seen on the Windows runner
    // after minutes of writes) is tried again; an HTTP error is not. A reset
    // after the row was written can write it twice: the seed is a workload,
    // and the report counts the resets.
    for (let attempt = 1; ; attempt++) {
      let r: Response
      try {
        r = await fetch(`${base}/api/events`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ agent_type: agentType, target_id: 'perf.test', data })
        })
      } catch (error) {
        if (attempt >= 5) throw error
        resets++
        await new Promise(resolve => setTimeout(resolve, 200 * attempt))
        continue
      }
      if (!r.ok) throw new Error(`seed ${agentType}: ${r.status} ${await r.text()}`)
      if (++written % 10_000 === 0) console.log(`seed: ${written} rows, ${Math.round((performance.now() - start) / 1000)} s`)
      return
    }
  }
  const start = performance.now()
  const shell = Math.floor(ROWS / 3), flows = Math.floor((ROWS - shell) / 2)
  const units: Array<() => Promise<void>> = []
  for (let n = 0; n < shell; n++) units.push(() => post('shell', { subtype: 'command_end', command: `nmap -p ${n} perf.test`, stdout: `line ${n}\n`.repeat(8), exit_code: 0 }))
  for (let n = 0; n < flows; n++) units.push(async () => {
    await post('scanner', { subtype: 'http_request_start', flow_id: `f-${n}`, method: 'GET', url: `http://perf.test/urltoken${n % 50}/${n}` })
    await post('scanner', { subtype: 'http_response', flow_id: `f-${n}`, status: 200, url: `http://perf.test/urltoken${n % 50}/${n}`, response_body: { data: body(n), encoding: 'text' } })
  })
  let next = 0
  await Promise.all(Array.from({ length: 8 }, async () => { while (next < units.length) await units[next++]() }))
  return { rows: shell + flows * 2, seedMs: Math.round(performance.now() - start), seedResets: resets }
}

type Stall = { at: number; ms: number }
type Mark = { label: string; at: number; ms: number }
/** One long delay, with what ran on the main thread inside it: marked calls
 *  (src/core/perf-marks.ts, on through REDLOG_PERF_MARKS) and GC pauses. */
type Attributed = { atMs: number; ms: number; during: string[] }
/** Start (or restart) the main-process ticker. */
async function startTicker(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const g = globalThis as unknown as { __perfTick?: ReturnType<typeof setInterval>; __perfGc?: { disconnect(): void }
      __perf: { worst: number; over50: Stall[]; gc: Mark[]; t0: number }; __redlogPerfMarks?: Mark[] }
    if (g.__perfTick) clearInterval(g.__perfTick)
    g.__perfGc?.disconnect()
    g.__perf = { worst: 0, over50: [], gc: [], t0: performance.now() }
    if (g.__redlogPerfMarks) g.__redlogPerfMarks.length = 0
    const Observer = (globalThis as unknown as { PerformanceObserver?: new (cb: (list: { getEntries(): Array<{ startTime: number; duration: number; detail?: { kind?: number } }> }) => void) => { observe(o: object): void; disconnect(): void } }).PerformanceObserver
    if (Observer) try {
      const gc = new Observer(list => { for (const e of list.getEntries()) if (e.duration >= 5) g.__perf.gc.push({ label: `gc kind ${e.detail?.kind ?? '?'}`, at: e.startTime, ms: e.duration }) })
      gc.observe({ entryTypes: ['gc'] })
      g.__perfGc = gc
    } catch { /* No GC entries here: the marks still attribute. */ }
    let previous = performance.now()
    g.__perfTick = setInterval(() => {
      const now = performance.now(), delay = now - previous - 10
      if (delay > g.__perf.worst) g.__perf.worst = delay
      if (delay > 50) g.__perf.over50.push({ at: previous, ms: Math.round(delay) })
      previous = now
    }, 10)
  })
}
async function readTicker(app: ElectronApplication): Promise<{ worstMs: number; over50: number; longest: number[]; stalls: Attributed[] }> {
  return app.evaluate(() => {
    const g = globalThis as unknown as { __perf: { worst: number; over50: Stall[]; gc: Mark[]; t0: number }; __redlogPerfMarks?: Mark[] }
    const p = g.__perf, marks = [...(g.__redlogPerfMarks ?? []), ...p.gc]
    const longest = [...p.over50].sort((a, b) => b.ms - a.ms).slice(0, 5)
    // A mark is in a delay when the two overlap (a point: when it lies inside, or right at its end).
    const stalls = longest.map(s => ({
      atMs: Math.round(s.at - p.t0), ms: s.ms,
      during: marks.filter(m => m.at <= s.at + s.ms + 15 && m.at + m.ms >= s.at - 5)
        .sort((a, b) => b.ms - a.ms).slice(0, 8).map(m => `${m.label} ${Math.round(m.ms)} ms @${Math.round(m.at - p.t0)}`)
    }))
    return { worstMs: Math.round(p.worst), over50: p.over50.length, longest: longest.map(s => s.ms), stalls }
  })
}
async function phase<T>(app: ElectronApplication, run: () => Promise<T>): Promise<{ result: T; totalMs: number; worstMs: number; over50: number; longest: number[]; stalls: Attributed[] }> {
  await startTicker(app)
  const start = performance.now()
  const result = await run()
  const totalMs = Math.round(performance.now() - start)
  await new Promise(resolve => setTimeout(resolve, 100))
  return { result, totalMs, ...await readTicker(app) }
}

test('main-process worst delay on a ~200k-row project', async () => {
  // Marks name what ran in each long delay (src/core/perf-marks.ts).
  process.env.REDLOG_PERF_MARKS = '1'
  test.setTimeout(3 * 60 * 60_000)
  const tmpHome = makeTempHome('redlog-perf-200k-')
  const report: Record<string, unknown> = { platform: process.platform, arch: process.arch, cpus: os.cpus().length, loadavg: os.loadavg().map(n => n.toFixed(2)), requestedRows: ROWS }
  try {
    // 1. Write the project through the API, then quit.
    let projectId: string, projectDir: string | null
    {
      const { app, page } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP, { home: tmpHome })
      try {
        projectId = (await openTestProject(page, 'perf-200k')).id
        Object.assign(report, await seed(tmpHome))
        const listed = await page.evaluate(() => (window as any).redlog.project.list()) as Array<{ id: string; path: string }>
        projectDir = listed.find(p => p.id === projectId)?.path ?? null
      } finally { await app.close() }
    }
    if (process.env.REDLOG_PERF_KEEP_INDEX !== '1' && projectDir) {
      for (const suffix of ['', '-wal', '-shm']) rmSync(join(projectDir, `http-body-index.db${suffix}`), { force: true })
      report.indexDeleted = true
    }

    // 2. Start again and open it, with the ticker running from before the open.
    const { app, page } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP, { home: tmpHome })
    try {
      const open = await phase(app, async () => {
        await page.evaluate(id => (window as any).redlog.project.open(id), projectId)
        // The open returns before the catch-up ends. Done: no rows behind on
        // three polls in a row. Nothing to walk (total 0) ends it too; a
        // catch-up still behind after 30 minutes is recorded, not waited for.
        let quiet = 0, behindMax = 0, status = { rows: 0, total: 0 }
        for (let waited = 0; waited < 30 * 60_000; waited += 250) {
          status = await page.evaluate(() => (window as any).redlog.events.bodyIndexStatus()) as { rows: number; total: number }
          behindMax = Math.max(behindMax, status.rows)
          quiet = status.rows === 0 && waited >= 1_000 ? quiet + 1 : 0
          if (quiet >= 3) return { ...status, behindMax, finished: true }
          await new Promise(resolve => setTimeout(resolve, 250))
        }
        return { ...status, behindMax, finished: false }
      })
      report.openAndCatchUp = { ...open, result: undefined, sourceRows: open.result.total, behindMax: open.result.behindMax, finished: open.result.finished }
      await page.reload()
      await page.waitForSelector('[data-testid="view-root"]', { timeout: 60_000 })

      const parsed = (text: string) => {
        const outcome = parseQuery(text)
        if (!outcome.ok) throw new Error(outcome.reason)
        return outcome.parsed
      }
      const search = await phase(app, () => page.evaluate(req => (window as any).redlog.events.runQuery(req), { parsed: parsed('RAREBODYWORD'), filter: {}, limit: 100 }))
      expect((search.result as { items: unknown[] }).items.length).toBeGreaterThan(0)
      report.firstTextSearch = { ...search, result: undefined, hits: (search.result as { items: unknown[] }).items.length }
      const activity = await phase(app, () => page.evaluate(req => (window as any).redlog.events.activityPage(req), { projectId, parsed: parsed('') }))
      report.firstActivityPage = { ...activity, result: undefined, groups: (activity.result as { totalGroups?: number }).totalGroups ?? null }
    } finally { await app.close() }
  } finally {
    report.endLoadavg = os.loadavg().map(n => n.toFixed(2))
    mkdirSync(OUT_DIR, { recursive: true })
    writeFileSync(join(OUT_DIR, `main-thread-200k-${process.platform}.json`), JSON.stringify(report, null, 2))
    console.log('MAIN_THREAD_200K_ELECTRON ' + JSON.stringify(report))
    rmSync(tmpHome, { recursive: true, force: true })
  }
})
