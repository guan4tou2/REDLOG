// #23 item 1: how long can the main process not run while a bundle of the
// whole 198k-row project is planned and written? The seeded rows start
// "unanswered", so every question the plan asks is answered "deliver" first.
// node bundle-stall.mjs <repo> <home> <project> <outFile>
import fs from 'node:fs'
import { launch, openProject, sleep } from './harness.mjs'
const [repo, home, name, outFile] = process.argv.slice(2)
const app = await launch(repo, home)
const out = {}
try {
  const win = await app.page(/index\.html/)
  await openProject(win, name)
  await sleep(8000)
  const lagStart = () => app.main.evaluate(`(() => { globalThis.__lag = { max: 0, over100: 0, over1000: 0, n: 0 }; let last = Date.now(); clearInterval(globalThis.__lagTimer); globalThis.__lagTimer = setInterval(() => { const n = Date.now(); const d = n - last - 20; last = n; const L = globalThis.__lag; L.n++; if (d > L.max) L.max = d; if (d > 100) L.over100++; if (d > 1000) L.over1000++ }, 20); return true })()`)
  const lagRead = () => app.main.evaluate(`globalThis.__lag`)
  const rafStart = () => win.evaluate(`(() => { window.__raf = { max: 0, over100: 0, over1000: 0, frames: 0 }; let last = performance.now(); cancelAnimationFrame(window.__rafId); const tick = () => { const n = performance.now(); const d = n - last; last = n; const R = window.__raf; R.frames++; if (d > R.max) R.max = d; if (d > 100) R.over100++; if (d > 1000) R.over1000++; window.__rafId = requestAnimationFrame(tick) }; tick(); return true })()`)
  const rafRead = () => win.evaluate(`window.__raf`)
  const resolve = () => win.evaluate(`(async () => { const t0 = performance.now(); const r = await window.redlog.data.resolveExportPlan({ format: 'bundle', subset: { kind: 'all' } }); const ms = Math.round(performance.now() - t0); return r.ok ? { ok: true, ms, id: r.plan.id, counts: r.plan.counts, questions: r.plan.questions.map((q) => ({ key: q.key, n: q.ids?.length ?? null, conflict: !!q.conflict })) } : { ok: false, ms, error: r.error } })()`)

  // 1. answer every question "deliver", until the plan asks nothing
  out.rounds = []
  let plan
  for (let round = 0; round < 8; round++) {
    plan = await resolve()
    if (!plan.ok) throw new Error(`resolve: ${plan.error}`)
    out.rounds.push({ resolveMs: plan.ms, counts: plan.counts, questions: plan.questions.length, ids: plan.questions.reduce((a, q) => a + (q.n ?? 0), 0) })
    console.log('round', JSON.stringify(out.rounds.at(-1)))
    if (!plan.questions.length) break
    let marks = 0
    for (const q of plan.questions) {
      const a = await win.evaluate(`window.redlog.delivery.answer({ planId: ${JSON.stringify(plan.id)}, key: ${JSON.stringify(q.key)}, decision: 'deliver' })`)
      if (!a.ok) { console.log('answer refused', q.key.slice(0, 60), a.error); break }
      marks += a.marks
    }
    console.log('marks written', marks)
  }

  // 2. the measured run: plan, then write
  await sleep(5000)
  await lagStart(); await rafStart()
  const t0 = Date.now()
  plan = await resolve()
  out.plan = { resolveMs: plan.ms, counts: plan.counts, questions: plan.questions?.length, lag: await lagRead(), raf: await rafRead() }
  console.log('plan', JSON.stringify(out.plan))
  if (!plan.ok) throw new Error(`resolve: ${plan.error}`)
  await lagStart(); await rafStart()
  const done = await win.evaluate(`(async () => { const t0 = performance.now(); const d = await window.redlog.data.executeExportPlan({ planId: ${JSON.stringify(plan.id)} }); return { ms: Math.round(performance.now() - t0), ok: d.ok, error: d.error ?? null, check: d.check ?? null, path: d.artifactPath ?? d.path ?? d.outDir ?? null } })()`)
  out.write = { ...done, lag: await lagRead(), raf: await rafRead(), totalMs: Date.now() - t0 }
  console.log('write', JSON.stringify(out.write))
  if (done.path && fs.existsSync(done.path)) { const st = fs.statSync(done.path); out.artifact = { path: done.path, dir: st.isDirectory(), bytes: st.isDirectory() ? null : st.size } }
  out.memory = await app.main.evaluate(`(() => { const { app } = process.mainModule.require('electron'); return app.getAppMetrics().map((m) => ({ type: m.type, name: m.name ?? '', peakMiB: Math.round((m.memory.peakWorkingSetSize ?? 0) / 1024) })) })()`)
} catch (e) { out.error = e.message; console.log('ERROR', e.message) } finally { fs.writeFileSync(outFile, JSON.stringify(out, null, 2)); console.log('exit:', await app.quit()) }
