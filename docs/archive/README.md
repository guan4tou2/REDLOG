# Archive

目前執行順序見 [工作計畫](../WORK-PLAN.md)，正式 feature 狀態見 [Spec 索引](../../specs/README.md)。當次實測與尚有驗收用途的日期紀錄放 [records/](../records/README.md)，不因搬檔視為撤回需求。

Design documents that were written but whose subject was **never built**, or
was built in a different shape than described. They are kept because the
reasoning is worth reading in the form it was argued; they are moved here so
that nobody plans from them as if they described the code.

Moved 2026-09-06 and 2026-09-23. Nothing in `src/` cites any of these by path.

| Page | What it is | Status |
|---|---|---|
| [Decomposition method](DECOMPOSITION-METHOD.md) | How to decompose a subsystem into a provably complete set of roles | Method only; applications below |
| [Decomposition backlog](DECOMPOSITION-BACKLOG.md) | Gaps the decompositions named | Open, unowned |
| [Capture source taxonomy](CAPTURE-SOURCE-TAXONOMY.md) | 17 capture sources, four-gate lifecycle | Partly reflected in `capture-health.ts`; the table is a proposal |
| [Detector roles](DETECTOR-ROLES.md) · [Plugin roles](PLUGIN-ROLES.md) · [Event type vocabulary](EVENT-TYPE-VOCABULARY.md) | Member catalogues | Catalogues, not code |
| [Control plane faces](CONTROL-PLANE-FACES.md) · [Delivery targets](DELIVERY-TARGETS.md) · [Off-chain content stores](OFF-CHAIN-CONTENT-STORES.md) · [Timeline elements](TIMELINE-ELEMENTS.md) | Surface catalogues | Catalogues, not code |
| [I/O sidecar](SPEC-IO-SIDECAR.md) | Spec | Unbuilt — the shipped `io` field on `command_end` is narrower |
| [Scope-aware lifecycle](SPEC-SCOPE-AWARE-LIFECYCLE.md) | Spec | Unbuilt (its "shipped" claim was corrected 2026-09-04) |
| [Timeline axis](SPEC-TIMELINE-AXIS.md) | Spec | Unbuilt; idle-gap compression shipped in a different shape |
| [AI-era plugins](SPEC-AI-ERA-PLUGINS.md) | Spec | Gap 2 (C2 tailers) shipped as the bundled `plugins/c2-tailers` pack; the rest unbuilt |

### Moved 2026-09-23 — planning snapshots

Superseded by [`specs/`](../../specs/) as the place work is planned, or
describing code that has since changed.

| Page | What it is | Status |
|---|---|---|
| [Roadmap](ROADMAP.md) | Release roadmap v0.9.4 → v1.0 (2026-08-08) | Stale status snapshot; positioning lives in [PRODUCT-POSITIONING](../PRODUCT-POSITIONING.md), work in `specs/` |
| [Handover 2026-09](HANDOVER-2026-09.md) | Handover after PRs #25–#33 (v0.14.3) | Open items mostly closed since; its codebase traps moved to [ARCHITECTURE](../ARCHITECTURE.md) |
| [完善需求 PRD](PRD-COMPLETION.md) | Completion PRD, milestones M1–M4 (2026-09-06) | Mostly delivered; requirement intake moved to `specs/` |
| [Timeline UX deep-dive](UX-TIMELINE-2026-08.md) | Why the timeline feels complex (v0.11.5) | Analysis of a since-refactored component; its plan unbuilt |
| [UX backlog tickets](UX-BACKLOG-TICKETS.md) | Ticket specs F1–F7, T1–T6 (v0.11.6) | Some shipped in other shapes (sidebar order is now fixed, not draggable); T1–T3 unbuilt; status marks stale |
| [Timeline interaction redesign](DESIGN-TIMELINE-INTERACTION.md) | T1–T3 legend / wheel-mode / active-modes draft | Unbuilt |
| [Capture onboarding requirements](DEV-REQUIREMENTS-capture-onboarding.md) | Capture Readiness spec + TDD worked example | Shipped as `lib/captureReadiness.ts`; process superseded by `specs/` |
| [Timeline I/O visibility](timeline-io-visibility.md) | I/O visibility design note (v0.9.6) | T2–T6 shipped; T1 sidecar unbuilt (see [I/O sidecar](SPEC-IO-SIDECAR.md)) |
| [Design-system refactor](DESIGN-SYSTEM-REFACTOR.md) | Four-phase visual-system plan (2026-08-20) | Largely executed; the standard is [UIUX-STANDARD](../UIUX-STANDARD.md) |

