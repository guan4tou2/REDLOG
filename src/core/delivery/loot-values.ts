// The project's loot values, recomputed at delivery (Spec 077 T052, slice R2a).
//
// The delivery masking engine (`redact.ts`) replaces every value of
// `lootValues` wherever it appears in a delivered row. A loot row does not store
// the value it found: only a 200-character preview of the line. So the list is
// recomputed (revision S52, ruling 46): follow each loot row's `_causes` back to
// the row whose text produced the hit, and run the built-in loot shapes over
// that text again, the way the write path (`ingest.ts` `enrich`) built it.
//
// File export builds its masking policy from these values.
//
// ── What it does NOT find ─────────────────────────────────────────────────
//
//   - Text sent straight to the API scan: no source row holds it.
//   - A loot rule that was switched off: it wrote no loot row, so no row leads
//     to its source.
//   - A source row that is gone (counted in `sourceMissing`).
//   - A loot row without `_causes` (counted in `withoutCause`).
//   - A value only a plugin's loot pattern recognises. Plugin patterns are not
//     registered in the export worker thread, and this module does not import
//     the detector.
//   - A chunked value whose earlier chunks lie more than TAIL_SCAN_ROWS rows
//     back of the chunk that completed it.
//   - A sidecar file that is gone: the write path moves a `stdout` or `stderr`
//     over 4096 characters to a file after the scan and the stored row keeps a
//     reference (`stdout_ref`). This reads it back; a file that cannot be read
//     adds its text to nothing and counts in `sidecarMissing`.
//   - A hit the detector did not record: `emit` writes nothing when no operator
//     identity is set, and a failed loot insert is swallowed.
//   - A chunk the write path scanned but that was never stored (the insert or the
//     sidecar write failed after the scan): its text was in the write path's tail
//     and is not in the table.
//   - A value the write path found with a tail SHORTER than the rebuilt one but
//     not empty (after a restart, a project switch or the eviction of a stream's
//     tail), when what the longer tail puts in front changes the match. The chunk
//     alone and the full rebuilt tail are both scanned; the lengths in between are
//     not. (The write path empties a tail at session_start, session_end and a
//     final chunk too; those rows are not modelled.)
//
// A value found that the write path did not record is harmless: the list may
// replace too much, never too little.
//
// Reads: the loot rows of the snapshot, one `id` lookup per distinct cause, one
// sidecar file per referenced `stdout` or `stderr`, and for a chunk of session or
// background output one bounded backwards scan of the same table. No
// `JSON.stringify`, no module state, no clock. No value goes into an error
// message.

import { queryEventById, queryEventsPage } from '../db/event-queries'
import type { RedLogEvent } from '../db/event-types'
import { getReadonlyDB } from '../db/index'
import type { ExportSnapshot } from '../export-plan'
import { readBody, type BodyRef } from '../http-body-store'
import { fieldText } from '../ingest/field-text'
import { rowTerminal } from '../ingest/terminal'
import { compileShape, DETECT_AS_LOOT } from '../secret-patterns'

export interface LootValuesResult {
  /** Distinct values, sorted by code unit (`Array.prototype.sort()` with no comparator). */
  values: string[]
  /** Loot rows read at the snapshot. */
  lootRows: number
  /** Loot rows whose `_causes` holds no string id. Their values are not recomputed. */
  withoutCause: number
  /** Distinct cause ids that name no row. */
  sourceMissing: number
  /** Distinct source rows read. */
  sourcesRead: number
  /** Sidecar files a source row references that could not be read. */
  sidecarMissing: number
}

const PAGE = 512
/** What the write path kept of a stream (`SESSION_TAIL_CHARS` in `ingest.ts`). */
const TAIL_CHARS = 4096
/** How many rows back of a chunk the tail is looked for. */
const TAIL_SCAN_ROWS = 2000
/** The shortest value the write path hands to redaction (`ingest.ts`). */
const MIN_VALUE = 6
/** The longest value the detector keeps (`loot-detector.ts`). */
const MAX_VALUE = 500

type Data = Record<string, unknown>
type TailStatement = { iterate(...params: unknown[]): IterableIterator<unknown> }

const isRecord = (v: unknown): v is Data => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** Every loot row's cause ids, and how many loot rows name none. */
function readCauses(snapshot: ExportSnapshot): { ids: Set<string>; lootRows: number; withoutCause: number } {
  const ids = new Set<string>()
  let lootRows = 0
  let withoutCause = 0
  let cursor: string | null = null
  for (;;) {
    const page = queryEventsPage({ agentType: 'loot', snapshot, cursor, limit: PAGE })
    for (const row of page.items) {
      lootRows += 1
      const causes = (row.data as Data)._causes
      let named = false
      if (Array.isArray(causes)) {
        for (const id of causes) {
          if (nonEmpty(id)) {
            ids.add(id)
            named = true
          }
        }
      }
      if (!named) withoutCause += 1
    }
    if (!page.hasMore) break
    if (page.nextCursor === null || page.nextCursor === cursor) {
      throw new Error('lootValuesAt: the read did not finish')
    }
    cursor = page.nextCursor
  }
  return { ids, lootRows, withoutCause }
}

/** The earlier chunks of a stream, as the write path's tail held them: the last
 *  TAIL_CHARS characters of the chunks stored before `row`, in stored order.
 *  `same` says whether a stored row of that subtype is a chunk of the stream and
 *  gives its text. */
