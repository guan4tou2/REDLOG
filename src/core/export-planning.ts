import type { ProjectMeta } from './project-manager'
import { loadConfig, snapshotScope, type RedLogConfig } from './config'
import { exportScopePolicy } from './export-config'
import { deliver, deliveryContext, type DeliveryRequest, type DeliverySummary, type ScopeBasis, type WithheldReason } from './delivery/deliver'
import { previewApprovedHar } from './har-export-stream'
import { observeFileRedaction, type FileRedactionPreview } from './delivery/redaction-preview'
import { fileDeliveryMask } from './delivery/file-mask'
import { loadDeliveryRequest } from './delivery/load'
import { loadDeliveryRules } from './delivery/rule-store'
import type { DeliveryRules } from './delivery/rules'
import { deliveryMarkSince } from './delivery/marks'
import { questionGroups } from './delivery/groups'
import { deliveryOf } from './delivery/state'
import type { RedLogEvent } from './db/event-types'
import { iterateExportSelection, iterateSnapshotEvents } from './export-selection'
import { capabilitiesFor } from './export-capabilities'
import { attachmentListingFold, exportAttachmentDigest, withheldAttachments, withheldCastCount, withFrozenSizes, type DeliveryVerdict } from './export-attachments'
import { attachmentCountsFold, referencedAttachmentsFold, truncatedOutputsFold, pauseWindowsFold,
  captureGapsFold, interruptedFold, partialHttpFlowsFold, httpExchangesFold, countPartialHttpFlowsOutside, sequenceFingerprint,
  createExportPlan, fingerprintValue, normalizeExportRequest, takeExportSnapshot, type ExportPlan, type ExportRequest } from './export-plan'

import type { ScopeVersionRef } from './scope-version'

type Loaded = DeliveryRequest<RedLogEvent> & { chainHead: import('./delivery/record').ChainHead | null; scopeVersion: ScopeVersionRef | null }

/** `deliver`'s verdict on a row, as the attachment reader asks it: why the row
 *  is withheld, or null when it is delivered. One `deliveryContext` for every
 *  row asked. `anyDoNotExport` says whether the operator excluded at least one
 *  row of the whole project snapshot (a recording explicitly added to a bounded
 *  export holds everything typed in that terminal, selected or not); it is
 *  worked out over the in-memory judging snapshot, no read. */
export function attachmentVerdict(loaded: Loaded): { verdict: DeliveryVerdict; anyDoNotExport: boolean } {
  const context = deliveryContext(loaded)
  const verdict: DeliveryVerdict = (row) => {
    const state = deliveryOf(row, context)
    if (state.state === 'deliver') return null
    if (state.state === 'ask') return 'unanswered'
    return state.reason === 'operator-excluded' ? 'do-not-export' : state.reason
  }
  let anyDoNotExport = false
  for (const row of loaded.snapshot) if (verdict(row) === 'do-not-export') { anyDoNotExport = true; break }
  return { verdict, anyDoNotExport }
}

export function deliverySelection(
  request: ReturnType<typeof normalizeExportRequest>,
  snapshot: ExportPlan['snapshot'],
  scope: ExportPlan['scopeSnapshot'],
  rules?: DeliveryRules
): Loaded {
  return loadDeliveryRequest({
    rows: iterateExportSelection(request, snapshot, scope), basis: snapshot, scope, rules, includeOutOfScope: request.includeOutOfScope,
    // The basket's ids (#322). The loader keeps those pinned now as pins.
    ...(request.subset.kind === 'picked' ? { pickedIds: request.subset.eventIds } : {})
  })
}

/** What `deliver` lets leave when nothing narrows the project: every row of both
 *  tiers at `snapshot`, judged by `scope`, out-of-scope rows not included. The
 *  caller hands over the project's scope as the session holds it
 *  (`exportScopePolicy(snapshotScope(config))`); the loader reads delivery rules.
 *  Only ids are kept — the direct bundle writes the rows itself — plus the
 *  verdict the attachment reader asks, the summary and the chain head the request
 *  was loaded at (the seal's `basis`).
 *  Two reads of the snapshot: the one `loadDeliveryRequest` makes, and `deliver`'s
 *  own walk of the rows. */
