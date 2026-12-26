import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { eventsToNdjson } from './ndjson-export'
import { operatorPiiReplacements } from './delivery/pii'
import { deliver, type DeliverableRow, type DeliveryMask, type DeliveryRequest, type DeliverySummary } from './delivery/deliver'
import { deliveryBasis, fileDeliverySummary, type DeliveryBasis } from './delivery/record'
import type { ExportPlan } from './export-plan'
import type { RedLogEvent } from './db/events'
import { rowToMarkdown, sessionMarkdownFooter, sessionMarkdownHeader } from './session-markdown'
import { CleanupMarkdownList, cleanupMarkdownFooter } from './cleanup-markdown'
import { eventMarkdown, eventsMarkdownFooter, eventsMarkdownHeader, type EventsMarkdownSource } from './events-markdown'
import type { SessionMarkdownMode } from './transcript-reading'

export type EventFileFormat = 'json' | 'ndjson' | 'timeline' | 'markdown'
export interface EventFileMetadata {
  config?: unknown
  exportedAt?: string
  exportPlan: { id: string; fingerprint: string }
  selection?: unknown
  window?: { fromMs: number; toMs: number }
  /** Markdown only: the reading the operator exported (C3.3a). */
  transcriptMode?: SessionMarkdownMode
  /** Markdown only, instead of a reading: the cleanup list (Spec 081). */
  cleanup?: { project: string }
  /** Markdown only, instead of a reading: the events picked by hand or a
   *  selection, for a write-up (UI v2 C3.4). */
  events?: { project: string; source: EventsMarkdownSource }
}

/** Writes one approved event file row by row. The JSON envelope, per-row
 * indentation, operator-PII scrubbing per written chunk and the NDJSON line
 * shape are the bytes the earlier main-thread writer produced; changing where
 * this runs must not change them. */
export class EventFileWriter {
  private count = 0
  private suffix = ''
  private readonly replacements: Array<[RegExp, string]>
  /** Markdown: rows written, and the header until the first row names the session. */
  private shown = 0
  private header: string | null = null
  /** Markdown cleanup list: the rows, written in time order at the end. */
  private readonly cleanup: CleanupMarkdownList | null = null

  constructor(private readonly fd: number, private readonly format: EventFileFormat,
    private readonly metadata: EventFileMetadata | null, scrubPii: boolean, private readonly scrubRows = true) {
    this.replacements = scrubPii ? operatorPiiReplacements() : []
    if (format === 'ndjson') return
    if (format === 'markdown') {
      // Exactly one of a reading, the cleanup list and the events list.
      if (!metadata?.exportedAt || [metadata.transcriptMode, metadata.cleanup, metadata.events].filter(Boolean).length !== 1) throw new Error('Invalid Markdown export metadata')
      if (metadata.cleanup) this.cleanup = new CleanupMarkdownList()
      if (metadata.events) this.write(eventsMarkdownHeader({ ...metadata.events, exportedAt: metadata.exportedAt, exportPlan: metadata.exportPlan }))
      return
    }
    const document = JSON.stringify(format === 'timeline'
      ? { ...metadata, events: [], amendments: [] }
      : { config: metadata?.config, events: [], exportedAt: metadata?.exportedAt, exportPlan: metadata?.exportPlan }, null, 2)
    const index = document.lastIndexOf('"events": []') + '"events": '.length
    this.write(document.slice(0, index))
    this.suffix = document.slice(index + 2)
  }

  row(event: RedLogEvent): void {
    if (this.format === 'markdown') {
      if (this.cleanup) this.cleanup.add(event)
      else if (this.metadata!.events) this.eventsRow(event)
      else this.markdownRow(event)
      this.count++
      return
    }
    if (this.format === 'ndjson') this.write(eventsToNdjson([event]), this.scrubRows)
    else this.write((this.count ? ',\n' : '[\n') + JSON.stringify(event, null, 2).split('\n').map(line => '    ' + line).join('\n'), this.scrubRows)
    this.count++
  }

  /** Close the envelope, carry the delivery summary (FR-045) and force the
   * bytes to disk. The caller owns the fd. The summary is the object `deliver`
   * yields without its `kind`; JSON and timeline put it under a top-level
   * `delivery` after every other key, NDJSON writes it as a last line. It also
   * carries `basis`, the state the delivery was worked out from (FR-113). */
  end(summary: Omit<DeliverySummary, 'kind'> & { basis: DeliveryBasis }): void {
    const record = fileDeliverySummary(summary)
    if (this.format === 'markdown' && this.cleanup) {
      const m = this.metadata!
      this.write(this.cleanup.render({ project: m.cleanup!.project, exportedAt: m.exportedAt!, exportPlan: m.exportPlan }), this.scrubRows)
      this.write(cleanupMarkdownFooter(this.cleanup.size, record))
    } else if (this.format === 'markdown' && this.metadata!.events) {
      this.write(eventsMarkdownFooter(this.count, record))
    } else if (this.format === 'markdown') {
      this.markdownHeader(null)
      this.write(sessionMarkdownFooter(this.count, this.shown, record))
    } else if (this.format === 'ndjson') this.write(JSON.stringify({ _delivery: record }) + '\n')
    else {
      const tail = this.suffix.endsWith('\n}') ? this.suffix.slice(0, -2) : this.suffix
      const delivery = JSON.stringify(record, null, 2).split('\n').join('\n  ')
      this.write((this.count ? '\n  ]' : '[]') + tail + `,\n  "delivery": ${delivery}\n}`)
    }
    fs.fsyncSync(this.fd)
  }

