# Redaction: detect at write, mask at delivery

> **Status:** current  
> **Scope:** redaction from capture to export  
> **Last verified:** 2026-12-24, by reading `src/core/redaction.ts`, `src/core/ingest.ts`, `src/core/delivery/redact.ts`, `src/core/delivery/file-mask.ts`, `src/core/delivery/replacements.ts` and `src/core/bundle-export.ts`

RedLog stores the full text it captured and records where the sensitive parts
are. Bytes change only in what leaves the machine, and they change there by the
policy in force at the time of delivery.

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
| 3. Display | the UI masks by those spans | no |
| 4. Delivery | every exit masks what leaves, by the current policy | no; the source row stays |

Each layer above 1 only adds. None edits an existing event.

## Layer 2 — detect at write

`scanWrite()` returns spans from the operator's denylist, plugin denylists and an
entropy test. `ingest()` stores them on the event with the field they came from:

```ts
data.redactions = [
  { field: 'output', start: 120, end: 160, pattern: 'entropy', hint: '…' },
  { field: 'output', start: 300, end: 340, pattern: 'denylist', hint: '…' }
]
```

A producer that does not go through `ingest()` calls `redactFields()`.

The settings are `redaction.allowlist`, `denylist`, `entropyThreshold` and
`minLength`. A plugin can add denylist entries and cannot add allowlist entries.

Delivery does not read these spans (Spec 077 FR-051). They say what the write
path found; what leaves is decided again at delivery.

## Layer 4 — mask at delivery

Every exit masks a delivered row the same way (`fileDeliveryMask`,
`src/core/delivery/file-mask.ts`): JSON, NDJSON, timeline, HAR, the evidence
bundle, and the API reads of events, bodies and replays.

1. **The operator's manual replacements** (`delivery_replacements`). These are
   the values the retired `sanitize` action made. A project that has them keeps
   them: each project open copies them from the table that action wrote, with
   the digest of each and the chained `system.sanitized` row that recorded it
   (`src/core/db/retired-manual-replacements.ts`). Nothing makes new ones.
2. **The current policy** (`src/core/delivery/redact.ts`) over every string leaf
   of the row's `data`, at any depth: the operator's and plugins' literal
   denylist, loot values found in the project, credential shapes (headers,
   cookies, query keys, named fields, hex keys), and operator identifiers when
   the export asks for it. There is no entropy rule at delivery (ruling 44):
   a high-entropy secret that matches nothing above is delivered as captured.
3. **Saved text bodies** are read in and masked too. A replaced body is
   delivered inline and its reference is dropped, so the stored body is not
   shipped.

What could not be read (screenshots, recordings, bodies stored as bytes,
artifacts) is listed, never called redacted. A bundle lists it in
`manifest.unredactable`.

### What a recipient can check

A masked row's `hash` still refers to the original bytes. A version 5 bundle
declares each delivered leaf that is not the chain's in a chained, signed
`system.redacted` row just before the seal: the field and the sha256 of what
was delivered in its place. Both verifiers check the link of each such row and
each declared value, and say how many rows they could not check against the
chain. See [audit-trail.md](audit-trail.md#redacted-rows-bundle-version-5).

## What this catches, and what it does not

**Catches**

- A secret the policy knows, in any field, at any depth, in every exit.
- Silent substitution in a bundle: a replaced value that is not the one the
  export declared fails verification.
- False positives: the raw bytes are still on the source machine.

**Does not catch**

- A secret that matches no rule of the policy.
- Someone with access to the local files. They read the raw database. Use disk
  encryption (FileVault, BitLocker).
- That the fields of a masked row that were not replaced equal the original:
  the row's hash cannot be checked once any of it is replaced.
