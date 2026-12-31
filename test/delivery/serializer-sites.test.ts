// Spec 077 T001 (FR-090, last clause): every place src/ turns a value into JSON
// text, counted and labelled.
//
// FR-090 ends with "also scan `JSON.stringify(` applied to an event array".
// `single-exit.test.ts` measures who READS the evidence tables; it cannot see a
// file that is handed rows by its caller and writes them out
// (`ndjson-export.ts`, `export-events-file.ts`). A serializer call is where
// that shows, so this file measures the calls.
//
// A "serializer site" is a call of `JSON.stringify(`, `jsonStringify(` (defined
// in src/core/ingest/depth.ts) or `canonicalStringify(` (defined in
// src/core/db/event-write.ts) in a .ts or .tsx file under src/ (not .d.ts), in
// comment-stripped source. The definitions are not sites; a recursive call
// inside a definition is. Two calls on one line are two sites. A match inside
// a string or template literal would still be a site; none exists today.
//
// The labels, defined once. A label is a reading of the call site (what the
// argument is, where the returned text goes), never of the file name:
//
//   delivery   a site in a file under src/core/delivery/. A file
//              under that path may only have this label, and no file outside
//              it may.
//   exit       the value is an event row, a list of event rows, or content
//              taken from an event row's `data`, and the text is written to
//              something outside the app: an export file, an API response, an
//              extension. These are FR-090's violations.
//   operator   the value is event content, and the text goes to the operator's
//              own screen or clipboard inside the app.
//   internal   the value is event content, and the text stays inside RedLog:
//              stored in a table, a sidecar or a spool; hashed for the chain, a
//              digest, a fingerprint or a cache key; sent between RedLog's own
//              processes; or compared and dropped.
//   notEvents  the value holds no event content: configuration, preferences,
//              manifests, plugin metadata, UI state, protocol messages, and
//              identifiers (event ids, target ids, flow ids, cursors, query
//              terms) bound as parameters. The rows those ids select are not
//              serialized by the call.
//
// Where one call serializes a value that holds event content on some paths and
// not on others (a generic response helper), it takes the stricter label, in
// the order exit > operator > internal > notEvents, and `why` says which paths
// carry event content. `api-server.ts` `json()` is that case.
//
// `EXIT_SERIALIZER_BASELINE` is the sum of `exit` over the table. It is
// compared with `toBe`, so it cannot fall by relabelling a site without the
// relabelling showing in this file's diff: the number is a decision recorded
// in a diff, not a value that drifts. It may only fall. What Phase 1 does with
// the exit sites (route them through `deliver()` or remove the serializer from
// the exit) is decided when the writers and the API routes move (T014, T016);
// this file does not decide it.
//
// What this scan cannot see:
//
//   - Text built without these three names: template strings, `.join()`, a CSV
//     builder, a `Buffer` made from a field, `String(value)`, `yaml.dump`
//     (`profile-export.ts` writes YAML that way).
//   - Text serialized once and written later by another file. The write is not
//     a site; the serialization is. `bundle-export.ts` writes `row.data` that
//     an earlier site already turned into text, and `har-export-stream.ts`
//     writes entries that `readFlow` built.
//   - `cli/`, `plugins/`, `hooks/` and `tools/`. FR-090 names `src/**`, and so
//     does this scan.
//   - A call through an alias or a callback: `.map(JSON.stringify)` has no
//     `(` after the name; `const stringify = JSON.stringify` hides the name.
//   - SQL that serializes: `json_object(`, `json_array(` and
//     `json_group_array(` in a query text build JSON inside SQLite.
//     `src/core/evidence-content.ts` builds an object from fields of `data`
//     that way; `src/core/activity-projection.ts` and
//     `src/core/db/activity-queries.ts` build key tuples and lists of ids.
//   - A site that serializes an argument it was handed (`json()` in
//     `api-server.ts`, `safePretty` in HttpDetail.tsx): the label is the
//     strictest value any caller passes today, and a new caller that passes
//     event content to a `notEvents` helper is not seen.
//   - Whether the `why` beside a file is true. The scan finds a call; only
//     reading it says what it serializes.
//   - The clipboard. `operator` includes `writeClipboard(...)` in the
//     renderer; the text leaves the app there, and nothing here follows it.
//
// A new serializer site fails the sum test until someone reads it and labels
// it. A new `exit` fails the baseline test until someone raises the baseline
// on purpose, and Spec 077 says why that is the wrong direction.

