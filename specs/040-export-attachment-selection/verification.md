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

Run on 2026-12-03 in a clean worktree of main `77ed019b`, with this change's
test files and golden fixture copied in and `build:export-worker` rebuilt:
7 files, 28 failed and 106 passed.

- `test/export-attachments.test.ts`: 15 failed. The 12 cases of "attachments
  follow the rows an export leaves out (FR-046)" and the 3 of
  `withheldCastCount`.
- `test/export-plan.test.ts`: "counts neither a recording that holds a withheld
  row nor a withheld screenshot".
- `test/export-plan-golden.test.ts`: the five bundle cases. The fixture's two
  recordings each hold marked commands.
- `test/filtered-export.test.ts`: 6 failed. The recording and the screenshot of
  a marked row on the planned path and on the direct path, the body of a marked
  row on the direct path (masking off, and no scope at all), the recording whose
  own session row is marked, and the refusal when a mark lands inside a
  recording the plan included.
- `test/export-attachment-list.test.tsx`: the row is not shown unticked and
  disabled with its count.

Two new cases pass on main and are kept as guards. "does not declare a
recording a bounded export never listed" failed against an earlier draft of
this change, which named every withheld recording in every manifest. "refuses …
when a mark lands inside an approved recording" is refused on main by the
older check on the selected rows.

### GREEN

- The same seven files plus `export-attachment-freeze`, `kinds/golden`,
  `artifacts` and `locale-free-evidence`: 11 files, 191 tests pass.
- The 12 other test files that call `exportBundle(` directly: 163 tests pass.
- The tree-scanning set found one thing: `test/kinds/kind-literal-ratchet`
  counted 276 `agentType` comparisons against a baseline of 275. The new one
  is `withheldAttachments` telling a screenshot row from a command that carries
  a `filename`. The baseline is raised to 276 and the test file says why:
  sharing the listing's comparison would move the word out of the function
  golden table #25 reads.
- `typecheck`, `verify:specs`, `verify:architecture` and `verify:i18n` pass.
- The golden fixture moved for the five bundle cases only: its two recordings
  are no longer counted as included (`bundle-all` 9 to 7, `bundle-session` 1 to
  0). The selected Events and their digest are unchanged in every case.

Not covered by a test: a delivered row whose stored data cannot be read. The
schema's JSON indexes refuse such a row, so the fixture cannot be built. The
body rule does not consult it: a body no delivered row references is not
copied.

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
