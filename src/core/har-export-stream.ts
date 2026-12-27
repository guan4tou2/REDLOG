import fs from 'node:fs'
import { getProjectDir, getReadonlyDB } from './db/index'
import { rowToEvent } from './db/event-types'
import { iterateSnapshotEvents } from './export-selection'
import { createHarDocument } from './har-export'
import type { ExportSnapshot } from './export-plan'
import { applyReplacements } from './delivery/transitional-mask'
import { deliver, type DeliveryMask, type DeliverySummary, type ScopeBasis } from './delivery/deliver'
import { deliveryBasis, fileDeliverySummary, type DeliveryBasis, type DeliveryLoaded } from './delivery/record'
import { observeHarRedaction, type FileRedactionPreview } from './delivery/redaction-preview'
import { manualReplacementsOf } from './delivery/replacements'
import { queryEvents, type RedLogEvent } from './db/events'
import { snapshotScope, type RedLogConfig } from './config'
import { exportScopePolicy } from './export-config'
import { requireScopeVersion } from './scope-version'
import { fileDeliveryMask } from './delivery/file-mask'
import { requestForRows } from './delivery/read-answer'
import type { ExportTask, ExportTaskResult } from './export-task'
import type { ProjectMeta } from './project-manager'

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
function* iterateHar(opts: HarWriteOptions, redact?: DeliveryMask, preview?: FileRedactionPreview) {
  if (!opts.snapshot || !opts.includeEventIds) throw new Error('HAR requires an approved snapshot')
  type Meta = { req?: number; res?: number; first: number }
  const requests = new Map<string, Meta>(), responses = new Map<string, Meta>()
  const chunks = new Map<string, Meta>(), messages = new Map<string, Meta>()
  const metadata = new Map<string, Meta>()
  // The mask `deliver` applies to a delivered row; the ids are already its output.
  const mask = (row: RedLogEvent): RedLogEvent => applyReplacements(row, manualReplacementsOf(row.id)).row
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
  const readFlow = (id: string, kind: 'entry' | 'partial', at: number) => {
    const max = opts.snapshot!.loggedMaxRowId
    const rows = flowRows.iterate(id, max, id, max) as IterableIterator<Record<string, unknown>>
    const events: RedLogEvent[] = []
    const masked: RedLogEvent[] = []
    for (const row of rows) {
      if (!opts.includeEventIds!.has(String(row.id))) continue
      const event = mask(rowToEvent(row))
      events.push(event)
      masked.push(redact?.(event) ?? event)
    }
    const project = (values: RedLogEvent[]) => {
      const { log } = createHarDocument(values)
      return kind === 'entry' ? log.entries[0] : log._redlog?.partialFlows[0]
    }
    const value = project(masked)
    if (!value) throw new Error('source-unavailable')
    if (preview && events.some((event, i) => event !== masked[i])) {
      observeHarRedaction(preview, at, project(events), value)
    }
    return { kind, value }
  }
  for (const id of entries) yield readFlow(id, 'entry', metadata.get(id)!.req ?? metadata.get(id)!.res!)
  for (const id of partials) yield readFlow(id, 'partial', metadata.get(id)!.first)
}

export function previewApprovedHar(opts: HarWriteOptions, redact?: DeliveryMask): FileRedactionPreview {
  const preview: FileRedactionPreview = { fields: 0, entries: [] }
  for (const _ of iterateHar(opts, redact, preview)) { /* Projection records the fields. */ }
  return preview
}

export function writeApprovedHar(
  file: string, opts: HarWriteOptions, delivery: Omit<DeliverySummary, 'kind'> & { basis: DeliveryBasis },
  redact?: DeliveryMask, expectedFields?: number
): void {
  const preview: FileRedactionPreview | undefined = expectedFields !== undefined ? { fields: 0, entries: [] } : undefined
  const fd = fs.openSync(file, 'wx', 0o600)
  const write = (text: string) => { const buffer = Buffer.from(text); let offset = 0; while (offset < buffer.length) offset += fs.writeSync(fd, buffer, offset, buffer.length-offset) }
  const item = (value: unknown, indent: number) => JSON.stringify(value, null, 2).split('\n').map(line => ' '.repeat(indent)+line).join('\n')
  try {
    write('{\n  "log": {\n    "version": "1.2",\n    "creator": {\n      "name": "RedLog",\n      "version": "1.0.0"\n    },\n    "entries": [')
    const rows = iterateHar(opts, redact, preview)
    let next = rows.next()
    let count = 0
    while (!next.done && next.value.kind === 'entry') {
      write((count++ ? ',\n' : '\n') + item(next.value.value, 6))
      next = rows.next()
    }
    write(count ? '\n    ]' : ']')
    const { withheld, redacted } = delivery
    // FR-045: the same string the CSV's `result` carries.
    write(',\n    "comment": ' + JSON.stringify(`operator-excluded=${withheld.operatorExcluded};out-of-scope=${withheld.outOfScope};unanswered=${withheld.unanswered};cleared=${withheld.cleared};redacted=${redacted}`))
    write(',\n    "_redlog": {')
    if (!next.done) {
      write('\n      "partialFlows": [')
      count = 0
      while (!next.done) {
        write((count++ ? ',\n' : '\n') + item(next.value.value, 8))
        next = rows.next()
      }
      write('\n      ],')
    }
    if (preview) {
      if (preview.fields !== expectedFields) throw new Error('source-unavailable')
      write('\n      "redactedFields": ' + preview.fields + ',')
    }
    write('\n      "delivery": ' + item(fileDeliverySummary(delivery), 6).trimStart() + '\n    }')
    write('\n  }\n}')
    fs.fsyncSync(fd)
  } catch (error) {
    fs.closeSync(fd)
    fs.unlinkSync(file)
    throw error
  }
  fs.closeSync(fd)
}

