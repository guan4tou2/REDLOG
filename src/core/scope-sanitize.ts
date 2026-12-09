// The scope an export is judged by, as the callers hand it over.
//
// This file used to hold the scope-aware export masking (a denylist of `data`
// fields rewritten for out-of-scope and unclassified rows). Spec 077 plan P12
// deleted it: an out-of-scope row is withheld, not masked, and a row that cannot
// be placed is a question for the operator (R9). `deliver` decides both; see
// `src/core/delivery/`.

export interface ScopeForSanitize {
  targets: string[]
  /** Explicit excludes always count as out of scope. Optional. */
  excludeTargets?: string[]
  /** Personal/local traffic: matched rows are DROPPED entirely on export
   *  (not masked). Same syntax as excludeTargets. Optional. */
  personalDomains?: string[]
}
