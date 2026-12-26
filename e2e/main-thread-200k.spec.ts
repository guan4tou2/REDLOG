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

/** About 4 KB of JSON; every 6700th body carries a rare word to search for. */
function body(n: number): string {
  const items = Array.from({ length: 40 }, (_, i) => ({ id: n * 100 + i, name: `item${i}`, note: 'common words fill this body' }))
  return JSON.stringify({ n, items, ...(n % 6700 === 0 ? { rare: 'RAREBODYWORD' } : {}) })
}

async function seed(tmpHome: string): Promise<{ rows: number; seedMs: number }> {
  const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()}`
  const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
  const post = async (agentType: string, data: Record<string, unknown>): Promise<void> => {
    const r = await fetch(`${base}/api/events`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ agent_type: agentType, target_id: 'perf.test', data })
    })
    if (!r.ok) throw new Error(`seed ${agentType}: ${r.status} ${await r.text()}`)
  }
  const shell = Math.floor(ROWS / 3), flows = Math.floor((ROWS - shell) / 2)
  const units: Array<() => Promise<void>> = []
  for (let n = 0; n < shell; n++) units.push(() => post('shell', { subtype: 'command_end', command: `nmap -p ${n} perf.test`, stdout: `line ${n}\n`.repeat(8), exit_code: 0 }))
  for (let n = 0; n < flows; n++) units.push(async () => {
    await post('scanner', { subtype: 'http_request_start', flow_id: `f-${n}`, method: 'GET', url: `http://perf.test/urltoken${n % 50}/${n}` })
    await post('scanner', { subtype: 'http_response', flow_id: `f-${n}`, status: 200, url: `http://perf.test/urltoken${n % 50}/${n}`, response_body: { data: body(n), encoding: 'text' } })
  })
  const start = performance.now()
  let next = 0
  await Promise.all(Array.from({ length: 8 }, async () => { while (next < units.length) await units[next++]() }))
  return { rows: shell + flows * 2, seedMs: Math.round(performance.now() - start) }
}

/** Start (or restart) the main-process ticker. */
async function startTicker(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const g = globalThis as unknown as { __perfTick?: ReturnType<typeof setInterval>; __perf: { worst: number; over50: number[] } }
    if (g.__perfTick) clearInterval(g.__perfTick)
    g.__perf = { worst: 0, over50: [] }
    let previous = performance.now()
    g.__perfTick = setInterval(() => {
      const now = performance.now(), delay = now - previous - 10
      previous = now
      if (delay > g.__perf.worst) g.__perf.worst = delay
      if (delay > 50) g.__perf.over50.push(Math.round(delay))
    }, 10)
  })
}
async function readTicker(app: ElectronApplication): Promise<{ worstMs: number; over50: number; longest: number[] }> {
  return app.evaluate(() => {
    const p = (globalThis as unknown as { __perf: { worst: number; over50: number[] } }).__perf
    return { worstMs: Math.round(p.worst), over50: p.over50.length, longest: [...p.over50].sort((a, b) => b - a).slice(0, 5) }
  })
}
async function phase<T>(app: ElectronApplication, run: () => Promise<T>): Promise<{ result: T; totalMs: number; worstMs: number; over50: number; longest: number[] }> {
  await startTicker(app)
  const start = performance.now()
  const result = await run()
  const totalMs = Math.round(performance.now() - start)
  await new Promise(resolve => setTimeout(resolve, 100))
  return { result, totalMs, ...await readTicker(app) }
}

test('main-process worst delay on a ~200k-row project', async () => {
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
        // The open returns before the catch-up ends; wait for the index to report no rows behind.
        for (let waited = 0; waited < 60 * 60_000; waited += 250) {
          const status = await page.evaluate(() => (window as any).redlog.events.bodyIndexStatus()) as { rows: number; total: number }
          if (status.rows === 0 && status.total > 0) return status
          await new Promise(resolve => setTimeout(resolve, 250))
        }
        throw new Error('the body index catch-up did not finish within an hour')
      })
      report.openAndCatchUp = { ...open, result: undefined, indexedTotal: open.result.total }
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
