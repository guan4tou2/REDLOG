// Test fixture: a project with manual replacements, made the way the retired
// `sanitize` action made them (Spec 077 T055). Production no longer writes
// them; projects keep the ones they have (delivery_replacements, migrated from
// sanitized_events). This writes the same chained system.sanitized row and the
// same masked value, so a test can stand up such a project.
//
// `legacyTable: true` writes the earlier version's table instead, for the
// migration tests.
import crypto from 'node:crypto'
import { getDB } from '../../src/core/db/index'
import type { RedLogEvent } from '../../src/core/db/events'
import { ingestEvent } from '../../src/core/ingest'
import { maskText } from '../../src/core/redaction'

/** The table as earlier versions created it (src/core/db/index.ts before T055). */
export const LEGACY_TABLE = `CREATE TABLE IF NOT EXISTS sanitized_events (
  source_event_id TEXT NOT NULL,
  field TEXT NOT NULL,
  sanitized_value TEXT NOT NULL,
  replacement_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sanitized_event_id TEXT NOT NULL,
  PRIMARY KEY (source_event_id, field)
);
CREATE INDEX IF NOT EXISTS idx_sanitized_source ON sanitized_events(source_event_id);`

interface RedactionSpan {
  field: string
  start: number
  end: number
  pattern?: string
  hint?: string
}

export interface SanitizedRow {
  source_event_id: string
  field: string
  sanitized_value: string
  replacement_sha256: string
  created_at: number
  sanitized_event_id: string
}

export interface SanitizeInput {
  eventIds: string[]
  /** Which fields to mask on each event; only string fields with spans are
   *  touched. Common values: 'output', 'output_preview', 'command'. */
  fields: string[]
  operatorId: string
  engagementId: string
  reason?: string
  /** When true, return what WOULD be sanitized without writing anything. */
  dryRun?: boolean
  /** Write the earlier version's sanitized_events table only, not
   *  delivery_replacements: a project as that version left it. */
  legacyTable?: boolean
}

export interface SanitizeResult {
  dryRun: boolean
  planned: Array<{ eventId: string; field: string; spanCount: number; replacementSha256: string }>
  applied: number  // rows written (0 when dryRun)
  sanitizedEventId: string | null  // id of the chained system.sanitized event (null when dryRun)
}

function eventById(id: string): RedLogEvent | null {
  const db = getDB()
  const row = db.prepare('SELECT id, timestamp, engagement_id, session_id, operator_id, agent_type, hostname, source_ip, target_id, data, hash, prev_hash, created_at, monotonic_ns, ntp_offset_ms FROM events WHERE id = ?').get(id) as Record<string, unknown> | undefined
  if (!row) return null
  return {
    id: row.id as string,
    timestamp: row.timestamp as number,
    engagementId: row.engagement_id as string,
    sessionId: row.session_id as string,
    operatorId: row.operator_id as string,
    agentType: row.agent_type as string,
    hostname: row.hostname as string,
    sourceIP: (row.source_ip as string | null) ?? null,
    targetId: (row.target_id as string | null) ?? null,
    data: JSON.parse(row.data as string) as Record<string, unknown>,
    hash: row.hash as string,
    prevHash: (row.prev_hash as string | null) ?? null,
    createdAt: row.created_at as number,
    monotonicNs: (row.monotonic_ns as string | null) ?? null,
    ntpOffsetMs: (row.ntp_offset_ms as number | null) ?? null,
    tier: 'chained'
  }
}

export function sanitize(input: SanitizeInput): SanitizeResult {
  const planned: SanitizeResult['planned'] = []
  const toWrite: SanitizedRow[] = []
  const now = Date.now()

  for (const eventId of input.eventIds) {
    const ev = eventById(eventId)
    if (!ev) continue
    const spans = (ev.data?.redactions as RedactionSpan[] | undefined) ?? []
    if (spans.length === 0) continue
    for (const field of input.fields) {
      const val = ev.data?.[field]
      if (typeof val !== 'string' || !val) continue
      const fieldSpans = spans.filter((s) => s.field === field)
      if (fieldSpans.length === 0) continue
      const masked = maskText(val, fieldSpans.map((s) => ({
        start: s.start, end: s.end,
        pattern: (s.pattern === 'entropy' ? 'entropy' : 'denylist') as 'entropy' | 'denylist',
        hint: s.hint ?? ''
      })))
      const sha = crypto.createHash('sha256').update(masked).digest('hex')
      planned.push({ eventId, field, spanCount: fieldSpans.length, replacementSha256: sha })
      toWrite.push({
        source_event_id: eventId,
        field,
        sanitized_value: masked,
        replacement_sha256: sha,
        created_at: now,
        sanitized_event_id: '' // filled in below with the chained event id
      })
    }
  }

  if (input.dryRun || toWrite.length === 0) {
    return { dryRun: true, planned, applied: 0, sanitizedEventId: null }
  }

  // Append the audit event FIRST so we can stamp its id onto the sanitized
  // rows — that way every row points back to the chained record proving the
  // sanitization happened.
  const chained = ingestEvent('system', {
    subtype: 'sanitized',
    source_events: [...new Set(toWrite.map((r) => r.source_event_id))],
    fields: [...new Set(toWrite.map((r) => r.field))],
    reason: input.reason ?? null,
    replacements: toWrite.map((r) => ({ event: r.source_event_id, field: r.field, sha256: r.replacement_sha256 }))
  }, { engagementId: input.engagementId, operatorId: input.operatorId })
  if (!chained) throw new Error('Failed to append system.sanitized event')

  const db = getDB()
  // An earlier version's table, for a project in the shape it left behind.
  if (input.legacyTable) db.exec(LEGACY_TABLE)
  const stmt = input.legacyTable ? db.prepare(
    `INSERT OR REPLACE INTO sanitized_events
     (source_event_id, field, sanitized_value, replacement_sha256, created_at, sanitized_event_id)
     VALUES (?, ?, ?, ?, ?, ?)`
  ) : null
  const delivered = input.legacyTable ? null : db.prepare(
    `INSERT OR REPLACE INTO delivery_replacements
     (event_id, field, value, value_sha256, created_at, audit_event_id)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
  const tx = db.transaction((rows: SanitizedRow[]) => {
    for (const r of rows) {
      stmt?.run(r.source_event_id, r.field, r.sanitized_value, r.replacement_sha256, r.created_at, chained.id)
      delivered?.run(r.source_event_id, r.field, r.sanitized_value, r.replacement_sha256, r.created_at, chained.id)
    }
  })
  tx(toWrite)

  return { dryRun: false, planned, applied: toWrite.length, sanitizedEventId: chained.id }
}
