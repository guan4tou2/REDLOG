import type { FileRedactionPreview } from './delivery/redaction-preview'
import { isEventSource } from './event-source'
import { capturedContentIsPartial } from './content-contract'
import { APP_INFERRED_SOURCE } from './interrupted-commands'
import { kindTagOf } from './kinds/tag'
import type { ActivitySnapshot } from './activity-contract'
import { parseQuery } from './query/contract'
import type { EventFilter, HttpFlowQueryOptions } from './db/events'
import { getReadonlyDB } from './db/index'
import { createHash, randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import type { RedLogEvent } from './db/event-types'
import { isSessionMarkdownMode, type SessionMarkdownMode } from './transcript-reading'
import { capabilitiesFor, isExportFormat, type ExportCapabilities, type ExportFormat } from './export-capabilities'
import { isAttachmentId, storedArtifactOf, withheldCastCount, type ExportAttachment, type WithheldAttachments } from './export-attachments'
import { BODY_REF_FIELDS } from './http-body-store'
import { compareCodeUnits } from './code-unit-order'
import type { ScopeInForce } from './config'
import type { DeliverySummary } from './delivery/deliver'
import type { QuestionGroup } from './delivery/groups'
import type { ChainHead } from './delivery/record'
import type { ScopeVersionRef } from './scope-version'

/**
 * A point-in-time snapshot of both DB tiers' max rowid.
 * Preview and execute must share the same snapshot so the
 * dataset the operator reviewed is exactly the dataset exported.
 */
export interface ExportSnapshot {
  chainedMaxRowId: number
  loggedMaxRowId: number
  takenAt: number
}

export type ExportSubset =
  | { kind: 'selection'; projection: 'events' | 'http'; filter: Omit<EventFilter, 'scope' | 'personalDomains'>; query?: string; excludeHousekeeping?: boolean; http?: HttpFlowQueryOptions['http'] }
  | { kind: 'activity'; projectId: string; anchorEventId: string; snapshot: ActivitySnapshot }
  | { kind: 'session'; projectId: string; anchorEventId: string; snapshot: ActivitySnapshot }
  | { kind: 'all' }
  | { kind: 'time-range'; since: number; before: number; targetId?: string }
  /** The operator's explicit pick: the evidence basket's ids at the moment
   *  the dialog opened (UI v2 spec section 13.1). Membership is these rows and
   *  nothing else; `deliver` still judges each one, so a pin never overrides
   *  "do not deliver", out of scope or unanswered. Ids are sorted and unique
   *  once normalized, so the fingerprint does not depend on pin order. */
  | { kind: 'picked'; projectId: string; eventIds: readonly string[] }
  /** The project's cleanup to-dos and their amendments, as one Markdown list
   *  (Spec 081 FR-008). Membership is `isCleanupTodo`; `deliver` judges each. */
  | { kind: 'cleanup'; projectId: string }

export interface ExportRequest {
  format: ExportFormat
  subset?: ExportSubset
  /** Deliver out-of-scope rows as recorded instead of withholding them. */
  includeOutOfScope?: boolean
  scopeOnly?: boolean
  scrubPii?: boolean
  /** Attachments the operator left out, by bundle-relative path (#222). */
  excludeAttachments?: string[]
  includeAttachments?: string[]
  /** Markdown of a session only, and required there: the transcript reading
   *  to write (C3.3a). The other Markdown subsets have no reading. */
  transcriptMode?: SessionMarkdownMode
}

export interface NormalizedExportRequest {
  format: ExportFormat
  subset: ExportSubset
  includeOutOfScope: boolean
  scopeOnly: boolean
  scrubPii: boolean
  excludeAttachments: readonly string[]
  includeAttachments: readonly string[]
  transcriptMode?: SessionMarkdownMode
}

export interface CaptureGapCount {
  reason: string
  gaps: number
  /** units the gaps with a recorded, delivered count skipped */
  skippedUnits: number
  /** gaps with no usable count: how much they skipped is not known */
  unknownAmount: number
}

export interface ExportCounts {
  exchanges?: number
  examined: number
  included: number
  /** Delivered rows that are in scope by `deliver`'s own judgement: not the
   *  rows the operator answered or ruled in (`deliveredByDecision`) and not the
   *  out-of-scope rows included this time (`includedOutOfScope`). */
  inScope: number
  /** Rows out of scope, delivered or not: the same number whether or not the
   *  operator ticked "include out of scope". */
  outOfScope: number
  /** Out-of-scope rows delivered because this export includes them. */
  includedOutOfScope: number
  /** Delivered rows the operator said yes to: a `deliver` answer, or a rule
   *  (ruling 30). Disjoint from `inScope` and `includedOutOfScope`. */
  deliveredByDecision: number
  /** Delivered in-scope rows whose target is this machine's own address (D39). Present only when above 0. */
  localInScope?: number
  /** Rows withheld because nobody has answered for them yet. */
  unanswered: number
  /** Rows withheld because the operator excluded them. */
  operatorExcluded: number
  /** Of `operatorExcluded`, the automatic screenshots nobody picked (owner
   *  ruling 2026-12-25 §3). Present only when above 0. */
  automaticScreenshots?: number
  /** Rows withheld because their content was cleared. */
  cleared: number
  /** Rows reclassified for this export. Always 0: FR-106 is not built. */
  reclassified: number
  /** Delivered rows whose value the operator's sanitize action replaced. */
  redacted: number
  attachmentsIncluded: number
  attachmentsMissing: number
  attachmentsUnattributed: number
  /** attachments the operator chose to leave out (#222) */
  attachmentsExcludedByOperator: number
  unsupported: number
  /** exported Events whose recorded output or body was cut short at capture */
  truncatedOutputs?: number
  /** recording pauses among the exported Events: stretches nothing was recorded */
  pauseWindows?: number
  /** Known Gaps among the exported Events, per reason (#291). Disclosure only:
   *  a gap does not say what was lost, and unconfirmed delivery is not loss. */
  captureGaps?: CaptureGapCount[]
  /** terminal recordings the app never closed, recovered after a crash (#290) */
  interruptedRecordings?: number
  /** commands those recordings left running, closed without a result (#290) */
  interruptedCommands?: number
  /** HAR only: flows with stream segments and no saved request or response,
   *  carried beside the HAR entries rather than as one (#461) */
  partialHttpFlows?: number
  /** HAR of the HTTP view only: stream-only flows the view, and so the HAR,
   *  leaves out (#461) */
  partialHttpFlowsOutside?: number
}

export interface ExportAttachmentCounts {
  included: number
  missing: number
  unattributed: number
  excludedByOperator: number
}

/** One measurement over a sequence of Events, fed an Event at a time. The
 *  export plan reads a project's snapshot from the database, which is the
 *  expensive part, so every figure it reports is a fold that rides along one
 *  walk instead of a function that walks the whole project for itself. */
export interface EventFold<T> {
  add(event: RedLogEvent): void
  done(): T
}

/** Run one fold over Events already in hand. */
export function foldEvents<T>(fold: EventFold<T>, events: Iterable<RedLogEvent>): T {
  for (const event of events) fold.add(event)
  return fold.done()
}

/** Events whose captured output or body was cut short. The Event is still
 *  exported; the reader needs to know the text they see is not all of it. */
export function truncatedOutputsFold(): EventFold<number> {
  let count = 0
  return {
    add: event => { if (capturedContentIsPartial(event.data)) count++ },
    done: () => count
  }
}

/** Terminal recordings among these Events that the app never closed, and the
 *  commands they left running: recovered after a crash, so cut off rather than
 *  finished (#290). A hooked terminal's command that the app closed because its
 *  shell was gone counts too (#857). */
export function interruptedFold(): EventFold<{ recordings: number; commands: number }> {
  let recordings = 0, commands = 0
  return {
    add: e => {
      if (e.agentType !== 'shell') return
      if (e.data.subtype === 'session_end' && e.data.recovered === true) recordings++
      else if (e.data.subtype === 'command_boundary' && (e.data.reason === 'recovered-orphan' || e.data.source === APP_INFERRED_SOURCE)) commands++
    },
    done: () => ({ recordings, commands })
  }
}

/** Recording pauses among these Events. Counts what the export carries: a
 *  selection that filters system Events out will not show its pauses. */
export function pauseWindowsFold(): EventFold<number> {
  let count = 0
  return {
    add: event => { if (event.agentType === 'system' && event.data.subtype === 'recording_paused') count++ },
    done: () => count
  }
}

/** `reason` of a `capture_gap` that names none: the AI-source pause gap. */
const UNSPECIFIED_GAP_REASON = 'unspecified'

/** Known Gaps among these Events, one entry per reason, sorted by reason. A gap
 *  says that recording could not keep up, was refused or was unsaved over a
 *  stretch; it never says what was in it. `skippedUnits` sums only the counts
 *  Events recorded. A gap with no count is `unknownAmount`, a number of gaps,
 *  so an absent count reads as unknown rather than as zero. Unconfirmed
 *  delivery is unknown, not loss, so it is never added into `skippedUnits`
 *  whatever count it carries. Units differ by source, so there is no total
 *  across reasons. Like pause windows this counts what the export carries.
 *  A gap the receiver's spool drain marked `intentional` — what it did not
 *  write because it was observed while recording was paused, or came from a
 *  terminal that was not recording — is not a loss and is not counted here.
 *  Only the receiver's own rows (`system` with `source: hook-spool`, or with
 *  `source: api` — the API's refusals while paused, ingest/nesting-ceiling.ts;
 *  a producer may write no `system` row but a heartbeat,
 *  external-event-policy.ts) are believed on that: a producer's gap saying
 *  `intentional` still counts. */
export function captureGapsFold(): EventFold<CaptureGapCount[]> {
  const byReason = new Map<string, CaptureGapCount>()
  return {
    add: e => {
      // #4: a source that stopped recording (`capture_source_down`, its end is
      // a separate row) is a gap of unknown amount; one stopped on purpose is not.
      if (kindTagOf(e.agentType, e.data) === 'system:capture_source_down') {
        if (e.data.intentional === true) return
        const reason = typeof e.data.reason === 'string' && e.data.reason ? `source-${e.data.reason}` : UNSPECIFIED_GAP_REASON
        const row = byReason.get(reason) ?? { reason, gaps: 0, skippedUnits: 0, unknownAmount: 0 }
        row.gaps++
        row.unknownAmount++
        byReason.set(reason, row)
        return
      }
      if ((e.agentType !== 'scanner' && e.agentType !== 'system') || e.data.subtype !== 'capture_gap') return
      if (e.agentType === 'system' && (e.data.source === 'hook-spool' || e.data.source === 'api') && e.data.intentional === true) return
      const reason = typeof e.data.reason === 'string' && e.data.reason ? e.data.reason : UNSPECIFIED_GAP_REASON
      const row = byReason.get(reason) ?? { reason, gaps: 0, skippedUnits: 0, unknownAmount: 0 }
      const units = e.data.skipped_units
      const delivered = reason !== 'delivery-unconfirmed' && e.data.capture_delivery !== 'unknown'
      row.gaps++
      if (delivered && typeof units === 'number' && Number.isFinite(units) && units >= 0) row.skippedUnits += units
      else row.unknownAmount++
      byReason.set(reason, row)
    },
    done: () => [...byReason.values()].sort((a, b) => compareCodeUnits(a.reason, b.reason))
  }
}

/** Flows among these Events that have SSE chunks or WebSocket messages and
 *  neither a request nor a response — what a HAR holds in `partialFlows`. */
export function partialHttpFlowsFold(): EventFold<number> {
  const segments = partialHttpFlowSegmentsFold()
  return { add: segments.add, done: () => segments.done().size }
}

/** Exchanges among these Events: flows with a request or a response, a HAR
 *  entry each. Rows, chunks and stream-only flows are not exchanges. */
export function httpExchangesFold(): EventFold<number> {
  const exchanged = new Set<string>()
  const segments = partialHttpFlowSegmentsFold(undefined, undefined, exchanged)
  return { add: segments.add, done: () => exchanged.size }
}

type PartialFlowSegments = Map<string, { first: { timestamp: number; targetId: string | null }; url?: string; selected: boolean; allExcluded: boolean }>

function partialHttpFlowSegmentsFold(selectedIds: ReadonlySet<string> = new Set(), excluded: (event: RedLogEvent) => boolean = () => false,
  exchanged = new Set<string>()): EventFold<PartialFlowSegments> {
  const segmented: PartialFlowSegments = new Map()
  return {
    add: event => {
      const flowId = event.data.flow_id
      if (typeof flowId !== 'string' || !flowId) return
      if (event.data.subtype === 'http_response_chunk' || event.data.subtype === 'ws_message') {
        const row = segmented.get(flowId) ?? { first: { timestamp: event.timestamp, targetId: event.targetId }, selected: false, allExcluded: true }
        if (event.timestamp < row.first.timestamp) row.first = { timestamp: event.timestamp, targetId: event.targetId }
        if (row.url === undefined && typeof event.data.url === 'string') row.url = event.data.url
        row.selected ||= selectedIds.has(event.id)
        row.allExcluded &&= excluded(event)
        segmented.set(flowId, row)
      } else if (event.data.subtype === 'http_request_start' || event.data.subtype === 'http_response') exchanged.add(flowId)
    },
    done: () => {
      for (const flowId of exchanged) segmented.delete(flowId)
      return segmented
    }
  }
}

/** Stream-only flows a HAR of the HTTP view leaves out. That view is built
 *  from requests and responses, so these flows are in neither it nor its HAR;
 *  the preview says how many rather than dropping them silently (#461). Only
 *  the predicates a segment can answer are applied: a method or status filter
 *  cannot match a flow that has neither, and neither can a host or text filter
 *  a flow whose segments name no URL. */
export function countPartialHttpFlowsOutside(
  snapshotEvents: Iterable<RedLogEvent>,
  selectedIds: ReadonlySet<string>,
  bounds: { since?: number; before?: number; targetId?: string; http?: { method?: string; statusPrefix?: string; host?: string; text?: string } },
  excluded: (event: RedLogEvent) => boolean
): number {
  if (bounds.http?.method || bounds.http?.statusPrefix) return 0
  let outside = 0
  for (const segments of foldEvents(partialHttpFlowSegmentsFold(selectedIds, excluded), snapshotEvents).values()) {
    if (segments.selected || segments.allExcluded) continue
    const first = segments.first
    if (bounds.since != null && first.timestamp < bounds.since) continue
    if (bounds.before != null && first.timestamp > bounds.before) continue
    if (bounds.targetId && first.targetId?.toLowerCase() !== bounds.targetId.toLowerCase()) continue
    const url = segments.url
    const host = bounds.http?.host?.toLowerCase()
    const text = bounds.http?.text?.toLowerCase()
    if ((host || text) && !url) continue
    if (host) { try { if (new URL(url!).hostname.toLowerCase() !== host) continue } catch { continue } }
    if (text && !url!.toLowerCase().includes(text)) continue
    outside++
  }
  return outside
}

export function referencedAttachmentsFold(): EventFold<number> {
  const references = new Set<string>()
  return {
    add: event => {
      if (event.agentType === 'screenshot' && typeof event.data.filename === 'string') references.add(`screenshot:${event.data.filename}`)
      for (const key of BODY_REF_FIELDS) {
        const ref = event.data[key]
        if (ref && typeof ref === 'object' && typeof (ref as { sha256?: unknown }).sha256 === 'string') {
          references.add(`body:${(ref as { sha256: string }).sha256}`)
        }
      }
    },
    done: () => references.size
  }
}

/** Resolve the bundle's filesystem attachments from the already-approved,
 * already-redacted Events. Counts files, not Events carrying references. */
export interface AttachmentCountsFold {
  add(event: RedLogEvent): void
  done(projectDir: string, options?: { exclude?: ReadonlySet<string>; withheld?: WithheldAttachments }): ExportAttachmentCounts
}

/** The attachment counts, one Event at a time: the names are collected while
 *  the selection goes by and the files are looked at in `done`. This was two
 *  more reads of the selected Events (screenshot and body refs, then
 *  artifacts). Which screenshots are withheld is asked in `done`, so the rows
 *  the export leaves out can be found after the walk that selects. */
export function attachmentCountsFold(): AttachmentCountsFold {
  const screenshots = new Set<string>()
  const bodyHashes = new Set<string>()
  const artifacts = new Set<string>()
  const add = (event: RedLogEvent): void => {
    if (event.agentType === 'screenshot') {
      const filename = typeof event.data.filename === 'string' ? event.data.filename : null
      if (filename) screenshots.add(filename)
    }
    for (const key of BODY_REF_FIELDS) {
      const ref = event.data[key]
      if (ref && typeof ref === 'object' && typeof (ref as { sha256?: unknown }).sha256 === 'string') {
        bodyHashes.add((ref as { sha256: string }).sha256)
      }
    }
    const stored = storedArtifactOf(event)
    if (stored) artifacts.add(stored)
  }
  const done = (
    projectDir: string,
    options: { exclude?: ReadonlySet<string>; withheld?: WithheldAttachments } = {}
  ): ExportAttachmentCounts => {
    const referencedScreenshots = new Set<string>()
    for (const filename of screenshots) if (!options.withheld?.screenshots.has(filename)) referencedScreenshots.add(filename)
    const exclude = options.exclude ?? new Set<string>()
    let missing = 0
    let excludedByOperator = 0
    /** True — and counted — when the operator left this file out. */
    const dropped = (id: string): boolean => {
      if (!exclude.has(id)) return false
      excludedByOperator++
      return true
    }

    let included = 0
    let unattributed = 0
    const screenshotsDir = path.join(projectDir, 'screenshots')
    for (const filename of referencedScreenshots) {
      if (!fs.existsSync(path.join(screenshotsDir, filename))) missing++
      else if (!dropped(`screenshots/${filename}`)) included++
    }
    if (fs.existsSync(screenshotsDir)) {
      for (const filename of fs.readdirSync(screenshotsDir)) {
        if (options.withheld?.screenshots.has(filename)) continue
        if (!referencedScreenshots.has(filename) && fs.statSync(path.join(screenshotsDir, filename)).isFile()) {
          if (dropped(`screenshots/${filename}`)) continue
          included++
          unattributed++
        }
      }
    }

    const bodiesDir = path.join(projectDir, 'http-bodies')
    for (const hash of bodyHashes) {
      if (!fs.existsSync(path.join(bodiesDir, `${hash}.body`))) missing++
      else if (!dropped(`http-bodies/${hash}.body`)) included++
    }

    const castsDir = path.join(projectDir, 'casts')
    if (fs.existsSync(castsDir)) {
      for (const filename of fs.readdirSync(castsDir)) {
        if (fs.statSync(path.join(castsDir, filename)).isFile()) {
          if (dropped(`casts/${filename}`)) continue
          // A recording that holds a do-not-export command is neither included
          // nor unattributed: it does not travel (Spec 077 FR-046).
          if (withheldCastCount(options.withheld, filename) > 0) continue
          included++
          unattributed++
        }
      }
    }

    // Operator-added artifacts (#221) travel only with their own event.
    for (const stored of artifacts) {
      if (!fs.existsSync(path.join(projectDir, stored))) missing++
      else if (!dropped(stored)) included++
    }
    return { included, missing, unattributed, excludedByOperator }
  }
  return { add, done }
}

export interface ExportScopeSnapshot {
  targets: string[]
  excludeTargets: string[]
  personalDomains: string[]
  sourceHash?: string
}

export interface ExportPlan extends Pick<ScopeInForce, 'scopeFile' | 'scopeFileState'> {
  id: string
  projectId: string
  createdAt: number
  expiresAt: number
  request: NormalizedExportRequest
  snapshot: ExportSnapshot
  scopeSnapshot: ExportScopeSnapshot
  capabilities: ExportCapabilities
  counts: ExportCounts
  /** One row per file the bundle would carry, for the preview (#222). */
  attachments: readonly ExportAttachment[]
  /** What `deliver` said about the selection, as yielded. */
  delivery: DeliverySummary
  /** The last chained row at the plan's basis; the seal needs it. */
  chainHead: ChainHead | null
  /** The scope version the frozen scope belongs to (FR-116). A plan is only
   *  made when there is one; `null` only in a plan built by hand in a test. */
  scopeVersion: ScopeVersionRef | null
  selectedEventIds: readonly string[]
  /** The rows nobody has answered for, in the groups they are put in (FR-026).
   *  Main-side only: the ids stay behind, and the fingerprint does not cover it. */
  questions: readonly QuestionGroup[]
  redactionPreview?: FileRedactionPreview
  selectedEvidenceDigest: string
  attachmentDigest: string
  policyFingerprint: string
  fingerprint: string
}

/** The most ids one pick carries; the basket holds no more (core/db/event-pins.ts PIN_LIMIT). */
export const PICKED_EXPORT_LIMIT = 5000

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}

