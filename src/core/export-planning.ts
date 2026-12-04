import type { ProjectMeta } from './project-manager'
import { loadConfig, snapshotScope } from './config'
import { exportScopePolicy } from './export-config'
import { deliver, deliveryContext, type DeliveryRequest, type DeliverySummary } from './delivery/deliver'
import { loadDeliveryRequest } from './delivery/load'
import { deliveryMarkSince } from './delivery/marks'
import { deliveryOf } from './delivery/state'
import type { RedLogEvent } from './db/event-types'
import { iterateExportSelection, iterateSnapshotEvents } from './export-selection'
import { capabilitiesFor } from './export-capabilities'
import { listExportAttachments, exportAttachmentDigest, withheldAttachments, withheldCastCount, withFrozenSizes } from './export-attachments'
import { countExportAttachments, referencedAttachmentsFold, truncatedOutputsFold, pauseWindowsFold,
  captureGapsFold, interruptedFold, partialHttpFlowsFold, httpExchangesFold, countPartialHttpFlowsOutside, sequenceFingerprint,
  createExportPlan, fingerprintValue, normalizeExportRequest, takeExportSnapshot, type ExportPlan, type ExportRequest } from './export-plan'

type Loaded = DeliveryRequest<RedLogEvent> & { chainHead: import('./delivery/record').ChainHead | null }

/** The ids `deliver` withholds because the operator excluded them, over the
 *  whole project snapshot: a recording explicitly added to a bounded export
 *  holds everything typed in that terminal, selected or not. */
function operatorExcludedIds(loaded: Loaded): Set<string> {
  const context = deliveryContext(loaded)
  const ids = new Set<string>()
  for (const row of loaded.snapshot) {
    const state = deliveryOf(row, context)
    if (state.state === 'withhold' && state.reason === 'operator-excluded') ids.add(row.id)
  }
  return ids
}

/** The rows of `request`'s selection that `deliver` lets leave, as delivered. */
function* deliveredRows(loaded: Loaded, rows: Iterable<RedLogEvent>): Generator<RedLogEvent> {
  for (const item of deliver({ ...loaded, rows })) {
    if (item.kind === 'row') yield item.row
  }
}

export function deliverySelection(
  request: ReturnType<typeof normalizeExportRequest>,
  snapshot: ExportPlan['snapshot'],
  scope: ExportPlan['scopeSnapshot']
): Loaded {
  return loadDeliveryRequest({
    rows: iterateExportSelection(request, snapshot, scope), basis: snapshot, scope, includeOutOfScope: request.includeOutOfScope
  })
}