Still live, and deliberately **not** archived: [`ALERT-ROLES.md`](../ALERT-ROLES.md)
(cited by `src/core/alert/`), [`DESIGN-PRINCIPLES.md`](../design/DESIGN-PRINCIPLES.md)
(§1 removed 2026-12-25, the rest in force) and [`TESTING.md`](../TESTING.md).

### Archived 2026-10-16 — historical test inventory

[The former test/config matrix](TEST-MATRIX-2026-10-16.md) preserves the old
Part 1–6 and G-* audit references. Its listed gaps are historical; current test
commands and coverage owners are in [Testing](../TESTING.md).

### Archived 2026-11-11 — design backlog

[Open items design](DESIGN-OPEN-ITEMS.md) (2026-09-06) is a backlog its own
last section marks empty; it is kept for its reasoning. What is next lives in
[WORK-PLAN](../WORK-PLAN.md) and the [Spec index](../../specs/README.md).
`src/` and `test/` comments still cite its §2 by its new path.

### Archived 2026-12-10 — superseded UI rules

[控制項與文案](UIUX-CONTROLS-AND-COPY.md) (2026-09-29) was merged into
[UIUX-STANDARD](../UIUX-STANDARD.md) §25 on 2026-11-07 and marked superseded;
the rules in force are that section. It is kept for its item-by-item control
inventory and its before-and-after copy examples. One `src/` comment still
cites its §5 by its new path.

### Archived 2026-12-22 — design project sync

[Design project sync](design-project-sync.md) mirrors `github.md` in the Claude
Design project and maps each design screen to the repository files it was drawn
from. Its last sync is 2026-09-09: the paths, line numbers and several IPC
channels it lists are gone. [UIUX-STANDARD](../UIUX-STANDARD.md) still cites its
2026-09-04 and 2026-09-09 entries for why two decisions were taken.

### Archived 2026-12-25 — superseded UI design drafts

Moved from `docs/design/` by [MASTER-BACKLOG](../records/2026-12-24/MASTER-BACKLOG.md)
T0.5. The rules in force are [UIUX-STANDARD](../UIUX-STANDARD.md) and, for the
workspace layout and acceptance, [Spec 064](../../specs/064-recording-first-workspace/ux-contract.md).
Both files were moved unchanged except for their three header lines.

| Page | What it is | Status |
|---|---|---|
| [Stitch 整合設計](UIUX-STITCH-DESIGN.md) | Cross-page decisions and React integration contract, 2026-11-06 snapshot | Its confirmed decisions are rows UX-001, UX-002, UX-005, UX-006 and UX-008 of the standard's decision appendix. It still describes the Bookmarks page (removed 2026-12-06) and pivot rows (replaced by tunnel intervals, #243–#253). 2026-12-25 owner ruling supersedes 85: STITCH archived; UIUX-STANDARD and the Spec 064 ux-contract hold its decisions ([ruling 85](../records/2026-12-10/DECISIONS.md#32-stitch-整合設計草稿) of 2026-12-10 had kept it in `design/`) |
| [Forensic Editorial](UIUX-FORENSIC-EDITORIAL.md) | Whole-product visual foundation and per-page acceptance matrix, 2026-10-26 | Its own header defers to Spec 064. The Obsidian Red palette stayed a candidate (it measured below the contrast rule). The matrix is all NOT RUN; Spec 062 T091 and T092 are still open and cite this file by its new path |
