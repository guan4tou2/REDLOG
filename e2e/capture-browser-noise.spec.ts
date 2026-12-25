import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, requireMitmdump } from './helpers'

// #38, opt-in measurement: RedLog's own capture browser (the installed Chrome,
// RedLog's isolated profile) through the real managed mitmdump. Idle for
// REDLOG_NOISE_IDLE_MIN minutes (the launch included), then a short real
// browse of an in-scope site, opened in the running browser by its own binary.
// Counts the stored `http_request_start` rows per host and phase. Not part of
// the suite: it needs a Chrome, the network and minutes.
//
//   npm run build && REDLOG_NOISE_IDLE_MIN=3 REDLOG_NOISE_OUT=/tmp/noise.json \
//     npx playwright test e2e/capture-browser-noise.spec.ts --reporter=line

const IDLE_MIN = Number(process.env.REDLOG_NOISE_IDLE_MIN ?? 0)
const BROWSE = [
  'https://en.wikipedia.org/wiki/Hypertext_Transfer_Protocol',
  'https://en.wikipedia.org/wiki/Proxy_server',
  'https://en.wikipedia.org/wiki/Transport_Layer_Security'
]
const SCOPE = ['*.wikipedia.org', 'wikipedia.org', '*.wikimedia.org']

type Bridge = {
  config: { get: () => Promise<Record<string, unknown>>; save: (c: unknown) => Promise<unknown> }
  browser: { launch: () => Promise<{ ok: boolean; pid?: number; error?: string; binary?: string }>; stop: () => Promise<unknown> }
}

test.skip(!IDLE_MIN, 'opt-in: set REDLOG_NOISE_IDLE_MIN')
test.setTimeout((IDLE_MIN + 6) * 60_000)

function rows(db: string, sinceMs: number, untilMs: number): Array<{ host: string; n: number }> {
  const sql = `SELECT host, count(*) AS n FROM (
      SELECT json_extract(data,'$.host') AS host, timestamp AS ts FROM events WHERE subtype='http_request_start'
      UNION ALL
      SELECT json_extract(data,'$.host') AS host, timestamp AS ts FROM events_logged WHERE subtype='http_request_start'
    ) WHERE ts >= ${sinceMs} AND ts < ${untilMs} GROUP BY host ORDER BY n DESC;`
  const out = execFileSync('sqlite3', ['-readonly', '-json', db, sql], { encoding: 'utf-8' }).trim()
  return out ? JSON.parse(out) : []
}

test('capture browser background traffic, idle and browsing', async () => {
  requireMitmdump()
  const { app, page, tmpHome } = await launchWithTempHome()
  try {
    const project = await openTestProject(page, 'noise-measure', { scope: { targets: SCOPE } })
    const projectDir = join(tmpHome, '.redlog', 'projects', project.id)
    const db = join(projectDir, 'timeline.db')
    // The fake HOME has no login keychain, and Chrome's cookie store waits on
    // it: every navigation hangs while the browser's own cookieless requests
    // still go out. A mock keychain is the measurement's only change to the
    // browser RedLog launches.
    const launched = await page.evaluate(async () => {
      const r = (window as unknown as { redlog: Bridge }).redlog
      const cfg = await r.config.get()
      await r.config.save({ ...cfg, browser: { ...(cfg.browser as object ?? {}), extraArgs: ['--use-mock-keychain'] } })
      return r.browser.launch()
    })
    expect(launched, launched.error).toMatchObject({ ok: true })
    const t0 = Date.now()
    await page.waitForTimeout(IDLE_MIN * 60_000)
    const t1 = Date.now()

    // A real navigation in the running browser: its binary, same profile,
    // hands the URL to the open instance (Chrome's process singleton).
    const args = execFileSync('ps', ['-o', 'args=', '-p', String(launched.pid)], { encoding: 'utf-8' })
    const profile = /--user-data-dir=(\S+)/.exec(args)?.[1]
    const binary = launched.binary ?? args.split(' --')[0]
    expect(profile, args).toBeTruthy()
    for (const url of BROWSE) {
      spawn(binary, [`--user-data-dir=${profile}`, url], { stdio: 'ignore' })
      await page.waitForTimeout(20_000)
    }
    await page.waitForTimeout(10_000)
    const t2 = Date.now()

    const idle = rows(db, t0, t1)
    const browse = rows(db, t1, t2)
    const inScope = (h: string) => /(^|\.)wiki[pm]edia\.org$/.test(h ?? '')
    const sum = (r: Array<{ n: number }>) => r.reduce((a, b) => a + b.n, 0)
    const report = {
      idleMinutes: (t1 - t0) / 60_000,
      browseMinutes: (t2 - t1) / 60_000,
      idle: { total: sum(idle), perMinute: sum(idle) / ((t1 - t0) / 60_000), hosts: idle },
      browse: {
        total: sum(browse),
        inScope: sum(browse.filter((r) => inScope(r.host))),
        outOfScope: sum(browse.filter((r) => !inScope(r.host))),
        outOfScopePerMinute: sum(browse.filter((r) => !inScope(r.host))) / ((t2 - t1) / 60_000),
        hosts: browse
      }
    }
    console.log(JSON.stringify(report, null, 2))
    if (process.env.REDLOG_NOISE_OUT) writeFileSync(process.env.REDLOG_NOISE_OUT, JSON.stringify(report, null, 2))
    expect(readdirSync(projectDir)).toContain('timeline.db')
    expect(report.browse.inScope).toBeGreaterThan(0)
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await page.evaluate(() => (window as unknown as { redlog: Bridge }).redlog.browser.stop()).catch(() => {})
    await app.close()
  }
})
