// What the Timeline's delivery-status request costs for one page of rows, and
// which of its statements the time goes to. No Electron: this is
// `activitySelectionStatus` (delivery/load.ts) as the `delivery:activitySelection`
// handler calls it, on the main process, once per page the Timeline shows.
//
//   node docs/records/2026-11-01/perf-audit-2026-11/run.mjs bench-delivery-status.ts -- <projectDir> [rows]
//
// Prints the whole call three times, then every statement of one call with its
// time, row count and query plan, slowest first.

import { initDB, getReadonlyDB } from '../../../../src/core/db/index'
import { queryEventsPage } from '../../../../src/core/db/event-queries'
import { activitySelectionStatus } from '../../../../src/core/delivery/load'

const [projectDir, rowsArg] = process.argv.slice(2)
initDB(projectDir)
const ids = queryEventsPage({ excludeHousekeeping: true, limit: Number(rowsArg ?? 200) }).items.map((e) => e.id)

const whole: number[] = []
for (let i = 0; i < 3; i++) { const s = performance.now(); activitySelectionStatus(ids); whole.push(Math.round(performance.now() - s)) }

const db = getReadonlyDB()
const seen: Array<{ ms: number; rows: number; sql: string; plan: string }> = []
const prepare = db.prepare.bind(db)
;(db as unknown as { prepare: typeof db.prepare }).prepare = ((sql: string) => {
  const statement = prepare(sql)
  const all = statement.all.bind(statement)
  ;(statement as unknown as { all: typeof statement.all }).all = ((...params: unknown[]) => {
    const s = performance.now()
    const rows = all(...params) as unknown[]
    const ms = performance.now() - s
    const plan = (prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>).map((r) => r.detail).join(' | ')
    seen.push({ ms: Math.round(ms), rows: rows.length, sql: sql.replace(/\?(,\?)+/g, '?…').slice(0, 170), plan })
    return rows
  }) as typeof statement.all
  return statement
}) as typeof db.prepare
activitySelectionStatus(ids)
console.log(JSON.stringify({ ids: ids.length, wholeMs: whole }))
for (const s of seen.sort((a, b) => b.ms - a.ms).slice(0, 12)) console.log(JSON.stringify(s))