export function normalizeExportRequest(request: ExportRequest): NormalizedExportRequest {
  if (!isExportFormat(request.format)) throw new Error('Invalid export format')
  // An oversized pick is refused before it is copied or put in a set.
  const raw = request.subset as { kind?: unknown; eventIds?: unknown } | undefined
  if (raw?.kind === 'picked' && Array.isArray(raw.eventIds) && raw.eventIds.length > PICKED_EXPORT_LIMIT) throw new Error('Invalid picked export')
  const subset = structuredClone(request.subset ?? { kind: 'all' as const })
  if (!['all', 'time-range', 'selection', 'activity', 'session', 'picked', 'cleanup'].includes(subset.kind)) throw new Error('Invalid export subset')
  if (subset.kind === 'cleanup') {
    if (typeof subset.projectId !== 'string' || !subset.projectId) throw new Error('Invalid cleanup export')
    if (request.format !== 'markdown') throw new Error('Unsupported cleanup export format')
  }
  if (subset.kind === 'picked') {
    if (typeof subset.projectId !== 'string' || !subset.projectId || !Array.isArray(subset.eventIds)) throw new Error('Invalid picked export')
    const ids = [...new Set(subset.eventIds)]
    if (ids.length === 0 || ids.length > PICKED_EXPORT_LIMIT || !ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)) throw new Error('Invalid picked export')
    if (!['json','ndjson','bundle','markdown'].includes(request.format)) throw new Error('Unsupported picked export format')
    subset.eventIds = Object.freeze(ids.sort())
  }
  if (subset.kind === 'activity' || subset.kind === 'session') {
    if (typeof subset.projectId !== 'string' || !subset.projectId || typeof subset.anchorEventId !== 'string' || !subset.anchorEventId || !isPlainRecord(subset.snapshot)) throw new Error('Invalid operation export reference')
    for (const key of ['chainedMaxRowId','loggedMaxRowId','chainedCount','loggedCount','takenAt'] as const) {
      if (!Number.isSafeInteger(subset.snapshot[key]) || subset.snapshot[key] < 0) throw new Error('Invalid operation export boundary')
    }
    for (const key of ['chainedTailId','loggedTailId'] as const) {
      if (subset.snapshot[key] !== null && typeof subset.snapshot[key] !== 'string') throw new Error('Invalid operation export boundary')
    }
    if (!['json','ndjson','bundle', ...(subset.kind === 'session' ? ['markdown'] : [])].includes(request.format)) throw new Error('Unsupported operation export format')
    Object.freeze(subset.snapshot)
  }
  if (subset.kind === 'selection') {
    if (!['events', 'http'].includes(subset.projection) || !isPlainRecord(subset.filter)) throw new Error('Invalid export selection')
    const allowed = new Set(['targetId', 'agentType', 'source', 'since', 'before', 'inScopeOnly', 'hidePersonal', 'tier', 'cleanupTodo'])
    for (const [key, value] of Object.entries(subset.filter)) {
      if (!allowed.has(key)) throw new Error('Invalid export filter')
      if (['targetId','agentType'].includes(key) && typeof value !== 'string') throw new Error('Invalid export filter')
      if (['since','before'].includes(key) && !Number.isFinite(value)) throw new Error('Invalid export time range')
      if (['inScopeOnly','hidePersonal','cleanupTodo'].includes(key) && typeof value !== 'boolean') throw new Error('Invalid export filter')
      if (key === 'tier' && value !== 'chained') throw new Error('Invalid export tier')
      if (key === 'source' && !isEventSource(value)) throw new Error('Invalid export filter')
    }
    if (subset.filter.since != null && subset.filter.before != null && subset.filter.since > subset.filter.before) throw new Error('Invalid export time range')
    if (subset.query !== undefined && (typeof subset.query !== 'string' || !parseQuery(subset.query).ok)) throw new Error('Invalid export query')
    if (subset.excludeHousekeeping !== undefined && typeof subset.excludeHousekeeping !== 'boolean') throw new Error('Invalid housekeeping predicate')
    if (subset.projection === 'http' && subset.query) throw new Error('Unsupported HTTP typed query')
    if (subset.projection !== 'http' && subset.http !== undefined) throw new Error('Invalid HTTP predicates')
    if (subset.http !== undefined) {
      if (!isPlainRecord(subset.http)) throw new Error('Invalid HTTP predicates')
      for (const [key,value] of Object.entries(subset.http)) {
        if (!['method','statusPrefix','host','text'].includes(key) || typeof value !== 'string') throw new Error('Invalid HTTP predicate')
      }
      if (subset.http.statusPrefix && !/^[1-5][0-9]{0,2}$/.test(subset.http.statusPrefix)) throw new Error('Invalid HTTP status prefix')
      Object.freeze(subset.http)
    }
    Object.freeze(subset.filter)
  }
  // Markdown is one AI session in one reading; or, with no reading, the
  // cleanup list, the events picked by hand, or a selection of events (the
  // report page, UI v2 C3.4). Only a session has a reading.
  if (request.format === 'markdown' && !(subset.kind === 'session' ? isSessionMarkdownMode(request.transcriptMode)
    : (subset.kind === 'cleanup' || subset.kind === 'picked' || subset.kind === 'selection') && request.transcriptMode === undefined)) throw new Error('Invalid Markdown export')
  if (request.format !== 'markdown' && request.transcriptMode !== undefined) throw new Error('Invalid export reading')
  if (subset.kind === 'time-range' && (!Number.isFinite(subset.since) || !Number.isFinite(subset.before) || subset.since >= subset.before)) {
    throw new Error('Invalid export time range')
  }
  return Object.freeze({
    format: request.format,
    subset: Object.freeze({ ...subset }),
    // A format that always masks says so in its plan, so the digest, the
    // validation and the delivered manifest describe the masked bytes it writes.
    includeOutOfScope: request.includeOutOfScope === true,
    scopeOnly: request.scopeOnly === true,
    scrubPii: request.scrubPii === true,
    excludeAttachments: Object.freeze([...new Set((request.excludeAttachments ?? []).filter(isAttachmentId))].sort()),
    includeAttachments: Object.freeze([...new Set((request.includeAttachments ?? []).filter(isAttachmentId))].sort()),
    ...(request.format === 'markdown' ? { transcriptMode: request.transcriptMode } : {})
  })
}

