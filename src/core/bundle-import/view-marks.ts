// C3.2(a) PR B2b, #315 B1 and B2: what a view's Feed and Timeline mark, read
// from the view's own tables (the ones the recheck covered).
//
//   withheldStubs  each stub in the chain: "withheld by the exporter: <reason>"
//                  at its position, after the row before it.
//   inexactRows    the rows holding a value accepted on purpose: an integer
//                  beyond 2^53 (rounded when captured) or a lone surrogate.
//
// Every string from the bundle goes through bundleText (gap 5).

import type Database from 'better-sqlite3'
import { bundleText } from './sanitize'

/** The most stubs one answer lists; the rest are counted. */
export const MAX_STUBS = 5000
/** The most row ids one inexactRows call reads. */
export const MAX_INEXACT_IDS = 1000

export interface WithheldStub {
  /** The stub's line in events.jsonl. */
  line: number
  id: string
  /** The row just before it in the chain, or null at the start. */
  after: string | null
  /** The exporter's reason, as the bundle states it. */
  reason: string
}

/** The stubs, at most MAX_STUBS of them, by the (file, line) key: only stub
 *  lines are walked, and each one's previous row is one indexed lookup. The
 *  caller caches the answer for the open view. */
export function withheldStubs(db: Database.Database): { stubs: WithheldStub[]; total: number } {
  const total = (db.prepare(`SELECT count(*) AS n FROM bundle_lines WHERE file = 'events.jsonl' AND kind = 'stub'`).get() as { n: number }).n
  const rows = db.prepare(`SELECT l.line AS line, l.row_id AS id, s.withheld AS withheld,
      (SELECT p.row_id FROM bundle_lines p WHERE p.file = 'events.jsonl' AND p.line < l.line AND p.kind <> 'stub' ORDER BY p.line DESC LIMIT 1) AS after
    FROM bundle_lines l LEFT JOIN bundle_stubs s ON s.id = l.row_id
    WHERE l.file = 'events.jsonl' AND l.kind = 'stub' ORDER BY l.line LIMIT ?`).all(MAX_STUBS) as Array<{ line: number; id: string; withheld: unknown; after: string | null }>
  const stubs = rows.map((r) => ({ line: r.line, id: bundleText(r.id), after: r.after === null ? null : bundleText(r.after), reason: bundleText(reasonText(r.withheld)) }))
  return { stubs, total }
}

/** Each asked-for row id that holds a flagged value, with its reasons. */
export function inexactRows(db: Database.Database, ids: unknown): Record<string, Array<'integer-beyond-2^53' | 'lone-surrogate'>> {
  const out: Record<string, Array<'integer-beyond-2^53' | 'lone-surrogate'>> = Object.create(null)
  if (!Array.isArray(ids)) return out
  const asked = ids.filter((id): id is string => typeof id === 'string').slice(0, MAX_INEXACT_IDS)
  if (!asked.length) return out
  const rows = db.prepare(`SELECT l.row_id AS id, i.reason AS reason FROM bundle_inexact i
    JOIN bundle_lines l ON l.file = i.file AND l.line = i.line
    WHERE l.row_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(asked)) as Array<{ id: string; reason: string }>
  for (const r of rows) {
    if (r.reason !== 'integer-beyond-2^53' && r.reason !== 'lone-surrogate') continue
    const list = out[r.id] ?? (out[r.id] = [])
    if (!list.includes(r.reason)) list.push(r.reason)
  }
  return out
}

/** A stub's `withheld` as text: a string as it is, anything else as JSON. */
function reasonText(withheld: unknown): string {
  if (typeof withheld === 'string') {
    try { const parsed: unknown = JSON.parse(withheld); if (typeof parsed === 'string') return parsed } catch { /* plain text */ }
    return withheld
  }
  return withheld == null ? 'no reason given' : String(withheld)
}
