// Spec 077 T055 (Q32): the one file that still names the table the retired
// `sanitize` action wrote. It reads that table and nothing writes it: the
// replacements an operator made there are copied into delivery_replacements,
// which every exit reads (delivery/replacements.ts). The table is left in place
// (see below), so this file is exempt from the removed-alias gate
// (scripts/verify-specs.mjs) by exact path.
import type Database from 'better-sqlite3'

/** Spec 077 T055 (Q32): copy the replacements the retired `sanitize` wrote into the table
 *  delivery reads, value, digest and audit row together, in one transaction.
 *  Every open runs it: sanitized_events is left in place, so a project an
 *  earlier version opened (and sanitized in) again is brought up to date on
 *  the next open here. A row already copied changes only when the earlier
 *  version wrote a newer replacement for the same field. */
export function migrateManualReplacements(database: Database.Database): number {
  const old = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sanitized_events'").get()
  if (!old) return 0
  return database.transaction(() => database.prepare(`
    INSERT INTO delivery_replacements (event_id, field, value, value_sha256, created_at, audit_event_id)
    SELECT source_event_id, field, sanitized_value, replacement_sha256, created_at, sanitized_event_id
    FROM sanitized_events WHERE true
    ON CONFLICT (event_id, field) DO UPDATE SET
      value = excluded.value, value_sha256 = excluded.value_sha256,
      created_at = excluded.created_at, audit_event_id = excluded.audit_event_id
    WHERE excluded.created_at > delivery_replacements.created_at
       OR (excluded.created_at = delivery_replacements.created_at AND excluded.value_sha256 <> delivery_replacements.value_sha256)
  `).run().changes)()
}