interface CreateExportPlanInput extends Pick<ScopeInForce, 'scopeFile' | 'scopeFileState'> {
  projectId: string
  request: NormalizedExportRequest
  snapshot: ExportSnapshot
  scopeSnapshot: ExportScopeSnapshot
  counts: ExportCounts
  delivery: DeliverySummary
  chainHead: ChainHead | null
  scopeVersion?: ScopeVersionRef | null
  attachments?: readonly ExportAttachment[]
  selectedEventIds: string[] | readonly string[]
  questions?: readonly QuestionGroup[]
  redactionPreview?: FileRedactionPreview
  selectedEvidenceDigest?: string
  attachmentDigest?: string
  policyFingerprint?: string
}

export function createExportPlan(
  input: CreateExportPlanInput,
  options: { id?: string; now?: number; ttlMs?: number } = {}
): ExportPlan {
  const createdAt = options.now ?? Date.now()
  const selectedEventIds = [...input.selectedEventIds].sort()
  const scopeSnapshot = {
    targets: [...input.scopeSnapshot.targets],
    excludeTargets: [...input.scopeSnapshot.excludeTargets],
    personalDomains: [...input.scopeSnapshot.personalDomains],
    ...(input.scopeSnapshot.sourceHash ? { sourceHash: input.scopeSnapshot.sourceHash } : {})
  }
  const evidence = JSON.stringify({
    projectId: input.projectId,
    request: input.request,
    snapshot: input.snapshot,
    scopeFileState: input.scopeFileState,
    scopeSnapshot,
    counts: input.counts,
    delivery: input.delivery,
    chainHead: input.chainHead,
    scopeVersion: input.scopeVersion ?? null,
    selectedEventIds,
    selectedEvidenceDigest: input.selectedEvidenceDigest ?? '',
    attachmentDigest: input.attachmentDigest ?? '',
    policyFingerprint: input.policyFingerprint ?? ''
  })
  const plan: ExportPlan = {
    id: options.id ?? randomUUID(),
    projectId: input.projectId,
    createdAt,
    expiresAt: createdAt + (options.ttlMs ?? 15 * 60_000),
    request: input.request,
    snapshot: Object.freeze({ ...input.snapshot }),
    scopeFile: input.scopeFile,
    scopeFileState: input.scopeFileState,
    scopeSnapshot: Object.freeze({
      ...scopeSnapshot,
      targets: Object.freeze(scopeSnapshot.targets) as unknown as string[],
      excludeTargets: Object.freeze(scopeSnapshot.excludeTargets) as unknown as string[],
      personalDomains: Object.freeze(scopeSnapshot.personalDomains) as unknown as string[]
    }),
    capabilities: Object.freeze(capabilitiesFor(input.request.format)),
    counts: Object.freeze({ ...input.counts }),
    delivery: input.delivery,
    chainHead: input.chainHead,
    scopeVersion: input.scopeVersion ?? null,
    attachments: Object.freeze([...(input.attachments ?? [])]),
    selectedEventIds: Object.freeze(selectedEventIds),
    questions: Object.freeze([...(input.questions ?? [])]),
    ...(input.redactionPreview && { redactionPreview: input.redactionPreview }),
    selectedEvidenceDigest: input.selectedEvidenceDigest ?? '',
    attachmentDigest: input.attachmentDigest ?? '',
    policyFingerprint: input.policyFingerprint ?? '',
    fingerprint: createHash('sha256').update(evidence).digest('hex')
  }
  return Object.freeze(plan)
}

