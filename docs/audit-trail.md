# Audit trail: hash chain + OpenTimestamps

> **Status:** current  
> **Scope:** hash chain, signatures and OpenTimestamps anchoring  
> **Last verified:** 2026-11-12 for "Verifying a bundle" (bundle version 4); the rest not re-verified in that pass

RedLog's timeline is designed to be **tamper-evident**, not tamper-proof. Anyone with local root on the machine can rewrite the SQLite file — nothing stops that. But three layers make silent rewrites very hard to hide:

1. **Per-event SHA-256 hash chain** — every event's hash covers the previous event's hash. Any single-row edit invalidates every event after it.
2. **Hourly OpenTimestamps anchoring** — the chain head is submitted to public Bitcoin-backed timestamp servers, so an auditor can prove the chain existed at that time from evidence that is not on the operator's machine.
3. **Drift-detection events** — RedLog logs every observable state change of its own configuration and network posture (config edits, recording pauses, IP flips, VPN/DNS changes, scope violations, cleanup commands; pivot closures in projects recorded before 2026-12-25) as chained events, so a reviewer can distinguish "nothing happened" from "the rules were quietly changed".

## Layer 1: the SHA-256 hash chain

Every row in the `events` table has two fields:

- `hash` — SHA-256 of the event's own fields (id, timestamp, engagement, session, operator, agent_type, hostname, source_ip, target_id, data, prev_hash)
- `prev_hash` — the `hash` value of the previous event in insertion order (or `NULL` for the very first event)

Implemented in [src/core/db/events.ts](../src/core/db/events.ts).

### What this catches

- Deleting an event in the middle → the next event's `prev_hash` no longer matches any predecessor.
- Changing any field of an event → its own `hash` no longer matches, and every event after it needs to be re-hashed too (otherwise their `prev_hash` values diverge).
- Reordering events → same as deletion + insertion.

### What this doesn't catch

- **Full-chain rewrite by an attacker with the code.** They can recompute every hash from scratch. There's no cryptographic asymmetry — the chain is a Merkle-list, not a signature.
- **Prepending or appending events that never happened**, as long as they're consistent.

That's what layer 2 is for.

## Layer 2: OpenTimestamps anchoring

Once an hour (and on-demand), RedLog:

1. Reads the newest event's `hash`.
2. Combines it with the event count and hashes again → **chain head** (32 bytes).
3. POSTs the chain head as a raw digest to three public OTS calendars:
   - `a.pool.opentimestamps.org`
   - `b.pool.opentimestamps.org`
   - `finney.calendar.eternitywall.com`
4. Stores each calendar's response (base64) as a **receipt** in the `chain_anchors` table.

Calendars later fold those digests into Merkle trees that get anchored to the Bitcoin blockchain. Once that happens, the receipt can be upgraded to a full proof that says "this exact 32 bytes existed at or before block N" — provable **without access to the operator's machine**.

Implemented in [src/core/chain-anchor.ts](../src/core/chain-anchor.ts).

### Status values

Each anchor row has a status:

| Status | Meaning |
|---|---|
| `complete` | All three calendars accepted the digest |
| `partial` | At least one calendar accepted |
| `failed` | Zero calendars accepted (offline, DNS, network timeout) |
| `pending` | Reserved for future async retries |

The hourly loop retries any failed head at the next tick. Manual retry:

- UI: the Evidence page ▸ the verification line's **Details** ▸ **Anchor now**.
- CLI: `redlog-cli chain anchor` (and `redlog-cli chain status` / `chain verify` / `chain anchors`).
- REST: `POST /api/anchors`.

## Layer 3: drift-detection events

Layers 1 and 2 prove the log wasn't edited. Layer 3 makes the log **honest by
construction** — RedLog writes attributed, chained events every time its own
observable state shifts, so a reviewer can distinguish "nothing happened" from
"someone silently changed the rules and then acted". All of these are ordinary
events subject to the hash chain, so an attacker who scrubs them breaks the
chain (layer 1 → layer 2 detection).

