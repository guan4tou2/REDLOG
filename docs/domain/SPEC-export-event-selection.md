# SPEC: Export Event Selection

> Domain: Evidence / Engagement / Handoff
> Invariant: Export selection must operate across ALL persisted event tiers.
> Status: Implemented and regression-tested across both tiers. Every file-producing export resolves an ExportPlan (Spec 001, Verified).

## Domain Concepts

| Concept | Definition |
|---------|-----------|
| Chained Event | `events` table — hash chain + signature |
| Logged Event | `events_logged` table — high-volume, no chain |
| Scope Target | Target within engagement authorization |
| Personal Domain | Target that matches a personal/local rule. Planned exports drop its events unless the project classifies the target as in scope. |
| Do-Not-Export | Events explicitly excluded by policy |
| Export Selection | The set of events included in an export operation |

## Invariant

```
Export operates on the complete persisted event population
(events ∪ events_logged) unless policy explicitly excludes an event.
```

## Scenarios

### Scenario 1: Both tiers included

```
Given:
  chained shell:command_end event A targeting 10.0.0.1
  logged scanner:http_response event B targeting 10.0.0.1
  scope targets = [10.0.0.1]
When:
  queryScopeFilteredEvents(scopeTargets)
Then:
  A included
  B included
  result.events contains both A and B
```

### Scenario 2: Out-of-scope filtering applies to both tiers

```
Given:
  chained event A targeting 10.0.0.1 (in scope)
  logged event B targeting 192.168.1.1 (out of scope)
  scope targets = [10.0.0.1]
When:
  queryScopeFilteredEvents(scopeTargets)
Then:
  A included
  B excluded
```

### Scenario 3: No-target whitelist applies to both tiers

```
Given:
  chained marker event (no target_id) — whitelisted
  chained process event (no target_id) — not whitelisted
When:
  queryScopeFilteredEvents(scopeTargets)
Then:
  marker included
  process excluded
```

### Scenario 4: Empty scope returns all eligible events from both tiers

```
Given:
  chained event A
  logged event B
  scope targets = [] (empty — no scope filtering)
When:
  queryScopeFilteredEvents([])
Then:
  both A and B included (minus excluded agent_types)
```

### Scenario 5: Excluded agent_types filtered from both tiers

```
Given:
  logged system:process_monitor_saturated event (excluded type)
  scope targets = []
When:
  queryScopeFilteredEvents([])
Then:
  system event excluded
```

### Scenario 6: A target subset selects every casing

```
Given:
  chained event A with target_id = 'Example.COM'
  logged event B with target_id = 'example.com'
  a time-range subset over both, targetId = 'example.com'
When:
  the plan is previewed, then executed
Then:
  both select A and B — the Targets page counted them as one target
  (SPEC-target-identity, Scenario 3)
```

## Acceptance Criteria

1. `queryScopeFilteredEvents` queries BOTH `events` AND `events_logged` tables
2. Scope filtering (target matching) applies identically to both tiers
3. Agent type whitelist/blacklist applies identically to both tiers
4. Result ordering is by timestamp DESC across both tiers
5. Callers (`data-export.ts` NDJSON and scope-filtered JSON) receive events from both tiers without code changes
6. A target subset selects every casing of the target. Preview and execute (the Timeline slice and HAR) both read through `queryEvents`, and so through the one target predicate, `targetPredicate` (`COLLATE NOCASE`, SPEC-target-identity); they still agree (Spec 038)

## Property

```
∀ export preset ∈ {sharing, forensic, ...}:
  previewCount(preset) == actualExportCount(preset)

∀ event e ∈ (events ∪ events_logged):
  eligible(e, scope) ↔ e ∈ queryScopeFilteredEvents(scope).events
```

## ExportPlan Contract

Every file-producing export exposed by the main menu resolves an immutable
plan before confirmation. The plan records the normalized format/subset,
two-tier row boundary, scope and sharing inputs, selected Event IDs, policy
outcome counts, expiry, and a SHA-256 fingerprint. Execution accepts the plan
identifier instead of reconstructing those choices in the renderer.

Current format semantics:

| Format | Dataset boundary | Bounded view | Attachments | Sharing PII scrub |
|---|---|---|---|---|
| JSON | Chained + logged snapshot | No | No | Yes |
| NDJSON | Chained + logged snapshot | No | No | Yes |
| Evidence Bundle | Chained + logged snapshot and approved IDs | No | Yes | Unsupported; resolution is blocked |
| HAR | Logged scanner snapshot | Time + target | Body references only | Unsupported; resolution is blocked |
| Timeline slice | Chained + logged snapshot | Time + target | No | Yes |
| Session Markdown | One AI session's rows in the snapshot | The session only | No | Yes |

