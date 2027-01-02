import { deliveryPolicyFingerprint } from '../../core/export-planning'
import { runExportTask, type BeforePublish, type ExportTaskRunner } from '../services/export-runner'
import { dialog, shell } from 'electron'
import { RecentExportStore } from '../services/recent-export'
import type { ExportDelivery } from '../../core/export-delivery'
import { isInsideDir } from '../../core/paths'
import path from 'path'
import fs from 'fs'
import type { IpcContext } from './types'
import { pluginDeliveryLiterals } from '../../core/redaction'
import { loadConfig } from '../../core/config'
import { getProjectDir as getProjectPath } from '../../core/project-manager'
import { getProjectDir, getReadonlyDB } from '../../core/db/index'
import { manualReplacementsRevision } from '../../core/delivery/replacements'
import { exportChainHead } from '../../core/delivery/record'
import type { EventFileMetadata } from '../../core/export-events-file'
import { ExportPlanRegistry, fingerprintValue, type ExportPlan, type ExportRequest } from '../../core/export-plan'
import { deliveryMarkSince, writeAnswerMarks, writeDeliveryMark } from '../../core/delivery/marks'
import { activitySelectionStatus, exclusionStatus } from '../../core/delivery/load'
import { addDeliveryRule, deliveryRuleList, removeDeliveryRule } from '../../core/delivery/rule-changes'
import { canGroupByPurpose, isCommandPurpose } from '../../core/delivery/command-purpose'
import type { DeliveryRule } from '../../core/delivery/rules'
import { exportableConfig } from '../../core/export-config'
import { defaultExportDir, resolveExportDestination } from '../../core/export-destination'
import { sealExportedFile } from '../../core/export-file-seal'
import { observeEffectiveScope, requireScopeVersion } from '../../core/scope-version'
import { getPrimaryOperator } from '../../core/db/operators'
import { fileDeliveryPolicy } from '../../core/delivery/file-mask'
import { planGate, prepareApproved, prepareRawTranscripts, rawTranscriptSessions, writeRawTranscriptApproval } from '../../core/delivery/raw-transcripts'
import { confirmLocale, rawTranscriptConfirmDialog } from '../raw-transcript-confirm'
import type { GatedIpc } from './gate'

/** The export dialog's one read of the project file: the policy fingerprint
 *  checks and the scope version before a plan both take it from here. */
function projectConfig(project: Parameters<typeof getProjectPath>[0]) {
  return loadConfig(getProjectPath(project))
}

function currentDeliveryFingerprint(project: Parameters<typeof getProjectPath>[0]): string {
  return deliveryPolicyFingerprint(projectConfig(project))
}

function sanitizationRevision(): string {
  return manualReplacementsRevision(getReadonlyDB())
}

async function resolveExportPlan(ctx: IpcContext, rawRequest: ExportRequest, splitGroups: string[], plans: ExportPlanRegistry, runTask: ExportTaskRunner): Promise<ExportPlan> {
  const project = ctx.getActiveProject()
  if (!project) throw new Error('no-active-project')
  // Before the plan: the scope the worker will freeze is put on the chain if it
  // is not the chain's last scope version (Spec 077 FR-115 item 2). A row that
  // cannot be written fails the plan rather than plan against a scope the chain
  // does not hold (FR-116).
  const config = projectConfig(project)
  observeEffectiveScope(config, { engagementId: config.engagement.id, operatorId: getPrimaryOperator()?.id ?? config.operator.id })
  const revision = sanitizationRevision()
  const pluginLiterals = pluginDeliveryLiterals()
  const result = await runTask({ kind: 'plan', project, request: rawRequest, splitGroups, pluginLiterals }, () => ctx.getActiveProject()?.id === project.id)
  if (!('plan' in result)) throw new Error('Invalid export plan result')
  const plan = result.plan
  if (ctx.getActiveProject()?.id !== project.id) throw new Error('project-changed')
  // FR-116: no plan from a scope the chain does not hold. The row written above
  // makes this fail only when the scope on disk moved before the worker read it.
  requireScopeVersion(plan.scopeVersion)
  if (sanitizationRevision() !== revision) throw new Error('source-unavailable')
  if (currentDeliveryFingerprint(project) !== plan.policyFingerprint) throw new Error('policy-changed')
  if (deliveryMarkSince(plan.snapshot)) throw new Error('policy-changed')
  if (fingerprintValue(pluginDeliveryLiterals()) !== fingerprintValue(pluginLiterals)) throw new Error('policy-changed')
  plans.put(plan)
  return plan
}

