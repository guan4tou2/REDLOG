#!/usr/bin/env node
// Timeline scroll and pan frame times on a large project — issue #19.
//
//   npm run build
//   node docs/records/2026-11-01/perf-audit-2026-11/measure-scroll.mjs <home> <name> <outDir> [zoom] [--profile]
//
// <home> and <name> are the ones `measure-app.mjs create` and `seed-project.ts`
// made (RERUN-198K.md §1). [zoom] is the Timeline zoom stored before launch,
// default 6 (the most the stored value may be): at 100% the whole loaded span
// fits the window and there is nothing to pan. `--profile` also records a
// renderer CPU profile of the settled phases (it slows them, so its frame
// numbers are not the ones to compare); `--profile-audit` the same for the
// audit phase. `--trace` records a Chromium trace of
// the settled phases instead and sums layout, style and paint per frame into
// scroll.json (`trace`); the trace file is written beside it.
//
// Phases, each in one launch, in this order:
//
//   audit     the 120-step loop of measure-app.mjs `project`, run at the same
//             moment (2 s after the range status first shows a number), so its
//             numbers sit next to PERF-660-WINDOWS-198K.md §2. Pages are still
//             arriving then: this phase measures scrolling while the project
//             pages in, as that report's did.
//   settled   after the status says every admitted row is loaded:
//             scroll    scrollLeft moved a quarter viewport per frame, back and
//                       forth between the edges, 240 frames
//             drag      the mouse held on the track and moved 40 px per frame,
//                       as an operator pans, 240 frames
//             wheel     a plain wheel of 120 per frame, 240 frames
//
//   loading   not a phase of its own: every frame from the click that opens the
//             Timeline until the status holds "loaded", recorded passively
//             (nothing is driven), with the long tasks in that time. The
//             audit phase runs inside it. This is the number for the cost of
//             paging older rows in (#19, after PERF-19-TIMELINE-SCROLL §5.2).
//             `publishes` counts the different texts the range status shows
//             in that time: each publish of the rows changes its count.
//
// A frame is the time between two animation frames while the phase drives the
// track once per frame. p95 and the count over 50 ms are what issue #19 reads.
// `dots` is how many markers are in the DOM at the end of each phase,
// `railCount` the rail's "Latest 50 of N" and `loaded` the row count the status
// reports: a coarse check of the evidence drawn. The app writes two rows at the
// current time on every launch, which moves the end of the track, so the same
// scroll position can cover a slightly different span from one run to the next
// and N can differ by a few dozen rows between runs.

import { _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
const MAIN = process.env.PERF_MAIN ?? path.join(repo, 'out', 'main', 'index.js')
const args = process.argv.slice(2)
const profile = args.includes('--profile')
const trace = args.includes('--trace')
const [home, name, outDir, zoomArg = '6'] = args.filter((a) => !a.startsWith('--'))
if (!home || !name || !outDir) {
  console.error('usage: measure-scroll.mjs <home> <name> <outDir> [zoom] [--profile|--profile-audit|--trace]')
  process.exit(2)
}
fs.mkdirSync(outDir, { recursive: true })

function env() {
  const e = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') }
  for (const k of ['SHELL', 'MSYSTEM', 'REDLOG_E2E', 'NODE_ENV', 'MSYS_NO_PATHCONV']) delete e[k]
  return e
}
async function closeApp(app) {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
  }).catch(() => { /* already gone */ })
  await app.close()
}
async function mainWindow(app) {
  for (let i = 0; i < 200; i++) {
    const w = app.windows().find((p) => !/overlay\.html/.test(p.url()))
    if (w) return w
    await new Promise((r) => setTimeout(r, 25))
  }
  return app.firstWindow()
}
async function openView(page, view) {
  const direct = page.locator(`[data-view-btn="${view}"]`).first()
  if (await direct.count()) await direct.click()
  else {
    await page.locator('nav [aria-current="page"]').focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
    await page.locator(`[data-command-id="nav:${view}"]`).click()
  }
  await page.waitForSelector(`[data-testid="view-root"][data-view="${view}"]`, { timeout: 60_000 })
}