**Session Markdown (C3.3a, 2026-12-25).** The request is `format: 'markdown'`
with `subset.kind: 'session'` and `transcriptMode` (`conversation`,
`commands` or `full`), and normalization refuses any other subset, a missing
or unknown reading, and a reading on any other format. The reading is part of
the normalized request, so it is part of the fingerprint the operator
approves. The plan, the preview, `deliver()`'s masking and withholding and the
worker's digest check are the JSON path's; only the writer differs
(`session-markdown.ts`). It writes the delivered rows the reading shows, in
delivery order, with each row's UTC time and event id, recorded text in
fences no backtick run can close, a header naming the session, reading and
plan, and a closing section with how many delivered rows the reading shows,
how many of the session's rows were withheld and why, and the delivery
record. The view's target and Verified filters and folded steps do not change
the file. The file name ends in `.md`. A single-line field (an event id, a
tool name or tool-use id, a non-numeric exit status, the agent or the session)
is never written raw: line breaks, C0/C1 controls, bidi characters and the
zero-width and invisible characters (U+200B–U+200D, U+2060–U+2064, U+FEFF)
are removed, then it goes into inline code whose delimiter is longer than any
backtick run inside it, in headings too, so no field can open HTML, a link,
an image or a heading, or be autolinked, where the file is rendered (#317
security review). Only `export-events-file.ts` imports the row writer
(`test/delivery/serializer-sites.test.ts` enforces it); the renderer takes the
reading list and the fence rule from `transcript-reading.ts`.

### The evidence basket as a pick (C3.3b, 2026-12-25)

The operator's pinned rows (UI v2 spec section 13.1) reach an export only as
the subset `{ kind: 'picked', projectId, eventIds }`: the basket's ids when the
dialog opened. Normalizing sorts and de-duplicates the ids, so the plan does
not depend on pin order; an empty pick, one over 5000 ids, a non-string id, or
any format but JSON, NDJSON and the evidence bundle is refused. A pick for a
project other than the open one is refused as `project-changed`.

Membership is the picked rows at the plan's snapshot, plus the saved output of
a picked command whose output was stored apart from its end row, as a
selection carries it. A picked id stored after the snapshot or removed since is
not found. A pick is bounded like an activity or a session: a bundle's files
are attributed from the whole snapshot. `deliver()` judges every member as in
any export, so a pin never overrides a "do not deliver" mark, the scope or an
unanswered row (DECISIONS 2026-12-25 section 4 item 3).

The pins themselves are in the project's `event_pins` side table, local and
off the chain like `event_notes`. No export reads that table, and in a
read-only project (archived, or a bundle opened to read) pins can be read but
not changed.

### Evidence Bundle attachments (Spec 040)

The bundle carries four kinds of file, each only with an approved Event that
references it: screenshots, terminal casts, HTTP bodies and operator-added
artifacts (`file_transfer` / `artifact_added`, Spec 043).
`src/core/export-attachments.ts` lists them, one row per file, with the targets
tied to it and an attribution:

- `target`: exactly one target;
- `cross-target`: more than one, which a cast spanning several hosts is;
- `unattributed`: none.

A cast is never trimmed or scope-dropped: RedLog does not cut a recording, so a
session that touched A and B is labelled as spanning both, never as A-only.
Scope masking still drops an artifact when every target tied to it is out of scope.

The operator may leave any listed file out. `ExportRequest.excludeAttachments`
is normalised to valid bundle paths, sorted and de-duplicated, and is part of
the request, so the plan fingerprint covers the choice. Execution re-checks the
counts and content digests with the exclusions applied. A changed included file
invalidates the preview even when its byte count is unchanged; excluded files
are not frozen. The manifest records
`excludedByOperator` plus, for each included cast, its targets and attribution.
Source files are never modified.

An attachment follows the Events an export leaves out (Spec 040 amendment
2026-12-03, Spec 077 FR-046). An Event is left out when the operator marked it
do-not-export or its target is a personal domain. `withheldAttachments` is the
one answer to which files belong to those Events, on the planned path and on
the direct path alike:

- a cast that holds a do-not-export command does not travel at all. It is
  listed as `contains-withheld` with the number of do-not-export commands and
  cannot be selected; the way back is to remove the mark at the Event. A
  recording written as several segment files answers as one. The marked row is
  attributed by `io.ref`, else by `recordingId`, else by its terminal; a row
  that names neither a file nor a recording holds back every recording of that
  terminal;
- a command on a personal domain does not hold its cast back: the row is left
  out and the recording travels. The default personal domains are loopback,
  and a recording is not lost for a command sent through a local tunnel;
- the manifest declares a held-back cast in `omittedAttachments`, reason
  `contains-withheld`, when the bundle would otherwise have carried or listed
  it. A bounded export does not name a recording it never listed;