export function deliverWholeProject(snapshot: ExportPlan['snapshot'], scope: ExportPlan['scopeSnapshot'], scopeBasis: ScopeBasis = 'current'): {
  ids: Set<string>; stubs: Map<string, WithheldReason>; attachmentVerdict: ReturnType<typeof attachmentVerdict>; summary: DeliverySummary
  chainHead: Loaded['chainHead']; scopeVersion: Loaded['scopeVersion']; scopeBasis: ScopeBasis
} {
  const loaded = loadDeliveryRequest({ rows: iterateSnapshotEvents(snapshot), basis: snapshot, scope, includeOutOfScope: false, scopeBasis })
  const ids = new Set<string>()
  // The chained rows `deliver` withheld, with why: a v5 bundle writes a stub
  // at each of their chain positions (FR-042). Ids and a reason code only.
  const stubs = new Map<string, WithheldReason>()
  let summary: DeliverySummary | null = null
  for (const item of deliver(loaded)) {
    if (item.kind === 'row') ids.add(item.row.id)
    else if (item.kind === 'stub') stubs.set(item.id, item.withheld)
    else if (item.kind === 'summary') summary = item
  }
  if (!summary) throw new Error('deliverWholeProject: delivery gave no summary')
  return { ids, stubs, attachmentVerdict: attachmentVerdict(loaded), summary, chainHead: loaded.chainHead, scopeVersion: loaded.scopeVersion, scopeBasis }
}

/** Why `deliver` withholds the row `id` of `loaded`'s snapshot, or null when it
 *  delivers it or the snapshot does not hold it. A v5 bundle of an approved
 *  whole-project plan asks this for each chained row the plan did not select,
 *  to write its stub (FR-042); the writer checks the stubs against the plan's
 *  `stubIdsSha256`. No read: the judging snapshot is already in memory, and
 *  the context indexes it by id. */
export function withheldReasonOf(loaded: Loaded): (id: string) => WithheldReason | null {
  const context = deliveryContext(loaded)
  return (id) => {
    const row = context.sourceOf(id)
    if (!row) return null
    const state = deliveryOf(row, context)
    if (state.state === 'deliver') return null
    return state.state === 'withhold' ? state.reason : 'unanswered'
  }
}

/** Includes the machine rules held by this process when resolving the view. */
export function deliveryPolicyFingerprint(config: RedLogConfig, rules = loadDeliveryRules(config)): string {
  return fingerprintValue(rules.machine.length === 0 ? config : { config, machineRules: rules.machine })
}

/** `options.splitGroups` is how the question groups are put to the operator
 *  (FR-026), not part of the request: the request travels in the manifest and
 *  the fingerprint, and a split key must reach neither. Strings only,
 *  de-duplicated by the set. */