import fs from 'fs'
import path from 'path'
import glob from 'fast-glob'
import { describe, expect, it } from 'vitest'
import { repoRelative } from '../helpers/repo-path'

const ROOT = path.join(__dirname, '..', '..')

type SiteLabel = 'delivery' | 'exit' | 'operator' | 'internal' | 'notEvents'
const LABELS: readonly SiteLabel[] = ['delivery', 'exit', 'operator', 'internal', 'notEvents']

interface SiteEntry {
  delivery?: number
  exit?: number
  operator?: number
  internal?: number
  notEvents?: number
  /** One sentence: what the sites of this file serialize, and for which reader. */
  why: string
}

// ─────────────────────────────────────────────────────────────────────────────
// The measurement
// ─────────────────────────────────────────────────────────────────────────────

/** Blank, not delete, so line numbers survive. Same rule as single-exit.test.ts:
 *  a block comment is blanked, a line whose first non-space is `//` is emptied,
 *  and a trailing `//` is left alone because cutting at `//` would eat `http://`. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((l) => (l.trim().startsWith('//') ? '' : l))
    .join('\n')
}

const SITE_NAMES = ['JSON.stringify', 'jsonStringify', 'canonicalStringify'] as const
// A name after a dot still counts (`depth.jsonStringify(`, `globalThis.JSON.stringify(`);
// a longer identifier that ends in one of the names does not (`myjsonStringify(`).
const SITE_CALL = /(?<![\w$])(JSON\.stringify|jsonStringify|canonicalStringify)\s*\(/g

interface Site { file: string; line: number; name: (typeof SITE_NAMES)[number] }

function measureSites(): Site[] {
  const sites: Site[] = []
  const files = glob.sync('src/**/*.{ts,tsx}', { cwd: ROOT, absolute: true, ignore: ['**/*.d.ts'] })
    .map((abs) => repoRelative(ROOT, abs))
    .sort()
  for (const file of files) {
    const lines = stripComments(fs.readFileSync(path.join(ROOT, file), 'utf8')).split('\n')
    lines.forEach((text, i) => {
      for (const m of text.matchAll(SITE_CALL)) {
        // `function jsonStringify(` and `function canonicalStringify(` define; they do not call.
        if (/\bfunction\s+$/.test(text.slice(0, m.index))) continue
        sites.push({ file, line: i + 1, name: m[1] as Site['name'] })
      }
    })
  }
  return sites
}

function sitesPerFile(sites: Site[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const s of sites) out[s.file] = (out[s.file] ?? 0) + 1
  return out
}

const total = (e: SiteEntry): number => LABELS.reduce((n, k) => n + (e[k] ?? 0), 0)

// ─────────────────────────────────────────────────────────────────────────────
// The table: one entry per file with at least one site
// ─────────────────────────────────────────────────────────────────────────────

const SITES: Record<string, SiteEntry> = {
  'src/core/active-identity.ts': {
    notEvents: 1,
    why: 'The active engagement and operator ids, written to the identity file the hooks read.'
  },
  'src/core/activity-projection.ts': {
    internal: 3, notEvents: 1,
    why: 'Pairing and operation keys built from an event row\'s ids and `data` ids (flow_id, command_id, transcript_uuid) for RedLog\'s own projection; the one `notEvents` site is the constant list of HTTP agent types bound as an SQL parameter.'
  },
  'src/core/agent-cause-bridge.ts': {
    notEvents: 3,
    why: 'Claude Code\'s own settings.json, rewritten with or without the #15 cause bridge hooks, and compared before and after so an unchanged file is not rewritten. No event row is read.'
  },
  'src/core/api-server.ts': {
    exit: 1,
    why: 'The one `json()` response helper of the local API: every route answers through it, so event rows leave in the response body on the routes that return events and nothing but status fields on the others.'
  },
  'src/core/bundle-export.ts': {
    exit: 3, internal: 1, notEvents: 5,
    why: 'One line writer (`jsonLine`) writes every line of events.jsonl, events_logged.jsonl and v5 `intervals.jsonl` (spans rebuilt from the delivered rows: their ids, times and values); two more re-serialize a delivered row\'s `data` after a manual replacement; one folds each delivered logged row into the v5 `tiers.loggedDigest` and drops the text; the other three write the anchors list, the public operator fields and the manifest, none of which holds event content; two compare the approved AI transcripts\' file list (paths, digests, byte and replacement counts) with the approval row and drop the text (Spec 080).'
  },
  'src/core/bundle-import/build.ts': {
    internal: 3, notEvents: 2,
    why: 'C3.2(a) bundle import: two re-serialize a line, and its `data`, the verifier just read, to compare with the text and drop it (the round-trip rule); one rewrites each row read back from the view database and hashes it for the recheck, then drops the text; the other two are the bundle version in a refusal and the list of a row\'s column names stored with its line.'
  },
  'src/core/bundle-import/view-marks.ts': {
    notEvents: 1,
    why: 'C3.2(a) B2b: the row ids the renderer asked about, bound as one JSON array for `json_each` in the flagged-value query; no event content.'
  },
  'src/core/bundle-import/reexport.ts': {
    exit: 1, internal: 2, notEvents: 7,
    why: 'C3.2(a) B2d-1, re-export of a bundle view: one writer (`eventText`) writes a source row re-masked by this export (the row and its `data`) into events.jsonl, and the intervals.jsonl spans rebuilt from the carried rows; two compare a row\'s `data` before and after the mask and drop the text; the rest are this export\'s own provenance, redaction and seal rows and their `data`, operators.json, the manifest and a copy of the source\'s delivery record, none of which holds event content.'
  },
  'src/core/bundle-import/import.ts': {
    notEvents: 1,
    why: 'C3.2(a): the view\'s completion file (a version, a time and the verdict category); no event content.'
  },
  'src/main/services/bundle-import-protocol.ts': {
    internal: 1,
    why: 'C3.2(a): measures a message from the bundle import process (which can quote sanitized bundle text in a refusal) against the size cap, and drops the text.'
  },
  'src/core/bundle-verify.ts': {
    internal: 3, notEvents: 1,
    why: 'Re-serializes each logged-tier row of a bundle under test to compare its digest with the one the manifest declares; the text is hashed and dropped. Two more internal sites (v6, B2d-4) put a source operator and the re-export\'s entry for it in canonical form to compare them; the text is compared and dropped. The `notEvents` site quotes an unknown v5 `evidence.kind` value in the verdict line.'
  },
  'src/core/cast-content-source.ts': {
    notEvents: 1,
    why: 'A cache key made of a recording directory, a ref and an offset range; locations only, no recorded text.'
  },
  'src/core/cast-index.ts': {
    notEvents: 1,
    why: 'Feeds each cast file\'s relative path, hash, size and status to the index revision digest; file metadata, not terminal output.'
  },
  'src/core/chain-anchor.ts': {
    notEvents: 2,
    why: 'OpenTimestamps calendar receipts stored in the chain_anchors table; hashes and receipts, no event rows.'
  },
  'src/core/config-apply-plan.ts': {
    notEvents: 4,
    why: 'Compares two configuration values by their JSON text to find which settings changed.'
  },
  'src/core/config-patch.ts': {
    notEvents: 2,
    why: 'Quotes a rejected path segment in an error and measures the size of a configuration patch.'
  },
  'src/core/credential-detector.ts': {
    notEvents: 1,
    why: 'A description of the detector\'s own rules (flag names, program names, pattern sources) that the delivery engine hashes into policyVersion; no event content.'
  },
  'src/core/credentials.ts': {
    notEvents: 1,
    why: 'Writes the machine-level credential registry: ids, classes, digests and MAC keys, no event content.'
  },
  'src/core/db/activity-queries.ts': {
    internal: 2, notEvents: 4,
    why: '`fingerprint()` hashes query, snapshot and cursor values but also each row\'s `data` through the digest SQL function, and the classification SQL function stores a JSON classification of `data`; the other sites are cursors, event-id lists and filter lists bound as SQL parameters.'
  },
  'src/core/db/event-queries.ts': {
    notEvents: 15,
    why: 'Event ids, target ids, flow ids, query terms, cursors, tool-call keys, tool-call ids (#15) and the agent types of a UI v2 source chip serialized as SQL parameters, cache keys and page cursors; the rows they select are read here but never serialized here.'
  },
  'src/core/db/event-write.ts': {
    internal: 9,
    why: 'The write path: canonical text of each event row for the chain hash and the logged-tier digest, and the JSON stored in the `data` and raw-ref columns of events and events_logged.'
  },
  'src/core/delivery/redact.ts': {
    delivery: 1,
    why: 'A description of the engine\'s built-in rules, hashed into policyVersion: rule ids and pattern sources, nothing from a row and nothing from the operator\'s lists.'
  },
  'src/core/delivery/replacements.ts': {
    delivery: 1,
    why: 'A revision hash over the manual replacements\' event ids, field names and value digests (Spec 077 T055); the replaced values are not in it.'
  },
  'src/core/delivery/rule-store.ts': {
    delivery: 1,
    why: 'Private, owner-only machine policy storage.'
  },
  'src/core/evidence-content.ts': {
    notEvents: 1,
    why: 'A content version hash over ids, a content digest and a byte count; no content bytes.'
  },
  'src/core/evidence-rules.ts': {
    internal: 1, notEvents: 5,
    why: '`chainedRowCanonical` makes the canonical text of a chained row for verification; two sites digest a bundle manifest, which holds no event content; two compare the manifest\'s AI transcript file list with the approval row\'s and drop the text, and one quotes an approval row\'s unknown version number in the verdict (Spec 080).'
  },
  'src/core/export-attachments.ts': {
    notEvents: 1,
    why: 'A digest over attachment ids, file hashes and sizes; no attachment bytes.'
  },
  'src/core/export-events-file.ts': {
    exit: 1, internal: 1, notEvents: 3,
    why: '`row()` writes each approved event into the export file (exit); the digest over each delivered event stays inside; the three `notEvents` sites write the file envelope (config, export time, plan id and fingerprint), with an empty events array, and the delivery summary (counts and id-list hashes, FR-045) as JSON and as the NDJSON last line.'
  },
  'src/core/export-plan.ts': {
    internal: 1, notEvents: 2,
    why: '`sequenceFingerprint().add` hashes each redacted event the plan selects; the other two hash the plan\'s own request, ids and counts, and the configuration.'
  },
  'src/core/cleanup-markdown.ts': {
    notEvents: 1,
    why: 'Spec 081: the cleanup list\'s closing section writes the delivery summary (counts and id-list hashes, FR-045). The to-dos themselves are written as text, after `deliver()` masked them, never as JSON.'
  },
  'src/core/events-markdown.ts': {
    notEvents: 1,
    why: 'C3.4: the events list\'s closing section writes the delivery summary (counts and id-list hashes, FR-045). The rows themselves are written as text, after `deliver()` masked them, never as JSON; an AI turn or a command comes in as the session file\'s text, which `export-events-file.ts` asks `session-markdown.ts` for.'
  },
  'src/core/session-markdown.ts': {
    exit: 1, notEvents: 1,
    why: 'C3.3a: a delivered tool call\'s input, already masked, written into the session Markdown file (exit); the `notEvents` site writes the delivery summary into its closing section (FR-045).'
  },
  'src/core/har-export-stream.ts': {
    exit: 1, notEvents: 1,
    why: 'Writes each HAR entry, built from stored HTTP events, to the HAR export file one entry at a time (exit); the `notEvents` site writes `log.comment`, the delivery counts as one string (FR-045).'
  },
  'src/core/hooks-manager.ts': {
    notEvents: 2,
    why: 'Writes the agent settings files that install or remove RedLog\'s hooks.'
  },
  'src/core/http-body-index.ts': {
    notEvents: 11,
    why: 'The body index\'s own bookkeeping: event ids, row marks, content-ref descriptors (hash, file, size), coverage and filter keys, as SQL parameters, stored marks and revision hashes; none serializes body text.'
  },
  'src/core/inflight-marker.ts': {
    internal: 1,
    why: 'The `capture_gap` event a dead proxy leaves, written to the spool for replay as an event row; its text says it holds no URL, header or body.'
  },
  'src/core/ingest/depth.ts': {
    internal: 2,
    why: 'The depth-safe `jsonText` serializer behind `jsonStringify`; its only caller serializes an agent tool input for the event row.'
  },
  'src/core/ingest/terminal.ts': {
    notEvents: 1,
    why: 'Counts the stored bytes of a terminal id; the id is an identifier, not output.'
  },
  'src/core/kinds/export.ts': {
    notEvents: 1,
    why: 'Kind identifiers and registry declarations for kinds.json. The object contains no row IDs, timestamps or payload fields.'
  },
  'src/core/ndjson-export.ts': {
    exit: 1,
    why: 'Writes each delivered event row as one NDJSON line, for the export file.'
  },
  'src/core/operation-pair-key.ts': {
    internal: 2,
    why: 'Pairing keys built from an event row\'s engagement, session, agent and tool or command ids, for RedLog\'s own projection.'
  },
  'src/core/plugins/manifest.ts': {
    notEvents: 1,
    why: 'A content hash over plugin manifest fields.'
  },
  'src/core/plugins/official-agents.ts': {
    notEvents: 2,
    why: 'The bundled plugin manifest bytes and the installation ledger.'
  },
  'src/core/plugins/state.ts': {
    notEvents: 1,
    why: 'The plugin enabled/disabled state file.'
  },
  'src/core/plugins/trust.ts': {
    notEvents: 1,
    why: 'The plugin trust store file.'
  },
  'src/core/profile-export.ts': {
    notEvents: 1,
    why: 'Writes a profile file: targets and settings the operator shares, no event rows.'
  },
  'src/core/profile-import.ts': {
    notEvents: 1,
    why: 'Quotes a profile file\'s version field in an error.'
  },
  'src/core/project-manager.ts': {
    notEvents: 1,
    why: 'The project index file.'
  },
  'src/core/project-archive.ts': {
    notEvents: 2,
    why: 'The archive marker and the archive log in the project folder (Spec 073 FR-031).'
  },
  'src/core/project-backup.ts': {
    notEvents: 3,
    why: 'The backup manifest (paths, sizes, SHA-256), the restored-from note (Spec 073 FR-038, FR-039), and that note marked once the first open issued an API token; the evidence is copied as files, not serialized.'
  },
  'src/core/project-recover.ts': {
    notEvents: 2,
    why: 'The recovery report and the backup manifest of the copy (Spec 073 FR-039a); the rows are copied by SQL, not serialized.'
  },
  'src/core/db/integrity.ts': {
    notEvents: 1,
    why: 'One line of integrity-log.jsonl per in-place REINDEX: time, quick_check before and after, the indexes (Spec 073 FR-039a).'
  },
  'src/core/delivery/raw-transcripts.ts': {
    delivery: 1,
    why: 'Writes each line of an AI transcript sidecar file again from its masked parsed value (Spec 080). The line is what the agent saw and said, the same content as its agent rows, and it leaves the app in an approved bundle, after `redactForDelivery` masked its values and keys and the operator approved those exact bytes. Review of #271 L1: it was labelled notEvents; outside src/core/delivery/ it would be an exit.'
  },
  'src/core/signing-key-change.ts': {
    notEvents: 1,
    why: 'The restored-from note, given the key-change row\'s id and time on the first open (Spec 073 FR-039).'
  },
  'src/core/projections/intervals.ts': {
    internal: 2,
    why: 'Internal SQLite pairing tuples and state values; the projection itself has no file writer.'
  },
  'src/core/query-page.ts': {
    notEvents: 1,
    why: 'Encodes a paging cursor: a sort key and row ids, not row content.'
  },
  'src/core/read-contract.ts': {
    notEvents: 2,
    why: 'Stable query keys built from query parameters and property names.'
  },
  'src/core/recording-state.ts': {
    notEvents: 1,
    why: 'Persists recording start and stop markers (subtype and time) to a state file.'
  },
  'src/core/scope-recompute-run.ts': {
    notEvents: 1,
    why: 'Binds a list of event ids as one SQL parameter.'
  },
  'src/core/scope-recompute.ts': {
    notEvents: 1,
    why: 'A hash over the scope target and exclusion lists.'
  },
  'src/core/signing.ts': {
    notEvents: 1,
    why: 'Quotes an operator id in a log line.'
  },
  'src/core/source-sessions.ts': {
    notEvents: 2,
    why: 'A cache key and a paging cursor over session ids and query terms.'
  },
  'src/core/spool-replay.ts': {
    notEvents: 1,
    why: 'The reason and time written beside a spool file that was set aside.'
  },
  'src/core/terminal-enrollment.ts': {
    notEvents: 1,
    why: 'The terminal enrollment state file.'
  },
  'src/core/terminal-profiles.ts': {
    notEvents: 1,
    why: 'The terminal profiles file.'
  },
  'src/main/config-audit.ts': {
    notEvents: 2,
    why: 'Compares two configuration values by their JSON text to record which settings changed.'
  },
  'src/main/index.ts': {
    notEvents: 2,
    why: 'A routing signature made of proxy settings, and the saved window bounds.'
  },
  'src/main/ipc/data-export.ts': {
    notEvents: 1,
    why: 'The manifest written beside an export artifact (plan id, request, snapshot, scope lists, counts); it holds no event rows.'
  },
  'src/main/ipc/overlay.ts': {
    notEvents: 2,
    why: 'Compares two overlay preference objects by their JSON text.'
  },
  'src/main/services/api-prefs.ts': {
    notEvents: 1,
    why: 'The local API port setting file: one number.'
  },
  'src/main/services/browser-first-response.ts': {
    notEvents: 1,
    why: 'The one Browser.getVersion command written to the browser pipe to see whether it answers; a protocol message, no events.'
  },
  'src/main/services/cdp-connector.ts': {
    notEvents: 1,
    why: 'Chrome DevTools Protocol commands written to the browser pipe; protocol messages, no events.'
  },
  'src/main/services/firefox-profile.ts': {
    notEvents: 2,
    why: 'Quotes a pref name and value into the isolated Firefox profile\'s user.js; proxy settings, no events.'
  },
  'src/main/services/system-ca-installer.ts': {
    notEvents: 1,
    why: 'The ledger of system CA installs RedLog made: a fingerprint, a store and a time.'
  },
  'src/main/services/hook-config.ts': {
    notEvents: 1,
    why: 'Writes the hook configuration file.'
  },
  'src/main/services/http-verification-history.ts': {
    notEvents: 1,
    why: 'The proxy verification history file: a local endpoint and a client family.'
  },
  'src/main/services/hud-prefs.ts': {
    notEvents: 1,
    why: 'The overlay preferences file.'
  },
  'src/main/services/overlay-position.ts': {
    notEvents: 1,
    why: 'The overlay window positions file.'
  },
  'src/main/services/port-holder.ts': {
    notEvents: 1,
    why: 'The proxy owner record file.'
  },
  'src/main/services/recent-export.ts': {
    notEvents: 2,
    why: 'A key over a project id and path, and the receipt of the last export (path, format, counts).'
  },
  'src/main/services/tailer-host.ts': {
    internal: 1, notEvents: 4,
    why: '`jsonStringify` serializes an agent tool input to measure it against the size cap before it is stored in the event row; the other sites write tailer checkpoint and pause files (offsets, times, paths).'
  },
  'src/main/services/update-marker.ts': {
    notEvents: 1,
    why: 'The update marker file.'
  },
  'src/main/terminal-recording.ts': {
    internal: 3, notEvents: 1,
    why: 'Three sites write and measure terminal output frames in the cast file kept in the project directory (stored, not delivered); the fourth writes the cast header (size, time, shell).'
  },
  'src/renderer/src/components/ActivityResults.tsx': {
    notEvents: 1,
    why: 'A React key made from the query request.'
  },
  'src/renderer/src/components/ExportMenu.tsx': {
    notEvents: 1,
    why: 'A deep copy of the export dialog\'s request and subset; no rows.'
  },
  'src/renderer/src/components/HttpCaptureStep.tsx': {
    notEvents: 1,
    why: 'A signature of the capture status values used to detect a changed proxy state.'
  },
  'src/renderer/src/components/HttpDetail.tsx': {
    operator: 1,
    why: '`safePretty` formats a value, an HTTP header map or a tool input, as indented JSON for the detail panes on screen.'
  },
  'src/renderer/src/components/HttpHistoryPanel.tsx': {
    notEvents: 1,
    why: 'A query key made from the current filter values, the HTTP query and the scope key.'
  },
  'src/renderer/src/components/LootPanel.tsx': {
    notEvents: 2,
    why: 'Query and scroll keys made from the current filter values, the type filter and the search text.'
  },
  'src/renderer/src/components/ScreenshotsView.tsx': {
    notEvents: 1,
    why: 'A query key made from the trigger filter.'
  },
  'src/renderer/src/components/Settings.tsx': {
    notEvents: 2,
    why: 'Compares configuration patch paths by their JSON text.'
  },
  'src/renderer/src/components/Timeline.tsx': {
    notEvents: 1,
    why: 'The filter key: the event filter and the scope policy key, as JSON text. The hidden-lane and collapsed-band lists moved to lib/timelineViewStore.ts, and the query key to hooks/useParsedQuery.ts. The copy-JSON action had no control that called it and was removed (#179).'
  },
  'src/renderer/src/components/TranscriptView.tsx': {
    notEvents: 2,
    why: 'The provenance and target lookups\' keys (#15): the page\'s tool-call ids, session ids and times and a count of the rows naming one, as JSON text, so each lookup reruns only when they change. No event content.'
  },
  'src/renderer/src/hooks/useParsedQuery.ts': {
    notEvents: 1,
    why: 'The filter box\'s cache key: the parsed query as JSON text, joined to the event filter key (#179 moved it out of Timeline.tsx).'
  },
  'src/renderer/src/components/settings/AgentsPanel.tsx': {
    notEvents: 1,
    why: 'A signature of the agent tailer configuration, to detect a change.'
  },
  'src/renderer/src/components/settings/CaptureControlPage.tsx': {
    notEvents: 1,
    why: 'A signature of the capture configuration, to detect a change.'
  },
  'src/renderer/src/components/settings/PluginsPanel.tsx': {
    notEvents: 1,
    why: 'A signature of the agent tailer configuration, to detect a change.'
  },
  'src/renderer/src/components/timeline/TimelineEventInspector.tsx': {
    operator: 1,
    why: 'Shows the selected event\'s `data` as indented JSON in the inspector on screen.'
  },
  'src/renderer/src/lib/FilterContext.tsx': {
    notEvents: 1,
    why: 'A key made from the scope and personal-domain lists.'
  },
  'src/renderer/src/lib/eventContent.ts': {
    internal: 2,
    why: 'Serializes two rows\' source content to test whether they recorded the same thing; the text is compared and dropped.'
  },
  'src/renderer/src/lib/toolInputView.ts': {
    operator: 1,
    why: 'Formats a non-string field of an agent tool input as indented JSON for the transcript on screen and for a copied step; it moved here from TranscriptView.tsx (#15).'
  },
  'src/renderer/src/lib/timelineViewStore.ts': {
    notEvents: 2,
    why: 'The Timeline\'s hidden-lane and collapsed-band lists, saved per project in localStorage (#179 moved them out of Timeline.tsx).'
  },
  'src/renderer/src/lib/unrecordedAgentDismissals.ts': {
    notEvents: 1,
    why: 'The dismissed-agent list saved in localStorage.'
  }
}

/** The number of `exit` sites. It may only fall. */
// C3.3a raises it once, 7 -> 8: session-markdown.ts writes a delivered tool
// call's input into the Markdown file. Like export-events-file.ts's `row()`
// it only sees rows `deliver()` has already masked for an approved plan; it is
// a new exit format, not a path around delivery. Flagged for review in its PR.
// C3.2(a) B2d-1 raises it once, 8 -> 9: reexport.ts writes a bundle view's
// source rows that its mask changed, and the spans rebuilt from the carried
// rows, into the re-export. Every such row went through redactForDelivery with
// the current rules; rows the mask leaves alone are copied as the import
// verified them, not serialized. Flagged for review in its PR (#465).
const EXIT_SERIALIZER_BASELINE = 9