export function buildExportPlan(project: ProjectMeta, rawRequest: ExportRequest): ExportPlan {
  const request = normalizeExportRequest(rawRequest)
  const capabilities = capabilitiesFor(request.format)
  if (request.scrubPii && !capabilities.piiScrubbing) {
    throw new Error(`unsupported-policy: ${request.format} cannot scrub operator PII`)
  }
  if (request.subset.kind !== 'all' && !capabilities.boundedSubset) {
    throw new Error('unsupported-policy: bounded subset')
  }
  const cfg = loadConfig(project.path)
  const scopeSnap = snapshotScope(cfg)
  const scope = exportScopePolicy(scopeSnap)
  const operation = request.subset.kind === 'activity' || request.subset.kind === 'session' ? request.subset : null
  const bounded = operation !== null
  if (operation && operation.projectId !== project.id) throw new Error('project-changed')
  const snapshot = operation ? operation.snapshot : takeExportSnapshot()
  const loaded = deliverySelection(request, snapshot, scope)
  let delivery: DeliverySummary | null = null
  const selectedEventIds: string[] = []
  const selectedIdSet = new Set<string>()
  // Everything the plan says about the selected Events is measured here, on the
  // Events as they will be exported, in the one walk that selects them. This
  // used to be eight walks of the whole snapshot, one per figure and one more
  // for the digest, each re-reading and re-redacting every Event. Nothing is
  // retained but the counters and the digest state; Events are not collected.
  const referencedAttachments = capabilities.attachments ? null : referencedAttachmentsFold()
  const truncatedOutputs = truncatedOutputsFold()
  const pauseWindows = pauseWindowsFold()
  const captureGaps = captureGapsFold()
  const interrupted = interruptedFold()
  const partialHttpFlows = request.format === 'har' ? partialHttpFlowsFold() : null
  const evidence = sequenceFingerprint()
  const httpView = request.subset.kind === 'selection' && request.subset.projection === 'http'
  // Exchanges, not rows, for the HTTP view's plan and for HAR from any selection.
  const exchanges = httpView || request.format === 'har' ? httpExchangesFold() : null
  for (const item of deliver(loaded)) {
    if (item.kind === 'summary') { delivery = item; continue }
    if (item.kind !== 'row') continue
    const redacted = item.row
    selectedEventIds.push(redacted.id)
    selectedIdSet.add(redacted.id)
    referencedAttachments?.add(redacted)
    truncatedOutputs.add(redacted)
    pauseWindows.add(redacted)
    captureGaps.add(redacted)
    interrupted.add(redacted)
    partialHttpFlows?.add(redacted)
    exchanges?.add(redacted)
    evidence.add(redacted)
  }
  if (!delivery) throw new Error('buildExportPlan: delivery gave no summary')
  const summary: DeliverySummary = delivery
  // The bundle's attachment listing still reads the selected Events more than
  // once (it resolves casts from one pass before attributing them in another),
  // so only the bundle keeps this re-walk.
  const selectedEvents: Iterable<RedLogEvent> = { [Symbol.iterator]: () =>
    deliveredRows(loaded, iterateExportSelection(request, snapshot, scope)) }
  let deliveryCtx: ReturnType<typeof deliveryContext> | null = null
  const httpContext = () => deliveryCtx ??= deliveryContext(loaded)
  const context = { [Symbol.iterator]: () => iterateSnapshotEvents(snapshot) }
  // The withheld rows come from the whole snapshot, not the selection: a
  // recording explicitly added to a bounded export holds everything typed in
  // that terminal, including a do-not-export command outside the selection.
  const doNotExportIds = request.format === 'bundle' ? operatorExcludedIds(loaded) : new Set<string>()
  const withheld = request.format === 'bundle'
    ? withheldAttachments((filter) => iterateSnapshotEvents(snapshot, filter), { scope, doNotExportIds })
    : undefined
  const attachmentOptions = {
    scope, maskOutOfScope: !request.includeOutOfScope, exclude: new Set(request.excludeAttachments),
    ...(withheld ? { withheld } : {})
  }
  const attachments = request.format === 'bundle'
    ? listExportAttachments(project.path, selectedEvents, { ...attachmentOptions,
      bounded, include:new Set(request.includeAttachments), context: bounded ? context : undefined })
    : []
  const attachmentCounts = bounded ? {
    included:attachments.filter(a=>a.status==='included').length,
    missing:attachments.filter(a=>a.status==='missing').length,
    unattributed:attachments.filter(a=>a.status==='included' && a.attribution==='unattributed').length,
    excludedByOperator:attachments.filter(a=>a.status==='excluded-by-operator').length
  } : request.format === 'bundle'
    ? countExportAttachments(project.path, selectedEvents, attachmentOptions)
    : { included:0, missing:0, unattributed:0, excludedByOperator:0 }
  const plan = createExportPlan({
    projectId: project.id,
    request,
    snapshot,
    scopeFile: scopeSnap.scopeFile,
    scopeFileState: scopeSnap.scopeFileState,
    scopeSnapshot: {
      ...scope,
      ...(scopeSnap.scopeFileSha256 ? { sourceHash: scopeSnap.scopeFileSha256 } : {})
    },
    counts: {
      ...(exchanges ? { exchanges: exchanges.done() } : {}),
      examined: summary.delivered + summary.withheld.operatorExcluded + summary.withheld.outOfScope
        + summary.withheld.unanswered + summary.withheld.cleared,
      included: summary.delivered,
      inScope: summary.delivered - summary.includedOutOfScope,
      outOfScope: summary.withheld.outOfScope + summary.includedOutOfScope,
      includedOutOfScope: summary.includedOutOfScope,
      unanswered: summary.withheld.unanswered,
      operatorExcluded: summary.withheld.operatorExcluded,
      cleared: summary.withheld.cleared,
      reclassified: 0,
      redacted: summary.redacted,
      attachmentsIncluded: attachmentCounts.included,
      attachmentsMissing: attachmentCounts.missing,
      attachmentsUnattributed: attachmentCounts.unattributed,
      attachmentsExcludedByOperator: attachmentCounts.excludedByOperator,
      unsupported: referencedAttachments ? referencedAttachments.done() : 0,
      truncatedOutputs: truncatedOutputs.done(),
      pauseWindows: pauseWindows.done(),
      captureGaps: captureGaps.done(),
      ...(({ recordings, commands }) => ({ interruptedRecordings: recordings, interruptedCommands: commands }))(interrupted.done()),
      ...(request.format === 'har' ? {
        partialHttpFlows: partialHttpFlows!.done(),
        ...(request.subset.kind === 'selection' && httpView ? {
          partialHttpFlowsOutside: countPartialHttpFlowsOutside(
            iterateSnapshotEvents(snapshot, { agentType: 'scanner', tier: 'logged' }), selectedIdSet,
            { ...request.subset.filter, http: request.subset.http },
            // Withheld, not merely unselected: a flow no segment of which was
            // selected would otherwise always read as wholly excluded.
            (event => deliveryOf(event, httpContext()).state !== 'deliver'))
        } : {})
      } : {})
    },
    delivery: summary,
    chainHead: loaded.chainHead,
    attachments,
    selectedEventIds,
    selectedEvidenceDigest: evidence.done().digest,
    attachmentDigest: request.format === 'bundle' ? exportAttachmentDigest(project.path, attachments) : '',
    policyFingerprint: fingerprintValue(cfg)
  })
  return plan
}


