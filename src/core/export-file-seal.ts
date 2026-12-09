import { writeExportSeal } from './bundle-export'
import type { DeliverySummary } from './delivery/deliver'
import { deliveryRecord, type ChainHead, type DeliveryDestination } from './delivery/record'
import { SEAL_SUBTYPE, SEAL_VERSION } from './evidence-rules'

/** What a file export's record says about the file, besides the delivery's own
 *  halves: which export it was, what format, where it went, and the SHA-256 of
 *  the file as it was written. */
export interface SealedFile {
  exportId: string
  format: string
  destination: DeliveryDestination
  artifactSha256: string
}

/** The chained record of a json, ndjson, timeline or HAR export (Spec 077 ruling
 *  25), and of the HAR `GET /api/export/har` answers with (ruling 29): one
 *  `system:export_sealed` row, written when the file is complete and has passed
 *  its completion checks, and before it is published or sent.
 *
 *  The row carries no bundle field (`bundleVersion`, `manifestSha256`, `events`):
 *  a file has no manifest and no chain of its own to commit to. What it says is
 *  `delivery`, FR-113's record, with the SHA-256 of the file that is about to
 *  leave. `exportId` is the plan's id for a planned export, the same one the
 *  file's own metadata and its sidecar manifest name.
 *
 *  The description is counts only. It throws, like `writeExportSeal`, rather
 *  than let a file leave unrecorded. */
export function sealExportedFile(
  engagementId: string,
  file: SealedFile,
  loaded: { chainHead: ChainHead | null; includeOutOfScope: boolean },
  summary: DeliverySummary
): void {
  const withheld = summary.withheld.operatorExcluded + summary.withheld.outOfScope + summary.withheld.unanswered + summary.withheld.cleared
  writeExportSeal(engagementId, {
    subtype: SEAL_SUBTYPE,
    sealVersion: SEAL_VERSION,
    exportId: file.exportId,
    delivery: deliveryRecord(
      { exportId: file.exportId, at: new Date().toISOString(), format: file.format, destination: file.destination, artifactSha256: file.artifactSha256 },
      loaded,
      summary
    ),
    description: `export sealed: ${file.format} file, ${summary.delivered} row(s) delivered, ${withheld} withheld`
  })
}
