import fs from 'node:fs'
import { getReadonlyDB } from './db/index'
import { rowToEvent } from './db/event-types'
import { iterateSnapshotEvents } from './export-selection'
import { createHarDocument } from './har-export'
import type { ExportSnapshot } from './export-plan'
import { applyReplacements } from './delivery/transitional-mask'
import type { DeliverySummary } from './delivery/deliver'
import type { DeliveryBasis } from './delivery/record'
import { getSanitizedFields } from './sanitize'
import type { RedLogEvent } from './db/events'

/** What the HAR writer is bounded by. The ids are the delivered ones: the writer
 *  never decides what leaves. */
export interface HarWriteOptions {
  since?: number
  before?: number
  targetId?: string
  snapshot?: ExportSnapshot
  /** The delivered events. A selection's predicates (method, status, text) cannot
   *  be expressed as since/before/targetId, so without this the HAR would carry
   *  every flow in the snapshot. */
  includeEventIds?: ReadonlySet<string>
}

/** Planned HAR delivery retains flow metadata plus one flow, not all bodies and
 * the complete serialized HAR. Entry/partial-flow order and whitespace match
 * what the ad-hoc HAR used to write; selected IDs and snapshot bounds are never reconstructed from UI. */
export function writeApprovedHar(file: string, opts: HarWriteOptions, delivery: Omit<DeliverySummary, 'kind'> & { basis: DeliveryBasis }): void {
  if (!opts.snapshot || !opts.includeEventIds) throw new Error('HAR requires an approved snapshot')
  type Meta = { req?: number; res?: number; first: number }
  const requests = new Map<string, Meta>(), responses = new Map<string, Meta>()
  const chunks = new Map<string, Meta>(), messages = new Map<string, Meta>()
  const metadata = new Map<string, Meta>()
  // The mask `deliver` applies to a delivered row; the ids are already its output.
  const mask = (row: RedLogEvent): RedLogEvent => applyReplacements(row, getSanitizedFields(row.id)).row
  for (const raw of iterateSnapshotEvents(opts.snapshot, { agentType: 'scanner', tier: 'logged', since: opts.since, before: opts.before, targetId: opts.targetId })) {
    if (!opts.includeEventIds.has(raw.id)) continue
    const event = mask(raw)
    if (typeof event.data.flow_id !== 'string' || !event.data.flow_id) continue
    const id = event.data.flow_id
    const meta = metadata.get(id) ?? { first: Infinity }
    if (event.data.subtype === 'http_response_chunk' || event.data.subtype === 'ws_message') meta.first = Math.min(meta.first, event.timestamp)
    metadata.set(id, meta)
    if (event.data.subtype === 'http_request_start') { meta.req = event.timestamp; requests.set(id, meta) }
    else if (event.data.subtype === 'http_response' && !responses.has(id)) { meta.res = event.timestamp; responses.set(id, meta) }
    else if (event.data.subtype === 'http_response_chunk') chunks.set(id, meta)
    else if (event.data.subtype === 'ws_message') messages.set(id, meta)
  }
  const entries = [...new Set([...requests.keys(), ...responses.keys()])]
    .sort((a,b) => (metadata.get(a)!.req ?? metadata.get(a)!.res!) - (metadata.get(b)!.req ?? metadata.get(b)!.res!))
  const partials = [...new Set([...chunks.keys(), ...messages.keys()])]
    .filter(id => !requests.has(id) && !responses.has(id)).sort((a,b) => metadata.get(a)!.first - metadata.get(b)!.first)
  // One lookup per flow, so each must be an index probe. `flow_id` is indexed
  // only by the two partial indexes in db/index.ts, and SQLite uses a partial
  // index only when the query repeats its WHERE terms — without the subtype
  // lists this scanned every scanner row once per flow, and a whole-project
  // HAR went quadratic (#695). The two lists together cover every subtype
  // createHarDocument reads.
  const flowRows = getReadonlyDB().prepare(`SELECT *, rowid AS _row, 'logged' AS tier FROM events_logged
      WHERE agent_type='scanner' AND subtype IN ('http_request_start', 'http_response')
        AND json_extract(data,'$.flow_id')=? AND rowid<=?
    UNION ALL
    SELECT *, rowid AS _row, 'logged' AS tier FROM events_logged
      WHERE agent_type='scanner' AND subtype IN ('http_response_chunk', 'ws_message', 'websocket_end', 'http_error', 'tcp_message', 'tcp_end')
        AND json_extract(data,'$.flow_id')=? AND rowid<=?
    ORDER BY timestamp DESC,_row DESC`)
  const readFlow = (id: string) => {
    const max = opts.snapshot!.loggedMaxRowId
    const rows = flowRows.iterate(id, max, id, max) as IterableIterator<Record<string, unknown>>
    const events: RedLogEvent[] = []
    for (const row of rows) {
      if (!opts.includeEventIds!.has(String(row.id))) continue
      events.push(mask(rowToEvent(row)))
    }
    return createHarDocument(events)
  }
  const fd = fs.openSync(file, 'wx', 0o600)
  const write = (text: string) => { const buffer = Buffer.from(text); let offset = 0; while (offset < buffer.length) offset += fs.writeSync(fd, buffer, offset, buffer.length-offset) }
  const item = (value: unknown, indent: number) => JSON.stringify(value, null, 2).split('\n').map(line => ' '.repeat(indent)+line).join('\n')
  try {
    write('{\n  "log": {\n    "version": "1.2",\n    "creator": {\n      "name": "RedLog",\n      "version": "1.0.0"\n    },\n    "entries": [')
    for (const [index,id] of entries.entries()) {
      const value = readFlow(id).log.entries[0]
      if (!value) throw new Error('source-unavailable')
      write((index ? ',\n' : '\n') + item(value, 6))
    }
    write(entries.length ? '\n    ]' : ']')
    const { withheld, redacted } = delivery
    // FR-045: the same string the CSV's `result` carries.
    write(',\n    "comment": ' + JSON.stringify(`operator-excluded=${withheld.operatorExcluded};out-of-scope=${withheld.outOfScope};unanswered=${withheld.unanswered};cleared=${withheld.cleared};redacted=${redacted}`))
    write(',\n    "_redlog": {')
    if (partials.length) {
      write('\n      "partialFlows": [')
      for (const [index,id] of partials.entries()) {
        const value = readFlow(id).log._redlog?.partialFlows[0]
        if (!value) throw new Error('source-unavailable')
        write((index ? ',\n' : '\n') + item(value, 8))
      }
      write('\n      ],')
    }
    write('\n      "delivery": ' + item(delivery, 6).trimStart() + '\n    }')
    write('\n  }\n}')
    fs.fsyncSync(fd)
  } catch (error) {
    fs.closeSync(fd)
    fs.unlinkSync(file)
    throw error
  }
  fs.closeSync(fd)
}
