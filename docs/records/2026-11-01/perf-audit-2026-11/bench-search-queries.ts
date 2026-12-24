// What the Timeline's filter box asks of the main process while text is in it,
// and which statement the time goes to. No Electron: the same functions the
// `events:matchIds`, `events:count` and `events:runQuery` handlers call.
//
//   node docs/records/2026-11-01/perf-audit-2026-11/run.mjs bench-search-queries.ts -- <projectDir> [text]
//
// Prints each call three times, then every statement of one round with its
// time, row count and query plan, slowest first.

import { initDB, getReadonlyDB } from '../../../../src/core/db/index'
import { queryEventsPage, matchEventIds, countEvents, executeEventQuery } from '../../../../src/core/db/event-queries'

const [projectDir, textArg] = process.argv.slice(2)
initDB(projectDir)
const text = textArg ?? 'qqnomatchqq'
const parsed = { conditions: [], text, tokens: [{ raw: text, read: 'text' as const }] }
const page = queryEventsPage({ excludeHousekeeping: true, limit: 1000 })
const ids = page.items.map((e) => e.id)

// What the Timeline sends when "hide personal traffic" is on, which it is by
// default: the predicate first asks which targets the rows hold.
const personal = { hidePersonal: true, personalDomains: ['example.com', 'gmail.com'] }
const calls: Array<[string, () => unknown]> = [
  ['matchIds 100 ids, text, hide personal', () => matchEventIds({ ids: ids.slice(0, 100), parsed, filter: personal, excludeHousekeeping: true })],
  ['matchIds 1000 ids, text, hide personal', () => matchEventIds({ ids, parsed, filter: personal, excludeHousekeeping: true })],
  ['matchIds 1000 ids, text', () => matchEventIds({ ids, parsed, filter: {}, excludeHousekeeping: true })],
  ['matchIds 1 id, text, hide personal', () => matchEventIds({ ids: ids.slice(0, 1), parsed, filter: personal, excludeHousekeeping: true })],
  ['first page, hide personal', () => queryEventsPage({ ...personal, excludeHousekeeping: true, limit: 200 })],
  ['matchIds 100 ids, no query', () => matchEventIds({ ids: ids.slice(0, 100), filter: {}, excludeHousekeeping: true })],
  ['matchIds 100 ids, text', () => matchEventIds({ ids: ids.slice(0, 100), parsed, filter: {}, excludeHousekeeping: true })],
  ['matchIds 1 id, text', () => matchEventIds({ ids: ids.slice(0, 1), parsed, filter: {}, excludeHousekeeping: true })],
  ['count past the page, text', () => countEvents({ parsed, filter: {}, cursor: page.nextCursor, excludeHousekeeping: true })],
  ['nearest match past the page, text', () => executeEventQuery({ parsed, filter: {}, cursor: page.nextCursor, excludeHousekeeping: true, limit: 1 })],
  ['count, no query', () => countEvents({ filter: {}, excludeHousekeeping: true })]
]
const size = (v: unknown): unknown => Array.isArray(v) ? v.length : typeof v === 'object' && v ? (v as { items: unknown[] }).items.length : v
for (const [label, run] of calls) {
  const ms: number[] = []
  let last: unknown
  for (let i = 0; i < 3; i++) { const s = performance.now(); last = run(); ms.push(Math.round(performance.now() - s)) }
  console.log(JSON.stringify({ call: label, ms, answer: size(last) }))
}

const db = getReadonlyDB()
const seen: Array<{ ms: number; rows: number; call: string; sql: string; plan: string }> = []
let current = ''
const prepare = db.prepare.bind(db)
;(db as unknown as { prepare: typeof db.prepare }).prepare = ((sql: string) => {
  const statement = prepare(sql)
  for (const method of ['all', 'get'] as const) {
    const original = statement[method].bind(statement) as (...params: unknown[]) => unknown
    ;(statement as unknown as Record<string, unknown>)[method] = (...params: unknown[]) => {
      const s = performance.now()
      const result = original(...params)
      const ms = performance.now() - s
      let plan = ''
      try { plan = (prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>).map((r) => r.detail).join(' | ') } catch { /* not explainable */ }
      seen.push({ ms: +ms.toFixed(1), rows: Array.isArray(result) ? result.length : result ? 1 : 0, call: current, sql: sql.replace(/\s+/g, ' ').slice(0, 200), plan: plan.slice(0, 1400) })
      return result
    }
  }
  return statement
}) as typeof db.prepare
for (const [label, run] of calls) { current = label; run() }
// ONLY=<part of a call's label> prints every statement of those calls, in order.
const only = process.env.ONLY
for (const s of only ? seen.filter((x) => x.call.includes(only)) : seen.sort((a, b) => b.ms - a.ms).slice(0, 14)) console.log(JSON.stringify(s))