// ─────────────────────────────────────────────────────────────────────────────

describe('serializer sites (Spec 077 FR-090, T001): every place src/ turns a value into JSON text', () => {
  const sites = measureSites()
  const measured = sitesPerFile(sites)

  it('the scan finds something: each of the three names, and at least 100 sites', () => {
    const byName = (n: string): number => sites.filter((s) => s.name === n).length
    expect({ stringify: byName('JSON.stringify') > 0, jsonStringify: byName('jsonStringify') > 0, canonicalStringify: byName('canonicalStringify') > 0 })
      .toEqual({ stringify: true, jsonStringify: true, canonicalStringify: true })
    expect(sites.length, 'a rewritten regex left the table compared with too little').toBeGreaterThanOrEqual(100)
  })

  it('both directions: every file with a site has an entry, and every entry is a file with a site', () => {
    const unclassified = Object.entries(measured)
      .filter(([file]) => !SITES[file])
      .map(([file, n]) => `classify it: ${file} has ${n} serializer site${n === 1 ? '' : 's'}`)
    const stale = Object.keys(SITES)
      .filter((file) => !measured[file])
      .map((file) => `stale: delete it: ${file}`)
    expect([...unclassified, ...stale]).toEqual([])
  })

  it('the counts add up: per file, the label counts sum to the measured sites', () => {
    const wrong = Object.entries(SITES)
      .filter(([file, entry]) => measured[file] !== undefined && total(entry) !== measured[file])
      .map(([file, entry]) => `${file}: measured ${measured[file]} sites, table sums to ${total(entry)}`)
    expect(wrong).toEqual([])
  })

  it('every entry is well formed: positive integer counts, only the five labels, a sentence of why', () => {
    const problems: string[] = []
    for (const [file, entry] of Object.entries(SITES)) {
      const { why, ...counts } = entry
      for (const [key, n] of Object.entries(counts)) {
        if (!(LABELS as readonly string[]).includes(key)) problems.push(`${file}: "${key}" is not one of ${LABELS.join(', ')}`)
        else if (!Number.isInteger(n) || (n as number) <= 0) problems.push(`${file}: ${key} must be a positive integer, got ${String(n)}`)
      }
      if (Object.keys(counts).length === 0) problems.push(`${file}: has no label`)
      if (typeof why !== 'string' || why.trim().length < 20) problems.push(`${file}: why must be a sentence of at least 20 characters`)
    }
    expect(problems).toEqual([])
  })

  it('delivery is a place: only files under src/core/delivery/ have it, and they have nothing else', () => {
    const problems: string[] = []
    for (const [file, entry] of Object.entries(SITES)) {
      const inDelivery = file.startsWith('src/core/delivery/')
      if (inDelivery && LABELS.some((k) => k !== 'delivery' && entry[k] !== undefined)) problems.push(`${file}: a file under src/core/delivery/ may only have delivery`)
      if (!inDelivery && entry.delivery !== undefined) problems.push(`${file}: delivery is only for files under src/core/delivery/`)
    }
    expect(problems).toEqual([])
  })

  it(`EXIT_SERIALIZER_BASELINE: ${EXIT_SERIALIZER_BASELINE} serializer sites turn event content into text that leaves the app`, () => {
    const exits = Object.entries(SITES).filter(([, e]) => e.exit !== undefined)
    const count = exits.reduce((n, [, e]) => n + (e.exit as number), 0)
    const verdict = count > EXIT_SERIALIZER_BASELINE
      ? 'rose: a new exit site. FR-090 wants this number to fall, not rise; route it through deliver().'
      : count < EXIT_SERIALIZER_BASELINE
        ? `fell: lower EXIT_SERIALIZER_BASELINE to ${count} in this change, so the ratchet keeps the ground it gained.`
        : 'as recorded'
    expect(verdict, `${count} exit sites (baseline ${EXIT_SERIALIZER_BASELINE}):\n${exits.map(([f, e]) => `${f}: ${e.exit}`).join('\n')}`).toBe('as recorded')
  })
})