/** What `GET /api/export/har` asks for (api-server.ts parses and bounds it). */
export interface ApiHarQuery {
  since?: number
  before?: number
  targetId?: string
  limit?: number
  scopeBasis?: ScopeBasis
}

/** The file, and what main's seal says about it (export-file-seal.ts). */
export interface ApiHarWritten {
  file: string
  loaded: DeliveryLoaded
  summary: DeliverySummary
}

/** The HAR `GET /api/export/har` sends, written to `file`: the rows an ad-hoc
 *  HAR has always read (scanner, logged tier, the same cap), judged by
 *  `deliver` at a snapshot taken after the read, and written by the planned
 *  HAR's own writer from the delivered ids, through the shared file mask. The
 *  app runs it in the export worker (`kind: 'api-har'`, #19: 8 s on the main
 *  thread at 70k exchanges); without a worker the API server runs it here.
 *  Either way it is this function. The scope it is judged by must already be
 *  on the chain (FR-116); main writes that row first, and the seal after. */
export function writeApiHar(query: ApiHarQuery, config: RedLogConfig, file: string, pluginLiterals?: readonly string[]): ApiHarWritten {
  const scope = exportScopePolicy(snapshotScope(config))
  const { since, before, targetId, limit } = query
  const rows = queryEvents({ agentType: 'scanner', tier: 'logged', limit, since, before, ...(targetId ? { targetId } : {}) })
  // The whole project, not the closure: the file carries `deliver`'s whole summary and is sealed.
  const loaded = requestForRows(rows, scope, { snapshot: 'whole', scopeBasis: query.scopeBasis })
  requireScopeVersion(loaded.scopeVersion)
  const redact = fileDeliveryMask(config, loaded.basis, false, pluginLiterals)
  const includeEventIds = new Set<string>()
  let summary: DeliverySummary | undefined
  for (const item of deliver({ ...loaded, redact })) {
    if (item.kind === 'row') includeEventIds.add(item.row.id)
    else if (item.kind === 'summary') summary = item
  }
  if (!summary) throw new Error('HAR delivery gave no summary')
  const { kind: _kind, ...counts } = summary
  writeApprovedHar(file, { since, before, targetId, snapshot: loaded.basis, includeEventIds }, { ...counts, basis: deliveryBasis(loaded) }, redact)
  const { chainHead, scopeVersion, scopeBasis, includeOutOfScope } = loaded
  return { file, loaded: { chainHead, scopeVersion, ...(scopeBasis ? { scopeBasis } : {}), includeOutOfScope }, summary }
}

/** Same shape as main's runExportTask (services/export-runner.ts). */
type ExportTaskRunnerLike = (task: ExportTask, isAllowed?: (completed?: boolean) => boolean) => Promise<ExportTaskResult>
export type ApiHarExporter = (query: ApiHarQuery, config: RedLogConfig, outDir: string) => Promise<ApiHarWritten>

/** `writeApiHar` in the export worker, for the API server. The plugin
 *  literals registered here go with the task: the worker loads no plugins
 *  (Spec 077 ruling 47). */
export function createApiHarExporter(run: ExportTaskRunnerLike, activeProject: () => Readonly<ProjectMeta> | null,
  pluginLiterals: () => readonly string[]): ApiHarExporter {
  return async (query, config, outDir) => {
    const opened = activeProject()
    if (!opened) throw new Error('no-active-project')
    const project = { ...opened }
    const same = (): boolean => activeProject()?.id === project.id && getProjectDir() === project.path
    if (!same()) throw new Error('project-changed')
    const reply = await run({ kind: 'api-har', project, query, config, outDir, pluginLiterals: pluginLiterals() }, same)
    if (!('apiHar' in reply)) throw new Error('Invalid HAR export result')
    return { file: reply.artifactPath, ...reply.apiHar }
  }
}