/** Recheck the approved evidence on a worker-owned, consistent read snapshot. */
export function validateExportSources(project: ProjectMeta, plan: ExportPlan) {
  const refused = (error: 'source-unavailable' | 'policy-changed', check: string) => ({ ok: false as const, error, check })
  // A decision written after the plan's basis is not in the plan, and the
  // basis-bounded read below cannot see it.
  if (deliveryMarkSince(plan.snapshot)) return refused('policy-changed', 'delivery-mark')
  let loaded: Loaded
  try { loaded = deliverySelection(plan.request, plan.snapshot, plan.scopeSnapshot) }
  catch { return refused('source-unavailable', 'event-count') }
  const evidence = sequenceFingerprint()
  let delivery: DeliverySummary | null = null
  for (const item of deliver(loaded)) {
    if (item.kind === 'row') evidence.add(item.row)
    else if (item.kind === 'summary') delivery = item
  }
  if (!delivery) return refused('source-unavailable', 'event-count')
  const now = evidence.done()
  const before = plan.delivery
  if (now.count !== plan.selectedEventIds.length
    || delivery.delivered !== before.delivered
    || now.digest !== plan.selectedEvidenceDigest
    || delivery.selectedIdsSha256 !== before.selectedIdsSha256
    || delivery.stubIdsSha256 !== before.stubIdsSha256
    || delivery.withheld.operatorExcluded !== before.withheld.operatorExcluded
    || delivery.withheld.outOfScope !== before.withheld.outOfScope
    || delivery.withheld.unanswered !== before.withheld.unanswered
    || delivery.withheld.cleared !== before.withheld.cleared) {
    return refused('policy-changed', 'delivery')
  }
  const approvedNow = { [Symbol.iterator]: () => deliveredRows(loaded, iterateExportSelection(plan.request, plan.snapshot, plan.scopeSnapshot)) }
  if (fingerprintValue(loadConfig(project.path)) !== plan.policyFingerprint) return refused('policy-changed', 'config')
  if (plan.request.format === 'bundle') {
    const bounded = plan.request.subset.kind === 'activity' || plan.request.subset.kind === 'session'
    const withheld = withheldAttachments((filter) => iterateSnapshotEvents(plan.snapshot, filter), {
      scope: plan.scopeSnapshot, doNotExportIds: operatorExcludedIds(loaded)
    })
    // A mark that landed inside a recording the plan approved as `included`
    // after the preview is refused for what it is. The digest would differ too,
    // but `attachment-content` names the wrong cause.
    if (plan.attachments.some((approved) => approved.status === 'included'
      && withheldCastCount(withheld, approved.id) > 0)) {
      return refused('policy-changed', 'do-not-export')
    }
    const attachmentOptions = {
      scope: plan.scopeSnapshot, maskOutOfScope: !plan.request.includeOutOfScope,
      exclude: new Set(plan.request.excludeAttachments), withheld
    }
    const currentFiles = listExportAttachments(project.path, approvedNow, {
      ...attachmentOptions, bounded, include:new Set(plan.request.includeAttachments),
      context:bounded ? { [Symbol.iterator]: () => iterateSnapshotEvents(plan.snapshot) } : undefined
    }).filter(a=>!bounded || plan.attachments.some(approved=>approved.id===a.id))
    if (exportAttachmentDigest(project.path, withFrozenSizes(currentFiles, plan.attachments)) !== plan.attachmentDigest) {
      return refused('source-unavailable', 'attachment-content')
    }
    const attachments = bounded ? {
      included:currentFiles.filter(a=>a.status==='included').length,
      missing:currentFiles.filter(a=>a.status==='missing').length,
      unattributed:currentFiles.filter(a=>a.status==='included' && a.attribution==='unattributed').length,
      excludedByOperator:currentFiles.filter(a=>a.status==='excluded-by-operator').length
    } : countExportAttachments(project.path, approvedNow, attachmentOptions)
    if (attachments.included !== plan.counts.attachmentsIncluded || attachments.missing !== plan.counts.attachmentsMissing || attachments.unattributed !== plan.counts.attachmentsUnattributed || attachments.excludedByOperator !== plan.counts.attachmentsExcludedByOperator) {
      return refused('source-unavailable', 'attachment-count')
    }
  }
  return { ok: true as const }
}
