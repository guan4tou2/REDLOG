# RedLog REST API Reference

> **Status:** current  
> **Scope:** the REST API served by `src/core/api-server.ts`  
> **Last verified:** not re-verified in this pass

Complete reference for the HTTP API served by `src/core/api-server.ts`. The API binds `127.0.0.1` on the port written to `~/.redlog/api-port` (default 6660).

## Authentication

All endpoints except `GET /api/health` and `OPTIONS` require a Bearer token:

```
Authorization: Bearer <token>
```

Two kinds of token are accepted:

- **The operator's token** (`~/.redlog/api-token`, the project's, or a secondary
  operator's) is resolved to an `Operator` via `resolveOperatorByToken()`. It
  holds every capability below except `seed`, and `seed` too in a build with
  test hooks on.
- **A source credential** (`rlc1.<id>.<gen>.<secret>`, Spec 071 FR-071–076;
  `src/core/credentials.ts`) holds `append` only, limited to the kinds its class
  may write. Rows it writes are attributed to the primary operator. Nothing
  issues one yet (Spec 071 T044); until then every client holds the operator's
  token and nothing has changed for it.
- **A project's token from before the upgrade** (Spec 071 FR-078). The first
  time a project is opened after the upgrade, its token is registered as a
  `legacy` credential for that project and the project gets a new operator
  token (`rlo1.<hex>`), written to the project, `~/.redlog/api-token` and
  `~/.redlog/credentials/operator`. Anything that reads `api-token` on each
  call picks up the new token, as on a project switch. A copy of the old value
  held elsewhere (a hook copied by hand, a VPS, a plugin) keeps `append` on
  that project only, gets `403` on every other route, and `401` while another
  project is open.

### Capabilities