  private markdownHeader(first: RedLogEvent | null): void {
    if (this.header !== null) return
    const m = this.metadata!
    this.header = sessionMarkdownHeader({ mode: m.transcriptMode!, exportedAt: m.exportedAt!, exportPlan: m.exportPlan }, first)
    this.write(this.header)
  }

  private markdownRow(event: RedLogEvent): void {
    const text = rowToMarkdown(event, this.metadata!.transcriptMode!)
    if (text === null) return
    this.markdownHeader(event)
    this.write(text + '\n', this.scrubRows)
    this.shown++
  }

  /** One row of the events list: an AI turn, a tool call or a finished
   *  command in the session file's full reading, anything else as the events
   *  file writes it. Each row is written as it is delivered. */
  private eventsRow(event: RedLogEvent): void {
    this.write(eventMarkdown(event, rowToMarkdown(event, 'full')) + '\n', this.scrubRows)
  }

  private write(text: string, scrub = true): void {
    if (scrub) for (const [re, value] of this.replacements) text = text.replace(re, value)
    const buffer = Buffer.from(text)
    let offset = 0
    while (offset < buffer.length) offset += fs.writeSync(this.fd, buffer, offset, buffer.length - offset)
  }
}

/** Read-only worker kernel for JSON / NDJSON / Timeline / Markdown delivery. Walks what
 * `deliver` lets leave for the approved plan, digests exactly the rows it writes
 * and refuses (`source-unavailable`) when the count, that digest or the
 * delivered ids are not the ones the operator approved. Nothing here runs on the
 * UI thread. */
export function writeApprovedEvents(
  plan: ExportPlan, format: EventFileFormat, metadata: EventFileMetadata | null, fd: number,
  selection: DeliveryRequest<RedLogEvent>
): void {
  const writer = new EventFileWriter(fd, format, withMaskedProject(metadata, selection.redact), plan.request.scrubPii, false)
  const digest = createHash('sha256').update('[')
  let count = 0
  let delivery: DeliverySummary | null = null
  for (const item of deliver(selection)) {
    if (item.kind === 'summary') { delivery = item; continue }
    // These formats have no chain, so a withheld row leaves no stub.
    if (item.kind !== 'row') continue
    if (count++) digest.update(',')
    digest.update(JSON.stringify(item.row))
    writer.row(item.row)
  }
  digest.update(']')
  // Verify exactly the bytes written for this delivery, not a second read.
  if (!delivery || count !== plan.selectedEventIds.length || digest.digest('hex') !== plan.selectedEvidenceDigest
    || delivery.redacted !== plan.delivery.redacted || delivery.selectedIdsSha256 !== plan.delivery.selectedIdsSha256) throw new Error('source-unavailable')
  const { kind: _kind, ...summary } = delivery
  writer.end({ ...summary, basis: deliveryBasis({ chainHead: exportChainHead(plan), scopeVersion: plan.scopeVersion, includeOutOfScope: plan.request.includeOutOfScope }) })
}

/** The chain head a delivery record names: the project's, for an export of
 *  the whole project. A subset (picked events, a selection, a session, a time
 *  range) is not that chain, and its file should not name a row that is not
 *  in it, so the record has none. Every event-file format and HAR go by it. */
export function exportChainHead(plan: Pick<ExportPlan, 'chainHead' | 'request'>): ExportPlan['chainHead'] {
  return plan.request.subset.kind === 'all' ? plan.chainHead : null
}

/** The project name a Markdown file's heading names, masked as the rows are:
 *  through the same delivery mask, so a denylisted word in it is not written. */
function withMaskedProject(metadata: EventFileMetadata | null, redact?: DeliveryMask): EventFileMetadata | null {
  const named = metadata?.events ?? metadata?.cleanup
  if (!metadata || !named || !redact) return metadata
  const row = { id: 'project-name', timestamp: 0, agentType: 'manual', tier: 'logged', targetId: null, data: { subtype: '', project: named.project } } as unknown as DeliverableRow
  const masked = (redact(row).data as Record<string, unknown>).project
  const project = typeof masked === 'string' ? masked : named.project
  return metadata.events ? { ...metadata, events: { ...metadata.events, project } } : { ...metadata, cleanup: { project } }
}
