# Verification: Export Attachment Selection

## RED

Re-run on 2026-09-30 against `b325069^1` (main before PR #232), with the tests from
`b325069`:

- `test/export-attachments.test.ts`: `Cannot find module '../src/core/export-attachments'`.
- `test/export-attachment-list.test.tsx`: no `[data-testid="export-attachments"]`.
- `test/export-plan-ipc.test.ts`: 2 failed, "counts attachment files, missing
  refs and unattributed sidecars separately" and "lists a cross-target cast,
  and leaves it out of the bundle when the operator does".

## GREEN

- On main `2f995b4`: `export-attachments` 4, `export-attachment-list` 1,
  `export-plan-ipc` and `export-plan` pass.
- Full vitest 2862 pass. The 5 failing files are environment-only and fail on
  main alike: the three node-pty suites and the two Python cffi verifier tests.
- Typecheck, `verify:architecture` and `verify:specs` pass. CI on PR #232:
  unit (ubuntu, windows) and e2e green.

## Amendment 2026-12-03 — an attachment follows its Events (FR-006, SC-002)

### RED

Run on 2026-12-03 in a clean worktree of main `b296255f`, with this change's
test files copied in and `build:export-worker` rebuilt: 7 files, 35 failed and
112 passed.

- `test/export-attachments.test.ts`: 22 failed. The 19 cases of "attachments
  follow the rows an export leaves out (FR-046)" and the 3 of
  `withheldCastCount`.
- `test/export-plan.test.ts`: "counts neither a recording that holds a withheld
  row nor a withheld screenshot".
- `test/filtered-export.test.ts`: 9 failed. The recording and the screenshot of
  a marked row on the planned path and on the direct path, the body of a marked
  row on the direct path (masking off, and no scope at all), the recording whose
  own session row is marked, the refusal when a mark lands inside a recording
  the plan included, the count of marked commands in a terminal that also ran a
  personal-domain command, and both arrangements of a pane with two recordings.
- `test/bundle-export.test.ts`: the direct path copies a marked screenshot.
- `test/export-attachment-list.test.tsx`: the row is not shown unticked and
  disabled with its count.
- `test/export-plan-single-pass.test.ts`: the new case. It fails on main for a
  reason that is not a defect there: main never walks the snapshot for this, so
  the case's first half (a plan with marks makes no filtered read) is false.
- `test/export-plan-golden.test.ts`: passes, 27 cases. The golden fixture is
  the one on main.

Four new cases pass on main and are kept as guards. "lists the body of a marked
row nowhere, and keeps one another delivered row still refs" is the planned
path, which already followed the row. "does not declare a recording a bounded
export never listed" failed against an earlier draft of this change, which
named every withheld recording in every manifest. "refuses … when a mark lands
inside an approved recording" is refused on main by the older check on the
selected rows. "carries the recording of a terminal that also ran a command on
a personal domain" is what main does; it failed against the first three rounds
of this change (below).

### RED against the first three rounds (ruling 8)

The first commit on the branch (`3e47b569`) also held a recording back for a
command on a personal domain. The test files as they stood after the fourth
round, against that commit's source: 20 failed. The ones that state the
difference:

- `test/filtered-export.test.ts`: in a default-config project, a terminal with
  one `client.example` command and one `curl http://127.0.0.1:8000/admin` had
  its recording listed `contains-withheld` (expected `included`); with one
  mark added, the count read 2 (expected 1).
- `test/bundle-export.test.ts`: `excludedOutOfScope` read 2 for one
  do-not-export screenshot and one personal-domain screenshot (expected 1).
- `test/export-plan-single-pass.test.ts`: a plan with no marks made no
  screenshot-filtered read; it walked the whole snapshot.

The other 16 are `test/export-attachments.test.ts` and the listing text, which
fail there on the reader signature and the reworded status.

### RED against the fourth round (attribution)

A second independent read found that a marked row with no `io.ref` was looked
up by terminal, last one read wins, and a pane can have two recordings in one
project. The round-5 test files against the fourth round's source
(`6bccea2a`): 4 failed.

- `test/export-attachments.test.ts`: a marked row stamped with the first
  recording's id was counted for the other recording; a row with no recording
  id, and one whose id no session row names, held back one recording of the
  pane instead of both.
- `test/filtered-export.test.ts`: with the mark in the pane's newer recording,
  that recording was listed `included` and the older one `contains-withheld`.
  The snapshot is walked newest first, so the lookup landed on the oldest
  recording; the same case with the mark in the older recording passed by
  accident and is kept as a guard.

The reworked precedence case ("a marked screenshot and a personal-domain one,
each for its own reason") passes on that source, as it should: the line it
exercises was right. With the left operand of that line removed it fails in
the personal-first order.

### GREEN

- The seven files plus `export-attachment-freeze`, `artifacts`,
  `locale-free-evidence`, `ui-copy` and `test/kinds/`: 21 files, 480 tests
  pass (116 expected failures, all in `test/kinds/`).
- The 12 other test files that call `exportBundle(` directly: 163 tests pass.
- The tree-scanning set: 131 files pass, 5 skipped as they are locally.
- `test/kinds/kind-literal-ratchet` counts 276 `agentType` comparisons against
  275 on main. The new one is `withheldAttachments` telling a screenshot row
  from a command that carries a `filename`. The baseline is 276 and the test
  file says why: sharing the listing's comparison would move the word out of
  the function golden table #25 reads.
- `typecheck`, `verify:specs`, `verify:architecture` and `verify:i18n` pass.
- The plan golden fixture does not move. An earlier state of this record said
  it moved for five bundle cases because the fixture's two recordings "hold
  marked commands". They do not: its two marked commands are in terminals with
  no recording. The recordings were held back for commands on `personal.test`,
  which ruling 8 undid.
- Cost, measured: resolving a whole-project bundle plan at 50,000 rows in a
  default-config project with no marks, 15 runs each, interleaved, on a busy
  machine. main: 2957–3514 ms, median 3088. This change: 2951–3391 ms, median
  3143. The ranges overlap. The first three rounds measured 3177–3521 ms, of
  which 283–325 ms was the extra walk.

Not covered by a test: a delivered row whose stored data cannot be read. The
schema's JSON indexes refuse such a row, so the fixture cannot be built. The
body rule does not consult it: a body no delivered row references is not
copied.

Not run locally: the full suite and e2e.

## Operational Verification

Risk surface: none

Not required: export runs on local files already recorded; the IPC round trip
exercises the real bundle writer against a temporary project.

## Release Impact

| | |
|---|---|
| User-visible | yes |
| Breaking | no |
| Packaging affected | no |
| CHANGELOG updated | yes |
| Upgrade note required | no |
| Packaged smoke required | no |

## Gates

| Gate | Result | Date |
|------|--------|------|
| Clarify | no open questions; the one decision (a cross-target cast is labelled, never trimmed) is FR-002 | 2026-09-30 |
| Checklist | `checklists/requirements.md`: 5 items, all pass | 2026-09-30 |
| Analyze | 1 finding fixed: the domain contract did not mention attachments or exclusions (T004) | 2026-09-30 |
| Converge | 0 findings | 2026-09-30 |