function tailOf(
  statements: { chained?: TailStatement; logged?: TailStatement },
  row: RedLogEvent,
  subtype: string,
  chunkOf: (data: Data) => string
): string {
  if (row.rowId === undefined) return ''
  const table = row.tier === 'chained' ? 'events' : 'events_logged'
  const key = row.tier === 'chained' ? 'chained' : 'logged'
  let statement = statements[key]
  if (!statement) {
    statement = getReadonlyDB().prepare(
      `SELECT data FROM ${table} NOT INDEXED WHERE rowid < ? AND rowid >= ? AND agent_type = 'shell' AND subtype = ? ORDER BY rowid DESC`
    ) as unknown as TailStatement
    statements[key] = statement
  }
  const chunks: string[] = []
  let total = 0
  for (const found of statement.iterate(row.rowId, row.rowId - TAIL_SCAN_ROWS, subtype)) {
    let parsed: unknown
    try {
      parsed = JSON.parse((found as { data: string }).data)
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    const chunk = chunkOf(parsed)
    if (chunk === '') continue
    chunks.push(chunk)
    total += chunk.length
    if (total >= TAIL_CHARS) break
  }
  return chunks.reverse().join('').slice(-TAIL_CHARS)
}

/** A `stdout` or `stderr` field: inline, or read back from the sidecar file the
 *  write path moved it to. `readBody`, not `readBodyForDelivery`: a digest that no
 *  longer matches must not stop a scan for values. */
function streamText(data: Data, field: 'stdout' | 'stderr', missing: { sidecar: number }): string | undefined {
  const inline = data[field]
  if (nonEmpty(inline)) return inline
  const ref = data[`${field}_ref`]
  if (!isRecord(ref) || typeof ref.file !== 'string' || ref.encoding !== 'text') return undefined
  let body: string | null = null
  try {
    body = readBody(ref as unknown as BodyRef)
  } catch {
    // A row that cannot be read is counted, never allowed to stop a delivery.
  }
  if (typeof body === 'string') return body
  missing.sidecar += 1
  return undefined
}

/** The texts the write path scanned for this source row, rebuilt from what is
 *  stored. */
function textsOf(row: RedLogEvent, statements: { chained?: TailStatement; logged?: TailStatement }, missing: { sidecar: number }): string[] {
  // Every text the write path scanned is of a shell row.
  if (row.agentType !== 'shell') return []
  const data = row.data as Data
  const texts: string[] = []

  // (A) `enrich`: a shell row with a command; a command_start row is not scanned.
  const command = fieldText(data.command)
  if (data.command && command !== undefined && data.subtype !== 'command_start') {
    const text = [command, streamText(data, 'stdout', missing), streamText(data, 'stderr', missing), data.output].filter(nonEmpty).join('\n')
    if (text) texts.push(text)
  }

  // (B) PTY session output: the chunk alone, and with the tail of the same
  // terminal's earlier chunks. The tail can be longer than the write path's was
  // (it is emptied at session_start/end and when a process restarts), and a
  // prefix can change what a shape matches, so both are scanned.
  if (data.subtype === 'session_output' && nonEmpty(data.stdout)) {
    const terminal = rowTerminal(data)
    if (terminal !== null) {
      const tail = tailOf(statements, row, 'session_output', (d) => {
        const body = d.stdout
        return nonEmpty(body) && rowTerminal(d) === terminal ? body : ''
      })
      texts.push(data.stdout)
      if (tail !== '') texts.push(tail + data.stdout)
    }
  }

  // (C) late output of a background job: the chunk alone, and with the tail of the
  // same command and stream.
  if (data.subtype === 'command_output' && typeof data.command_id === 'string') {
    const commandId = data.command_id
    const streamOf = (d: Data): 'stderr' | 'stdout' => (d.stream === 'stderr' ? 'stderr' : 'stdout')
    const stream = streamOf(data)
    const body = data[stream]
    if (nonEmpty(body)) {
      const tail = tailOf(statements, row, 'command_output', (d) => {
        const chunk = d[stream]
        return d.command_id === commandId && streamOf(d) === stream && nonEmpty(chunk) ? chunk : ''
      })
      texts.push(body)
      if (tail !== '') texts.push(tail + body)
    }
  }
  return texts
}

/** The values of one text: `execAll` + `findMatches` + the length floor of the
 *  write path, for the built-in shapes only. */
function valuesIn(text: string, shapes: Array<{ pattern: RegExp; group: number }>, into: Set<string>): void {
  for (const { pattern, group } of shapes) {
    pattern.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = pattern.exec(text)) !== null) {
      if (m[0].length === 0) {
        pattern.lastIndex += 1
        continue
      }
      const value = m[group]
      if (!value) continue
      const cut = value.slice(0, MAX_VALUE)
      if (cut.length >= MIN_VALUE) into.add(cut)
    }
  }
}

/** The loot values of the project at `snapshot`: distinct, sorted, and the counts
 *  of what could not be followed. */
export function lootValuesAt(snapshot: ExportSnapshot): LootValuesResult {
  const { ids, lootRows, withoutCause } = readCauses(snapshot)
  const shapes = DETECT_AS_LOOT.map(({ shape, group }) => {
    const compiled = compileShape(shape)
    return { pattern: compiled.flags.includes('g') ? compiled : new RegExp(compiled.source, `${compiled.flags}g`), group }
  })
  const statements: { chained?: TailStatement; logged?: TailStatement } = {}
  const found = new Set<string>()
  let sourceMissing = 0
  let sourcesRead = 0
  const missing = { sidecar: 0 }
  for (const id of ids) {
    const row = queryEventById(id)
    if (row === null) {
      sourceMissing += 1
      continue
    }
    sourcesRead += 1
    for (const text of textsOf(row, statements, missing)) valuesIn(text, shapes, found)
  }
  return { values: [...found].sort(), lootRows, withoutCause, sourceMissing, sourcesRead, sidecarMissing: missing.sidecar }
}
