import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { ProjectMeta } from './project-manager'
import type { ExportPlan, ExportRequest } from './export-plan'
import { exportAttachmentDigest } from './export-attachments'
import { approvedDeliverySelection, buildExportPlan, validateExportSources } from './export-planning'
import { exportBundle, type ExportBundleOpts, type LoggedTierDigest, type SealWriter } from './bundle-export'
import { loggedTierDigest } from './db/events'
import { writeApiHar, writeApprovedHar, type ApiHarQuery, type ApiHarWritten, type HarWriteOptions } from './har-export-stream'
import type { RedLogConfig } from './config'
import { writeRedlogFile } from './redlog-file'
import { deliveryBasis, exportChainHead } from './delivery/record'
import { writeApprovedEvents, type EventFileFormat, type EventFileMetadata } from './export-events-file'

export type ExportTask = (
  | { kind: 'plan'; project: ProjectMeta; request: ExportRequest; splitGroups?: readonly string[] }
  | { kind: 'validate'; project: ProjectMeta; plan: ExportPlan }
  | { kind: 'bundle'; project: ProjectMeta; engagementId: string; options: ExportBundleOpts; approvedPlan?: ExportPlan; attachmentDigest: string
    /** Hand over the finished folder as one `.redlog` file (redlog-file.ts). */
    singleFile?: boolean }
  | { kind: 'har'; project: ProjectMeta; outDir: string; options: HarWriteOptions; approvedPlan?: ExportPlan }
  /** JSON / NDJSON / Timeline slice: selection, redaction, digest and file writing
   * all happen inside the worker. `outDir` is the final folder; the runner swaps
   * in the private staging file (`file`, already open as `fd`) before dispatch. */
  | { kind: 'events'; project: ProjectMeta; plan: ExportPlan; format: EventFileFormat; metadata: EventFileMetadata | null; outDir: string; file?: string; fd?: number }
  /** POST /api/export/bundle, stage 1 and 3 (export-direct-bundle.ts). */
  | { kind: 'logged-digest'; project: ProjectMeta; loggedMaxRowId: number }
  | { kind: 'direct-bundle'; project: ProjectMeta; engagementId: string; options: ExportBundleOpts }
  /** GET /api/export/har (har-export-stream.ts writeApiHar); main seals and sends it. */
  | { kind: 'api-har'; project: ProjectMeta; query: ApiHarQuery; config: RedLogConfig; outDir: string }
) & { pluginLiterals?: readonly string[] }
export type ExportTaskResult = { plan: ExportPlan } | { validation: ReturnType<typeof validateExportSources> } | { loggedDigest: LoggedTierDigest } | { artifactPath: string }
  | { artifactPath: string; apiHar: Omit<ApiHarWritten, 'file'> }

/** Core-only kernel: production runs this against a worker-owned read-only DB.
 * Tests may inject this same kernel at the IPC seam without changing policy.
 * A bundle's seal is the one chained write the worker asks for; it passes
 * `sealWriter` to have main make it, and in-process the default writes it here.
 * A json / ndjson / timeline / HAR export is sealed by main after the worker has
 * finished (export-runner.ts `beforePublish`), not by the kernel. */
export function executeExportTask(task: ExportTask, env: { sealWriter?: SealWriter } = {}): ExportTaskResult {
  if (task.kind === 'plan') return { plan: buildExportPlan(task.project, task.request, { splitGroups: task.splitGroups, pluginLiterals: task.pluginLiterals }) }
  if (task.kind === 'validate') return { validation: validateExportSources(task.project, task.plan, task.pluginLiterals) }
  if (task.kind === 'logged-digest') return { loggedDigest: loggedTierDigest(task.loggedMaxRowId) }
  if (task.kind === 'direct-bundle') {
    // Bounded on both tiers, with the digest main already chained: this
    // (read-only) side inserts nothing itself; the seal goes through main.
    if (!task.options.snapshot || !task.options.loggedDigest) throw new Error('Direct bundle task requires a snapshot and its logged-tier digest')
    return { artifactPath: exportBundle(task.engagementId, { ...task.options, pluginLiterals: task.pluginLiterals, sealWriter: env.sealWriter }).outDir }
  }
  if (task.kind === 'api-har') {
    const { file, ...apiHar } = writeApiHar(task.query, task.config, path.join(task.outDir, 'redlog-export.har'), task.pluginLiterals)
    return { artifactPath: file, apiHar }
  }
  if (task.kind === 'events') {
    if (task.file === undefined || task.fd === undefined) throw new Error('Export task requires a staged file')
    writeApprovedEvents(task.plan, task.format, task.metadata, task.fd, approvedDeliverySelection(task.project, task.plan, task.pluginLiterals))
    return { artifactPath: task.file }
  }
  if (!task.options.snapshot || !task.options.includeEventIds) throw new Error('Export task requires an approved snapshot')
  if (task.kind === 'bundle') {
    if (task.approvedPlan) {
      const validation = validateExportSources(task.project, task.approvedPlan, task.pluginLiterals)
      if (!validation.ok) throw new Error(validation.error)
    }
    const artifactPath = exportBundle(task.engagementId, { ...task.options, pluginLiterals: task.pluginLiterals, sealWriter: env.sealWriter }).outDir
    if (exportAttachmentDigest(artifactPath, task.options.attachments ?? []) !== task.attachmentDigest) throw new Error('source-unavailable')
    if (!task.singleFile) return { artifactPath }
    writeRedlogFile(artifactPath, `${artifactPath}.redlog`)
    return { artifactPath: `${artifactPath}.redlog` }
  }
  const artifactPath = path.join(task.outDir, `redlog-${randomUUID()}.har`)
  if (!task.approvedPlan) throw new Error('HAR requires an approved plan')
  const { delivery: { kind: _kind, ...delivery }, chainHead, scopeVersion, request } = task.approvedPlan
  const prepared = approvedDeliverySelection(task.project, task.approvedPlan, task.pluginLiterals)
  const validation = validateExportSources(task.project, task.approvedPlan, task.pluginLiterals, prepared)
  if (!validation.ok) throw new Error(validation.error)
  writeApprovedHar(artifactPath, task.options, { ...delivery, basis: deliveryBasis({ chainHead: exportChainHead({ chainHead, request }), scopeVersion, includeOutOfScope: request.includeOutOfScope }) }, prepared.redact, task.approvedPlan.redactionPreview?.fields)
  return { artifactPath }
}
