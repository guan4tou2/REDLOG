// What the Timeline's first requests cost with no Electron and no IPC around
// them: the same calls `measure-app.mjs project` times through the bridge.
//
//   node docs/records/2026-11-01/perf-audit-2026-11/run.mjs bench-first-page.ts -- <projectDir>
//
// Each call runs three times; a cost that is the query's own shows on every
// run, one that is a cold cache shows on the first only.

import { initDB } from '../../../../src/core/db/index'
import { queryEventsPage, distinctAgentTypes, countEvents } from '../../../../src/core/db/event-queries'

const [projectDir] = process.argv.slice(2)
initDB(projectDir)
const out: Record<string, number[]> = {}
const time = (name: string, fn: () => unknown): void => {
  out[name] = []
  for (let i = 0; i < 3; i++) { const s = performance.now(); fn(); out[name].push(Math.round(performance.now() - s)) }
}
time('queryPage first 200, housekeeping excluded', () => queryEventsPage({ excludeHousekeeping: true, limit: 200 }))
time('queryPage first 200', () => queryEventsPage({ limit: 200 }))
time('queryPage type=scanner, housekeeping excluded', () => queryEventsPage({ agentType: 'scanner', excludeHousekeeping: true, limit: 200 }))
time('distinctAgentTypes', () => distinctAgentTypes())
if (typeof countEvents === 'function') time('count all, housekeeping excluded', () => countEvents({ filter: {}, excludeHousekeeping: true }))
console.log(JSON.stringify(out))
