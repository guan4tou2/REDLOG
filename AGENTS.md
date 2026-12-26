# Agent instructions

`CLAUDE.md` remains the source of truth for verification, e2e and git workflow.
The rules below are additional and apply to every agent working in this repo.

## Which document is authoritative

- Product principles: `docs/design/DESIGN-PRINCIPLES.md`.
- Global UI/UX rules, controls and copy, and confirmed design decisions
  (appendix UX-001…): `docs/UIUX-STANDARD.md`. It is the only global UI/UX
  standard; do not start a second one.
- `DESIGN.md` at the repository root is a digest of that standard in the
  [DESIGN.md format](https://github.com/google-labs-code/design.md), for people
  and agents about to change a screen. It is not a second standard: a new rule
  goes in `UIUX-STANDARD.md` and the digest follows. Where the two disagree the
  standard holds, and the difference is reported. Its tokens are checked against
  the stylesheet by `test/design-md.test.ts`; change both together.
- A feature's requirements and acceptance: its `specs/NNN-*/`. Technical and
  data contracts: `docs/design/DESIGN-*.md`.
- `docs/archive/` and `docs/records/` (which holds the dated audits, rechecks and
  plans) are history, not a basis for current design. A document headed
  `ARCHIVED — NOT AUTHORITATIVE` is never a source.
- Design decisions go in `UIUX-STANDARD.md`; implementation detail goes in the
  spec. A finished audit is closed or deleted, not kept as a standing document.
- If the standard and the code disagree, report the difference; do not decide on
  your own that either one is right.
- A dated audit note inside `UIUX-STANDARD.md` records that day, not the code
  now. Check it against the current code before citing it or opening an issue
  from it. A note there that the terminal font shortcuts were unbound outlived
  the fix and was filed as a new defect.

## Before you change or add something

- Before you change a module listed in `docs/postmortems/README.md`, read its
  postmortem. Each one names the regression that module has had and the test or
  gate that now catches it.
- Every feature serves "records completely" or "no manual notes" (owner,
  2026-12-25). Do not build anything that serves neither. Do not add a
  top-level page or a settings page.
- The cut list is `docs/records/2026-12-24/MASTER-BACKLOG.md` §三. Items there
  marked as cut are not planned; do not start them. Items marked as deferred
  wait for v1.0+.

## Carrying a task through verification

- For multi-step work, name the observable result that will confirm success
  before you start. Use the relevant spec and the checks in `CLAUDE.md`.
  For a UI change, exercise the affected workflow through its final state.
- When feedback or a failed check challenges an assumption, inspect the evidence.
  Correct mistakes, explain conclusions that still hold, and try another approach
  within scope when the first one fails. Finish independent work while blocked.
  Ask before substituting a different deliverable.
- While working, report a finding that could change the plan, or a blocker, when it
  happens.
- On long tasks, carry the goal, constraints, verified results and next check
  across context compaction. Apply mid-task guidance to the remaining work.
  If persistent reasoning is active, use the deadline reported by the runtime.
  Tool waits count toward it. New guidance and compaction do not extend it.
- Stop when the requested outcome is verified. If time runs out or a blocker
  remains, report what passed, what is still unverified, why, and the next
  concrete step. Write handoffs for the recipient and omit internal notes.

## UI: let the layout explain

Avoid unnecessary secondary labels and descriptions.
Let the layout do the explaining.
請謹慎使用程式碼。

- Do not add a subtitle, helper line, caption, tooltip or info box when the
  heading, control or layout already makes the meaning clear.
- Do not restate the page title in a description. No slogans, marketing copy or
  "how to use this screen" paragraphs.
- Prefer hierarchy, spacing, grouping and state (selected, disabled, empty,
  loading) over prose.
- Do not default to the "icon + title + description + card" stack. A
  description is justified only when it carries information the title cannot.
- No section heading for a single item, and no card, border or divider added
  only to compensate for weak grouping.
- Keep accessible names (`aria-label`, `sr-only`) when visible copy is removed.
- Keep short, specific copy for errors, destructive confirmations, security
  boundaries and empty states. Deleting a required warning is not simplification.
- When in doubt, remove the text and check whether the screen still reads.

`docs/UIUX-STANDARD.md` §25.2 is the necessity test; the same file
holds the empty-state and settings conventions.

§26 of that file is a hard constraint set by the owner and outranks the rest:
cut features before cutting copy; one primary action per page with every
secondary entry collapsed; the first screen must be understood within three
seconds; one implementation per concept; UX first, then DX and AX. Before
adding a string, control, setting or page, ask whether the feature is needed at
all.

`test/ui-copy.test.ts` is the mechanical half of this rule and runs in CI. It
fails on: the same explanation stored under two keys, a descriptive key nothing
renders, a hint that only repeats its label, a tooltip that repeats the visible
text beside it, and a helper line over three sentences without being on its
allow-list of warnings. It runs against both locales. It cannot judge whether a
sentence is *worth* saying — that is §25.2's four questions — so it only catches
the shapes that are never right. If it fails, fix the copy; do not add to the
allow-list unless the string states a consequence the operator must know before
acting.

The same file records which layout patterns were measured and ruled out (nested
cards, heading-plus-repeating-paragraph, icon buttons whose tooltip is their
label), so that ground is not re-dug. Do not add a layout gate without checking
that list first: each candidate there was inspected and found legitimate.

`請謹慎使用程式碼` also applies to implementation: make the smallest change that
satisfies the behaviour. Do not add components, props, state or dependencies
whose only purpose is to render copy that should not exist.

## Launching Electron from an agent sandbox

Electron cannot start inside Codex/ChatGPT's Seatbelt sandbox. `NSApplication`
initialization reaches `_RegisterApplication`, which aborts with SIGABRT before
`out/main/index.js` runs.

Any command that launches the Electron GUI — `npm run dev`, `npm run e2e`,
`npx playwright test`, or the `Electron.app` binary directly — must run with
`sandbox_permissions: "require_escalated"` when invoked by Codex. Treat the
resulting crash report as an environment failure, not an app bug.

A normal Terminal session needs no special flag. Do not switch the global
sandbox to `danger-full-access` to work around this.

## Creating a worktree from an agent sandbox

Claude Code's sandbox can hold `.claude/agents/` read-only. `git worktree add`
then stops with `unable to create file .claude/agents/…: Operation not
permitted` and `Could not reset index file`, and leaves the new branch behind
without a worktree. Do not retry it, and do not clean up under `.git`. Ask the
owner to run the command in a normal terminal, then work in that worktree.

## Commits

Every commit in this repository is authored and committed by the owner's git
identity, and its message carries no `Co-Authored-By:` line for any tool. The
contributor list is `guan4tou2` alone; `CLAUDE.md` §"Commit authorship" says why
and what else follows from it.

## Changelog

A PR adds its entry as a new file, `changelog.d/<branch-or-issue>.md`, and does
not edit `CHANGELOG.md`. Each edit there made every other open PR conflict on
the next merge. `changelog.d/README.md` has the format; `npm run changelog:fold`
moves the fragments into Unreleased when a release is cut.
