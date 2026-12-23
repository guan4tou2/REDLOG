# Implementation Plan: Export Attachment Selection

## Canonical module interfaces

- `src/core/export-attachments.ts`: `attachmentListingFold()` (until
  2026-12-23 `listExportAttachments()`), one row per file, and
  `isAttachmentId()`. Since the 2026-12-03 amendment also
  `withheldAttachments()`, the one answer to which files belong to Events the
  export leaves out, and `withheldCastCount()`, which every caller asks so that
  a bare file name, a `casts/` id and a segment all read the same recording.
- `src/core/export-plan.ts`: `ExportRequest.excludeAttachments`, normalised
  (valid paths, sorted, unique); `attachmentCountsFold()` (until 2026-12-23
  `countExportAttachments`) honours it and reports `excludedByOperator`.
- `src/main/ipc/export-plan.ts`: resolve lists attachments; execute re-checks
  counts and passes the exclusions to `exportBundle`.
- `bundle-export`: skips excluded files; writes the manifest `attachments`
  section.
- `ExportMenu`: the per-file checkbox list.

## Constitution Check

- **V. Preview / Execute Consistency**: the exclusions are part of the request
  and the fingerprint; execute re-checks the counts.
- **II. Surface Truthfulness**: a cast is labelled by the targets it touched,
  never by the export's scope.
- **I. Evidence Integrity**: source files are never modified.
- **Domain**: `SPEC-export-event-selection.md` updated (T004).
