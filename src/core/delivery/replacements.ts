// Spec 077 T055 (Q32): the operator's manual replacements, as every exit reads
// them. A replacement is the whole delivered value of one top-level field of
// one row; delivery applies it before the current policy (S48 第 4 點).
//
// The values were written by the retired `sanitize` action and copied here by
// `migrateManualReplacements` (db/retired-manual-replacements.ts) when the
// project was opened. Nothing writes new ones.
import crypto from 'node:crypto'
import type Database from 'better-sqlite3'
import { getDB } from '../db/index'

// One prepared statement per connection: delivery reads this once per row of
// an export, and preparing it per call dominated the export profile
// (docs/records/2026-11-01/PERF-AUDIT-2026-11.md §4). Keyed by the handle, so
// a closed connection's statement goes with it.
const fieldsStmt = new WeakMap<Database.Database, Database.Statement>()

/** The manual replacements of one row, by field. */
export function manualReplacementsOf(eventId: string): Record<string, string> {
  const db = getDB()
  let stmt = fieldsStmt.get(db)
  if (!stmt) {
    stmt = db.prepare('SELECT field, value FROM delivery_replacements WHERE event_id = ?')
    fieldsStmt.set(db, stmt)
  }
  const out: Record<string, string> = {}
  for (const r of stmt.all(eventId) as Array<{ field: string; value: string }>) out[r.field] = r.value
  return out
}

/** How many rows carry a manual replacement. */
export function countManuallyReplacedEvents(): number {
  return (getDB().prepare('SELECT COUNT(DISTINCT event_id) AS n FROM delivery_replacements').get() as { n: number }).n
}

/** A digest of every replacement: an approved plan is refused when it moves. */
export function manualReplacementsRevision(db: Database.Database = getDB()): string {
  const hash = crypto.createHash('sha256')
  for (const row of db.prepare('SELECT event_id, field, value_sha256 FROM delivery_replacements ORDER BY event_id, field').iterate()) hash.update(JSON.stringify(row))
  return hash.digest('hex')
}
