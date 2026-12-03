# Tasks: Export Attachment Selection

- [x] T001 Failing tests: listing and attribution rules (`export-attachments.test.ts`), request normalisation (`export-plan.test.ts`), IPC round trip excluding the A/B cast (`export-plan-ipc.test.ts`), preview list (`export-attachment-list.test.tsx`).
- [x] T002 `export-attachments.ts`; `excludeAttachments` in the request and the counts.
- [x] T003 IPC resolve/execute, bundle manifest, `ExportMenu` checkbox list, en + zh-TW copy.
- [x] T004 Domain contract: "Evidence Bundle attachments" in `docs/domain/SPEC-export-event-selection.md`.
- [x] T005 Full suite, typecheck, e2e in CI; verification.
- [x] T006 Amendment 2026-12-03 (FR-006): failing tests first (`export-attachments.test.ts`, `export-plan.test.ts`, `filtered-export.test.ts`, `export-attachment-list.test.tsx`); `withheldAttachments` and `withheldCastCount` in `export-attachments.ts`; the `contains-withheld` status in the listing, the counts, `validateExportSources`, the bundle writer and `ExportMenu`; en + zh-TW copy; domain contract; verification. After ruling 8 (same day): a cast follows the do-not-export mark only, `withheldAttachments` takes a reader and reads the screenshot rows alone when nothing is marked, a do-not-export screenshot is not counted as out of scope; failing tests first against the earlier state (`filtered-export.test.ts`, `bundle-export.test.ts`, `export-plan-single-pass.test.ts`).