| Event | Fires when | Why it matters for review |
|---|---|---|
| `system.recording_paused` / `recording_resumed` | Operator (or an agent) toggles recording | A 20-min timeline gap without a `recording_paused` = operator was idle. With one = the gap is authorized and dated. Since v0.9.5 pause genuinely suppresses capture, so these two rows are the *entire* record of what happened in between — they carry `source` (`ui` / `api` / `mcp`) alongside the usual `operator_id`, so a reviewer can tell an operator pausing from an agent pausing itself |
| `system.config_changed` | Any security-relevant setting saved (scope warn-on-violation/targets/excludeTargets/scopeFile, IP whitelist/blacklist, engagement/operator id, deconfliction endpoint) — with a from→to diff. Also each scope version (`scope.effective`, Spec 077 FR-115): on the save that moved the effective scope (`basis: saved`), or on a row of its own when the scope on disk is not the last version on the chain at a project open, a save or an export plan (`basis: observed`) | Silently turning scope warnings off or removing an IP from the blacklist leaves a chained record naming *when*, *by whom*, and *what changed* |
| `system.scope_violation` (own `scope` lane) | Command target falls outside allowed scope | Chained record of every action that RedLog itself flagged as out-of-scope |
| `system.ip_transition` | External IP or safety state (safe/exposed/unknown) changes | VPN dropped mid-op, egress switched pool, IP flipped to EXPOSED — the moment is dated, not only shown in the HUD |
| `system.opsec_state_changed` | VPN interfaces up/down, DNS resolvers, primary MAC, or hostname change (30 s poll) | Proves the tunnel was actually up during a given command, and catches DNS leaks / MAC randomization events |
| `pivot` `subtype: closed` | Legacy: no longer written from 2026-12-25 ([decision](records/2026-12-25/DECISIONS.md) §1). It was written when a foreground pivot's `command_end` landed (duration ≥ 2 s) | Older projects keep these rows and they verify as before. A tunnel's start and end are now read from its command's own rows, which are already in the chain |
| `cleanup` events (own `cleanup` lane) | `history -c`, `journalctl --vacuum`, `wevtutil cl`, `shred`, `touch -t`, `chattr +i` detected in a shell command | NIST SP 800-86 mandates anti-forensics actions be tracked distinctly — buried in a shell row they can hide, on their own lane they can't |
| `system.secret_revealed` | Reviewer clicked "Reveal" on an event with redaction spans (four-layer redaction, layer 3) | Raw secret bytes stay in the chain; a viewer who unmasks them leaves a chained record of *when*, *by whom*, and *which fields* — impossible to peek "silently" during review |
| `system.sanitized` | No longer written: the `sanitize` action was retired (Spec 077 T055). It recorded a manual replacement, which every export still applies | The replacement keeps a chained record of when it was made; a v5 bundle declares the delivered value in `system.redacted` |

The `system.*` and `pivot.closed` events are best-effort — RedLog can't
observe things it can't see (a tunnel closed on the remote side, a config
edit made by bypassing the UI to write `config.yaml` directly). But when RedLog
*does* observe them, they land in the chain like any other event.

## Verifying a receipt independently

You do not need RedLog to verify an anchor. All you need is:

1. The `head_hash` from the `chain_anchors` row (or an export).
2. Any calendar receipt for that hash (base64 in the same row).
3. The [OpenTimestamps CLI](https://github.com/opentimestamps/opentimestamps-client) (`uv tool install opentimestamps-client`).

RedLog exports **standard `.ots` bundles** — no manual assembly needed:

```bash
# Pick an anchor id (or grab the latest from `redlog-cli chain status`)
redlog-cli chain anchors
# → 2026-07-28T...  complete  3/3  events=1247  head=9f2c...

# RedLog auto-upgrades pending anchors every 6 hours in-app, or on-demand:
redlog-cli chain upgrade --all
# → Upgraded 3/3 pending anchors

# Once at least one calendar receipt is upgraded, exporting produces a
# fully verifiable .ots file — no external `ots upgrade` step needed:
redlog-cli chain export-ots <anchor-id> --out anchor.ots
ots verify anchor.ots
# → Success! Bitcoin block 855123 attests data existed as of 2026-07-28 14:22:11 UTC
```

Upgrade is idempotent — pending calendars are retried, already-upgraded ones are skipped. If you export before upgrade completes, you still get a valid **pending** `.ots` file (verifiable with `ots upgrade anchor.ots && ots verify anchor.ots`).

The bundle uses the standard OpenTimestamps `.ots` file format (magic
`OpenTimestamps\x00\x00Proof\x00` + SHA-256 op + digest + calendar
attestation), so any OTS-aware tooling can consume it.

## Quick self-check

Two levels of check:

**Fast** — `GET /api/anchors/verify` (or `redlog-cli chain verify`) compares the latest anchor's `event_count` to the current chain length. Detects deletion of events after anchoring in constant time.

**Full re-walk** — `GET /api/anchors/verify?full=1` (or `redlog-cli chain verify --full`) iterates every event in insertion order, recomputes each hash, checks each `prev_hash` pointer, and confirms the walked head matches the anchor's `head_hash`. Detects any modification, deletion, insertion, or reorder — but O(n).

```bash
redlog-cli chain verify --full
# OK — walked 1247 events, hash chain intact
#   current head: 9f2c...
#   anchor match: yes (anchor covers 1200)
```

## Threat model

**Detected by RedLog alone:**
- Editing / deleting / reordering any event after the fact (chain break).
- Any tampering that happens after the latest OTS anchor was submitted, because the anchored head no longer matches (once the calendar bakes the digest into Bitcoin, the tampering timestamp is provably before the anchor time).

**Not detected:**
- Tampering with events in the window between the last anchor and now (up to 1 hour by default). Anchor more often via `redlog-cli chain anchor` right after critical actions to shrink this window.
- An attacker who compromises RedLog **before** any anchor is made, and who never lets one succeed. The `chain_anchors` table is local and can itself be deleted. Mitigation: export anchors off-machine periodically.
- An attacker who compromises OTS calendars **and** RedLog simultaneously. Bitcoin backs the calendars, so this is expensive and detectable to third parties.
- State changes RedLog can't observe (a pivot closed on the remote side, a `config.yaml` edited directly on disk while the app is closed). Layer 3 catches everything RedLog *does* observe; anything invisible to the process is invisible to the log.

## Retention & export

- All anchors stay in `<project>/timeline.db` for the life of the project.
- **Evidence bundle** (`redlog-cli export bundle`) — produces a self-contained directory with `events.jsonl`, `chain_anchors.json`, `operators.json`, `screenshots/`, `casts/`, `manifest.json` (SHA-256 per file + chain head + latest anchor + signing operator), `manifest.sha256`, and **`manifest.hmac`** (HMAC-SHA-256 of `manifest.json` keyed by the primary operator's `token_hash`, the SHA-256 of the operator token that was current when the bundle was exported). Its `token_hash_prefix`, and `signedBy.tokenHashPrefix` in the manifest, are the first 16 hex characters of that hash: they name the token in force at export, not the current one. The HMAC is checked by hand, by anyone holding that token: `sha256(token) == token_hash`, then the HMAC over `manifest.json`. The shipped verifiers (the app's and `redlog-verify.py`) do not read `manifest.hmac`; they check the chain, the file digests and the event signatures, which a token rotation does not change. After a token rotation (Settings, About) RedLog keeps neither the old token nor its hash, so the HMAC of a bundle exported before it can be checked only with the old token, if the operator kept it; [After a token rotation](#after-a-token-rotation) has the check that needs no token. Off-machine tampering flips both the SHA and the HMAC. **The bundle carried
`quickmarks.json` until bundleVersion 3.** Those rows were private bookmarks —
never chained, never signed, editable in place, and never opened by the bundled
verifier — so the tampering they permitted was on-machine and pre-export, which
is exactly what the SHA and the HMAC cannot see. They are no longer included.
- Standard `.ots` bundles per anchor via `redlog-cli chain export-ots <id> --out anchor.ots`.

The SHA and the HMAC describe the manifest; neither can be checked by a third
party against anything they did not receive from the same hands. What a
recipient *can* check is set out next.

A delivery rule adds an audit entry to the project chain when it is created or
removed. Exclusion entries carry a SHA-256 digest of the rule’s salt followed by
the UTF-8 pattern. The private rule store holds the salt and pattern. A recipient
can check the digest if the operator provides both values. The rule-change entry
and marks for earlier matching records commit in one database transaction.

## Verifying a bundle

A bundle is handed to a third party, who runs the `redlog-verify.py` inside it
(or `verify.sh` / `verify.cmd`). The app applies the same rules to every bundle
it writes before handing it over, and to the project's own chain on the
Evidence page (Verify). The rules live in one place —
[src/core/evidence-rules.ts](../src/core/evidence-rules.ts), applied by
[src/core/bundle-verify.ts](../src/core/bundle-verify.ts) and ported to
[tools/redlog-verify.py](../tools/redlog-verify.py) — and
`test/evidence-vectors.test.ts` runs both verifiers over the same tampered
bundles and compares their verdicts. The standalone script uses its built-in
Ed25519 verifier when the optional `cryptography` package is unavailable.
A console that cannot show a character the report contains (a Windows code
page such as cp1252) prints it as a `\uXXXX` escape instead of failing; to
read every character as written, run `python -X utf8 redlog-verify.py …` in a
UTF-8 terminal.

### What each part of a bundle is checked against

| Part | Checked against | Strength |
|---|---|---|
| `events.jsonl` rows | their own hash, the previous row's hash, and the operator's Ed25519 signature | authenticated when signed |
| `events.jsonl` stubs (v5) | the previous position's hash, and the next row's `prev_hash` (or the chain head and the seal) | the link only: a stub has no content to rehash and no signature |
| `events.jsonl` redacted rows (v5) | their link, and each replaced leaf against the digest the export's `system.redacted` row declared | the link and the declared values only: the replaced bytes are not the chain's |
| `kinds.json`, `intervals.jsonl` (v5) | their `sha256` in the manifest, under the seal | interpretation rebuilt from the delivered rows, not evidence |
| screenshots | `data.sha256` of the `screenshot` event that captured it | authenticated (the event is signed) |
| casts, each segment | `castSegments[].sha256` of the terminal's `session_end` (older recordings: `castSha256`) | authenticated |
| HTTP / output bodies | the `*_ref.sha256` of the row that references it (the name is that digest) | authenticated from a chained row; from a logged row only as strong as the logged tier (below) |
| operator artifacts | `sha256` of the `file_transfer.artifact_added` event | authenticated |
| AI transcripts (v4 opt-in, unmasked) | the first `cumulative_bytes` against `cumulative_sha256` of each `agent.transcript_snapshot` — a prefix, because the transcript keeps growing after the snapshot | authenticated prefix; bytes after it are not |
| AI transcripts (v5, by approval) | the masked bytes against `files[].sha256` of the export's `system.raw_transcripts_approved` row; its `sourceBytes`/`sourceSha256` against a `agent.transcript_snapshot` in the bundle | authenticated when the approval row is signed; the masked bytes are the approval's, not the chain's |
| `events_logged.jsonl` | the logged-tier digest (`tiers.loggedDigest`, chained as `system.logged_tier_digest` on direct exports), recomputed when the delivered tier is the whole digested tier and untransformed | not chained or signed per row; from v4 its bytes are sealed |
| `redlog-verify.py`, `verify.sh`, `verify.cmd` | their `sha256` in the manifest (v4: under the seal). Changed: exit 1. Absent: reported, not a failure, because mail filters strip scripts | as the manifest. A changed verifier can print anything, so this is found only by a verifier from a trusted source |
| everything else in the manifest | the seal (v4) | as strong as the seal's signature |

The manifest's own `sha256` is no longer what an attachment is judged by: it is
recomputable by anyone holding the bundle. A file is reported as one of:

- **matches** the digest its event recorded at capture;
- **unbound** — in the bundle, but no event in it refers to it. Listed, never
  called verified. A projection carries screenshots and casts whose events
  were not selected; those are unbound.
- **omitted (declared)** — an event refers to it, the bundle does not carry it,
  and the export said why in `manifest.omittedAttachments`
  (`excluded-by-operator`, `out-of-scope`, `personal-domain`, the approved
  preview's status, `raw-transcripts-not-requested`, `not-on-disk` after
  retention or eviction, `not-exported`). Not a failure.
- **absent (undeclared)** — referenced and not there. A failure when the
  manifest lists the file (removed after export) and, from v4, always: a v4
  export declares every omission. In a v3 bundle an unlisted absence is
  reported but cannot fail — that version had no way to declare one.
- **differs** — the bytes are not what the event recorded. Always a failure.

Delivery masking changes **rows**, never attachment bytes: a masked row (its
bodies, `params`, header, cookie and query values replaced by the marker) is
declared in `system.redacted` (v5) or listed in `evidence.transformedEventIds`
(v4), a replaced body is inlined masked and its reference dropped (so the body
is not shipped), and screenshots of out-of-scope targets are left out and
declared. No attachment is ever
substituted by policy, so there is nothing for the verifier to excuse.

### Export seal (bundle version 4)

The last line of `events.jsonl` is a chained, signed `system.export_sealed`
row written by the exporting app for this export. Its `data`:

| Field | Commits to |
|---|---|
| `exportId` | this export; `manifest.seal.exportId` names it |
| `bundleVersion`, `sealVersion` | the format the rest is read in |
| `events.count`, `events.headHash` | how many rows precede it in `events.jsonl` and the last one's hash |
| `events.bytes`, `events.sha256` | the exact bytes of `events.jsonl` before the seal line |
| `manifestSha256` | sha256 of the canonical JSON (keys sorted, as the chain hashes rows) of `manifest.json` **without** its `seal` block and **without** the `events.jsonl` entry of `files` |
| `delivery` (optional) | the delivery record (Spec 077 FR-113): what the export was worked out from (`basis`) and what left and what was held back (`result`). Every bundle carries it, with `v` 1, `format` `bundle` and the seal's own `exportId`: one the Export menu plans with `destination` `folder`, the direct bundle of `POST /api/export/bundle` (and `redlog-cli export bundle`, which calls it) with `api`. `basis.scopeVersion` is `{ id, scopeHash }`: the `system.config_changed` row whose `scope.effective` was in force at `basis.chainHead`, and that scope's hash (not the row's chain hash); a bundle made before scope versions carries `null`. `basis.scopeBasis` is `current` or `at-event` (Spec 077 FR-118: the scope now, or each row's scope at the time); a bundle made before it has none, and was `current`. A verifier that does not understand `delivery.v` does not check the seal; one that finds another `exportId` or format in it reports a seal mismatch |

**Circularity.** The seal is inside the bundle it describes, so it cannot
commit to the two things written after it: its own line in `events.jsonl`, and
`events.jsonl`'s whole-file digest in the manifest. It commits to the bytes
before its line instead, and its own line is covered by its hash and
signature. Everything else in the manifest — the file list with each path,
sha256 and size, the declared omissions, tiers and logged digest, evidence
kind and transformed ids, the export plan, scope policy counts — is in
`manifestSha256`. Rows appended after the seal make it no longer the last line,
which fails.

**Where it is written.** The seal is the one chained row a bundle export writes,
and only main writes the chain. (A json, ndjson, timeline or HAR export from the
Export menu writes one `system.export_sealed` row too, with `exportId`,
`description` and a `delivery` that carries `result.artifactSha256`, the digest
of the file it published, and none of the bundle fields; no bundle verifier reads
it. It is written before the file is published, and a publication that then fails
leaves it. `GET /api/export/har` writes the same row, `destination` `api`, for
every HAR it answers with, before it sends it: the digest is of the bytes sent.
The API reads — events, search, a body, a replay — write nothing to the chain;
their answers carry `delivery`'s `basis` and `result` instead.) In-process (`exportBundle` on main) it is
inserted directly. In the export worker — the Export menu's planned bundle and
`POST /api/export/bundle`'s third stage alike — the worker's database is
read-only and its read transaction cannot see new rows, so the worker asks main
over a message channel, blocks until main has inserted the seal by the primary
operator (unsigned, by `unattributed-export`, in a project with no primary),
and appends the row main sends back. A planned export's snapshot was fixed at
preview time; rows recorded since are not in the bundle, although the seal
follows them in the chain. The seal is therefore exempt from linking to the
row before it in the bundle — that is what `events.headHash` is for — and the
verifier says whether it follows the delivered chain directly or after rows
past the boundary. A failed delivery after the seal leaves a seal in the chain
for a bundle nobody received; it names the export, not a delivery.

`manifest.chainHead` and `tiers.chained` keep their meaning: the head is the
delivered chain before the seal; `tiers.chained` counts every line, seal
included.

**The rule.** A bundle of version 4 or later without a matching seal fails
(exit 5). A bundle of an earlier version verifies exactly as it always did and
is reported `NOT SEALED`; that is a statement, not a failure, unless the
recipient passes `--require-seal`. The app's own reading follows the same rule.

### After a token rotation

RedLog does not keep retired token hashes: the hash is the HMAC key, so anyone
who could read the project database could forge `manifest.hmac` for an older
bundle (#351, owner, 2027-01-02). To check that an older bundle is one this
project exported, use its seal. A rotation changes neither the chain nor the
signing key, and this also works for rotations made before this was written.

1. Run `tools/redlog-verify.py` from the RedLog repository on the bundle. It
   must exit 0 (3 for an unsigned project, 6 after an unendorsed key change) and say `Seal : SEALED` or
   `CONSISTENT`. This ties the rows and the manifest to the seal.
2. Read `id` and `hash` of the seal, the last line of the bundle's
   `events.jsonl`. The `id` is a UUID. If it is anything else, stop: the bundle
   wrote it, and the next step puts it in a command.
3. In the project that exported it, look up that row:

       sqlite3 -readonly "<project>/timeline.db" "SELECT hash FROM events WHERE id = '<id>'"

The same hash means this project sealed these rows and this manifest. Files the
manifest does not list are not covered. No row, or another
hash, means it did not. Both steps are needed: a bundle made elsewhere can pass
the first on its own.

A bundle of version 3 or earlier has no seal. Its HMAC still needs the token
that was current at export. Neither does this apply to a re-export (version 6),
whose seal is not written to a project's chain.

### Withheld rows (bundle version 5)

From version 5 a bundle keeps every chain position from the first row to the
export boundary (Spec 077 FR-042). A row the export does not deliver is
replaced by a stub with exactly four fields, `{id, withheld, hash, prev_hash}`;
`withheld` is `operator-excluded`, `out-of-scope`, `unanswered` or `cleared`.
A stub says that a row was there and why it was left out; it does not say what
the row held.

The manifest counts the stubs per reason in `withheld.chained` and the
withheld logged rows in `withheld.logged`. `evidence.selection` is `filtered`
when anything was withheld and `all` otherwise. The seal's delivery record
commits to both counts and to `stubIdsSha256`, the sha256 of the stub ids
sorted by their UTF-8 bytes, each followed by a line feed. `kinds.json` and
`intervals.jsonl` are rebuilt from the delivered rows only.

Both verifiers check each stub's link, compare the stubs with the manifest
(exit 1) and with the seal (exit 5), and print:

    N rows withheld by the operator (operator-excluded a, out-of-scope b, unanswered c, content cleared d)

and, for a filtered bundle, the line that says it is not the complete original
chain. Both keep verifying versions 1 to 4. The app writes version 5 unless
the export is a narrowed selection; that is still written as version 4, with
its masked rows listed in `evidence.transformedEventIds`.

### Redacted rows (bundle version 5)

A delivered row is masked the way every export format masks it (Spec 077
FR-051): the operator's manual replacements first, then the current policy over
every string leaf, with bodies saved as text read in. A replaced body is
delivered inline, masked, and its reference is dropped, so the stored body is
not shipped.

What a masked row delivers that its hash does not cover is declared on the
chain (FR-053). After the export boundary and before the seal, the export writes
a chained, signed `system.redacted` row, the line just before the seal:

| Field | Says |
|---|---|
| `exportId` | this export, as the seal |
| `policyVersion` | the first 12 hex characters of the sha256 of the built-in rules |
| `replacements[]` | `{event, field, sha256}` for each delivered leaf that is not the chain's: `field` is a JSON Pointer (RFC 6901) from the row's `data`, `sha256` the digest of the delivered string's UTF-8 bytes, or `null` for a member that was removed |

Like the seal it is exempt from linking to the row before it, and the seal's
`events.sha256` covers its line; `events.count`, `events.headHash` and
`manifest.chainHead` stay the boundary's. `manifest.redacted.rows` counts the
rows it names, both tiers.

For a row it names, both verifiers check the link, do not recompute its hash
or check its signature, and require every declared leaf to be there with that
digest (exit 1 otherwise). They print:

    N rows redacted by policy <policyVersion>; their content cannot be checked against the chain

What this shows: the row was there, at that position, not swapped for another,
and what was delivered in place of each value is what the export declared. It
cannot show that the fields not replaced equal the original (plan D9).

`manifest.unredactable` lists the files carried as captured that the mask could
not read: screenshots, recordings, bodies stored as bytes, and added artifacts.
They are never called redacted.

### AI transcripts by approval (bundle version 5)

By default no bundle carries the raw AI transcripts in `agent-transcripts/`.
A planned bundle of the whole project carries the sessions the operator chose
after a masked preview (Spec 080). The approval is a chained, signed
`system.raw_transcripts_approved` row, written by the app when the operator
approves, before the export runs. It names:

| Field | Says |
|---|---|
| `exportId` | the export it is for; it becomes the seal's `exportId` |
| `planId`, `planFingerprint` | the export plan; the manifest's `exportPlan` must name the same |
| `policyVersion` | the masking policy, as in `system.redacted` |
| `files[]` | `{path, sessionId, agentKind, bytes, sha256, sourceBytes, sourceSha256, replacements}`: the masked file, and the snapshot prefix it was masked from |

The row travels after the export boundary, before `system.redacted` (if any)
and the seal, exempt from linking like them. `manifest.rawAgentTranscripts`
repeats `{approvalId, files}`. Both verifiers fail the bundle (exit 1) when a
file under `agent-transcripts/` is not in the approval, the manifest block has
no approval, the approval names another export, plan or file list, a file's
bytes differ from the approval, or the approval's source prefix matches no
snapshot row in the bundle, a number in the approval or the manifest block is
not written as an integer (`1.0`), or any path in the bundle is a symbolic
link. An approval row with a field they do not know is an unavailable check
(exit 2). The app offers no transcript while the export withholds any row,
and masks every JSON line on its parsed value, keys included. They print:

    AI transcripts   : N AI transcript file(s) included by the operator's approval <id> (operator <id>), masked by policy <policyVersion>; digests match the approval

The app writes the approval only in its main process, after the operator
presses include in a native dialog of the main window (Cancel is the
default); a request from the page alone writes nothing. The API, plugin
credentials and the spool cannot write a `system` row, and the exporter uses
only an approval this app process recorded, once.

### Re-exports: the source section (bundle version 6)

A bundle imported as a read-only view can be exported again (C3.2(a)). The
re-export carries the source's export as a source section, and is the only
bundle written as version 6 (the owner's ruling, 2026-12-30); every other
export is still version 5. A verifier from before version 6 stops at the
version with exit 2 and checks nothing; versions 1 to 5 verify as before.
Version 6 is version 5 plus a required manifest field:

    "source": { "manifest": "source/manifest.json", "lines": K }

| Part | Is |
|---|---|
| `events.jsonl` lines 1 to K | the source's `events.jsonl`: its chain positions, then its own approval, redaction row and seal |
| the next line | the re-exporter's `system.bundle_reexported` row, linked to the source's last position |
| after it | the re-exporter's `system.redacted` row, if any, and its seal |
| `source/manifest.json` | the source's manifest, byte for byte, listed in the re-export's `files` |
| `source/operators.json` | the source's `operators.json`, byte for byte: the keys the section is checked with |
| `events_logged.jsonl` | the source's file, byte for byte, or empty |

Both verifiers check the section with the source's key: the source's seal and
redaction row by their hash and signature; the source's manifest against the
seal's `manifestSha256`; the lines before the source's seal against its
`events`; the stubs and both tiers' withheld counts against its delivery
record; each row the source redacted against the source's redaction row; and
the logged rows against the source manifest's digest of `events_logged.jsonl`.
The source's approval and redaction rows must be by the operator who signed the
source's seal, and `source/operators.json` must match the source manifest's
digest of its `operators.json`, with each of its operators unchanged in the
re-export's `operators.json`.
So what only the source's seal vouches for is never vouched for by the
re-exporter's key. An attachment referenced by a row the source redacted, or by
a logged row, counts as bound only when the section checks pass.

Where the source redacted rows, every row leaves exactly as the source sealed
it, and the app refuses a re-export whose mask would change one. Where it did
not, every chained row is hash-checked and signed on its own, so a row the
current mask changes leaves changed, declared in the re-exporter's
`system.redacted` row; the verifiers then do not check the source's seal against
the bytes before it, and say that what the changed rows hold and which reason
each stub gives are the re-exporter's claims. Logged rows the mask would change are not carried: the file
is empty and the re-export's `withheld.logged.operatorExcluded` counts them.

They print the section apart from the re-export's own lines:

    Source           : sealed by <operator> sha256:<fingerprint>, export <id>; checked with the source's key
    Source           : N chain positions, S withheld placeholders; R rows redacted by policy <policyVersion>
    Source           : L logged rows carried as the source sealed them

An unsigned source reads `sealed unsigned, export <id>; the operator id <op> is
the source's own claim`. The `Redacted` and `Withheld` lines count only what
the re-exporter declared, and the re-export seal's `delivery.basis.policyVersion`
is the re-exporter's policy. A source section problem is exit 1 with a message
that starts with `SOURCE`; a source section, source manifest, source seal or
source redaction row in a form the verifier does not know is exit 2. A source
that is itself version 6 is not re-exported: one level only.

**Fails closed.** A verifier reports an unavailable check for a newer bundle version,
a top-level manifest field it does not know, or a seal with an unknown
`sealVersion` or unknown fields. It still checks any supported evidence.

**One meaning per row.** Both verifiers fail a bundle (exit 1) in which a line
of `events.jsonl` or `events_logged.jsonl`, or the `data` it carries, writes a
key twice in one object. JSON parsers keep the last of two equal keys and
SQLite's `json_extract` the first, so the hash would cover one value and a
query of the same row would read another. RedLog's writer never writes one.
The message names the file, the line and the key. The key comes from the
bundle, so both verifiers print it with control and bidi characters removed, a
lone surrogate as U+FFFD, and at most 200 characters followed by `…`.

### Exit codes

| Code | Meaning |
|---|---|
| 0 | verified within the stated scope (read the report's limits) |
| 1 | the chain, a signature, the chain head, a non-attachment file or the logged digest failed, evidence is missing or malformed, or signing was in use and a row lacks a signature or a signer key |
| 2 | malformed bundle metadata (`MALFORMED BUNDLE`), or an unavailable check (`CANNOT CHECK`) because of the environment, an input read error, an unsupported format, or usage |
| 3 | consistent but nothing is signed (`--hash-only` accepts this as 0) |
| 4 | an attachment differs from its capture digest, or is absent without a declaration (above) |
| 5 | not what its export sealed, or a v4 bundle without its seal, or `--require-seal` on an unsealed one |

Reportable outcomes take precedence in this order: 1, 4, 5, 2, 3.
`--hash-only` also relaxes unsigned rows and missing keys. The app still
reports missing signer keys as `failed` and unsupported formats as `malformed`. In a signed bundle, unreadable `operators.json` prevents authentication and exits 1.

**An operator whose key changed (Spec 073 FR-039).** One operator id can sign
with more than one key over a chain, for example after a project is restored on
another computer. The chain is the only authority for a change: a chained
`system:signing_key_added` row of that operator, signed by the new key, naming
the previous key (`previousPublicKey`), the new key and its SHA-256
`fingerprint`, a `reason`, and an `endorsement`. The endorsement is the previous
key's signature over `redlog-signing-key-handoff/1`, the operator id, both keys
and the `prev_hash` the change row links to, each on its own line; it is null
when the previous key is not at hand, which is always the case for a restore on
another computer. Every verifier starts each operator at its first key and moves
it only at such a row, which is checked against the key it starts and, when
endorsed, the key it ends. `operators.json` then lists, besides `signerPubKey`
(the current key), `signerKeys`: every key with its period in milliseconds of
`created_at` (`validFrom` inclusive, `validUntil` exclusive, `null` open), in
chain order, contiguous, open at both ends, each bound a plain JSON integer.
This list, and the `operator_keys` table in the project database, is a cache of
the change rows and must equal them exactly: a period added, moved or dropped,
or a key swapped, fails the check, so the list cannot vouch for a key. A
malformed `signerKeys` fails the bundle, `--hash-only` included. A change the
previous key did not endorse is not a single-key bundle: both verifiers print a
`Key change` line with its time and the new key's fingerprint and the number of
rows signed by that key, and exit 6 (`keyChangeUnendorsed`) when nothing else
failed; `--hash-only` accepts it. Anyone who can write the chain and holds some
key can append such a change, so compare the new fingerprint with the operator
out of band, as for any key. A key-change row is read for what it says, so
delivery always sends it and never rewrites it, whatever a mark, a rule, the
scope or the masking policy says; it holds public keys, a fingerprint, the
endorsement, the reason and the receiver's stamp, and nothing of the evidence.
That holds only for a row with exactly those fields, each in the one form the
app writes (32-byte base64 keys, the new key's SHA-256, a 64-byte base64
endorsement or null, the app's own receiver stamp), and a reason from a closed
list (today `restore-other-computer`); both verifiers fail a key-change row
with any other field or reason, and delivery treats it as any other row. No
outside writer (API or spool) may post a `system` row of this kind. A key-change
row that arrives redacted or transformed fails the check. A change back to a key
the operator used before is reported as one, with the time that key was last
used until: whoever still holds the retired key could also write it. A project
whose restore left a change pending is not opened when the change row cannot be
written (this computer holds another key, or the write fails), so no row is
signed before it. An operator with
one key, which is every bundle from before this, has no change row and no
`signerKeys`, and its `signerPubKey` checks every row, as before.

### The app's own walk (the Evidence page's Verify)

It walks the project database rather than a bundle and now judges signatures
as the bundle verifiers do. Before this it differed in four ways, all closed:
an unsigned row in a signed chain passed; a signed row whose operator had no
public key passed as "unsigned"; signing was considered in use only per row,
not when an operator had a key; and the panel did not show signature state at
all. A project with such rows — for example one recorded before its
operator's key existed — now reads "Signatures incomplete", as a bundle
exported from it always has. It does not check attachment files on disk; the
bundle verifier does, on every export.

### What remains undetectable without an external anchor

- **Rows removed before the export, or the tail cut off together with the
  seal.** Someone holding the bundle can drop the last rows *and* the seal and
  present the rest as a version 3 bundle; it reads `NOT SEALED` and passes.
  `--require-seal` refuses it. Proving nothing was cut needs the
  OpenTimestamps anchor compared with a head held elsewhere.
- **A rewrite by someone holding the signing key.** The seal is signed by the
  same key as the rows. The threat model excludes the operator's own account.
- **An unsigned bundle.** Its seal is as recomputable as its rows; it reports
  consistency, never authentication (exit 3).
- **What was never captured, or captured already wrong.** A screenshot
  replaced in the project folder before export ships with the replacement and
  fails as *differs* — detected, but the original is gone. A logged-tier row
  changed before export is caught only if the digest still covers the
  complete delivered tier.
- **Config, retention and sanitizing are recorded as chained events** (layer
  3, `system.*_pruned`, `system.sanitized`), but a recipient sees only what
  those events say. That a file was pruned is declared, not proven absent from
  the operator's disk.
- **The anchor table itself.** `chain_anchors.json` is sealed as exported, but
  an anchor row deleted in the project before export is simply not in it;
  anchors are not chained events.

## Clock hardening

Each event carries three time signals:

- `timestamp` / `created_at` — wall clock (can drift or be tampered)
- `monotonic_ns` — process-relative monotonic clock (immune to NTP jumps / manual changes)
- `ntp_offset_ms` — cached offset vs `pool.ntp.org` at insertion time

`verify --full` compares wall-clock and monotonic deltas between adjacent events on the same hostname + session. Any pair whose deltas disagree by more than **5 seconds** is reported as a `clockAnomaly` — hash chain still passes, but an auditor sees the clock jumped (NTP correction, manual change, VM pause/resume, or worse). Cross-machine or cross-session events are skipped since the comparison only makes sense within one clock.

```bash
redlog-cli chain verify --full
# OK — walked 1247 events, hash chain intact
#   current head: 9f2c...
#   anchor match: yes (anchor covers 1200)
#   clock anomalies: 2
#     evt-abc… wall_delta=63400ms mono_delta=412ms diff=62988ms host=op-laptop-01.local
#     evt-def… wall_delta=-1200ms mono_delta=850ms  diff=2050ms  host=op-laptop-01.local
```

## Future work

- Automatic retry with exponential backoff for `failed` anchors instead of only at the next hourly tick.

## Related

- [Agent integration](agent-integration.md) — REST surface
- [Skill: redlog-pentest](skills/redlog-pentest.md) — when to anchor during an engagement
