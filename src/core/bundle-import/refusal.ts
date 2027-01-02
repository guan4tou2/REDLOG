// C3.2(a), issue #315 revision 3: importing someone else's bundle for a
// read-only view. A bundle is hostile input. Every way the import refuses one
// is a named reason, so the operator (and a test) can tell which rule held.

/** The import's stages, in order. A refusal names the one it happened in. */
export type ImportStage = 'stage' | 'verify' | 'build' | 'recheck'

export const REFUSAL_REASONS = Object.freeze([
  // The copy into staging (gap 1).
  'not-a-folder', 'link', 'hard-link', 'not-a-file', 'name', 'name-collision',
  'too-many-files', 'too-large', 'too-deep', 'no-space', 'source-changed', 'other-volume',
  // Extracting a single-file bundle (archive.ts).
  'archive', 'expansion',
  // The verifier's verdict, and what is checked around it (B1).
  'version', 'manifest-path', 'verify-failed', 'not-utf8', 'not-canonical',
  'too-many-rows', 'line-too-long', 'json-too-deep', 'unknown-column',
  // The database built from it (B2).
  'recheck-mismatch'
] as const)

export type RefusalReason = typeof REFUSAL_REASONS[number]

export class ImportRefused extends Error {
  readonly stage: ImportStage
  readonly reason: RefusalReason
  /** What the rule found, with every part that comes from the bundle passed
   *  through bundleText (gap 5). */
  readonly detail: string
  constructor(stage: ImportStage, reason: RefusalReason, detail: string) {
    super(`${stage}: ${reason}: ${detail}`)
    this.name = 'ImportRefused'
    this.stage = stage
    this.reason = reason
    this.detail = detail
  }
}
