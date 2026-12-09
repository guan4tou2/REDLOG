# Feature Specification: Export Attachment Selection

**Feature Branch**: `claude/review-issue-8gg2w7` (PR #232)
**Created**: 2026-09-30
**Status**: Verified
**Input**: #222. The evidence-bundle preview gave counts only. The operator
could not see which cast or screenshot was about to leave, or drop the
recording that held another target's session.

> Written after the change merged. The behaviour, tests and code already existed; the RED record below re-ran this feature's tests against the commit before it on 2026-09-30.

Domain contract: `docs/domain/SPEC-export-event-selection.md`, section
"Evidence Bundle attachments".

## User Scenarios & Testing

### User Story 1 - See every file the bundle will carry (Priority: P1)

**Independent Test**: Resolve a bundle plan for a project with screenshots,
a cast that touched targets A and B, and an HTTP body. The preview lists one
row per file with its kind, size, targets and attribution; the A/B cast reads
as cross-target.

### User Story 2 - Leave a file out (Priority: P1)

**Independent Test**: Untick the A/B cast. The plan resolves again and its
fingerprint changes. The executed bundle does not contain the cast, the
manifest records it as excluded by the operator, and the file on disk is
unchanged.

### Edge Cases

- A missing file or one dropped by scope masking is listed but cannot be
  ticked.
- An exclusion naming something that is not a bundle path is ignored, not
  trusted.

## Requirements

- **FR-001**: The bundle preview MUST list every attachment file with its
  kind, size, targets and attribution (`target`, `cross-target`,
  `unattributed`).
- **FR-002**: A cast MUST NOT be trimmed or labelled by the export's scope; a
  cast that touched several targets MUST read as cross-target.
- **FR-003**: The operator's exclusions MUST be part of the export request, so
  the plan fingerprint covers them, and execution MUST re-check the counts
  with them applied.
- **FR-004**: The manifest MUST record how many files the operator excluded
  and, for each included cast, its targets and attribution.
- **FR-005**: Export MUST NOT modify any source file.

## Success Criteria

- **SC-001**: The listing rules, request normalisation, an IPC round trip
  excluding the A/B cast, and the preview UI are each covered by a test that
  failed before the change.

## Amendment 2026-12-03: an attachment follows its Events

Three owner rulings (`docs/records/2026-12-03/DECISIONS.md` §1, rulings 1 and
3; §7, ruling 8) build Spec 077 FR-046 ahead of the rest of that spec.

An export leaves an Event out when the operator marked it do-not-export or its
target is a personal domain. Those Events left the bundle's rows and their
files stayed behind them. The recording of the terminal a marked command was
typed in travelled whole. So did the body of a marked HTTP row, when the bundle
was written without a preview and with scope masking off.

- **FR-006**: An attachment MUST follow the Events an export leaves out, on
  every path that writes a bundle.
  - A cast that holds a do-not-export command MUST be left out whole. FR-002
    stands: a cast is never trimmed. A recording written as several segment
    files answers as one recording.
  - A command on a personal domain MUST NOT hold its cast back (ruling 8). Its
    row is left out and the recording travels, as before this amendment. The
    default personal domains are loopback, so the other reading would take the
    whole recording from any terminal that reached a tunnel on `127.0.0.1`.
  - The preview MUST list a held-back cast as `contains-withheld` with the
    number of do-not-export commands, and the operator MUST NOT be able to tick
    it back in. The way back is at the Event: remove its mark. There is no
    per-export override.
  - The manifest MUST declare such a cast in `omittedAttachments` with the
    reason `contains-withheld` when the bundle would otherwise have carried or
    listed it. A bounded export does not name a recording it never listed.
  - A screenshot whose own Event is left out MUST NOT be listed or copied:
    marked do-not-export (new), or on a personal domain (as before).
  - An HTTP body that no delivered Event references MUST NOT be copied, with or
    without scope masking.
  - Execution MUST refuse, as `policy-changed` / `do-not-export`, a plan whose
    approved cast came to hold a do-not-export command after the preview.
  - One function, `withheldAttachments`, answers "which files belong to
    Events the export leaves out" for the listing, the counts, validation and
    the bundle writer.

Edge cases:

- A mark on a command the selection never reached still holds its recording
  back: the recording contains that command.
- A command's output rows share its `command_id` and count as one command.
- A marked command that carries a `filename` is a command, not a screenshot of
  that name.
- A recording that holds one marked command and one personal-domain command
  counts one.
- A marked row is attributed to the recording it was typed into: by `io.ref`,
  else by `recordingId` (every built-in-terminal command row carries one), else
  by its terminal. A pane is recorded again after a project switch and back, so
  one terminal can have several recordings in a project; a marked row that
  names neither a file nor a recording holds all of that pane's recordings
  back.
- A do-not-export screenshot is left out with that reason. It is not counted
  under `attachmentScopePolicy.screenshots.excludedOutOfScope`, which keeps
  counting personal-domain and out-of-scope screenshots as before.
- Cost. With no marks the Events are not walked: only the screenshot rows are
  read, as before, and only when a personal domain is configured (the default).
  With neither, nothing is read. One mark costs one walk of the snapshot per
  plan.

- **SC-002**: The withheld-attachment rule, the listing status, the counts, the
  refusal, the bounded and whole-project manifests, the direct-path body rule
  and the default-project loopback case are each covered by a test that failed
  before the change.

Operator-added artifacts already travelled only with a delivered Event and are
unchanged. Spec 077 FR-046 words the cast rule per segment; this change holds
back the whole recording, which withholds at least as much. FR-046 says "any
withheld row"; for today's export ruling 8 reads that as the do-not-export
mark. Spec 077 deletes `personalDomains` (item 16 of the decisions it makes
itself), so the difference ends when that spec is built.