// `scopeSnapshot` travels with the preview: the export menu has to be able to
// name the boundary this plan was resolved against. Without it the menu could
// only say whether masking was on, which is a policy, not the scope — and it
// filled the gap with `hasScope: false`, a value it had simply made up.
// `selectedEventIds` and the digests stay behind; the renderer confirms by
// planId and never needs them. The question groups go without their ids: an
// answer names a group by key and main looks its rows up in the plan.
function activityIds(input: unknown): string[] | null {
  return Array.isArray(input) && input.length > 0
    && input.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256)
    ? [...new Set(input as string[])] : null
}

function ruleFromQuestion(key: string): DeliveryRule['match'] | null {
  if (key.includes('@')) return null
  const at = key.indexOf(':')
  const family = key.slice(0, at)
  const value = key.slice(at + 1)
  if (!value || value.length > 512) return null
  if (family === 'cmd') {
    if (isCommandPurpose(value)) {
      return { kind: 'command', pattern: value, mode: 'purpose' }
    }
    return /^[a-z0-9_.+-]+$/i.test(value) && !canGroupByPurpose(value) ? { kind: 'command', pattern: value } : null
  }
  if (family !== 'host') return null
  return { kind: 'host', pattern: /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/i.test(value) ? '*.' + value : value }
}

function exportPlanPreview(plan: ExportPlan): Pick<ExportPlan,
  'id' | 'fingerprint' | 'expiresAt' | 'request' | 'snapshot' | 'capabilities' | 'counts' | 'scopeSnapshot'
  | 'scopeFile' | 'scopeFileState' | 'attachments' | 'redactionPreview'> & {
  questions: Array<{ key: string; count: number; sessions: number; hint: string | null; rulePattern?: string; conflict?: ExportPlan['questions'][number]['conflict'] }>
} {
  return {
    questions: plan.questions.map(q => {
      const rule = ruleFromQuestion(q.key)
      return { key: q.key, count: q.ids.length, sessions: q.sessions, hint: q.hint,
        ...(rule && { rulePattern: rule.pattern }), ...(q.conflict && { conflict: q.conflict }) }
    }),
    attachments: plan.attachments,
    ...(plan.redactionPreview && { redactionPreview: plan.redactionPreview }),
    id: plan.id,
    fingerprint: plan.fingerprint,
    expiresAt: plan.expiresAt,
    request: plan.request,
    snapshot: plan.snapshot,
    capabilities: plan.capabilities,
    counts: plan.counts,
    scopeSnapshot: plan.scopeSnapshot,
    scopeFile: plan.scopeFile,
    scopeFileState: plan.scopeFileState
  }
}

