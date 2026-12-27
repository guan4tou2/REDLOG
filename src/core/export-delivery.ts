import type { ExportCounts } from './export-plan'

/** Delivery metadata, not evidence or a reusable export selection. */
export interface ExportDelivery {
  artifactPath: string
  format: 'json' | 'ndjson' | 'bundle' | 'har' | 'timeline' | 'markdown'
  completedAt: number
  counts?: Pick<ExportCounts, 'included' | 'operatorExcluded' | 'outOfScope' | 'includedOutOfScope' | 'unanswered' | 'cleared' | 'exchanges' | 'attachmentsIncluded'>
  availability: 'available' | 'missing' | 'unavailable'
}
