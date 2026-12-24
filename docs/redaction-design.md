# Redaction: capture full, sanitize on export

> **Status:** current. [Spec 077](../specs/077-personal-content-and-delivery/spec.md) (Draft) plans to replace layer 4 with a delivery decision; until it lands, this page describes the code  
> **Scope:** redaction from capture to export  
> **Last verified:** 2026-12-24 at `5477a3fa`, by reading `src/core/redaction.ts`, `src/core/ingest.ts`, `src/core/sanitize.ts`, `src/core/delivery/file-mask.ts` and `src/core/bundle-export.ts`

RedLog stores the full text it captured, records where the sensitive parts are,
and changes bytes only in a copy that leaves the machine.

Redacting at capture would be a lossy edit made before the hash chain closes over
the record. A false positive could not be undone, nobody could answer "what did
that command actually print", and a redacted entry would look like an empty one.
RedLog did work that way once; rows written then still hold
`[REDACTED_ENTROPY_x.x]` placeholders, and their original bytes are gone.

## The layers

| Layer | What it does | Changes stored bytes |
|---|---|---|
| 1. Capture | the raw text goes into the event and the SHA-256 chain | no |
| 2. Detect | a scan records spans in `data.redactions` | no |
| 3. Display | not built: the app does not mask these spans on screen | no |
| 4. Export | what leaves is masked in the outgoing copy | no; the source row stays |

Each layer above 1 only adds. None edits an existing event.

## Layer 2 — detect

`scanWrite()` returns spans from the operator's denylist, plugin denylists and an
entropy test. `ingest()` stores them on the event with the field they came from:

```ts
data.redactions = [
  { field: 'output', start: 120, end: 160, pattern: 'entropy', hint: '…' },
  { field: 'output', start: 300, end: 340, pattern: 'denylist', hint: '…' }
]
```

A producer that does not go through `ingest()` calls `redactFields()`. Detecting
is part of writing: `sanitize` skips a field with no span, so an event stored
without spans can never be masked by `sanitize`.

The settings are `redaction.allowlist`, `denylist`, `entropyThreshold` and
`minLength`. A plugin can add denylist entries and cannot add allowlist entries.

## Layer 3 — display

An earlier version masked spans in the Timeline and appended a
`system.secret_revealed` event when the operator revealed one. That path was
removed. Older projects can still hold the event.

## Layer 4 — export

Two mechanisms work here, and they cover different outputs:

| Output | Masked by |
|---|---|
| File exports other than the evidence bundle, and API reads of events | the delivery engine (`src/core/delivery/redact.ts`), automatically, from the raw values |
| Evidence bundle | `sanitize` only |

**The evidence bundle is not masked automatically.** `fileDeliveryMask()` returns
no mask for it, so a secret nobody sanitized ships in the bundle as captured.

### `sanitize`

```
redlog-cli sanitize <event-id> [<event-id> …] --fields output,command --dry-run
redlog-cli sanitize <event-id> [<event-id> …] --fields output,command --confirm --reason "pre-delivery scrub"
```

`POST /api/sanitize` does the same. For each event and field with spans, it:

1. writes the masked text to `sanitized_events`, a separate table;
2. appends a chained `system.sanitized` event with the source events, the fields,
   the sha256 of each replacement and the reason.

The bundle export then writes the replacement where one exists. The exported
row's `hash` still refers to the original bytes, so checking that row against
the chain needs the source database or the paired `system.sanitized` event.

## What this catches, and what it does not

**Catches**

- Silent redaction after the fact: a sanitize pass always leaves a chained
  `system.sanitized` event.
- False positives: the raw bytes are still on the source machine.

**Does not catch**

- Someone with access to the local files. They read the raw database. Use disk
  encryption (FileVault, BitLocker).
- An operator who sanitizes and then rewrites the whole chain. OpenTimestamps
  anchoring covers that; see [audit-trail.md](audit-trail.md).

## Prior art

Ghostwriter's [`OplogSanitization`](https://github.com/GhostManager/Ghostwriter/blob/master/ghostwriter/oplog/models.py)
records `sanitized_at`, `sanitized_by` and `fields` for each pass on a shared
server. RedLog adds the chained event, so the record of a sanitize pass survives
an edit of the database.