export function buildExportPlan(project: ProjectMeta, rawRequest: ExportRequest,
  options: { splitGroups?: readonly string[]; pluginLiterals?: readonly string[] } = {}
): ExportPlan {
  const request = normalizeExportRequest(rawRequest)
  const capabilities = capabilitiesFor(request.format)
  if (request.scrubPii && !capabilities.piiScrubbing) {
    throw new Error(`unsupported-policy: ${request.format} cannot scrub operator PII`)
  }
  if (request.subset.kind !== 'all' && !capabilities.boundedSubset) {
    throw new Error('unsupported-policy: bounded subset')
  }
  const cfg = loadConfig(project.path)
  const rules = loadDeliveryRules(cfg)
  const scopeSnap = snapshotScope(cfg)
  const scope = exportScopePolicy(scopeSnap)
  const operation = request.subset.kind === 'activity' || request.subset.kind === 'session' || request.subset.kind === 'picked' ? request.subset : null
  // A pick is bounded the way an operation is: its rows are the operator's,
  // and a bundle's files are attributed from the whole snapshot around them.
  const bounded = operation !== null
  if (operation && operation.projectId !== project.id) throw new Error('project-changed')
  if (request.subset.kind === 'cleanup' && request.subset.projectId !== project.id) throw new Error('project-changed')
  // The plan's own position, for every subset. The rows of an activity or a
  // session are bounded by `subset.snapshot` inside `iterateExportSelection`; the
  // marks and the judging rows are read here, so an answer written after the
  // view drew its list is in the plan, and `deliveryMarkSince(plan.snapshot)`
  // refuses only a mark written after the plan.
  const snapshot = takeExportSnapshot()
  const loaded = deliverySelection(request, snapshot, scope, rules)
  // FR-116: the version the plan's frozen scope belongs to, or null. The door
  // that makes a plan for the operator (`data:resolveExportPlan`) refuses null.
  const scopeVersion = loaded.scopeVersion
  let redactionPreview: FileRedactionPreview | undefined = request.format !== 'har' ? { fields: 0, entries: [] } : undefined
  loaded.redact = fileDeliveryMask(cfg, snapshot, request.scrubPii, options.pluginLiterals,
    redactionPreview && observeFileRedaction(redactionPreview))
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
  // The bundle's files ride the same walk. A whole project is its own context:
  // recordings are attributed from the rows that travel. A bounded export
  // attributes them from the whole snapshot, read once below.
  const attachmentListing = request.format === 'bundle' ? attachmentListingFold() : null
  const attachmentTally = request.format === 'bundle' && !bounded ? attachmentCountsFold() : null
  for (const item of deliver(loaded)) {
    if (item.kind === 'summary') { delivery = item; continue }
    if (item.kind !== 'row') continue
    const redacted = item.row
    if (attachmentListing) {
      attachmentListing.add(redacted)
      if (!bounded) attachmentListing.addContext(redacted)
    }
    attachmentTally?.add(redacted)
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
  if (request.format === 'har') {
    const subset = request.subset
    redactionPreview = delivery.redacted === 0 ? { fields: 0, entries: [] } : previewApprovedHar({
      snapshot, includeEventIds: selectedIdSet,
      ...(subset.kind === 'time-range' ? { since: subset.since, before: subset.before, targetId: subset.targetId } : {})
    }, loaded.redact)
  }
  const summary: DeliverySummary = delivery
  // The rows nobody has answered for, put to the operator in groups (FR-025).
  // `loaded.rows` is spent by the walk above, so this reads the selection once
  // more with the same snapshot, marks and scope — and only when something is
  // unanswered.
  const questions = summary.withheld.unanswered > 0
    ? questionGroups({ ...loaded, rows: iterateExportSelection(request, snapshot, scope) },
      { split: new Set((options.splitGroups ?? []).filter((key) => typeof key === 'string')) })
    : []
  let deliveryCtx: ReturnType<typeof deliveryContext> | null = null
  const httpContext = () => deliveryCtx ??= deliveryContext(loaded)
  // The withheld files come from the same verdict `deliver` gave the rows: a
  // screenshot follows its own row, and a recording holds every do-not-export
  // command typed in it, selected or not.
  const withheld = request.format === 'bundle'
    ? withheldAttachments((filter) => iterateSnapshotEvents(snapshot, filter), { scope, ...attachmentVerdict(loaded) })
    : undefined
  const attachmentOptions = {
    exclude: new Set(request.excludeAttachments),
    ...(withheld ? { withheld } : {})
  }
  if (attachmentListing && bounded) for (const event of iterateSnapshotEvents(snapshot)) attachmentListing.addContext(event)
  const attachments = attachmentListing
    ? attachmentListing.done(project.path, { ...attachmentOptions, bounded, include:new Set(request.includeAttachments) })
    : []
  const attachmentCounts = bounded ? {
    included:attachments.filter(a=>a.status==='included').length,
    missing:attachments.filter(a=>a.status==='missing').length,
    unattributed:attachments.filter(a=>a.status==='included' && a.attribution==='unattributed').length,
    excludedByOperator:attachments.filter(a=>a.status==='excluded-by-operator').length
  } : attachmentTally
    ? attachmentTally.done(project.path, attachmentOptions)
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
      inScope: summary.delivered - summary.includedOutOfScope - summary.deliveredByDecision,
      outOfScope: summary.withheld.outOfScope + summary.includedOutOfScope,
      includedOutOfScope: summary.includedOutOfScope,
      deliveredByDecision: summary.deliveredByDecision,
      ...(summary.localInScope ? { localInScope: summary.localInScope } : {}),
      ...(summary.automaticScreenshots ? { automaticScreenshots: summary.automaticScreenshots } : {}),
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
    scopeVersion,
    attachments,
    selectedEventIds,
    questions,
    redactionPreview,
    selectedEvidenceDigest: evidence.done().digest,
    attachmentDigest: request.format === 'bundle' ? exportAttachmentDigest(project.path, attachments) : '',
    policyFingerprint: deliveryPolicyFingerprint(cfg, rules)
  })
  return plan
}


