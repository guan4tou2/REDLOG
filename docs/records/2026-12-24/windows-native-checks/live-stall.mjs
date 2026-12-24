// #23 item 2: with events arriving at ~50/s, open the Activity page of the
// 198k-row project and run the first search after launch. How long can the
// main process not run? node live-stall.mjs <repo> <home> <project> <outFile> [seconds] [perSecond]
import fs from 'node:fs'
import path from 'node:path'
import { launch, openProject, sleep } from './harness.mjs'
const [repo, home, name, outFile, secArg, rateArg] = process.argv.slice(2)
const SECONDS = Number(secArg ?? 45), RATE = Number(rateArg ?? 50)
const app = await launch(repo, home)
// MODE: dashboard (writes only) | timeline (Activity page open) | search (and the first search typed)
const MODE = process.env.MODE ?? 'search'
const out = { mode: MODE, seconds: SECONDS, rate: RATE }
try {
  const win = await app.page(/index\.html/)
  await openProject(win, name)
  await sleep(8000)
  const port = fs.readFileSync(path.join(home, '.redlog', 'api-port'), 'utf8').trim()
  const token = fs.readFileSync(path.join(home, '.redlog', 'api-token'), 'utf8').trim()
  out.views = await win.evaluate(`[...document.querySelectorAll('[data-view-btn]')].map((b) => b.getAttribute('data-view-btn'))`)
  // The search text is kept between launches. Empty it first, so every run starts from the same page.
  {
    const tl = out.views.find((v) => v === 'timeline') ?? null
    if (tl) {
      await win.evaluate(`document.querySelector('[data-view-btn="timeline"]').click()`); await sleep(4000)
      const had = await win.evaluate(`(() => { const el = document.querySelector('[data-testid="timeline-search-input"]'); if (!el) return null; const v = el.value; el.focus(); el.select(); return v })()`)
      if (had) { for (const type of ['keyDown', 'keyUp']) await win.send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }); await sleep(3000) }
      out.searchTextCleared = had === null ? null : had.length
      out.searchTextAfterClear = await win.evaluate(`document.querySelector('[data-testid="timeline-search-input"]')?.value ?? null`)
      await win.evaluate(`document.querySelector('[data-view-btn="dashboard"]').click()`); await sleep(3000)
    }
  }
  out.countBefore = await win.evaluate(`window.redlog.events.getCount('all').catch(() => null)`)
  await app.main.evaluate(`(() => { globalThis.__lag = { max: 0, over100: 0, over1000: 0, n: 0, sum: 0, long: [] }; let last = Date.now(); const t0 = last; clearInterval(globalThis.__lagTimer); globalThis.__lagTimer = setInterval(() => { const n = Date.now(); const d = n - last - 20; last = n; const L = globalThis.__lag; L.n++; if (d > L.max) L.max = d; if (d > 100) { L.over100++; L.sum += d } if (d > 1000) L.over1000++; if (d > 400) L.long.push({ endUs: Number(process.hrtime.bigint() / 1000n), ms: d }) }, 20); return true })()`)
  await win.evaluate(`(() => { window.__raf = { max: 0, over100: 0, over1000: 0, frames: 0 }; let last = performance.now(); const tick = () => { const n = performance.now(); const d = n - last; last = n; const R = window.__raf; R.frames++; if (d > R.max) R.max = d; if (d > 100) R.over100++; if (d > 1000) R.over1000++; requestAnimationFrame(tick) }; tick(); return true })()`)

  // CALLS=1: how often the window asked the main process for what, and how long each answer held it
  if (process.env.CALLS) await app.main.evaluate(`(() => { const { ipcMain } = process.mainModule.require('electron'); const C = globalThis.__calls = {}; for (const [ch, fn] of ipcMain._invokeHandlers) { if (fn.__counted) continue; const w = (...a) => { const q = a[1] ?? {}; const key = ch === 'events:matchIds' ? ch + (q.parsed ? ' query' : ' filter only') + ' ids<=' + [1, 10, 100, 1000].find((n) => (q.ids?.length ?? 0) <= n) : ch === 'events:queryPage' ? ch + (q.cursor ? ' older' : ' first') : ch; const c = C[key] ??= { n: 0, ms: 0, max: 0 }; const t = performance.now(); const done = () => { const d = performance.now() - t; c.n++; c.ms += d; if (d > c.max) c.max = d }; try { const r = fn(...a); if (r && typeof r.then === 'function') return r.finally(done); done(); return r } catch (e) { done(); throw e } }; w.__counted = true; ipcMain._invokeHandlers.set(ch, w) } return true })()`)
  // the writer: what a shell hook sends, start and end of a command, RATE events a second
  let sent = 0, failed = 0, slowest = 0, stop = false
  const post = async (subtype, i) => {
    const t = Date.now()
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: 'shell', data: { subtype, command: `echo live-${i}`, command_id: `live-${t0}-${i}`, shell: 'bash', pid: 4242, ...(subtype === 'command_end' ? { exit_code: 0 } : {}) } }), signal: AbortSignal.timeout(20000) })
      if (r.ok) sent++; else failed++
    } catch { failed++ }
    const d = Date.now() - t; if (d > slowest) slowest = d
  }
  const t0 = Date.now()
  const writer = (async () => { let i = 0; while (!stop) { const tick = Date.now(); for (let k = 0; k < RATE / 10 / 2; k++) { void post('command_start', i); void post('command_end', i); i++ } await sleep(Math.max(0, 100 - (Date.now() - tick))) } })()

  const click = (sel) => win.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true })()`)
  await sleep(3000)
  out.activityView = out.views.includes('activity') ? 'activity' : out.views.find((v) => /activ|timeline/.test(v)) ?? null
  if (process.env.PROFILE) { await app.main.send('Profiler.enable'); await app.main.send('Profiler.start') }
  out.openedActivity = MODE !== 'dashboard' && out.activityView ? await click(`[data-view-btn="${out.activityView}"]`) : false
  out.activityAtMs = Date.now() - t0
  await sleep(6000)
  out.searchTextAtOpen = await win.evaluate(`document.querySelector('[data-testid="timeline-search-input"]')?.value ?? null`)
  // the first search after launch: typed into the page's own search box
  const box = MODE !== 'search' ? null : await win.evaluate(`(() => { const ids = ['timeline-search-input', 'search-input']; for (const id of ids) { const el = document.querySelector('[data-testid="' + id + '"]'); if (el) { el.focus(); return id } } const toggle = document.querySelector('[data-testid="timeline-search-toggle"]'); if (toggle) { toggle.click(); return 'toggled' } return null })()`)
  if (box === 'toggled') { await sleep(500); out.searchBox = await win.evaluate(`(() => { const el = document.querySelector('[data-testid="timeline-search-input"]'); if (el) { el.focus(); return 'timeline-search-input' } return null })()`) } else out.searchBox = box
  if (out.searchBox && MODE === 'search') { await win.send('Input.insertText', { text: process.env.TERM_TEXT ?? 'live-' }); out.searchAtMs = Date.now() - t0 }
  await sleep(Math.max(0, SECONDS * 1000 - (Date.now() - t0)))
  if (process.env.PROFILE) {
    const r = await app.main.send('Profiler.stop')
    const prof = r.result.profile
    fs.writeFileSync(process.env.PROFILE, JSON.stringify(prof))
    out.profileStartUs = prof.startTime
    const dt = prof.timeDeltas, self = new Map(); const byId = new Map(prof.nodes.map((n) => [n.id, n]))
    prof.samples.forEach((id, i) => { const n = byId.get(id); const k = `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split(/[\\/]/).slice(-2).join('/')}:${n.callFrame.lineNumber}`; self.set(k, (self.get(k) ?? 0) + (dt[i] ?? 0)) })
    const total = dt.reduce((a, b) => a + b, 0)
    out.profileTop = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${(v / 1000).toFixed(0)}ms ${(100 * v / total).toFixed(1)}% ${k}`)
  }
  stop = true; await writer; await sleep(3000)
  out.view = await win.evaluate(`document.querySelector('[data-testid="view-root"]')?.getAttribute('data-view') ?? null`)
  out.writer = { sent, failed, slowestPostMs: slowest, perSecond: +(sent / ((Date.now() - t0 - 3000) / 1000)).toFixed(1) }
  out.lag = await app.main.evaluate(`globalThis.__lag`)
  out.raf = await win.evaluate(`window.__raf`)
  if (process.env.CALLS) out.calls = Object.entries(await app.main.evaluate(`globalThis.__calls`)).map(([ch, c]) => ({ ch, n: c.n, ms: Math.round(c.ms), max: Math.round(c.max) })).sort((x, y) => y.ms - x.ms).slice(0, 14)
  out.countAfter = await win.evaluate(`window.redlog.events.getCount('all').catch(() => null)`)
  out.bodyIndex = await win.evaluate(`window.redlog.events.bodyIndexStatus().catch(() => null)`)
  console.log(JSON.stringify(out))
} catch (e) { out.error = e.message; console.log('ERROR', e.message) } finally { fs.writeFileSync(outFile, JSON.stringify(out, null, 2)); console.log('exit:', await app.quit()) }
