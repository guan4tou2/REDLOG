// What the main process was running during each stall live-stall.mjs timed.
//   node stall-windows.mjs <file.cpuprofile> <live-stall result.json>
// A stall is a timer that fired late; its window is the `ms` before `endUs`.
// Each sample in the window is named by the outermost app frames of its
// stack, which say which IPC handler or ingest path it belongs to.
import fs from 'node:fs'
const prof = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const run = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'))
const byId = new Map(prof.nodes.map((n) => [n.id, n])); const parent = new Map()
for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
const label = (id) => {
  const chain = []; let p = id
  while (p !== undefined) { const n = byId.get(p); const f = n.callFrame.functionName; if (f && f !== '(root)' && /index\.js/.test(n.callFrame.url)) chain.push(f); p = parent.get(p) }
  return chain.length ? chain.slice(-3).reverse().join(' > ') : (byId.get(id).callFrame.functionName || '(native)')
}
const at = []; let t = prof.startTime
prof.samples.forEach((id, i) => { t += prof.timeDeltas[i] ?? 0; at.push(t) })
const stalls = (run.lag?.long ?? []).sort((a, b) => b.ms - a.ms).slice(0, Number(process.argv[4] ?? 6))
for (const s of stalls) {
  const from = s.endUs - (s.ms + 20) * 1000, parts = new Map(); let seen = 0
  prof.samples.forEach((id, i) => {
    if (at[i] < from || at[i] > s.endUs) return
    const dt = prof.timeDeltas[i] ?? 0; seen += dt
    const k = label(id); parts.set(k, (parts.get(k) ?? 0) + dt)
  })
  console.log(`stall ${s.ms}ms (profile covers ${(seen / 1000).toFixed(0)}ms of it)`)
  for (const [k, v] of [...parts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`    ${(v / 1000).toFixed(0)}ms  ${k}`)
}