/** Prepare the same approved view for event-file writing and HAR validation. */
export function approvedDeliverySelection(project: ProjectMeta, plan: ExportPlan, pluginLiterals?: readonly string[]): Loaded {
  const config = loadConfig(project.path)
  const rules = loadDeliveryRules(config)
  if (deliveryPolicyFingerprint(config, rules) !== plan.policyFingerprint) throw new Error('policy-changed')
  const loaded = deliverySelection(plan.request, plan.snapshot, plan.scopeSnapshot, rules)
  loaded.redact = fileDeliveryMask(config, plan.snapshot, plan.request.scrubPii, pluginLiterals)
  return loaded
}

/** Recheck the approved evidence on a worker-owned, consistent read snapshot. */
export function validateExportSources(
  project: ProjectMeta, plan: ExportPlan, pluginLiterals?: readonly string[],
  prepared?: Loaded
) {
  const refused = (error: 'source-unavailable' | 'policy-changed', check: string) => ({ ok: false as const, error, check })
  // A decision written after the plan's basis is not in the plan, and the
  // basis-bounded read below cannot see it.
  if (deliveryMarkSince(plan.snapshot)) return refused('policy-changed', 'delivery-mark')
  let loaded: Loaded
  try { loaded = prepared ?? approvedDeliverySelection(project, plan, pluginLiterals) }
  catch (error) {
    return error instanceof Error && error.message === 'policy-changed'
      ? refused('policy-changed', 'config') : refused('source-unavailable', 'event-count')
  }
  const evidence = sequenceFingerprint()
  // As in `buildExportPlan`: the bundle's files are collected in the walk that
  // rechecks the evidence, not in eight more of their own.
  const bounded = plan.request.subset.kind === 'activity' || plan.request.subset.kind === 'session' || plan.request.subset.kind === 'picked'
  const attachmentListing = plan.request.format === 'bundle' ? attachmentListingFold() : null
  const attachmentTally = plan.request.format === 'bundle' && !bounded ? attachmentCountsFold() : null
  let delivery: DeliverySummary | null = null
  for (const item of deliver(loaded)) {
    if (item.kind === 'row') {
      evidence.add(item.row)
      if (attachmentListing) {
        attachmentListing.add(item.row)
        if (!bounded) attachmentListing.addContext(item.row)
      }
      attachmentTally?.add(item.row)
    } else if (item.kind === 'summary') delivery = item
  }
  if (!delivery) return refused('source-unavailable', 'event-count')
  const now = evidence.done()
  const before = plan.delivery
  if (now.count !== plan.selectedEventIds.length
    || delivery.redacted !== before.redacted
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
  if (attachmentListing) {
    const withheld = withheldAttachments((filter) => iterateSnapshotEvents(plan.snapshot, filter), {
      scope: plan.scopeSnapshot, ...attachmentVerdict(loaded)
    })
    // A mark that landed inside a recording the plan approved as `included`
    // after the preview is refused for what it is. The digest would differ too,
    // but `attachment-content` names the wrong cause.
    if (plan.attachments.some((approved) => approved.status === 'included'
      && withheldCastCount(withheld, approved.id) > 0)) {
      return refused('policy-changed', 'do-not-export')
    }
    const attachmentOptions = { exclude: new Set(plan.request.excludeAttachments), withheld }
    if (bounded) for (const event of iterateSnapshotEvents(plan.snapshot)) attachmentListing.addContext(event)
    const currentFiles = attachmentListing.done(project.path, {
      ...attachmentOptions, bounded, include:new Set(plan.request.includeAttachments)
    }).filter(a=>!bounded || plan.attachments.some(approved=>approved.id===a.id))
    if (exportAttachmentDigest(project.path, withFrozenSizes(currentFiles, plan.attachments)) !== plan.attachmentDigest) {
      return refused('source-unavailable', 'attachment-content')
    }
    const attachments = bounded ? {
      included:currentFiles.filter(a=>a.status==='included').length,
      missing:currentFiles.filter(a=>a.status==='missing').length,
      unattributed:currentFiles.filter(a=>a.status==='included' && a.attribution==='unattributed').length,
      excludedByOperator:currentFiles.filter(a=>a.status==='excluded-by-operator').length
    } : attachmentTally!.done(project.path, attachmentOptions)
    if (attachments.included !== plan.counts.attachmentsIncluded || attachments.missing !== plan.counts.attachmentsMissing || attachments.unattributed !== plan.counts.attachmentsUnattributed || attachments.excludedByOperator !== plan.counts.attachmentsExcludedByOperator) {
      return refused('source-unavailable', 'attachment-count')
    }
  }
  return { ok: true as const }
}
