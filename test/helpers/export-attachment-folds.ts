import { attachmentListingFold, type AttachmentListingOptions, type ExportAttachment } from '../../src/core/export-attachments'
import { attachmentCountsFold, type ExportAttachmentCounts } from '../../src/core/export-plan'
import type { RedLogEvent } from '../../src/core/types'

// The attachment listing and its counts over a whole list of Events, fed the
// way `buildExportPlan` feeds the folds: a whole project is its own context
// (each Event is selected and context at once), and with a `context` the
// selection and the snapshot are two separate reads.

/** Every file the bundle would carry for these (already approved) events. */
export function listExportAttachments(
  projectDir: string,
  events: Iterable<RedLogEvent>,
  options: AttachmentListingOptions & { context?: Iterable<RedLogEvent> } = {}
): ExportAttachment[] {
  const fold = attachmentListingFold()
  if (options.context) {
    for (const event of events) fold.add(event)
    for (const event of options.context) fold.addContext(event)
  } else {
    for (const event of events) { fold.add(event); fold.addContext(event) }
  }
  return fold.done(projectDir, options)
}

export function countExportAttachments(
  projectDir: string,
  events: Iterable<RedLogEvent>,
  options: Parameters<ReturnType<typeof attachmentCountsFold>['done']>[1] = {}
): ExportAttachmentCounts {
  const fold = attachmentCountsFold()
  for (const event of events) fold.add(event)
  return fold.done(projectDir, options)
}