// Runs in the page: drives the track once per frame and times the frames.
async function drive(page, mode, frames) {
  return page.evaluate(async ({ mode, frames }) => {
    const el = document.querySelector('div.cursor-grab')
    if (!el) return { error: 'no scroll container' }
    const longTasks = []
    const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push(e.duration) })
    try { po.observe({ type: 'longtask', buffered: false }) } catch { /* not supported */ }
    const raf = () => new Promise((r) => requestAnimationFrame(() => r()))
    const box = el.getBoundingClientRect()
    const y = box.top + Math.min(20, box.height / 2)
    const fire = (type, x) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'mouseup' ? 0 : 1 }))
    let dir = -1
    let x = box.left + box.width / 2
    if (mode === 'drag') fire('mousedown', x)
    await raf()
    const out = []
    const scrollMax = () => el.scrollWidth - el.clientWidth
    let last = performance.now()
    for (let i = 0; i < frames; i++) {
      if (mode === 'scroll' || mode === 'audit') {
        if (mode === 'audit') el.scrollLeft = Math.max(0, el.scrollLeft - el.clientWidth / 4)
        else {
          if ((dir < 0 && el.scrollLeft <= 0) || (dir > 0 && el.scrollLeft >= scrollMax() - 1)) dir = -dir
          el.scrollLeft = Math.max(0, Math.min(scrollMax(), el.scrollLeft + dir * el.clientWidth / 4))
        }
      } else if (mode === 'drag') {
        // A drag moves the content with the pointer: pointer right, view left.
        if ((dir < 0 && el.scrollLeft <= 0) || (dir > 0 && el.scrollLeft >= scrollMax() - 1)) dir = -dir
        x -= dir * 40
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, buttons: 1 }))
      } else if (mode === 'wheel') {
        if ((dir < 0 && el.scrollLeft <= 0) || (dir > 0 && el.scrollLeft >= scrollMax() - 1)) dir = -dir
        el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: dir * 120, clientX: box.left + box.width / 2, clientY: y }))
      }
      await raf()
      const now = performance.now(); out.push(now - last); last = now
    }
    if (mode === 'drag') window.dispatchEvent(new MouseEvent('mouseup', { clientX: x, clientY: y }))
    await new Promise((r) => setTimeout(r, 300))
    po.disconnect()
    const s = [...out].sort((a, b) => a - b)
    const at = (p) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1)
    return {
      frames: out.length, p50: at(0.5), p95: at(0.95), max: +s[s.length - 1].toFixed(1),
      over50ms: out.filter((f) => f > 50).length, over33ms: out.filter((f) => f > 33.4).length,
      longTasks: longTasks.length, longTaskMs: Math.round(longTasks.reduce((a, b) => a + b, 0)),
      trackW: el.scrollWidth, viewportW: el.clientWidth,
      dots: document.querySelectorAll('[data-timeline-event]').length,
      railCards: document.querySelectorAll('[data-testid="rail-card"]').length,
      railCount: document.querySelector('[data-testid="rail-count"]')?.textContent ?? null
    }
  }, { mode, frames })
}