/** The JSON-array digest without materializing the array or its serialized
 *  text, fed a value at a time. */
export function sequenceFingerprint(): { add(value: unknown): void; done(): { digest: string; count: number } } {
  const hash = createHash('sha256').update('[')
  let count = 0
  return {
    add: value => {
      if (count++) hash.update(',')
      hash.update(JSON.stringify(value) ?? 'null')
    },
    done: () => ({ digest: hash.update(']').digest('hex'), count })
  }
}

export function fingerprintSequence(values: Iterable<unknown>): { digest: string; count: number } {
  const fingerprint = sequenceFingerprint()
  for (const value of values) fingerprint.add(value)
  return fingerprint.done()
}

export function fingerprintValue(value: unknown): string {
  if (Array.isArray(value)) return fingerprintSequence(value).digest
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export type ExportPlanClaim =
  | { ok: true; plan: ExportPlan }
  | { ok: false; error: 'plan-not-found' | 'plan-expired' | 'project-changed' | 'plan-already-used' }

export class ExportPlanRegistry {
  private readonly plans = new Map<string, { plan: ExportPlan; used: boolean }>()
  private readonly now: () => number
  private readonly maxPlans: number

  constructor(options: { now?: () => number; maxPlans?: number } = {}) {
    this.now = options.now ?? Date.now
    this.maxPlans = Math.max(1, options.maxPlans ?? 32)
  }

  put(plan: ExportPlan): void {
    this.plans.set(plan.id, { plan, used: false })
    while (this.plans.size > this.maxPlans) {
      const oldest = this.plans.keys().next().value as string | undefined
      if (!oldest) break
      this.plans.delete(oldest)
    }
  }

  /** The checks of `claim`, without spending the plan: answering a question
   *  reads the plan and leaves it for the export that follows. */
  peek(planId: string, projectId: string): ExportPlanClaim {
    const entry = this.plans.get(planId)
    if (!entry) return { ok: false, error: 'plan-not-found' }
    if (this.now() > entry.plan.expiresAt) return { ok: false, error: 'plan-expired' }
    if (entry.plan.projectId !== projectId) return { ok: false, error: 'project-changed' }
    if (entry.used) return { ok: false, error: 'plan-already-used' }
    return { ok: true, plan: entry.plan }
  }

  claim(planId: string, projectId: string): ExportPlanClaim {
    const peeked = this.peek(planId, projectId)
    if (peeked.ok) this.plans.get(planId)!.used = true
    return peeked
  }

  clear(): void {
    this.plans.clear()
  }
}

export function takeExportSnapshot(): ExportSnapshot {
  const db = getReadonlyDB()
  const chained = db.prepare('SELECT MAX(rowid) AS m FROM events').get() as { m: number | null } | undefined
  const logged = db.prepare('SELECT MAX(rowid) AS m FROM events_logged').get() as { m: number | null } | undefined
  return {
    chainedMaxRowId: chained?.m ?? 0,
    loggedMaxRowId: logged?.m ?? 0,
    takenAt: Date.now()
  }
}