export function registerDataExportIpc(
  ipc: GatedIpc,
  ctx: IpcContext,
  options: { planRegistry?: ExportPlanRegistry; recentExports?: RecentExportStore; runTask?: ExportTaskRunner } = {}
): void {
  const runTask = options.runTask ?? runExportTask
  const exportPlans = options.planRegistry ?? new ExportPlanRegistry()
  const recentExports = options.recentExports ?? new RecentExportStore()
  /** Spec 080: the operator's approval of AI transcripts, per plan, written by
   *  `data:approveRawTranscripts` in this process. Only an entry here is ever
   *  handed to the bundle writer: an approval row that reached the database
   *  any other way is never consumed. Spent with the plan. */
  const rawApprovals = new Map<string, { eventId: string; exportId: string }>()
  /** The plan a transcript preview or approval may be made for: a bundle of
   *  the whole project, the one format that carries transcripts (v5). */
  const transcriptPlan = (planId: unknown) => {
    const project = ctx.getActiveProject()
    if (!project) return { ok: false as const, error: 'no-active-project' }
    if (typeof planId !== 'string' || !planId) return { ok: false as const, error: 'invalid-request' }
    const peeked = exportPlans.peek(planId, project.id)
    if (!peeked.ok) return peeked
    if (peeked.plan.request.format !== 'bundle' || peeked.plan.request.subset.kind !== 'all') return { ok: false as const, error: 'raw-transcripts-need-whole-bundle' }
    return { ok: true as const, project, plan: peeked.plan }
  }
  const transcriptPolicy = (project: NonNullable<ReturnType<typeof ctx.getActiveProject>>, plan: ExportPlan) =>
    fileDeliveryPolicy(projectConfig(project), plan.snapshot, false, pluginDeliveryLiterals())
  ipc.handle('data:recentExport', () => {
    const project = ctx.getActiveProject()
    if (!project) return { ok: false as const, error: 'no-active-project' }
    try { return { ok: true as const, delivery: recentExports.get(project.id, getProjectPath(project)) } }
    catch (error) { return { ok: false as const, error: (error as Error).message } }
  })
  // Folders the operator picked in the system dialog this session. Only these
  // can be named as an export destination.
  const approvedDestinations = new Set<string>()

  // The inspector's 「不匯出」 toggle (ruling 28): on writes a `withhold` mark for
  // the row. Off clears a manual decision. A rule-only exclusion stays locked.
  //
  // An automatic screenshot is excluded until the operator picks it (owner
  // ruling 2026-12-25 §3), so for one the switch is the pick: off writes a
  // `deliver` mark naming that row alone, and on writes `clear`, which puts it
  // back to its default. A `clear` alone would leave it excluded.
  ipc.handle('delivery:setExcluded', (_e, eventId: unknown, excluded: unknown) => {
    const engagementId = ctx.getCurrentEngagementId()
    const operatorId = ctx.getCurrentOperatorId()
    if (!ctx.getActiveProject() || !engagementId || !operatorId
      || typeof eventId !== 'string' || eventId === '' || typeof excluded !== 'boolean') return null
    try {
      const before = exclusionStatus(eventId)
      if (!excluded && before.ruleLocked) return null
      const picked = before.automatic && !excluded
      writeDeliveryMark({
        decision: picked ? 'deliver' : excluded && !before.automatic ? 'withhold' : 'clear',
        reason: picked ? 'pick' : 'operator-excluded',
        selector: { t: 'ids', ids: [eventId] }
      }, { engagementId, operatorId })
      return exclusionStatus(eventId).excluded
    } catch {
      return null
    }
  })

  // The operator's answer to one question group of a resolved plan (FR-026).
  // The plan is read, not claimed: it is stale now (`deliveryMarkSince`), and
  // the dialog resolves a new one.
  ipc.handle('delivery:answer', (_e, input: unknown) => {
    const project = ctx.getActiveProject()
    const engagementId = ctx.getCurrentEngagementId()
    const operatorId = ctx.getCurrentOperatorId()
    const { planId, key, decision, always } = (input ?? {}) as { planId?: unknown; key?: unknown; decision?: unknown; always?: unknown }
    if (!project || !engagementId || !operatorId || typeof planId !== 'string' || typeof key !== 'string'
      || (decision !== 'deliver' && decision !== 'withhold')
      || (always !== undefined && always !== 'project' && always !== 'machine')
      || (decision === 'deliver' && always === 'machine')) return { ok: false as const, error: 'invalid-request' }
    const peeked = exportPlans.peek(planId, project.id)
    if (!peeked.ok) return peeked
    const group = peeked.plan.questions.find((q) => q.key === key)
    if (!group) return { ok: false as const, error: 'unknown-group' }
    if (group.conflict || always !== undefined) {
      try {
        if (currentDeliveryFingerprint(project) !== peeked.plan.policyFingerprint
          || deliveryMarkSince(peeked.plan.snapshot)) return { ok: false as const, error: 'policy-changed' }
      } catch { return { ok: false as const, error: 'policy-changed' } }
    }
    if (always !== undefined) {
      const rule = ruleFromQuestion(group.key)
      if (!rule) return { ok: false as const, error: 'unsupported-rule' }
      try { return { ok: true as const, ...addDeliveryRule(rule, decision, always, group.ids, { engagementId, operatorId }) } }
      catch { return { ok: false as const, error: 'rule-save-failed' } }
    }
    const marks = writeAnswerMarks(group.ids, decision, { engagementId, operatorId })
    return marks === null ? { ok: false as const, error: 'refused' } : { ok: true as const, marks }
  })

  ipc.handle('delivery:activitySelection', (_e, projectId: unknown, input: unknown) => {
    const ids = activityIds(input)
    if (!ids || !ctx.getActiveProject() || projectId !== ctx.getCurrentEngagementId()) return null
    try {
      const status = activitySelectionStatus(ids)
      return status && {
        excluded: status.excluded, excludedIds: status.excludedIds, ruleLocked: status.ruleLocked, pathRule: status.directory !== null,
        ...(status.state && { state: status.state }),
        ...(status.scopeThen && { scopeThen: status.scopeThen }),
        ...(status.command && { command: true }),
        ...(status.aiSession && { aiSession: true }),
        ...(status.terminalRange && { terminalRange: { from: status.terminalRange.from, to: status.terminalRange.to ?? status.terminalRange.from } })
      }
    } catch { return null }
  })

  ipc.handle('delivery:changeActivitySelection', (_e, projectId: unknown, input: unknown, action: unknown, endAt: unknown) => {
    const ids = activityIds(input)
    const engagementId = ctx.getCurrentEngagementId()
    const operatorId = ctx.getCurrentOperatorId()
    if (!ids || !ctx.getActiveProject() || !engagementId || !operatorId || projectId !== engagementId
      || (action !== 'toggle' && action !== 'withhold' && action !== 'clear' && action !== 'project' && action !== 'machine'
        && action !== 'command' && action !== 'aiSession' && action !== 'terminalRange')) return false
    try {
      const status = activitySelectionStatus(ids)
      if (!status) return false
      const who = { engagementId, operatorId }
      if (action === 'toggle' || action === 'withhold' || action === 'clear') {
        const decision = action === 'toggle' ? status.excluded ? 'clear' : 'withhold' : action
        return (decision !== 'clear' || !status.ruleLocked)
          && writeAnswerMarks(ids, decision, who, 'operator-excluded') !== null
      }
      if (action === 'command' || action === 'aiSession' || action === 'terminalRange') {
        const selector = status[action]
        if (!selector) return false
        if (selector.t === 'terminal') {
          if (typeof endAt !== 'number' || !Number.isSafeInteger(endAt) || endAt < (selector.to ?? selector.from)) return false
          selector.to = endAt
        }
        writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector }, who)
        return true
      }
      if (status.directory === null) return false
      addDeliveryRule({ kind: 'path', pattern: status.directory }, 'withhold', action, ids, who, 'operator-excluded')
      return true
    } catch { return false }
  })

  ipc.handle('delivery:listRules', () => {
    if (!ctx.getActiveProject()) return null
    try { return deliveryRuleList() } catch { return null }
  })

  ipc.handle('delivery:removeRule', (_e, id: unknown, scope: unknown) => {
    const engagementId = ctx.getCurrentEngagementId()
    const operatorId = ctx.getCurrentOperatorId()
    if (!ctx.getActiveProject() || !engagementId || !operatorId || typeof id !== 'string'
      || (scope !== 'project' && scope !== 'machine')) return false
    try { return removeDeliveryRule(id, scope, { engagementId, operatorId }) } catch { return false }
  })

  ipc.handle('delivery:isExcluded', (_e, eventId: unknown, details?: unknown) => {
    const empty = details === true ? { excluded: false, ruleLocked: false } : false
    if (!ctx.getActiveProject() || typeof eventId !== 'string' || eventId === '') return empty
    try {
      const status = exclusionStatus(eventId)
      return details === true ? status : status.excluded
    } catch { return empty }
  })

  ipc.handle('data:exportDestination', () => {
    const project = ctx.getActiveProject()
    return project ? defaultExportDir(getProjectPath(project)) : null
  })

  ipc.handle('data:pickExportDir', async () => {
    const win = ctx.getMainWindow()
    const options = { properties: ['openDirectory' as const, 'createDirectory' as const] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const dir = path.resolve(result.filePaths[0])
    approvedDestinations.add(dir)
    return dir
  })
  ipc.handle('data:resolveExportPlan', async (_e, request: ExportRequest, options?: { splitGroups?: unknown }) => {
    const splitGroups = Array.isArray(options?.splitGroups) && options.splitGroups.every((key) => typeof key === 'string')
      ? options.splitGroups as string[] : []
    try {
      return { ok: true as const, plan: exportPlanPreview(await resolveExportPlan(ctx, request, splitGroups, exportPlans, runTask)) }
    } catch (error) {
      return { ok: false as const, error: (error as Error)?.message ?? String(error) }
    }
  })

  // Show an export the operator just made in the file manager. Only a path
  // inside the open project's folder — the renderer names the file, it does
  // not get to open arbitrary locations (UI/UX audit F12).
  ipc.handle('data:revealExport', (_e, target: unknown) => {
    const project = ctx.getActiveProject()
    if (!project || typeof target !== 'string') return false
    const resolved = path.resolve(target)
    const inApproved = [...approvedDestinations].some((dir) => isInsideDir(dir, resolved))
    try {
      const knownResult = !isInsideDir(getProjectPath(project), resolved) && !inApproved
        ? recentExports.get(project.id, getProjectPath(project))?.artifactPath === resolved : true
      if (!knownResult || !fs.existsSync(resolved)) return false
      shell.showItemInFolder(resolved)
      return true
    } catch { return false }
  })

  // Spec 080 step 1: every saved AI transcript the plan's boundary offers,
  // with what would leave for each one that can: the transcript after this
  // export's masking policy, prepared by the function the bundle writer runs.
  ipc.handle('data:rawTranscriptPreview', (_e, planId: unknown) => {
    const found = transcriptPlan(planId)
    if (!found.ok) return found
    try {
      const dir = getProjectPath(found.project)
      const policy = transcriptPolicy(found.project, found.plan)
      const sessions = rawTranscriptSessions(dir, found.plan.snapshot, planGate(found.plan))
      const prepared = new Map(prepareRawTranscripts(dir, sessions, policy).map((p) => [p.path, p]))
      return {
        ok: true as const, policyVersion: policy.policyVersion,
        sessions: sessions.map((s) => {
          const p = prepared.get(s.path)
          return {
            path: s.path, sessionId: s.sessionId, agentKind: s.agentKind, status: s.status, withheldRows: s.withheldRows, sourceBytes: s.sourceBytes,
            ...(p && { bytes: p.file.bytes, sha256: p.file.sha256, lines: p.lines, changedLines: p.changedLines, replacements: p.file.replacements, content: p.content.toString('utf8') })
          }
        })
      }
    } catch (error) { return { ok: false as const, error: (error as Error)?.message ?? String(error) } }
  })

  // Spec 080 step 2: the operator's approval of exactly these transcripts,
  // each named with the digest the preview showed, for this plan's export.
  // Only the main window may ask, and asking is not approving: main shows its
  // own dialog naming every session and its counts, and writes the row only
  // when the operator presses the include button there (Cancel is the
  // default). One dialog at a time.
  let confirming = false
  ipc.handle('data:approveRawTranscripts', async (e, input: unknown) => {
    const win = ctx.getMainWindow()
    if (!win || e.sender !== win.webContents || !e.senderFrame || e.senderFrame !== e.sender.mainFrame) return { ok: false as const, error: 'not-main-window' }
    const { planId, files, locale } = (input ?? {}) as { planId?: unknown; files?: unknown; locale?: unknown }
    const found = transcriptPlan(planId)
    if (!found.ok) return found
    const engagementId = ctx.getCurrentEngagementId()
    const operatorId = ctx.getCurrentOperatorId()
    if (!engagementId || !operatorId || !Array.isArray(files) || files.length === 0 || files.length > 1000
      || !files.every((f) => f && typeof f.path === 'string' && typeof f.sha256 === 'string')) return { ok: false as const, error: 'invalid-request' }
    if (confirming) return { ok: false as const, error: 'approval-pending' }
    const approved = (files as Array<{ path: string; sha256: string }>).map((f) => ({ path: f.path, sha256: f.sha256 }))
    const projectDir = getProjectPath(found.project)
    confirming = true
    try {
      // What the dialog names is what main prepares now, not what the page said.
      const policy = transcriptPolicy(found.project, found.plan)
      const prepared = prepareApproved(projectDir, found.plan, policy, approved)
      const answer = await dialog.showMessageBox(win, rawTranscriptConfirmDialog(
        prepared.map((p) => ({ file: p.file, lines: p.lines, changedLines: p.changedLines })), confirmLocale(locale)))
      if (answer.response !== 1) return { ok: false as const, error: 'canceled' }
      // The plan may have been spent or the project closed while the dialog was open.
      const still = transcriptPlan(planId)
      if (!still.ok) return still
      const written = writeRawTranscriptApproval({ projectDir, plan: still.plan, policy, approved, who: { engagementId, operatorId } })
      rawApprovals.set(still.plan.id, { eventId: written.eventId, exportId: written.approval.exportId })
      return { ok: true as const, approvalId: written.eventId, exportId: written.approval.exportId, files: written.approval.files }
    } catch (error) { return { ok: false as const, error: (error as Error)?.message ?? String(error) } }
    finally { confirming = false }
  })

  // Withdraw an approval before the export runs. The row stays on the chain
  // as an approval no export used.
  ipc.handle('data:withdrawRawTranscripts', (_e, planId: unknown) => typeof planId === 'string' && rawApprovals.delete(planId))

  ipc.handle('data:executeExportPlan', async (_e, input?: { planId?: string; destDir?: string; singleFile?: boolean }) => {
    const project = ctx.getActiveProject()
    if (!project) return { ok: false as const, error: 'no-active-project' }
    if (!input?.planId) return { ok: false as const, error: 'invalid-request' }
    // Checked before the plan is claimed: a plan is single-use, and a refused
    // destination must not spend it.
    const destination = resolveExportDestination(getProjectPath(project), input.destDir, approvedDestinations)
    if (!destination.ok) return destination
    const claimed = exportPlans.claim(input.planId, project.id)
    if (!claimed.ok) return claimed
    const plan = claimed.plan
    const rawApproval = rawApprovals.get(plan.id)
    rawApprovals.delete(plan.id)
    // `check` names which comparison refused. The operator sees `error`; a
    // test that fails once in fourteen needs to know which of the three
    // source-unavailable checks it was (#344).
    try {
      if (deliveryMarkSince(plan.snapshot)) return { ok: false as const, error: 'policy-changed', check: 'delivery-mark' }
      const pluginLiterals = pluginDeliveryLiterals()
      const checked = await runTask({ kind: 'validate', project, plan, pluginLiterals }, () => ctx.getActiveProject()?.id === project.id)
      if (!('validation' in checked)) throw new Error('Invalid export validation result')
      if (!checked.validation.ok) return checked.validation
      if (ctx.getActiveProject()?.id !== project.id) throw new Error('project-changed')
      let artifactPath: string | null = null
      const redactionRevision = sanitizationRevision()
      const deliveryAllowed = (completed = false) => {
        if (ctx.getActiveProject()?.id !== project.id) return false
        if (!completed) return true
        if (deliveryMarkSince(plan.snapshot)) throw new Error('policy-changed')
        if (currentDeliveryFingerprint(project) !== plan.policyFingerprint) throw new Error('policy-changed')
        if (fingerprintValue(pluginDeliveryLiterals()) !== fingerprintValue(pluginLiterals)) throw new Error('policy-changed')
        if (sanitizationRevision() !== redactionRevision) throw new Error('source-unavailable')
        return true
      }
      // The engagement the seal row is written under, for a bundle and for the
      // record of a file export alike.
      const engagementId = loadConfig(getProjectPath(project)).engagement.id
      // The record of a json, ndjson, timeline or HAR export (ruling 25): the
      // runner calls this once the file is complete and checked, before it is
      // published.
      const sealFile: BeforePublish = ({ sha256 }) => sealExportedFile(
        engagementId,
        { exportId: plan.id, format: plan.request.format, destination: 'folder', artifactSha256: sha256 },
        // The same chain head the file's own record names (none for a subset).
        { chainHead: exportChainHead(plan), scopeVersion: plan.scopeVersion, includeOutOfScope: plan.request.includeOutOfScope },
        plan.delivery
      )
      // JSON, NDJSON and Timeline slices are selected, redacted, digested and
      // written inside the read-only worker; only the artifact path comes back.
      const deliverEvents = async (format: 'json' | 'ndjson' | 'timeline' | 'markdown', metadata: EventFileMetadata | null): Promise<string> => {
        const result = await runTask({ kind: 'events', project, plan, format, metadata, pluginLiterals, outDir: destination.dir }, deliveryAllowed, sealFile)
        if (!('artifactPath' in result)) throw new Error('Invalid export result')
        return result.artifactPath
      }
      if (plan.request.format === 'json') {
        artifactPath = await deliverEvents('json', {
          config: exportableConfig(loadConfig(getProjectPath(project))), exportedAt: new Date().toISOString(), exportPlan: { id: plan.id, fingerprint: plan.fingerprint }
        })
      } else if (plan.request.format === 'ndjson') {
        artifactPath = await deliverEvents('ndjson', null)
      } else if (plan.request.format === 'bundle') {
        const result = await runTask({ kind: 'bundle', project, approvedPlan: plan, engagementId, options: {
          scope: plan.scopeSnapshot,
          snapshot: plan.snapshot,
          includeEventIds: new Set(plan.selectedEventIds),
          exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
          delivery: { summary: plan.delivery, chainHead: plan.chainHead, scopeVersion: plan.scopeVersion },
          excludeAttachments: new Set(plan.request.excludeAttachments),
          attachments: plan.attachments,
          outRoot: destination.dir,
          ...(rawApproval && { rawTranscripts: { approvalEventId: rawApproval.eventId } })
        }, attachmentDigest: plan.attachmentDigest, singleFile: input.singleFile === true }, deliveryAllowed)
        if (!('artifactPath' in result)) throw new Error('Invalid bundle result')
        artifactPath = result.artifactPath
      } else if (plan.request.format === 'har') {
        const subset = plan.request.subset
        const result = await runTask({ kind: 'har', project, approvedPlan: plan, pluginLiterals, outDir: destination.dir, options: {
          ...(subset.kind === 'time-range' ? { since: subset.since, before: subset.before, targetId: subset.targetId } : {}),
          snapshot: plan.snapshot,
          includeEventIds: new Set(plan.selectedEventIds)
        } }, deliveryAllowed, sealFile)
        if (!('artifactPath' in result)) throw new Error('Invalid HAR result')
        artifactPath = result.artifactPath
      } else if (plan.request.format === 'timeline') {
        const subset = plan.request.subset
        artifactPath = await deliverEvents('timeline', {
          ...(subset.kind === 'time-range' ? { window: { fromMs: subset.since, toMs: subset.before } } : {}),
          selection: subset,
          exportPlan: { id: plan.id, fingerprint: plan.fingerprint }
        })
      } else if (plan.request.format === 'markdown') {
        artifactPath = await deliverEvents('markdown', {
          exportedAt: new Date().toISOString(), exportPlan: { id: plan.id, fingerprint: plan.fingerprint },
          ...(plan.request.subset.kind === 'cleanup' ? { cleanup: { project: project.name } }
            : plan.request.subset.kind === 'picked' || plan.request.subset.kind === 'selection' ? { events: { project: project.name, source: plan.request.subset.kind } }
            : { transcriptMode: plan.request.transcriptMode })
        })
      } else {
        return { ok: false as const, error: 'unsupported-format' }
      }
      if (artifactPath && plan.request.format !== 'bundle') {
        fs.writeFileSync(`${artifactPath}.manifest.json`, JSON.stringify({
          exportPlan: {
            id: plan.id,
            fingerprint: plan.fingerprint,
            request: plan.request,
            snapshot: plan.snapshot,
            scopeSnapshot: plan.scopeSnapshot
          },
          actualCounts: plan.counts,
          artifactPath: path.basename(artifactPath),
          completedAt: new Date().toISOString()
        }, null, 2), { flag: 'wx', mode: 0o600 })
      }
      if (!artifactPath) return { ok: false as const, error: 'export-artifact-missing' }
      const delivery: ExportDelivery = { artifactPath, format: plan.request.format, completedAt: Date.now(), counts: plan.counts, availability: 'available' }
      const warnings: string[] = []
      try { recentExports.remember(project.id, getProjectPath(project), delivery) }
      catch { warnings.push('recent-export-not-saved') }
      return { ok: true as const, planId: plan.id, fingerprint: plan.fingerprint, artifactPath, counts: plan.counts, warnings, delivery }
    } catch (error) {
      return { ok: false as const, planId: plan.id, fingerprint: plan.fingerprint, error: (error as Error)?.message ?? String(error) }
    }
  })

}