// Runs in the page: records every frame and long task until stopped.
const startRecorder = (page) => page.evaluate(() => {
  const rec = { frames: [], longTasks: [], stop: false, t0: performance.now(), statuses: 0, lastStatus: '' }
  window.__perfLoading = rec
  // Each publish of the rows changes the loaded count in the range status, so
  // the number of different texts it shows is the number of publishes.
  rec.mo = new MutationObserver(() => {
    const t = document.querySelector('[data-testid="timeline-range-status"]')?.textContent ?? ''
    if (/\d/.test(t) && t !== rec.lastStatus) { rec.lastStatus = t; rec.statuses++ }
  })
  rec.mo.observe(document.body, { subtree: true, childList: true, characterData: true })
  try {
    rec.po = new PerformanceObserver((l) => { for (const e of l.getEntries()) rec.longTasks.push(e.duration) })
    rec.po.observe({ type: 'longtask', buffered: false })
  } catch { /* not supported */ }
  let last = performance.now()
  const tick = () => {
    if (rec.stop) return
    const now = performance.now(); rec.frames.push(now - last); last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(() => { last = performance.now(); requestAnimationFrame(tick) })
})
const stopRecorder = (page) => page.evaluate(() => {
  const rec = window.__perfLoading
  rec.stop = true
  rec.po?.disconnect()
  rec.mo.disconnect()
  const s = [...rec.frames].sort((a, b) => a - b)
  const at = (p) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1)
  return {
    ms: Math.round(performance.now() - rec.t0), frames: s.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: +s[s.length - 1].toFixed(1),
    over50ms: rec.frames.filter((f) => f > 50).length, over33ms: rec.frames.filter((f) => f > 33.4).length,
    longTasks: rec.longTasks.length, longTaskMs: Math.round(rec.longTasks.reduce((a, b) => a + b, 0)),
    longTaskMaxMs: Math.round(Math.max(0, ...rec.longTasks)),
    publishes: rec.statuses
  }
})

const status = (page) => page.evaluate(() => document.querySelector('[data-testid="timeline-range-status"]')?.textContent ?? '')