- a screenshot whose own Event is left out, for either reason, is not listed
  or copied. `attachmentScopePolicy.screenshots.excludedOutOfScope` counts the
  personal-domain and out-of-scope ones, not the do-not-export ones;
- an HTTP body is copied only when a delivered Event references it, whether or
  not scope masking is on;
- execution refuses, as `policy-changed` / `do-not-export`, a plan whose
  approved cast came to hold a do-not-export command after the preview.

Bundle does not support operator-PII scrubbing. Included casts retain the exact
approved snapshot prefix bytes, including their header, paths and identifiers;
they are not implicitly rewritten. Later output is outside that frozen prefix.
The operator excludes a recording if its whole approved prefix is unsuitable
for delivery. This preserves the byte offsets referenced by command events.

An unsupported requested protection is an explicit preview failure. It must not
fall back to a legacy export or produce a success state.

### Exports and reads through the local API (Spec 077, 2026-12-05)

Every export, planned or not, and the local API's reads hand out only what
`deliver()` delivers (`src/core/delivery/`; `test/delivery/single-exit.test.ts`
holds that no exit goes around it). The API side:

- `POST /api/export/bundle` is the direct bundle path described above, and
  `GET /api/export/har` uses the planned HAR's writer. Both leave a
  `system:export_sealed` row carrying the delivery record (ruling 29).
- `GET /api/events`, `GET /api/events/search`, `GET /api/http-body/<sha>` and
  `POST /api/terminal/replay` are reads: they answer with what is delivered,
  an `excluded` count and the delivery record, and write nothing to the chain.
  A withheld body or `command_end` answers 404, the same response as one that
  does not exist; a body shared with a delivered Event is served.
  `docs/api-reference.md` ("What the API hands out") has the answers.

The operator's exclusion is a `system:delivery_mark` on the chain with the
reason `operator-excluded`. The inspector's 「不匯出」 switch writes a `withhold`
mark when it is turned on and a `clear` mark when it is turned off (ruling 28).
A mark is resolved per operation, not per Event (FR-008: `resolveMarks` in
`src/core/delivery/state.ts`, keyed by `operationKey` in
`src/core/activity-projection.ts`). Three kinds of operation are more than one
Event:

- **A shell command**: every shell row of the command's `command_id` —
  `command_start`, `command_end` and its `command_output` rows, whether or not
  the command has finished (owner ruling 9, 2026-12-03, record §9). A mark on
  either row leaves the whole command out, and a `clear` on either row takes
  the whole command back.
- **An HTTP exchange**: the rows of one flow, streamed chunks and WebSocket
  messages included (ruling 13).
- **An AI tool call**: the `tool_call` and `tool_result` of one `tool_use_id`
  (ruling 14).

Any other row, and a row that lacks the identity its pairing needs, is an
operation of its own.

Copying or saving the content of one Event from the window is not an export
under this contract (unchanged by Spec 077).

Until Spec 077's switch the mark was a row in a `do_not_export` side table, one
per Event, paired only for shell commands, and the read routes returned marked
Events. Slice D7b deleted the table and `src/core/db/do-not-export.ts`. The
first time the new build opens a project made by an older build, the marks in
its table are written to the chain as `withhold` marks with the reason
`operator-excluded` and an `ids` selector, the mark the inspector writes, and
the table is dropped in the same transaction. A failed write keeps the table,
and the next open tries again (ruling 31, slice D9; it replaces ruling 28's
"not carried over").


## Projection verification boundary

A complete-chain bundle verifies links and the original chain head. A projection
retains original identities/hashes without manufacturing a new chain; policy
omission and delivery masking never rewrite the source DB. Its verifier checks
manifest checksum, delivered-file digests, declared counts and distinct IDs, and
hashes/signatures of eligible unchanged rows. It explicitly cannot establish
original-chain completeness or transformed source bytes from that projection.
Checksums and selection declarations do not authenticate source identity against
an adversary who replaces both content and metadata. Projection success must
state this boundary rather than report the source chain as INTACT.

## Completed artifact receipt (2026-10-24, Spec 062)

The export dialog retains the actual successful artifact until explicitly dismissed. A main-owned machine-local receipt permits finding the current project's last successful result again. It contains only path, format and completion time; file availability is rechecked. It is not an Export Selection or a plan and cannot authorize a new export. Failed/canceled attempts never replace it. Metadata persistence failure reports a warning without changing a successfully produced artifact into a failed export.

The first export defaults to evidence bundle; applicable HTTP views still start with HAR. Explicitly remembered JSON/NDJSON/bundle choices are preserved. Other formats remain selectable without altering the frozen query, scope policy, attachments or snapshot.
