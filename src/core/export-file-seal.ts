import { writeExportSeal } from './bundle-export'
import { deliveryRecord } from './delivery/record'
import { SEAL_SUBTYPE, SEAL_VERSION } from './evidence-rules'
import type { ExportPlan } from './export-plan'

/** The chained record of a json, ndjson, timeline or HAR export (Spec 077 ruling
 *  25): one `system:export_sealed` row, written when the file is complete and
 *  has passed its completion checks, and before it is published.
 *
 *  The row carries no bundle field (`bundleVersion`, `manifestSha256`, `events`):
 *  a file has no manifest and no chain of its own to commit to. What it says is
 *  `delivery`, FR-113's record, with the SHA-256 of the file that is about to be
 *  published. `exportId` is the plan's id, the same one the file's own metadata
 *  and its sidecar manifest name.
 *
 *  The description is counts only. It throws, like `writeExportSeal`, rather
 *  than let a file leave unrecorded. */
export function sealExportedFile(engagementId: string, plan: ExportPlan, artifactSha256: string): void {
  const { delivery } = plan
  const withheld = delivery.withheld.operatorExcluded + delivery.withheld.outOfScope + delivery.withheld.unanswered + delivery.withheld.cleared
  writeExportSeal(engagementId, {
    subtype: SEAL_SUBTYPE,
    sealVersion: SEAL_VERSION,
    exportId: plan.id,
    delivery: deliveryRecord(
      { exportId: plan.id, at: new Date().toISOString(), format: plan.request.format, destination: 'folder', artifactSha256 },
      { chainHead: plan.chainHead, includeOutOfScope: plan.request.includeOutOfScope },
      delivery
    ),
    description: `export sealed: ${plan.request.format} file, ${delivery.delivered} row(s) delivered, ${withheld} withheld`
  })
}