const out = { zoom: Number(zoomArg), main: MAIN, startedAt: new Date().toISOString(), platform: process.platform, arch: process.arch }
const app = await electron.launch({ args: [MAIN], cwd: repo, env: env() })
try {
  const page = await mainWindow(app)
  await page.waitForSelector('[data-testid="project-picker"]', { timeout: 60_000 })
  await page.evaluate((z) => { localStorage.setItem('redlog-locale', 'en'); localStorage.setItem('redlog-timeline-zoom', z) }, zoomArg)
  await page.reload()
  await page.waitForSelector('[data-testid="project-picker"]', { timeout: 60_000 })
  await page.waitForFunction(() => !document.querySelector('[data-testid="project-list-status"][data-state="loading"]'), null, { timeout: 60_000 })
  await page.locator('[data-testid="project-row"]', { hasText: name }).first().click()
  await page.waitForSelector('[data-testid="view-root"]', { timeout: 120_000 })
  await page.waitForTimeout(5000)

  await startRecorder(page)
  const tl0 = Date.now()
  await openView(page, 'timeline')
  await page.waitForFunction(() => document.querySelectorAll('[data-timeline-event]').length > 0, null, { timeout: 120_000 })
  out.clickToFirstDots = Date.now() - tl0
  await page.waitForFunction(() => /\d/.test(document.querySelector('[data-testid="timeline-range-status"]')?.textContent ?? ''), null, { timeout: 120_000 })
  await page.waitForTimeout(2000)
  let auditCdp = null
  if (args.includes('--profile-audit')) {
    auditCdp = await page.context().newCDPSession(page)
    await auditCdp.send('Profiler.enable')
    await auditCdp.send('Profiler.setSamplingInterval', { interval: 200 })
    await auditCdp.send('Profiler.start')
  }
  out.audit = { ...(await drive(page, 'audit', 120)), status: await status(page) }
  if (auditCdp) {
    const { profile: p } = await auditCdp.send('Profiler.stop')
    fs.writeFileSync(path.join(outDir, 'renderer-audit.cpuprofile'), JSON.stringify(p))
  }
  console.log(JSON.stringify({ audit: out.audit }))

  // Every admitted row loaded: the status reads "N loaded" instead of "N of M".
  await page.waitForFunction(() => /loaded/i.test(document.querySelector('[data-testid="timeline-range-status"]')?.textContent ?? ''), null, { timeout: 900_000, polling: 1000 })
  // The last pages reach the drawn rows through the live pacer, so the count
  // can still climb after it first says "loaded": wait until it holds still.
  for (let prev = ''; ;) {
    const now = await status(page)
    if (now === prev) break
    prev = now
    await page.waitForTimeout(2000)
  }
  out.clickToAllLoaded = Date.now() - tl0
  out.loading = await stopRecorder(page)
  console.log(JSON.stringify({ loading: out.loading }))
  out.loaded = await status(page)
  await page.waitForTimeout(1000)
  out.zoomShown = await page.evaluate(() => document.querySelector('[data-testid="timeline-zoom-level"]')?.textContent ?? '')

  let cdp = null
  if (profile) {
    cdp = await page.context().newCDPSession(page)
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
    await cdp.send('Profiler.start')
  }
  let tracing = null
  if (trace) {
    tracing = await page.context().newCDPSession(page)
    const events = []
    tracing.on('Tracing.dataCollected', (d) => { for (const e of d.value) events.push(e) })
    tracing.events = events
    await tracing.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: {
      includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink', 'v8.execute'] } })
  }
  out.settled = {}
  for (const mode of ['scroll', 'drag', 'wheel']) {
    out.settled[mode] = await drive(page, mode, 240)
    console.log(JSON.stringify({ [mode]: out.settled[mode] }))
    await page.waitForTimeout(1000)
  }
  if (cdp) {
    const { profile: p } = await cdp.send('Profiler.stop')
    fs.writeFileSync(path.join(outDir, 'renderer-settled.cpuprofile'), JSON.stringify(p))
  }
  if (tracing) {
    const finished = new Promise((r) => tracing.once('Tracing.tracingComplete', r))
    await tracing.send('Tracing.end')
    await finished
    const evs = tracing.events
    fs.writeFileSync(path.join(outDir, 'renderer-settled.trace.json'), JSON.stringify({ traceEvents: evs }))
    // Complete events on the renderer main thread, by name.
    const main = evs.find((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain')
    const sum = {}
    for (const e of evs) {
      if (e.ph !== 'X' || (main && (e.pid !== main.pid || e.tid !== main.tid))) continue
      const k = e.name
      const x = sum[k] ?? { n: 0, ms: 0, maxMs: 0 }
      const ms = (e.dur ?? 0) / 1000
      x.n++; x.ms += ms; x.maxMs = Math.max(x.maxMs, ms)
      sum[k] = x
    }
    out.trace = Object.fromEntries(Object.entries(sum).filter(([, v]) => v.ms > 20).sort((a, b) => b[1].ms - a[1].ms)
      .map(([k, v]) => [k, { n: v.n, ms: Math.round(v.ms), maxMs: +v.maxMs.toFixed(1) }]))
    console.log(JSON.stringify({ trace: out.trace }))
  }
  out.loadedAfter = await status(page)
  out.heapMiB = await page.evaluate(() => +(performance.memory.usedJSHeapSize / 1048576).toFixed(1))
  fs.writeFileSync(path.join(outDir, 'scroll.json'), JSON.stringify(out, null, 2))
  console.log(JSON.stringify({ summary: {
    loaded: out.loaded, zoom: out.zoomShown, clickToAllLoaded: out.clickToAllLoaded,
    loading: { p50: out.loading.p50, p95: out.loading.p95, max: out.loading.max, over50ms: out.loading.over50ms, longTasks: out.loading.longTasks, longTaskMs: out.loading.longTaskMs, publishes: out.loading.publishes },
    audit: { p95: out.audit.p95, over50ms: out.audit.over50ms },
    ...Object.fromEntries(Object.entries(out.settled).map(([k, v]) => [k, { p50: v.p50, p95: v.p95, max: v.max, over50ms: v.over50ms, dots: v.dots }]))
  } }))
} catch (e) {
  console.log(`[ERR] ${(e).message.split('\n').slice(0, 5).join(' | ')}`)
  fs.writeFileSync(path.join(outDir, 'scroll.json'), JSON.stringify({ ...out, error: String(e) }, null, 2))
  process.exitCode = 1
} finally {
  await closeApp(app)
}