// #317 review: the session Markdown row writer is an exit (see its entry
// above). It may be reached only through the event file writer, which hands
// it rows `deliver()` has masked for an approved plan. A second importer, a
// renderer bundle among them, would be a way to write a row that skipped that.
const ROW_WRITER_IMPORTERS = ['src/core/export-events-file.ts']

/** The files under src/ that import `session-markdown`, statically or not. */
function sessionMarkdownImporters(root: string): string[] {
  const names = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"][^'"]*\/session-markdown(?:\.[cm]?[jt]sx?)?['"]/
  return glob.sync('src/**/*.{ts,tsx,js,mjs,cjs}', { cwd: root })
    .filter(file => names.test(fs.readFileSync(path.join(root, file), 'utf8'))).sort()
}

describe('the cleanup list writer has one caller (Spec 081)', () => {
  it('only export-events-file.ts imports cleanup-markdown.ts', () => {
    const root = path.join(__dirname, '..', '..')
    const names = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"][^'"]*\/cleanup-markdown(?:\.[cm]?[jt]sx?)?['"]/
    const importers = glob.sync('src/**/*.{ts,tsx,js,mjs,cjs}', { cwd: root }).filter(file => names.test(fs.readFileSync(path.join(root, file), 'utf8'))).sort()
    expect(importers).toEqual(['src/core/export-events-file.ts'])
  })
})

describe('the events list writer has one caller (C3.4)', () => {
  it('only export-events-file.ts imports events-markdown.ts', () => {
    const root = path.join(__dirname, '..', '..')
    const names = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"][^'"]*\/events-markdown(?:\.[cm]?[jt]sx?)?['"]/
    const importers = glob.sync('src/**/*.{ts,tsx,js,mjs,cjs}', { cwd: root }).filter(file => names.test(fs.readFileSync(path.join(root, file), 'utf8'))).sort()
    expect(importers).toEqual(['src/core/export-events-file.ts'])
  })
})

describe('the session Markdown row writer has one caller (#317 review)', () => {
  it('only export-events-file.ts imports session-markdown.ts', () => {
    expect(sessionMarkdownImporters(path.join(__dirname, '..', '..'))).toEqual(ROW_WRITER_IMPORTERS)
  })
})