Every route needs exactly one capability (Spec 071 FR-070): `append`, `read`,
`control`, `export`, `sanitize`, `admin` or `seed`; the Endpoint Summary lists
which. `seed` belongs to the e2e fixture route, which exists only in a build
with test hooks on and is not listed here. A token without it gets `403` with `{ "error": "...", "capability": "<name>" }`
before the route reads its body. An `append` route takes a source credential
only for the kinds its class may write (the kind registry's `writers`; a
plugin's own `emits`), and `POST /api/http-verify` only from the HTTP proxy's.
A path or method that is not in the table is `404` for every valid token.

## Security

- **Host allowlist** — the Host name must be `127.0.0.1`, `localhost` or `[::1]`, with or without a port; a missing Host, or any other name, gets `400 bad host` (DNS rebinding protection). The port is not compared, so a remote hook over `ssh -R` keeps working.
- **No browser requests** — a request with any `Origin` header, or with `Sec-Fetch-Site` other than `none` or `same-origin`, gets `403 cross-site request refused`, before `/api/health` and before the token. No RedLog client sends either. No response carries CORS headers, so no preflight succeeds.
- **Sidecar self-heal** — rewrites `~/.redlog/api-token` and `api-port` on every request if either file is missing.
- **Request bodies** — routes that read JSON take an object. Unknown top-level
  fields return `400` and the error names them, with a suggested spelling where
  applicable. Source-specific event `data` remains free-form. Invalid JSON,
  non-object values and excessive nesting are rejected. Event ingestion uses a
  separate nesting limit.
- **Errors** — a `500` body is `{ "error": "internal error" }`; the detail goes to the app's log, not to the caller.
- **`limit`** — a positive integer; a larger value is clamped to the route's maximum (below). `0`, negative or non-integer values are `400`. `since` / `before` are non-negative integers (ms) or `400`.

## Endpoint Reference

### Health

#### `GET /api/health`

No auth required. Liveness check.

**Response:** `{ ok: true, version: "<semver>", projectOpen: boolean }`. Other routes return `503` when no project is open.

---

### Identity

#### `GET /api/whoami`

**Response:**
```json
{
  "operator": { "id": "...", "name": "...", "isPrimary": true, "createdAt": 0, "revokedAt": null },
  "engagementId": "client-pentest-q3"
}
```

With a source credential (FR-07B) the answer names the credential, not an
operator or the engagement. `status` is `unknown` until Spec 075 lands:

```json
{ "credential": { "id": "...", "class": "shell", "generation": 1 }, "status": "unknown" }
```

---

### What the API hands out

Every route that returns recorded content — `GET /api/events`,
`GET /api/events/search`, `GET /api/http/flows`, `GET /api/deconflict`,
`GET /api/http-body/<sha>`,
`POST /api/terminal/replay`, `GET /api/export/har` and
`POST /api/export/bundle` — returns only what the project's delivery lets
leave, the same judgement the app's Export menu shows. A row is withheld when
its target is out of scope (an excluded target counts as out of scope), when
RedLog cannot place it (it has no target, or the project has no scope) and the
operator has not answered for it in the Export menu, or when the operator
marked it not to be exported. There is no parameter that includes out-of-scope
rows.

A read answers with two more fields:

- `excluded`: how many of the rows it read were withheld (all reasons, both tiers).
- `delivery`: `{ basis, result }` — the chain head the answer was judged at, and
  the counts and the SHA-256 digests of the ids delivered and withheld.

`basis.scopeVersion` is `{ id, scopeHash }`: the `id` of the
`system:config_changed` row whose `scope.effective` version was in force at
`basis.chainHead`, and `scopeHash`, the hash of that scope (the row's
`scope.effective.to.hash`, not the row's chain `hash`). A read only looks the
version up. It is `null` when the project's scope on disk is not the last
version on the chain (no version yet, or `config.yaml` or the scope file was
edited since); the read still answers.

`basis.scopeBasis` says which scope the rows were judged by: `current` (the
project's scope now) or `at-event` (each row's scope at the time it happened).
A read is always `current`. The two exports take `scope_basis` (below).

A read writes nothing to the chain. Each of the two exports writes one chained
`system:export_sealed` row whose `delivery` is the same record with an export
id, the format and `destination: "api"` (see `docs/audit-trail.md`). Before it
reads, an export writes a `scope.effective` version (`basis: "observed"`) when
the scope on disk is not the last one on the chain. Its `basis.scopeVersion`
is never `null`: when the version cannot be written or does not match, the
export answers `500` and writes no file.

### Events

#### `POST /api/events`

Long-lived producers can pin the intended project with the optional
`X-Redlog-Engagement: <engagementId>` header. A mismatch returns `409` without
writing evidence. The event route also rejects a project change while reading
the request body. The external session recorder pins its header and credentials
at launch and never retries omitted output into a new project.

Primary event ingestion. The server strips `operator_id` and `operatorId` from
the envelope and `data`. Attribution comes from the Bearer token only.
Existing producers may use `agentType` and `targetId` and send an `_identity`
stamp to pin the engagement.

**Body:**

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `agent_type` | string | `"external"` | External event source: `scanner`, `shell`, `terminal`, `dns`, `external`, `agent`, `marker`, `process`, `credential_use`, `file_transfer`, `screenshot`, `browser`, `http_navigation`, `pcap` |
| `data` | object | `{}` | Event payload. Shell events expect `command`, `subtype` (`command_start`/`command_end`), etc. |
| `target_id` | string | — | Target host/IP |

**Auto-processing for `shell` events:** target extraction, scope violation checks, cleanup detection (history -c, shred, etc.), file transfer detection, loot scanning, plugin command tagging, redaction. No `pivot` row is written ([2026-12-25 decision](records/2026-12-25/DECISIONS.md) §1); tunnels are read from the command rows for display.

**Responses:** `201` (created), `200` (recording paused — event skipped), `400` (invalid body), `403` (disallowed event type or marker amendment), `409` (duplicate or changed engagement), `413` (body size/nesting limit). Invalid or disallowed events do not mark capture as failed. A failure to write an accepted event is reported in capture health.

The `201` of a shell `command_start` whose target the project's scope explicitly excludes (an `excludeTargets` rule matched) carries one extra key, `scope_excluded`, first in the body: `{"scope_excluded":"<target>", ...event}`. It is only in the response, never stored or published, and only when the target is made of `A-Za-z0-9._:-` (at most 253 characters). Every other answer is unchanged. The bash and zsh hooks use it to print one line at the next prompt.

A `system` producer heartbeat is a narrow exception: `data` must contain only `subtype: "producer_heartbeat"` and a valid `producer` ID; it is not a general external event type.

#### `GET /api/events`

**Query params:** `agent_type`, `limit` (default 100, max 1000), `since`, `before`, `target_id`, `cursor` (the `nextCursor` of the previous page)

**Response:** `{ count: number, events: Event[], excluded: number, delivery, hasMore: boolean, nextCursor: string | null }`

Newest first. `limit` bounds the rows read. Withheld rows are left out, so `count` can be
lower than `limit` while older rows exist; `excluded` says how many were left out.
Paging is over the rows read: follow `nextCursor` until `hasMore: false`. A
cursor the store cannot read is `400`, never the first page again.

#### `GET /api/events/search`

**Query params:** `q` (2 to 1000 chars, the app's query language — see
[SPEC-search-query-semantics.md](domain/SPEC-search-query-semantics.md)),
`limit` (default 100, max 1000), `cursor` (the `nextCursor` of the previous page)

**Response:** `{ count: number, events: Event[], excluded: number, delivery, hasMore: boolean, nextCursor: string | null, toolSession?, behind?: { rows: number, total: number } }`

Paging is over the rows the query read: `hasMore` and `nextCursor` count withheld rows too.

`behind` is present while the saved-content index catches up after a format
upgrade or a prune. Saved-body text in `rows` of `total` content rows is still
outside the search. Event text remains searchable. With `behind`, the answer
is incomplete regardless of `hasMore`. Ask again until `behind` is absent, then
follow `nextCursor` until `hasMore: false`. A cursor issued with `behind` is
refused once coverage changes (`500`, "coverage changed; refresh the query").

`400` for an unparsable query (`reason`, `token`; a `q` over 1000 characters is
`reason: "too-long"`) or a cursor the store cannot
read. An unquoted `status:<value>` term is `400` with
`reason: "unsupported-field"` and the offending `token`: this search has no
HTTP status condition. The conditions are `event`, `session`, `transcript`,
`tool`, `operator`, `source` and `provider`; any other `word:value` is
searched for as text, and so is a quoted `"status:500"`. Use HTTP history or
HAR export for HTTP status codes such as `status:500`. A search failure
returns `500`.

#### `GET /api/events/count`

**Response:** `{ count: number }`

---

### Markers

#### `POST /api/marker`

**Body:** `{ title, notes?, target_id? }`

A new mark has a title and notes. `severity` and `category` are unknown fields and return `400`.

Defaults: `title` → `"Untitled"`. `title` is cut at 200 characters and `notes` at 10 000, as in the app.

**Response:** `201` with the created event.

There is no REST route for amending a marker, and `POST /api/events` refuses
`agent_type: "marker"` with `data.subtype: "amended"` (403). A correction says
an operator changed what a finding claims; routing a forged one through
validation would make it well-formed rather than refused. Amendments are written
from the app's Inspector.

API consumers receive raw rows, so a marker read over the API carries
what it said when it was written. To show what it says now, fetch the marker's
amendments (`agent_type: "marker"`, `data.subtype: "amended"`,
`data.markerId` = the marker id) and apply them in insertion order.

#### Marks that were bookmarks

Builds up to v0.19.0 had a Bookmarks page with its own table and its own
`/api/bookmarks` routes. Both are gone. When a project from such a build is
opened, each bookmark becomes one `marker` row: `title`, `notes` and `url` as
they were stored, `atTimestamp` the time the bookmark was made, and
`data.bookmark` = `{ id, createdAt, context }` with what the bookmark held
(`context.externalIP`, or `context.lastKnownExternalIP` = `{ address, readAt }`
when the reading was not current, plus the browser URL and title and the last
command). These marks are withheld from every exit until the operator switches
「不匯出」 off for them, so the API does not hand them out before that.

To note an endpoint to come back to, write a marker with the URL in its title
or notes. To list marks, `GET /api/events?agent_type=marker`.

---

### Loot

#### `POST /api/loot/scan`

**Body:** `{ text, targetId?, source? }`

**Response:** `{ findings: [{ type, value, confidence }] }` or `503` if detector unavailable.
`413` when `text` is longer than 131 072 characters; nothing is scanned.

---

### Evidence files

#### `POST /api/artifact`

**Body:** `{ path, terminal_id? }` — `path` is an absolute path on this machine, at most 4096 characters; `terminal_id` is at most 200.

Copies the file into the project's `artifacts/` and records an `artifact_added` row with `source: "terminal"`. This is what `redlog attach <file>` calls: typing the command is the pick, so there is no dialog. A zero-byte file is refused.

**Response:** `201` with `{ stored, sha256, size, duplicate, event_id }`. Failures answer `{ error, code }`: `400` for `not-a-file`, `unreadable` or `empty` (and for a `path` that is not absolute), `413` for `too-large` (200 MiB), `507` for `no-space`, `500` for `copy-failed`. `503` when no project is open.

---

### Screenshot

#### `POST /api/screenshot`

**Response:** `{ captured: boolean, filePath: string | null }` or `503`.

---

### Status

#### `GET /api/status`

**Response:** `{ ip: IPStatus | null, eventCount: number, scopeViolations: number, capture: CaptureHealth }`

#### `GET /api/capture`

**Response:** Detailed capture health metrics.

---

### Configuration

#### `GET /api/config`

**Response:** Full engagement configuration object.

---

### Scope

#### `GET /api/scope`

**Response:** `{ configured: boolean, targets: string[], violationCount: number }`

`violationCount` is how many out-of-scope observations RedLog has counted since the app started or the project was switched. It stops at 500. It is not the number the Scope screen shows: the screen counts the observations that still stand in the project database. The observations themselves, their hosts and commands, are not returned.

---

### Recording

#### `GET /api/recording`

**Response:** `{ recording: boolean }`

#### `POST /api/recording`

**Body:** `{ action: "pause" | "resume" | "toggle" }` — required. A missing or unknown action is `400` and recording does not change.

**Response:** `{ recording: boolean }`

---

### Operators

#### `GET /api/operators`

**Response:** `{ operators: [{ id, name, isPrimary, createdAt, revokedAt }] }`

---

### Terminal Replay

#### `POST /api/terminal/replay`

**Body:** `{ eventId }` — ID of a `command_end` event from the builtin terminal.

**Response:** `{ command, exitCode, durationSec, castPath, startMs, endMs, bytes, text, truncated, delivery }`

A `command_end` row the delivery withholds answers `404 { error: "event not found" }`, like a missing one.

---

### Evidence Chain

#### `GET /api/chain`

**Response:** `{ length: number, lastAnchor: Anchor | null }`

#### `GET /api/anchors`

**Query params:** `limit` (default 50, max 1000)

**Response:** `{ anchors: Anchor[] }`

#### `POST /api/anchors`

Anchor current chain head immediately.

**Response:** `201 { anchor }`

#### `GET /api/anchors/verify`

**Query params:** `full=1` for full chain walk (async); otherwise latest-anchor prefix check only.

**Response:** Verification result.

#### `POST /api/anchors/upgrade-all`

Fetch upgraded OTS proofs from calendars for all pending anchors.

#### `POST /api/anchors/:id/upgrade`

Upgrade a specific anchor.

**Response:** `{ anchor }` or `404`.

#### `GET /api/anchors/:id/ots`

Download `.ots` proof file.

**Query params:** `calendar` (optional — filter to a specific calendar's receipt)

**Response:** Binary `application/octet-stream` with headers `X-Redlog-Head-Hash` and `X-Redlog-Calendar`.

---

### Clock

#### `GET /api/clock`

**Response:** `{ ntpOffsetMs, lastQueryAt, hostWallMs }`

---

### Export

#### `POST /api/export/bundle`

Produce a signed project bundle in `<projectDir>/exports/`. Send no body, an
empty JSON object, or `{ "scope_basis": "current" | "at-event" }`. Other body
fields and any query parameter return `400`, with the unsupported names in the
error. This route has no time or target filters.

`scope_basis` (Spec 077 FR-118) chooses the scope each row is judged by.
`current`, the default, is the project's scope now. `at-event` is the scope in
force when the row happened, replayed from the chain's scope versions: a row
that was in scope then is delivered, a row that was out of scope then is
withheld as out of scope, and a row whose scope then cannot be told is asked
about (withheld as unanswered). Rows recorded before the project's first scope
version are in that last group. The seal's `delivery.basis.scopeBasis` says
which was used. Any other value returns `400 { error: "scope_basis must be
current or at-event" }`.

The bundle holds the rows the delivery lets leave (see "What the API hands
out"). Its seal carries `delivery` with `destination: "api"`.
`redlog-cli export bundle` calls this route; `--scope-basis at-event` sends
`scope_basis`.

Appends a chained `system.logged_tier_digest` event (when the logged tier has
rows and a primary operator exists) and bundles both tiers as they stood at
that event: rows recorded while the bundle is being written are not in it.
Requests are handled one at a time; a second waits for the first.

**Response:** `201 { outDir, manifest }`; `500 { error: "export failed" }`.

---

#### `GET /api/export/har`

**Query params:** `since`, `before`, `target_id`, `limit` (maximum 50000),
`scope_basis` (`current`, the default, or `at-event`; as for the bundle above).

Returns a HAR attachment of the scanner rows the delivery lets leave. Before
the HAR is sent, RedLog writes one chained `system:export_sealed` row whose
`delivery` names the SHA-256 of the bytes it is about to send, so every call
adds one row to the chain. If that row cannot be written the answer is
`500 { error: "export failed" }` and no HAR is sent; if the project changed
while the HAR was being written, `409`. Unknown query parameters return `400`
and the error names them.

#### `GET /api/http/flows`

Captured HTTP flows, paged by flow: each flow is its `http_request_start` and
`http_response` rows, newest flow first.

**Query params:** `target_id`, `since`, `before` (both on the request's start),
`method`, `status` (a status or its first digits: `4`, `40`, `404`), `host`,
`q` (text in the URL, host or content type), `limit` (flows; default 50, max
500), `cursor`

**Response:** `{ count: number, flowCount: number, events: Event[], excluded: number, delivery, hasMore: boolean, nextCursor: string | null }`

The rows go through the delivery like every read above: a withheld row is left
out and counted in `excluded`, and a masked value leaves masked. A body stored
outside the row comes back inline, masked; its `*_ref` stays only while the
masking changed nothing, and `GET /api/http-body/<sha>` serves it. An unknown
field, a bad `status`, `limit`, time or cursor is `400`.

#### `GET /api/deconflict`

The de-confliction table for one target: one row per action RedLog recorded on
it, newest first, for a blue team to match against its own alerts. The Export
menu's de-confliction export shapes the same rows (`src/core/deconflict.ts`).

**Query params:** `target_id` (required; the IP address or domain as RedLog
recorded the target, compared case-insensitively), `since`, `before`, `limit`
(rows read; default 200, max 1000), `cursor`, `format` (`json` or `csv`,
default `json`)

**Response:** `{ target, columns, count: number, rows: Row[], scanned: number, excluded: number, delivery, hasMore: boolean, nextCursor: string | null }`

A row is `{ timeUtc, sourceIp, operator, tool, command, url, target, eventId }`,
made from the delivered rows only, so a withheld row is not in the table and a
masked command stays masked. Rows that follow an action (a command's end and
output, an HTTP response, an agent's tool result, a DNS answer) and RedLog's own
rows are not actions and are left out; a kind RedLog does not know is shown.
`scanned` is the rows read; paging is over them, so a page can hold fewer
`rows` than `limit` while `hasMore` is `true`. `format=csv` answers
`text/csv` with the same columns, header first (a cell that starts with `=`,
`+`, `-`, `@`, a tab or a CR is quoted behind a leading `'`, so a spreadsheet
shows it as text instead of running it), and the page state in
`X-Redlog-Has-More`, `X-Redlog-Next-Cursor` and `X-Redlog-Excluded`. A missing
`target_id`, an unknown field, a bad time, `limit`, `format` or cursor is `400`.
No row does not prove nothing happened: it says nothing was recorded, or
everything recorded was withheld (`excluded`).

#### `GET /api/http-body/<sha>`

`<sha>` is a 64-character lowercase hexadecimal body hash.

**Query params:** `encoding` (`text` or `base64`, default `text`).

Returns `{ data, encoding, file, delivery }` while a delivered row still refers
to the body. A body no delivered row refers to — missing, withheld with its
rows, or replaced by one of the operator's manual replacements — returns
`404 { error: "body not found" }`.

---

### Capture verification

#### `POST /api/http-verify`

**Body:** `{ scheme, nonce?, user_agent?, rejected? }`

Capture-adapter verification reports are validated by `parseVerifyReport` in
`src/core/http-verify.ts`. Returns `200 { ok: true }`, or `400` for a malformed
report. While paused it returns `200 { ok: true, skipped: "recording paused" }`.

## Endpoint Summary

| Method | Path | Capability | Category |
|--------|------|------|----------|
| GET | `/api/health` | none | Health |
| GET | `/api/whoami` | append | Identity |
| POST | `/api/events` | append | Events |
| GET | `/api/events` | read | Events |
| GET | `/api/events/search` | read | Events |
| GET | `/api/events/count` | read | Events |
| POST | `/api/marker` | append | Markers |
| POST | `/api/loot/scan` | control | Loot |
| POST | `/api/artifact` | append | Evidence files |
| POST | `/api/screenshot` | control | Screenshot |
| GET | `/api/status` | read | Status |
| GET | `/api/capture` | read | Status |
| GET | `/api/config` | read | Config |
| GET | `/api/scope` | read | Scope |
| GET | `/api/recording` | read | Recording |
| POST | `/api/recording` | control | Recording |
| GET | `/api/operators` | admin | Operators |
| POST | `/api/terminal/replay` | read | Terminal |
| GET | `/api/chain` | read | Chain |
| GET | `/api/anchors` | read | Chain |
| POST | `/api/anchors` | control | Chain |
| GET | `/api/anchors/verify` | read | Chain |
| POST | `/api/anchors/upgrade-all` | control | Chain |
| POST | `/api/anchors/:id/upgrade` | control | Chain |
| GET | `/api/anchors/:id/ots` | read | Chain |
| GET | `/api/clock` | read | Clock |
| POST | `/api/export/bundle` | export | Export |
| GET | `/api/export/har` | export | Export |
| GET | `/api/http-body/<sha>` | read | Events |
| GET | `/api/http/flows` | read | Events |
| GET | `/api/deconflict` | read | Events |
| POST | `/api/http-verify` | append | Capture |
