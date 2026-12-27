// What each export format can do (docs/domain/SPEC-export-event-selection.md).
// The plan resolver refuses a request a format cannot honour; the export menu
// reads the same table so it does not offer that request in the first place.
//
// No imports: the renderer bundles this file.

export type ExportFormat = 'json' | 'ndjson' | 'bundle' | 'har' | 'timeline' | 'markdown'

export interface ExportCapabilities {
  snapshot: boolean
  boundedSubset: boolean
  piiScrubbing: boolean
  attachments: boolean
}

const CAPABILITIES: Record<ExportFormat, ExportCapabilities> = {
  json: { snapshot: true, boundedSubset: true, piiScrubbing: true, attachments: false },
  ndjson: { snapshot: true, boundedSubset: true, piiScrubbing: true, attachments: false },
  bundle: { snapshot: true, boundedSubset: true, piiScrubbing: false, attachments: true },
  har: { snapshot: true, boundedSubset: true, piiScrubbing: true, attachments: false },
  timeline: { snapshot: true, boundedSubset: true, piiScrubbing: true, attachments: false },
  // One AI session in a reading of its transcript (C3.3a), the cleanup list
  // (Spec 081), or the events picked by hand or a selection (C3.4); the plan
  // refuses any other subset.
  markdown: { snapshot: true, boundedSubset: true, piiScrubbing: true, attachments: false }
}

export function isExportFormat(format: string): format is ExportFormat {
  return Object.hasOwn(CAPABILITIES, format)
}

export function capabilitiesFor(format: ExportFormat): ExportCapabilities {
  return { ...CAPABILITIES[format] }
}
