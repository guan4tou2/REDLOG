// Spec 077 T001 (FR-090) and T021 (FR-113 items 1-2): the single-exit ratchet
// and the exit table.
//
// Spec 077 routes everything that leaves this machine through one function,
// `deliver()`, in `src/core/delivery/`. These measurements record the state of
// the doors so every later change can only move it one way.
//
// PART 1 — who reads the evidence stores directly (FR-090).
//
// A "read primitive" is built here from the source text, not from a hand-kept
// list of every name: every value export of the five read modules
// (db/event-queries, activity-queries, event-aggregates, dataset-snapshot,
// stored-links), the five database handles of db/index.ts, the
// two body readers of http-body-store.ts, and `loggedTierDigest`. A name bound
// from the `db/events` barrel counts when the module that DEFINES it is a read
// module — the barrel is resolved, never treated as a module of its own.
//
// A file under src/ and outside src/core/db/ is a reader when it binds one of
// those names, or imports one of those modules as a namespace / default /
// dynamic / require (the import graph gives `*`, `default` or `[]` for those),
// or contains SQL over the two tables. Each reader carries a role and one line
// saying why. Both directions fail: a measured reader with no entry ("classify
// it"), and an entry that is no longer a reader ("stale: delete it").
//
// The roles, defined once:
//
//   delivery     a file under src/core/delivery/. Three today: marks.ts, which
//                reads the project's marks, load.ts, which reads every row
//                at a basis to build `deliver`'s request, and carry-over.ts,
//                which moves an old project's side table onto the chain. A file under that
//                path must have this role, and no file outside it may.
//   exit         reads evidence in order to hand it to something outside the
//                app: an export file, an API response, an extension. These are
//                FR-090's violations: a number that may only fall, and is 0
//                when Phase 1 ends.
//   capture      on the write path: it reads what it needs to store the next
//                row (deduplication, the chain head, a command's earlier
//                chunks).
//   integrity    verifies, anchors or signs the chain.
//   maintenance  indexes, retention, recomputation, health and state that
//                RedLog keeps for itself.
//   operator     serves the operator's own screens and actions inside the app.
//
// A role is a reading of the code, not a measurement. The measurement says a
// file reads; only the reading says why, and a wrong `why` is invisible to this
// test. Where a file serves both an exit and the operator's screens it is
// `exit`, and `why` says "also used by …" — the stricter role wins, because the
// exit is what FR-090 has to reach 0.
//
// `EXIT_BASELINE` is the number of `exit` entries. It is compared with `toBe`,
// so it cannot be lowered by relabelling a file without the relabelling showing
// up in the diff of this file: moving one file from `exit` to `operator` drops
// the count, the test fails, and the change has to say so by editing the
// constant in the same commit. That is the point — the number is a decision
// recorded in a diff, not a value that drifts.
//
// PART 2 — which doors lead out (FR-113 items 1-2).
//
// Every API route in src/core/api-server.ts and every top-level subcommand of
// cli/redlog-cli.js is in a table with a label:
//
//   deliver                     hands stored evidence to the caller. Must go
//                               through deliver().
//   capture                     a write entry. Its response carries only what
//                               this request created. (FR-113 named deliver,
//                               operator and no-event-content and had none for a
//                               write route; capture was added with this test
//                               and FR-113 item 2 was amended in the same
//                               change. operator is for IPC channels, which
//                               Part 3 tables.)
//   no-event-content:<reason>   returns no stored event content. The reason is
//                               required and specific.
//
// Both directions fail: an unlisted route or subcommand, and a listed one that
// is gone. A route labelled `deliver` whose block does not call `deliver()`
// fails unless it is in `DELIVER_BELOW_THE_BLOCK`, the table of the four exits
// that reach `deliver()` one or more calls deeper (see "Where deliver() sits"
// below). There is no list of exits that do not call it at all: T016 emptied it.
//
// A route's block is the text from its `if` line to the line before the next
// route's first line. Two routes can share one block: `/api/events/seed` and
// `POST /api/events` are one handler, and the block is the same for both.
//
// What it cannot see:
//
//   - A reader that receives a database handle as an argument and builds SQL
//     from a variable is invisible: it imports nothing from the five modules and
//     its `FROM ${table}` names no table. `export-selection.ts` is caught only
//     because it also binds `getReadonlyDB`; a helper that took the handle as a
//     parameter would not be.
//   - A file that is handed rows by a reader is not a reader. T001 names
//     `export-events-file.ts`, `ndjson-export.ts` and `redact-export.ts`. They
//     write or mask export bytes from rows their callers hand them
//     (`export-events-file.ts` gets them from the iterator in
//     `export-selection.ts`) and bind no read primitive of their own, so they
//     are not in this table. The file that reads for them is.
//   - A role is a reading of the code, not a measurement. The test can see that
//     a file reads; it cannot see whether the reason written beside it is true.
//   - A route's block is text, so a helper the block calls is not followed.
//     `POST /api/export/bundle` references no read primitive directly; the read
//     is one call deeper, inside `exportBundle`. The failure message says
//     "(none)" there rather than pretending otherwise. The four exits whose
//     `deliver()` is below the block are followed by hand, in
//     `DELIVER_BELOW_THE_BLOCK`.
//   - The CLI is followed through `request(` and `requestRaw(`, which take the
//     same two arguments. A subcommand that reached the API another way would
//     not be seen.
//   - `require()` of a computed path is not seen, and a name reached through a
//     namespace import is seen only because the module itself is one of the
//     ten.
//   - Part 1 measures the three stores FR-090 names: the two tables and the
//     body store. The terminal casts, the search tables built from content
//     (`cast_fts`, `body_fts`, `body_x_fts`) and `sanitized_events` hold
//     event content too. `src/core/cast-index.ts` reads the first of the
//     search tables and is not a reader here. Those are held at the door
//     only, by Parts 2 and 3.
//
// PART 3 — every IPC channel, labelled (FR-113 item 2).
//
// The renderer's door. Every `ipcMain.handle('<channel>'` in src/**/*.ts is
// extracted from the text and must be in `CHANNELS` with a label, in the same
// three shapes Part 2 uses plus `operator`:
//
//   deliver                     what the handler produces leaves the app (an
//                               export file and its preview). FR-113 names both:
//                               data:resolveExportPlan and
//                               data:executeExportPlan. Must go through
//                               deliver().
//   operator                    the response carries stored event content: a
//                               field of a row, a body, a cast, a screenshot, a
//                               list of values taken from rows, or the
//                               operator's own note on a row. FR-113's label
//                               for a read that serves a screen of this app.
//   capture                     the channel exists to put a row into the
//                               record. Its response carries only what this
//                               request created. A settings or state change that
//                               makes the app log a system:* row is not a
//                               capture entry; it is no-event-content.
//   no-event-content:<reason>   the response is ids, counts, booleans,
//                               timestamps, paths, config, or the result of
//                               opening a dialog or the file manager. The reason
//                               is required and specific.
//
// `operator` and `deliver` are not the same door and the difference is the
// point of the table: `operator` is a read for a screen on this machine, and
// `deliver` is a read whose answer leaves it. A channel that serves both is
// `deliver` — the stricter label wins, exactly as in Part 1's roles.
//
// Both directions fail: an unhandled channel with no entry ("label it"), and an
// entry for a channel no longer handled ("stale: delete it"). A channel
// labelled `deliver` whose block does not call `deliver()` fails unless it is in
// `DELIVER_BELOW_THE_BLOCK`.
//
// The cross-check runs the other way round from a list of what is dangerous: any
// read primitive a block names needs a stated reason. A channel labelled
// `no-event-content` or `capture` whose block names one must be in
// `IPC_READS_WITHOUT_CONTENT` with what it reads and why the response holds no
// content; the same for a route, in `ROUTE_READS_WITHOUT_CONTENT`. A new
// primitive is therefore caught by default instead of by someone remembering to
// add it to a list. What it sees: a primitive named in the block. What it does
// not see: a read one call deeper, inside a helper the block calls.
//
// What it cannot see:
//
//   - A channel's block is text, so a helper the block calls is not followed.
//     `events:query` names `queryEvents` directly and is caught; a channel that
//     called a wrapper would show "(none)" and be labelled by reading the code.
//     The label is a reading; the extraction only guarantees that no channel is
//     missing from the table.
//   - Only `ipcMain.handle` is tabled. The 15 `ipcMain.on` / `ipcMain.once`
//     registrations (terminal:write/resize/kill/ack, the overlay's
//     autosize/moveToCorner/hide/toggle/mouseEnter/mouseLeave/quickMark/
//     releaseFocus/setPassThrough, app:setQuitText/setTrayText) are one-way
//     messages with no response, so they cannot hand evidence to a caller. If
//     one of them ever grows a response it becomes a `handle` and this table
//     picks it up. The 17 `ipcRenderer.send` calls in src/preload are the
//     other end of those listeners.
//   - Pushes from main to a window are not tabled either, and unlike the
//     listeners they do carry event content: `events:new-batch` sends new rows
//     and `terminal:data:<id>` sends terminal output. The app has two
//     BrowserWindows (src/main/windows.ts) and no BrowserView, WebContentsView
//     or webview, and every one of the 7 `webContents.send` sites sends to the
//     main window or the overlay window: the operator's own screens, never a
//     plugin or extension host. `SEND_SITES` holds that count per file, so a
//     new site fails until someone has read where it sends. A push through a
//     renamed handle (`const c = win.webContents; c.send(…)`) is not seen.
//   - A channel registered outside src/ (there are none today) is not seen: the
//     scan is over src/**/*.ts.
//   - The label says what the handler returns, not what the renderer does with
//     it. A channel labelled `operator` whose payload the renderer then writes
//     to a file is an exit this test cannot see.
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import glob from 'fast-glob'
import { importGraph } from '../helpers/import-graph'
import { repoRelative } from '../helpers/repo-path'

const ROOT = path.join(__dirname, '..', '..')

// ─────────────────────────────────────────────────────────────────────────────
// Text helpers
// ─────────────────────────────────────────────────────────────────────────────

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

/** Blank, not delete, so line numbers survive. Block comments are blanked and a
 *  line whose first non-space is `//` is emptied; a trailing `//` comment is
 *  left alone, because cutting at `//` would eat `http://`. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((l) => (l.trim().startsWith('//') ? '' : l))
    .join('\n')
}

/** Every value export of a module: `export function`, `export async function`,
 *  `export function*`, `export const`, `export let`, `export class`, and the
 *  `export { A, B as C }` form (a re-export is still a value the module hands
 *  out, and the two-list rule below has to place it). */
function valueExports(rel: string): string[] {
  const text = stripComments(read(rel))
  const out: string[] = []
  for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function\s*\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) out.push(m[1])
  for (const m of text.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim()
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) out.push(name)
    }
  }
  return [...new Set(out)].sort()
}

function sortedUnique(xs: string[]): string[] {
  return [...new Set(xs)].sort()
}

// ─────────────────────────────────────────────────────────────────────────────
// Part 1 — the read primitives, built from the source
// ─────────────────────────────────────────────────────────────────────────────

/** The five evidence stores. Every value export of each is a read primitive. */
const READ_MODULES = [
  'src/core/db/event-queries.ts',
  'src/core/db/activity-queries.ts',
  'src/core/db/event-aggregates.ts',
  'src/core/db/dataset-snapshot.ts',
  'src/core/db/stored-links.ts',
  // The evidence basket's side table. It reads the event tables only to keep
  // a pin to a stored row; what it hands out is ids (C3.3b).
  'src/core/db/event-pins.ts',
]

/** A barrel of `export * from`. Resolved, never treated as a module of its own. */
const BARREL = 'src/core/db/events.ts'

/** Modules that are mostly not reads, but hand out one or two. Both lists are
 *  asserted to cover every value export, so a new export has to be placed. */
const HANDLE_MODULES: Record<string, { reads: string[]; notReads: string[] }> = {
  'src/core/db/index.ts': {
    reads: ['getDB', 'getReadonlyDB', 'openReadOnlyDB', 'openReadonlyProjectDB', 'openFrozenProjectDB', 'openArchivedProjectDB'],
    notReads: ['bindDBEngagement', 'dbEngagement', 'dbGeneration', 'dbOpenedAt', 'dbReadOnly', 'ensureOperatorKeys', 'initDB', 'closeDB', 'getProjectDir', 'viewFiles']
  },
  'src/core/http-body-store.ts': {
    reads: ['readBody', 'readBodyForDelivery', 'readViewBody'],
    notReads: ['BODY_REF_FIELDS', 'resetBodiesDirCache', 'storeBody', 'shouldExternalize', 'extractTextToSidecar', 'extractBodyToSidecar']
  },
  'src/core/db/event-write.ts': {
    reads: ['loggedTierDigest'],
    notReads: [
      'classifyTier', 'resetSession', 'invalidateChainHeadCache', 'resetEventCountCache',
      '_getCachedEventCount', '_setCachedEventCount', 'assertEventsAppendOnly', 'canonicalStringify',
      'PAUSE_EXEMPT_AGENT_TYPES', 'sourceTimeRejection', 'insertEvent'
    ]
  }
}

/** The three modules the barrel re-exports that are not evidence stores for this
 *  test, with one reason each. If one of them ever returns event rows, the
 *  reason is false and this table is wrong — the check below is a comment, not
 *  a measurement, so it is written where a reader of the code will see it. */
const NOT_EVIDENCE_STORES: Record<string, string> = {
  'src/core/db/event-types.ts': 'types and pure helpers (rowToEvent, withoutRowId); no query',
  'src/core/db/operators.ts': 'the operator table, not the event log',
  'src/core/db/event-notes.ts': 'annotations kept outside the event rows, keyed by event id',
  'src/core/db/retired-manual-replacements.ts': 'copies the retired sanitize table into delivery_replacements on open; reads no event row',
  'src/core/db/integrity.ts': 'quick_check, the schema\'s root pages and REINDEX on open (Spec 073 FR-039a); reads no event row',
  'src/core/db/sqlite-uri-env.ts': 'turns on SQLite URI filenames before better-sqlite3 loads (Spec 073 FR-032); opens nothing',
  'src/core/db/sqlite-uri.ts': 'the immutable `file:` URI of an archived project\'s read-only open (Spec 073 FR-032); reads no row'
}

/** Every read primitive, by the module that defines it. */
function readPrimitives(): Map<string, string[]> {
  const byModule = new Map<string, string[]>()
  for (const m of READ_MODULES) byModule.set(m, valueExports(m))
  for (const [m, lists] of Object.entries(HANDLE_MODULES)) byModule.set(m, lists.reads)
  return byModule
}

/** The names the barrel hands out that are read primitives, resolved to the
 *  module that defines them. */
function barrelReadPrimitives(): Map<string, string> {
  const out = new Map<string, string>()
  const barrel = stripComments(read(BARREL))
  const defined = readPrimitives()
  for (const m of barrel.matchAll(/^export\s+\*\s+from\s+'(\.[^']+)'/gm)) {
    const target = repoRelative(ROOT, path.resolve(path.dirname(path.join(ROOT, BARREL)), m[1]))
    const resolved = [target, `${target}.ts`, path.join(target, 'index.ts')]
      .map((c) => (fs.existsSync(path.join(ROOT, c)) ? c.split(path.sep).join('/') : null))
      .find((c): c is string => c !== null)
    if (!resolved) continue
    for (const name of defined.get(resolved) ?? []) out.set(name, resolved)
  }
  return out
}

const READ_PRIMITIVES = readPrimitives()
const BARREL_PRIMITIVES = barrelReadPrimitives()
const ALL_PRIMITIVE_NAMES = sortedUnique([
  ...[...READ_PRIMITIVES.values()].flat(),
  ...BARREL_PRIMITIVES.keys()
])

// SQL over the two tables. `events` must not be read as a prefix of
// `events_logged` (the `_` is a word character, so `\b` alone would do, but the
// negative lookahead says it out loud), and a table name in a template variable
// is the same read with the name hidden.
const SQL_TABLE = /\b(FROM|JOIN)\s+(events|events_logged)\b(?![_\w])/
const SQL_VARIABLE = /\b(FROM|JOIN)\s+\$\{/

interface Measured {
  file: string
  /** How it was caught: `bind <names>`, `star`, `dynamic`, `bare`, `sql`. */
  via: string[]
}

/** Every file under src/ and outside src/core/db/ that reads an evidence store. */
function measureReaders(): Measured[] {
  const edges = importGraph(ROOT)
  const found = new Map<string, string[]>()
  const note = (file: string, why: string): void => {
    const list = found.get(file) ?? []
    if (!list.includes(why)) list.push(why)
    found.set(file, list)
  }

  const isReadTarget = (to: string): boolean =>
    to === BARREL || READ_PRIMITIVES.has(to) || to in HANDLE_MODULES

  for (const e of edges) {
    if (!e.to || !isReadTarget(e.to)) continue
    if (e.from.startsWith('src/core/db/')) continue
    // `import type { … }` is gone after compilation and moves nothing.
    if (e.typeOnly) continue
    // A dynamic import in a type position — `import('./db/events').RedLogEvent`
    // — is the same erasure the import graph cannot tell apart from a runtime
    // one, because both arrive with `names: []`. The line says which it is.
    if (e.names.length === 0) {
      const line = stripComments(read(e.from)).split('\n')[e.line - 1] ?? ''
      if (/import\(\s*['"][^'"]*['"]\s*\)\s*\.\s*[A-Za-z_$]/.test(line)) continue
    }

    const primitives = e.to === BARREL ? [...BARREL_PRIMITIVES.keys()] : (READ_PRIMITIVES.get(e.to) ?? [])
    const hits = e.names.filter((n) => primitives.includes(n))
    if (hits.length > 0) {
      note(e.from, `bind ${hits.join(',')} from ${e.to}`)
      continue
    }
    // Namespace, default, bare and dynamic imports name nothing: the module
    // itself is the read.
    const unnamed = e.names.length === 0 || e.names.includes('*') || e.names.includes('default')
    if (unnamed) note(e.from, `unnamed import of ${e.to}`)
  }

  for (const abs of glob.sync('src/**/*.{ts,tsx}', { cwd: ROOT, absolute: true })) {
    const rel = repoRelative(ROOT, abs)
    if (rel.startsWith('src/core/db/')) continue
    const text = stripComments(fs.readFileSync(abs, 'utf8'))
    if (SQL_TABLE.test(text) || SQL_VARIABLE.test(text)) note(rel, 'SQL over events/events_logged')
  }

  return [...found].map(([file, via]) => ({ file, via: via.sort() })).sort((a, b) => a.file.localeCompare(b.file))
}

// ─────────────────────────────────────────────────────────────────────────────
// Part 1 — the table
// ─────────────────────────────────────────────────────────────────────────────

type Role = 'delivery' | 'exit' | 'capture' | 'integrity' | 'maintenance' | 'operator'

interface ReaderEntry {
  role: Role
  why: string
}

/** One entry per reader measured on this branch. `why` is one line and says
 *  what the file does with what it reads, not what it is called. */
const READERS: Record<string, ReaderEntry> = {
  // ── delivery: reads evidence to decide what leaves the app ───────────────
  'src/core/delivery/raw-transcripts.ts': {
    role: 'delivery',
    why: 'reads the chained agent:transcript_snapshot rows at the plan\'s snapshot, to choose which masked transcript prefixes an approved bundle may carry (Spec 080); also used by the export dialog\'s preview (data:rawTranscriptPreview). Whether a transcript may leave is decided from deliver()\'s withheld counts, not from rows it reads'
  },
  'src/core/delivery/marks.ts': {
    role: 'delivery',
    why: 'reads the project\'s `system:delivery_mark` rows (queryEventsPage, the chained tier, paged to the end) so `deliver` can resolve the operator\'s marks before asking `deliveryOf` about any row; the writer in the same file goes through ingestEvent'
  },
  'src/core/delivery/rule-changes.ts': {
    role: 'delivery',
    why: 'reads audit rows for policy reconciliation and old event ids for exclusion marks, without returning event content'
  },
  'src/core/delivery/carry-over.ts': {
    role: 'delivery',
    why: 'reads the old project\'s do_not_export side table (not the event log) and writes its ids as delivery marks, then drops it, once on open (ruling 31); it reads no evidence and hands nothing out'
  },
  'src/core/delivery/replacements.ts': {
    role: 'delivery',
    why: 'reads the operator\'s manual replacements from `delivery_replacements` (Spec 077 T055), which every exit applies before the current policy; it reads no event row'
  },
  'src/core/delivery/load.ts': {
    role: 'delivery',
    why: 'reads every row at a basis (queryEventsPage, both tiers, paged to the end) and the marks at the same basis, so `deliver` has the snapshot its answers are worked out from; the rows are cut down to what the judging code reads (judging-row.ts)'
  },
  'src/core/delivery/file-mask.ts': {
    role: 'delivery', why: 'Read and authenticate a delivered row’s saved text before applying the file masking policy.'
  },
  'src/core/delivery/loot-values.ts': {
    role: 'delivery',
    why: 'reads the project\'s loot rows at a basis (queryEventsPage, paged to the end), the row each one was derived from (queryEventById), the earlier chunks of the same stream (a bounded SQL scan) and a moved stdout/stderr sidecar (readBody), to recompute the values the delivery masking engine replaces (revision S52); it hands back values and counts, never a row'
  },

  // ── exit: reads evidence to hand it to something outside the app ──────────
  'src/core/api-server.ts': {
    role: 'exit',
    why: 'the HTTP door: GET /api/events, /api/events/search, /api/export/har, /api/http-body/:sha, /api/terminal/replay and /api/export/bundle answer with stored rows and body bytes; also the capture entry (POST /api/events)'
  },
  'src/core/bundle-export.ts': {
    role: 'exit',
    why: 'writes the bundle directory (events.jsonl, events_logged.jsonl, manifest, attachments); called by export-task, export-runner and POST /api/export/bundle'
  },
  'src/core/export-direct-bundle.ts': {
    role: 'exit',
    why: 'POST /api/export/bundle off the main thread: bounds both tiers by rowid and hands them to the bundle writer'
  },
  'src/core/export-plan.ts': {
    role: 'exit',
    why: 'takes the export snapshot (rowid bounds, counts) that the preview and the execution are built on; called by data-export, export-planning and bundle-export'
  },
  'src/core/export-selection.ts': {
    role: 'exit',
    why: 'iterates the snapshot rows the export writers stream out; called by export-events-file, har-export-stream, export-planning and bundle-export'
  },
  'src/core/export-task.ts': {
    role: 'exit',
    why: 'runs one export task end to end (plan, events file, HAR, bundle) and digests the logged tier for the manifest; called by export-worker'
  },
  'src/core/har-export-stream.ts': {
    role: 'exit',
    why: 'streams the approved HAR to a file; called by export-task; for GET /api/export/har also reads the scanner rows (queryEvents) and judges them with deliver() (writeApiHar), in the export worker or in the API server'
  },
  'src/core/har-export.ts': {
    role: 'exit',
    why: 'builds the HAR document from the delivered rows and reads the body bytes of an entry; called by har-export-stream'
  },
  'src/core/http-body-index.ts': {
    role: 'maintenance',
    why: 'builds and catches up the body index from stored rows; the lookups it answers come from its own tables, and the HAR export, the body route and search call them'
  },
  'src/main/ipc/data-export.ts': {
    role: 'exit',
    why: 'data:resolveExportPlan and data:executeExportPlan — the export menu preview and run (FR-113 names both as deliver)'
  },
  'src/main/services/export-worker.ts': {
    role: 'exit',
    why: 'the worker thread that builds an export against a frozen read-only database'
  },

  // ── capture: reads to store the next row ─────────────────────────────────
  'src/core/ingest.ts': {
    role: 'capture',
    why: "reads a command's earlier chunks and the last recording resume time to decide what the next row is"
  },
  'src/core/ingest/nesting-ceiling.ts': {
    role: 'capture',
    why: 'counts refusals inside a window so the gap row it writes is one row per reason'
  },
  'src/core/interrupted-commands.ts': {
    role: 'capture',
    why: 'reads the open command rows to decide which shells are gone, then writes the inferred command_boundary'
  },
  'src/core/marker-amend.ts': {
    role: 'capture',
    why: 'reads the marker a correction revises, then writes the amendment row'
  },
  'src/core/recording-state.ts': {
    role: 'capture',
    why: 'answers whether recording was paused at a spooled file\'s source time, which decides whether that row is stored'
  },
  'src/core/spool-drain.ts': {
    role: 'capture',
    why: 'the hook-spool drain: reads pause state and the store, then writes the waiting rows'
  },
  'src/core/artifact-row.ts': {
    role: 'capture',
    why: "reads nearby shell rows to store them as related_commands on the artifact_added row it writes"
  },
  'src/main/services/tailer-host.ts': {
    role: 'capture',
    why: 'builds the transcript seed index from stored agent rows so a replayed transcript is not stored twice'
  },
  'src/main/terminal-manager.ts': {
    role: 'capture',
    why: 'finds session_start rows with no matching end so it can write the boundary rows that close them'
  },

  // ── integrity: verifies, anchors or signs the chain ──────────────────────
  'src/core/project-recover.ts': {
    role: 'integrity',
    why: 'copies every readable row of a closed, damaged project into a new local folder and walks the kept chain for its report (Spec 073 FR-039a); nothing leaves the computer'
  },
  'src/core/bundle-import/build.ts': {
    role: 'integrity',
    why: 'C3.2(a): reads back the rows it just built into a bundle view\'s own database, to prove they reproduce the verified bundle files byte for byte; never a project\'s database, and hands nothing out'
  },
  'src/main/ipc/bundle-view.ts': {
    role: 'operator',
    why: 'C3.2(a) B2b: reads the open bundle view\'s own stub and flagged-value tables for its Feed and Timeline marks; read-only, and no row content'
  },
  'src/main/services/bundle-reexport-worker.ts': {
    role: 'exit',
    why: 'C3.2(a) B2d-2: the worker thread that re-exports a finished bundle view. It opens the view\'s own read-only database (never a project\'s) for its loot values, and reexportView re-masks the view\'s rows with redactForDelivery into a new bundle folder'
  },
  'src/core/bundle-import/view-engagement.ts': {
    role: 'integrity',
    why: 'C3.2(a) B2b: reads the distinct engagement ids of a bundle view\'s own read-only database, to open the view as the one engagement its rows carry; no row content, and hands out only that id'
  },
  'src/core/signing-key-change.ts': {
    role: 'integrity',
    why: 'reads the last chained row\'s hash, which the previous signing key\'s endorsement of a key change covers (Spec 073 FR-039); no row content'
  },
  'src/core/chain-anchor.ts': {
    role: 'integrity',
    why: 'computes the chain head, anchors it and re-walks it (verifyRandomSample, verifyChainFullAsync)'
  },
  'src/core/evidence-chain.ts': {
    role: 'integrity',
    why: 'chain length for GET /api/chain and the chain IPC'
  },
  'src/main/index.ts': {
    role: 'integrity',
    why: 'reads the broken row to timestamp a chain-sample gap; its other reads are through the modules it wires'
  },

  // ── maintenance: what RedLog keeps for itself ────────────────────────────
  'src/core/bookmark-migration.ts': {
    role: 'maintenance',
    why: 'reads the old project\'s bookmarks side table (not the event log) and writes each as a marker row, then drops it, once on open (ruling 35); it reads no evidence and hands nothing out'
  },
  'src/core/capture-health.ts': {
    role: 'maintenance',
    why: 'capture health: last row per source, spool summary, per-source verdicts'
  },
  'src/core/retention.ts': {
    role: 'maintenance',
    why: 'the retention sweep: which rows and artifacts are past their window'
  },
  'src/core/scope-version.ts': {
    role: 'maintenance',
    why: 'reads the `system:config_changed` rows back for their `scope.effective` (the scope version) and appends an `observed` one when the scope on disk is not the last; returns no event content'
  },
  'src/core/scope-recompute-run.ts': {
    role: 'maintenance',
    why: 'recomputes scope verdicts after a boundary change and appends the derived rows'
  },
  'src/core/visibility-signals.ts': {
    role: 'maintenance',
    why: 'two bounded probes (evidence seen, logged tier ever) that the dashboard and the tier chip read'
  },

  // ── operator: the operator's own screens and actions ─────────────────────
  'src/core/source-sessions.ts': {
    role: 'operator',
    why: 'the Sessions catalogue: the operator browses stored sessions (events:sourceSessions)'
  },
  'src/core/evidence-content.ts': {
    role: 'operator',
    why: "serves an event's content bytes to the reader panel, the clipboard and content:save, where saved-content-delivery.ts writes the operator's own copy; FR-113 names content:* operator"
  },
  'src/core/scan-output-flags.ts': {
    role: 'operator',
    why: "reads an artifact_added row and the command_end rows it already lists, to say on the operator's screen which of those commands names the file (content:scanPreview)"
  },
  'src/main/active-pivots.ts': {
    role: 'operator',
    why: 'recent pivot nodes for the floating HUD overlay'
  },
  'src/main/ipc/events.ts': {
    role: 'operator',
    why: 'events:* and content:* IPC — the timeline, the reader panel and the operator\'s copy/save (FR-113 names these operator)'
  },
  'src/main/services/query-worker.ts': {
    role: 'operator',
    why: 'computes the Targets page rollup and the HTTP page\'s background-host list over the open project on a read-only connection'
  },
  'src/core/http-browser-own.ts': {
    role: 'operator',
    why: 'the HTTP page\'s background-traffic line: reads each stored request\'s host and request headers and answers host names with counts (http:backgroundHosts), for the operator to mark non-work'
  },
  'src/main/ipc/markers.ts': {
    role: 'operator',
    why: 'marker:amendments and marker:amend serve the marker screens; amend reads the marker it corrects'
  },
  'src/main/ipc/terminal.ts': {
    role: 'operator',
    why: "terminal:replay and terminal:replaySession feed the operator's own terminal view from the cast files"
  }
}

/** The number of `exit` entries. A ratchet: it may only fall.
 *  11 -> 10: sanitize.ts and POST /api/sanitize removed (Spec 077 T055).
 *  10 -> 11: C3.2(a) B2d-2's bundle-reexport-worker.ts, which reads a bundle
 *  view's own database (no project's) and writes a re-masked bundle; flagged
 *  for review in its PR. */
const EXIT_BASELINE = 11

describe('single exit (Spec 077 FR-090, T001): who reads the evidence stores directly', () => {
  it('every value export of db/index.ts, http-body-store.ts and event-write.ts is placed as a read or not a read', () => {
    const problems: string[] = []
    for (const [mod, lists] of Object.entries(HANDLE_MODULES)) {
      const exported = valueExports(mod)
      for (const name of exported) {
        const inReads = lists.reads.includes(name)
        const inNotReads = lists.notReads.includes(name)
        if (inReads && inNotReads) problems.push(`${mod}: ${name} is in both lists`)
        else if (!inReads && !inNotReads) problems.push(`${mod}: ${name} is in neither list — place it as a read or as not a read`)
      }
      for (const name of [...lists.reads, ...lists.notReads]) {
        if (!exported.includes(name)) problems.push(`${mod}: ${name} is listed but no longer exported — delete it from the list`)
      }
    }
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('the barrel is resolved to the modules that define its names, not read as a module of its own', () => {
    const barrel = stripComments(read(BARREL))
    const targets = [...barrel.matchAll(/^export\s+\*\s+from\s+'(\.[^']+)'/gm)].map((m) => m[1])
    expect(targets.length, `${BARREL} no longer re-exports with \`export * from\`; the resolution below has to be rewritten`).toBeGreaterThan(0)
    // A read primitive reached through the barrel must name the module that
    // defines it, and no barrel name may come from a module this test has
    // declared not to be an evidence store.
    const wrong = [...BARREL_PRIMITIVES].filter(([, from]) => NOT_EVIDENCE_STORES[from] !== undefined)
    expect(wrong.map(([n, from]) => `${n} resolved to ${from}, which is not an evidence store`), 'a name the barrel hands out is a read primitive by definition').toEqual([])
    expect(BARREL_PRIMITIVES.has('queryEvents'), 'queryEvents is not resolved through the barrel; the resolution is broken').toBe(true)
  })

  it('the three modules that are not evidence stores for this test still return no event rows', () => {
    // Not a measurement: a tripwire. Each of these is excluded by a reason in
    // NOT_EVIDENCE_STORES, and the reason stops being true the moment one of
    // them queries the two tables.
    const offenders = Object.keys(NOT_EVIDENCE_STORES).filter((m) => {
      const text = stripComments(read(m))
      return SQL_TABLE.test(text) || SQL_VARIABLE.test(text)
    })
    expect(offenders, `these now query events/events_logged, so NOT_EVIDENCE_STORES is wrong:\n${offenders.join('\n')}`).toEqual([])
  })

  it('every module under src/core/db/ is placed, so a new one cannot be read by nobody', () => {
    // A fourteenth file there would be in no list, and a file importing from it
    // would not count as a reader. Placing it is the decision; this is the
    // reminder.
    const placed = new Set<string>([
      ...READ_MODULES,
      ...Object.keys(HANDLE_MODULES),
      ...Object.keys(NOT_EVIDENCE_STORES),
      BARREL
    ])
    const problems = glob.sync('src/core/db/**/*.ts', { cwd: ROOT })
      .map((f) => f.split(path.sep).join('/'))
      .filter((f) => !placed.has(f))
      .map((f) => `${f}: a module under src/core/db/ that this test has not placed — add it to READ_MODULES, HANDLE_MODULES or NOT_EVIDENCE_STORES`)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('every reader is classified, and every entry is still a reader', () => {
    const measured = measureReaders()
    const names = measured.map((m) => m.file)
    const unclassified = measured
      .filter((m) => READERS[m.file] === undefined)
      .map((m) => `${m.file}: classify it — add an entry to READERS with a role and a one-line why (caught by ${m.via.join('; ')})`)
    const stale = Object.keys(READERS)
      .filter((f) => !names.includes(f))
      .map((f) => `${f}: stale: delete it — it no longer reads an evidence store`)
    expect([...unclassified, ...stale], [...unclassified, ...stale].join('\n')).toEqual([])
  })

  it('every entry has a role from the table and a why line', () => {
    const roles: Role[] = ['delivery', 'exit', 'capture', 'integrity', 'maintenance', 'operator']
    const problems = Object.entries(READERS)
      .filter(([, e]) => !roles.includes(e.role) || e.why.trim().length < 20)
      .map(([f, e]) => `${f}: role ${e.role}, why ${JSON.stringify(e.why)}`)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('src/core/delivery/ is the only place a file may have the delivery role', () => {
    const inDelivery = Object.entries(READERS).filter(([f]) => f.startsWith('src/core/delivery/'))
    const problems = [
      ...inDelivery.filter(([, e]) => e.role !== 'delivery').map(([f, e]) => `${f}: under src/core/delivery/ but its role is ${e.role}`),
      ...Object.entries(READERS).filter(([f, e]) => !f.startsWith('src/core/delivery/') && e.role === 'delivery').map(([f]) => `${f}: role delivery but it is not under src/core/delivery/`)
    ]
    expect(problems, problems.join('\n')).toEqual([])
  })

  it(`EXIT_BASELINE: ${EXIT_BASELINE} files read evidence in order to hand it outside the app`, () => {
    const exits = Object.entries(READERS).filter(([, e]) => e.role === 'exit').map(([f]) => f).sort()
    const verdict = exits.length > EXIT_BASELINE
      ? `grew: a new exit reads evidence directly. It must go through src/core/delivery/ instead, or the number is raised in the same change with the reason in the PR.`
      : exits.length < EXIT_BASELINE
        ? `fell: lower EXIT_BASELINE to ${exits.length} in this change, so the ratchet keeps the ground it gained.`
        : 'as recorded'
    expect(verdict, `${exits.length} exits (baseline ${EXIT_BASELINE}):\n${exits.join('\n')}`).toBe('as recorded')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Part 2 — the exit table
// ─────────────────────────────────────────────────────────────────────────────

type Label = 'deliver' | 'capture' | `no-event-content:${string}`

function isLabel(v: string): v is Label {
  return v === 'deliver' || v === 'capture' || /^no-event-content:.{8,}$/.test(v)
}

const API_SERVER = 'src/core/api-server.ts'
const CLI = 'cli/redlog-cli.js'

interface Route {
  /** `METHOD path`, the key of ROUTES. */
  key: string
  method: string
  path: string
  /** 1-based line of the `if` that guards it. */
  line: number
}

/** A capture group in a route regex becomes a placeholder: `[a-f0-9]{64}` is a
 *  body hash, `[^/]+` is an id. Named here rather than guessed, so a new regex
 *  with a new group fails loudly instead of matching nothing. */
function placeholderFor(group: string): string {
  if (group === '[a-f0-9]{64}') return ':sha'
  if (group === '[^/]+') return ':id'
  throw new Error(`route regex capture group ${group} has no placeholder name; add one to placeholderFor`)
}

/** Turn `/^\/api\/http-body\/([a-f0-9]{64})$/` into `/api/http-body/:sha`. */
function pathFromRegex(regexSource: string): string {
  const body = regexSource.replace(/^\^/, '').replace(/\$$/, '')
  let out = ''
  let i = 0
  while (i < body.length) {
    const ch = body[i]
    if (ch === '\\') {
      const next = body[i + 1]
      out += next === '/' ? '/' : next
      i += 2
      continue
    }
    if (ch === '(') {
      // The groups here are all one-level and end at the first `)`.
      const end = body.indexOf(')', i)
      if (end < 0) throw new Error(`unbalanced group in ${regexSource}`)
      out += placeholderFor(body.slice(i + 1, end))
      i = end + 1
      continue
    }
    out += ch
    i += 1
  }
  return out
}

/** Every route in the API server, as `METHOD path`, from the text, together
 *  with the lines the extraction read.
 *
 * Two spellings, and one shared handler:
 *   - `route === '<path>' && req.method === '<M>'` on the guard line;
 *   - `const <x>Match = route.match(/^…$/)` and `if (<x>Match && req.method === '<M>')`;
 *   - `const e2eSeed = testHooksEnabled && route === '/api/events/seed' && req.method === 'POST'`,
 *     whose guard is the `if` that names `e2eSeed` — the same block as `POST /api/events`.
 *
 * `readLines` is what makes a third spelling fail instead of vanishing: a guard
 * that yields no path is not read, so the test below sees it. */
interface Extraction {
  routes: Route[]
  /** 1-based lines the extraction read: every guard that yielded a route, and
   *  every `const` such a guard named. */
  readLines: number[]
}

function extractRoutes(): Extraction {
  const lines = stripComments(read(API_SERVER)).split('\n')
  const constRoutes = new Map<string, { path: string; method: string; line: number }>()
  const constMatches = new Map<string, { source: string; line: number }>()
  lines.forEach((line, idx) => {
    const routeConst = line.match(/^\s*const\s+(\w+)\s*=.*?route\s*===\s*'([^']+)'\s*&&\s*req\.method\s*===\s*'(\w+)'/)
    if (routeConst) constRoutes.set(routeConst[1], { path: routeConst[2], method: routeConst[3], line: idx + 1 })
    const matchConst = line.match(/^\s*const\s+(\w+)\s*=\s*route\.match\(\/(.+)\/([a-z]*)\)/)
    if (matchConst) constMatches.set(matchConst[1], { source: matchConst[2], line: idx + 1 })
  })

  const routes: Route[] = []
  const readLines = new Set<number>()
  lines.forEach((line, idx) => {
    const guard = line.match(/^\s*if\s*\((.*)\)\s*\{\s*$/)
    if (!guard) return
    const condition = guard[1]
    const method = condition.match(/req\.method\s*===\s*'(\w+)'/)?.[1]
    if (!method) return
    const paths: string[] = []
    const namedConsts: number[] = []
    for (const m of condition.matchAll(/route\s*===\s*'([^']+)'/g)) paths.push(m[1])
    for (const m of condition.matchAll(/\b(\w+)\b/g)) {
      const named = constRoutes.get(m[1])
      if (named && named.method === method) {
        paths.push(named.path)
        namedConsts.push(named.line)
      }
      const matched = constMatches.get(m[1])
      if (matched) {
        paths.push(pathFromRegex(matched.source))
        namedConsts.push(matched.line)
      }
    }
    if (paths.length === 0) return
    readLines.add(idx + 1)
    for (const l of namedConsts) readLines.add(l)
    for (const p of sortedUnique(paths)) routes.push({ key: `${method} ${p}`, method, path: p, line: idx + 1 })
  })
  return { routes: routes.sort((a, b) => a.line - b.line), readLines: [...readLines].sort((a, b) => a - b) }
}

/** Lines that test the route or the method and are not routes, by trimmed text.
 *  A line here is a claim that it needs no label; the reason says what it is. */
const NOT_A_ROUTE: Record<string, string> = {}

/** A line that decides what a request is, in any spelling. */
const ROUTE_TEST = /\breq\.method\s*[=!]==|\broute\s*[=!]==|\broute\.(?:match|startsWith|endsWith|includes)\(|\.test\(\s*route\s*\)/

/** The text of a route's block: from its `if` line to the line before the next
 *  route's first line. Two routes that share one handler share one block. */
function routeBlocks(routes: Route[]): Map<string, string> {
  const lines = stripComments(read(API_SERVER)).split('\n')
  const starts = sortedUnique(routes.map((r) => String(r.line))).map(Number).sort((a, b) => a - b)
  const blocks = new Map<string, string>()
  for (const r of routes) {
    const from = r.line - 1
    const next = starts.find((s) => s > r.line)
    const to = next === undefined ? lines.length : next - 1
    blocks.set(r.key, lines.slice(from, to).join('\n'))
  }
  return blocks
}

/** The local identifiers a file binds to a read primitive, aliases included:
 *  `readBody as readHttpBody` binds `readHttpBody`. */
function localReadNames(rel: string): string[] {
  const text = stripComments(read(rel))
  const out: string[] = []
  const primitives = (to: string): string[] => (to === BARREL ? [...BARREL_PRIMITIVES.keys()] : (READ_PRIMITIVES.get(to) ?? []))
  for (const m of text.matchAll(/^\s*import\s+(type\s+)?([\s\S]*?)\s+from\s+'([^']+)'/gm)) {
    if (m[1]) continue
    const spec = m[3]
    if (!spec.startsWith('.')) continue
    const base = path.resolve(path.dirname(path.join(ROOT, rel)), spec)
    const resolved = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]
      .map((c) => (fs.existsSync(c) ? repoRelative(ROOT, c) : null))
      .find((c): c is string => c !== null)
    if (!resolved) continue
    const names = primitives(resolved)
    if (names.length === 0) continue
    const clause = m[2]
    for (const part of clause.match(/\{([\s\S]*?)\}/)?.[1].split(',') ?? []) {
      const pieces = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)
      const original = pieces[0]?.trim()
      const local = (pieces[1] ?? pieces[0])?.trim()
      if (original && local && names.includes(original)) out.push(local)
    }
    const ns = clause.match(/\*\s+as\s+(\w+)/)?.[1]
    if (ns) out.push(ns)
  }
  return sortedUnique(out)
}

/** Read primitives a block names directly. A helper the block calls is not
 *  followed — that is the blind spot the header names. */
function primitivesIn(block: string, localNames: string[]): string[] {
  return localNames.filter((n) => new RegExp(`\\b${n.replace(/\$/g, '\\$')}\\b`).test(block))
}

/** Every route, with its label. */
const ROUTES: Record<string, Label> = {
  // ── deliver: hands stored evidence to the caller ─────────────────────────
  'GET /api/events': 'deliver',
  'GET /api/events/search': 'deliver',
  'GET /api/export/har': 'deliver',
  'GET /api/http-body/:sha': 'deliver',
  'GET /api/http/flows': 'deliver',
  'POST /api/terminal/replay': 'deliver',
  'POST /api/export/bundle': 'deliver',

  // ── capture: a write entry; the response carries only what it created ────
  'POST /api/events': 'capture',
  'POST /api/events/seed': 'capture',
  'POST /api/marker': 'capture',
  'POST /api/screenshot': 'capture',
  'POST /api/artifact': 'capture',
  'POST /api/loot/scan': 'capture',

  // ── no-event-content: returns no stored event content ────────────────────
  'GET /api/health': 'no-event-content:liveness only: ok, version and whether a project is open',
  'GET /api/whoami': 'no-event-content:the caller\'s own operator record and the engagement id',
  'GET /api/events/count': 'no-event-content:a count only (getEventCount), no rows',
  'POST /api/http-verify': 'no-event-content:a report about the proxy path, validated and handed to the sink, never ingested',
  'GET /api/status': 'no-event-content:an event count, scope-violation count and capture verdicts, no rows',
  'GET /api/capture': 'no-event-content:capture health verdicts per source, no rows',
  'GET /api/config': 'no-event-content:the loaded config less the exclusion rules and the redaction lists, not the record',
  // The declared scope and a count of out-of-scope observations; no observed
  // host and no command text (owner ruling 2026-12-04, Spec 077 Q15).
  'GET /api/scope': 'no-event-content:the declared targets and a count of out-of-scope observations, no observed host and no command text',
  'GET /api/recording': 'no-event-content:a boolean: whether recording is paused',
  'POST /api/recording': 'no-event-content:a boolean: whether recording is paused',
  'GET /api/operators': 'no-event-content:the operator table, not event rows',
  'GET /api/chain': 'no-event-content:chain length and the last anchor, no rows',
  'GET /api/anchors': 'no-event-content:anchor records, not event rows',
  'POST /api/anchors': 'no-event-content:creates an anchor; the response is the anchor it created',
  'GET /api/clock': 'no-event-content:clock readings only: NTP offset, last query, host wall time',
  'GET /api/anchors/verify': 'no-event-content:a verification verdict: walked count, head hash, broken id and clock anomalies, no rows',
  'POST /api/anchors/upgrade-all': 'no-event-content:upgrade counts per calendar, no rows',
  'POST /api/anchors/:id/upgrade': 'no-event-content:the upgraded anchor record, no rows',
  'GET /api/anchors/:id/ots': 'no-event-content:the OpenTimestamps receipt for an anchor head hash, not event content'
}

/** A route labelled `no-event-content` or `capture` whose block names a read
 *  primitive, with what it reads and why the response still holds no content.
 *  The check is the other way round from a list of what is dangerous: every
 *  primitive a block names needs a reason here, so a new primitive is caught by
 *  default. An entry is stale when its block names no primitive, when the route
 *  is `operator` or `deliver`, or when the route is gone. */
const ROUTE_READS_WITHOUT_CONTENT: Record<string, string> = {
  'GET /api/events/count': 'reads the event tables (getEventCount); the response is a number',
  'GET /api/status': 'reads the event tables (getEventCount); the response is a count, no rows'
}

describe('the exit table (Spec 077 FR-113 items 1-2, T021): every API route is listed and labelled', () => {
  const { routes, readLines } = extractRoutes()

  it('the extraction finds the routes, so a rewritten server cannot leave this comparing nothing', () => {
    expect(routes.length, `only ${routes.length} routes found in ${API_SERVER}; the extraction is broken`).toBeGreaterThanOrEqual(30)
    // Every route the brief names by hand is found, which is what proves the
    // two spellings and the shared seed handler are all being read.
    for (const key of ['GET /api/events', 'POST /api/events/seed', 'GET /api/http-body/:sha', 'POST /api/anchors/:id/upgrade', 'GET /api/anchors/:id/ots']) {
      expect(routes.map((r) => r.key), `${key} was not extracted`).toContain(key)
    }
  })

  it('no line tests the route or the method in a spelling the extraction cannot read', () => {
    // A guard the extraction does not understand yields no path, so the route
    // would be in no list and nothing would fail. Every line that decides what
    // a request is must therefore have been read, or be a known non-route.
    const lines = stripComments(read(API_SERVER)).split('\n')
    const wasRead = new Set(readLines)
    const problems: string[] = []
    lines.forEach((line, idx) => {
      if (!ROUTE_TEST.test(line)) return
      const text = line.trim()
      if (wasRead.has(idx + 1) || NOT_A_ROUTE[text] !== undefined) return
      problems.push(`line ${idx + 1} tests the route or the method in a spelling this extraction cannot read: ${text}`)
    })
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('every NOT_A_ROUTE entry is still a line that matches and is still not a route', () => {
    const lines = stripComments(read(API_SERVER)).split('\n').map((l) => l.trim())
    const wasRead = new Set(readLines)
    const problems = Object.keys(NOT_A_ROUTE)
      .filter((text) => !lines.includes(text) || wasRead.has(lines.indexOf(text) + 1))
      .map((text) => `${text}: stale: delete it — it is no longer a line that matches, or it is now read as a route`)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('every route is labelled, and every label still names a route', () => {
    const keys = routes.map((r) => r.key)
    const unlisted = sortedUnique(keys).filter((k) => ROUTES[k] === undefined)
      .map((k) => `${k}: unlisted route — add it to ROUTES with a label (deliver, capture, or no-event-content:<reason>)`)
    const stale = Object.keys(ROUTES).filter((k) => !keys.includes(k))
      .map((k) => `${k}: stale: delete it — no route answers this any more`)
    expect([...unlisted, ...stale], [...unlisted, ...stale].join('\n')).toEqual([])
  })

  it('every label is one of the three shapes, with a specific reason', () => {
    const problems = Object.entries(ROUTES).filter(([, l]) => !isLabel(l)).map(([k, l]) => `${k}: ${JSON.stringify(l)}`)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('a deliver route calls deliver() in its block, or is one of the exits tabled in DELIVER_BELOW_THE_BLOCK', () => {
    const blocks = routeBlocks(routes)
    const localNames = localReadNames(API_SERVER)
    const deliverKeys = Object.keys(ROUTES).filter((k) => ROUTES[k] === 'deliver')
    const callsDeliver = (key: string): boolean => /\bdeliver\s*\(/.test(blocks.get(key) ?? '')

    const notThrough = deliverKeys
      .filter((k) => !callsDeliver(k) && DELIVER_BELOW_THE_BLOCK[k] === undefined)
      .map((k) => {
        const refs = primitivesIn(blocks.get(k) ?? '', localNames)
        return `${k}: a deliver route that does not call deliver() — it must go through src/core/delivery/. `
          + `Read primitives its block references directly: ${refs.length ? refs.join(', ') : '(none — the read is one call deeper)'}`
      })
    const nowThrough = deliverKeys
      .filter((k) => callsDeliver(k) && DELIVER_BELOW_THE_BLOCK[k] !== undefined)
      .map((k) => `${k}: delete it from DELIVER_BELOW_THE_BLOCK — its block now calls deliver()`)
    expect([...notThrough, ...nowThrough], [...notThrough, ...nowThrough].join('\n')).toEqual([])
  })

  it('a no-event-content or capture route that names a read primitive states why its response holds none', () => {
    const blocks = routeBlocks(routes)
    const localNames = localReadNames(API_SERVER)
    const problems: string[] = []
    for (const [key, label] of Object.entries(ROUTES)) {
      if (label !== 'capture' && !label.startsWith('no-event-content:')) continue
      const refs = primitivesIn(blocks.get(key) ?? '', localNames)
      if (refs.length === 0 || ROUTE_READS_WITHOUT_CONTENT[key]) continue
      problems.push(
        `${key}: labelled ${label}, but its block names ${refs.join(', ')}. `
          + 'Label it operator or deliver, or add it to ROUTE_READS_WITHOUT_CONTENT with what it reads and why the response holds no content.'
      )
    }
    for (const [key, why] of Object.entries(ROUTE_READS_WITHOUT_CONTENT)) {
      const label = ROUTES[key]
      if (!label) {
        problems.push(`${key}: stale entry in ROUTE_READS_WITHOUT_CONTENT — no such route in ROUTES`)
        continue
      }
      if (label === 'operator' || label === 'deliver') {
        problems.push(`${key}: stale entry in ROUTE_READS_WITHOUT_CONTENT — it is labelled ${label}, which may read the stores; delete the entry`)
        continue
      }
      const refs = primitivesIn(blocks.get(key) ?? '', localNames)
      if (refs.length === 0) {
        problems.push(`${key}: stale entry in ROUTE_READS_WITHOUT_CONTENT — its block names no read primitive, so there is nothing to explain`)
        continue
      }
      if (!why.trim()) {
        problems.push(`${key}: the ROUTE_READS_WITHOUT_CONTENT entry says nothing`)
        continue
      }
      const unexplained = refs.filter((n) => !new RegExp(`\\b${n}\\b`).test(why))
      if (unexplained.length > 0) {
        problems.push(`${key}: its ROUTE_READS_WITHOUT_CONTENT entry does not name ${unexplained.join(', ')}, which its block reads. Say what it reads and why the response holds no content.`)
      }
    }
    expect(problems, problems.join('\n')).toEqual([])
  })

})

// ─────────────────────────────────────────────────────────────────────────────
// Part 2 — the CLI
// ─────────────────────────────────────────────────────────────────────────────

interface Subcommand {
  name: string
  /** The text of its `case` block, from the `case` line to the line before the
   *  next `case` (or `default`). */
  block: string
}

function extractSubcommands(): Subcommand[] {
  const lines = stripComments(read(CLI)).split('\n')
  const starts: Array<{ name: string; line: number }> = []
  lines.forEach((line, idx) => {
    const m = line.match(/^ {4}case '([^']+)':/)
    if (m) starts.push({ name: m[1], line: idx })
  })
  const end = lines.findIndex((l) => /^ {4}default:/.test(l))
  const stop = end < 0 ? lines.length : end
  return starts.map((s, i) => {
    const next = starts[i + 1]?.line ?? stop
    return { name: s.name, block: lines.slice(s.line, next).join('\n') }
  })
}

/** The routes a subcommand calls: `request('<METHOD>', '<path>'…)` and
 *  `requestRaw(…)`, which takes the same two arguments. A string that looks
 *  like a path inside a help example is not a call. */
function calledRoutes(block: string): Array<{ method: string; path: string }> {
  const out: Array<{ method: string; path: string }> = []
  for (const m of block.matchAll(/\brequest(?:Raw)?\(\s*'(\w+)'\s*,\s*(?:'([^']*)'|`([^`]*)`)/g)) {
    const raw = m[2] ?? m[3] ?? ''
    if (raw) out.push({ method: m[1], path: raw })
  }
  return out
}

/** A called path as segments, with a template expression kept where it was.
 *  `?` is stripped only outside `${…}`: `/api/anchors/verify${full ? '?full=1'
 *  : ''}` has a `?` inside the expression and none in the path. */
function calledSegments(calledPath: string): Array<{ text: string; wild: boolean }> {
  const MARK = '\u0000'
  const withoutQuery = calledPath.replace(/\$\{[^}]*\}/g, MARK).split('?')[0]
  return withoutQuery.split('/').map((seg) => {
    const at = seg.indexOf(MARK)
    return at < 0 ? { text: seg, wild: false } : { text: seg.slice(0, at), wild: true }
  })
}

/** Does a called path answer to a route key's path? A route segment starting
 *  with `:` matches one segment of the call. A called segment holding a
 *  template expression matches any segment that starts with the text before
 *  it, and a segment that is only an expression matches any segment at all —
 *  `/api/anchors/${encodeURIComponent(id)}/upgrade` is `…/:id/upgrade`. */
function pathMatches(routePath: string, calledPath: string): boolean {
  const a = routePath.split('/')
  const b = calledSegments(calledPath)
  if (a.length !== b.length) return false
  return a.every((seg, i) => {
    const called = b[i]
    if (seg.startsWith(':')) return called.text.length > 0 || called.wild
    if (!called.wild) return seg === called.text
    return called.text.length === 0 || seg.startsWith(called.text)
  })
}

function routeKeyFor(method: string, calledPath: string): string | null {
  const hit = Object.keys(ROUTES).find((key) => {
    const [m, p] = key.split(' ')
    return m === method && pathMatches(p, calledPath)
  })
  return hit ?? null
}

/** Every top-level subcommand, with its label. */
const CLI_LABELS: Record<string, Label> = {
  // ── deliver: prints stored evidence to the operator's shell ──────────────
  search: 'deliver',
  events: 'deliver',
  replay: 'deliver',
  export: 'deliver',
  query: 'deliver',
  target: 'deliver',
  http: 'deliver',
  body: 'deliver',
  // `loot` and `loot list` read recorded loot; `loot scan <text>` is a write,
  // tabled in CLI_ALSO_CAPTURES below.
  loot: 'deliver',

  // ── capture: a write entry ──────────────────────────────────────────────
  log: 'capture',
  mark: 'capture',
  screenshot: 'capture',

  // ── no-event-content ────────────────────────────────────────────────────
  recording: 'no-event-content:toggles or reports the pause flag, a boolean',
  status: 'no-event-content:an event count, scope-violation count and capture verdicts',
  health: 'no-event-content:whether the API answers at all',
  token: 'no-event-content:prints the local API token; it calls no route',
  whoami: 'no-event-content:the caller\'s own operator record and engagement id',
  operators: 'no-event-content:the operator table, not event rows',
  chain: 'no-event-content:chain length, anchors, verification verdicts and the .ots receipt'
}

/** Subcommands labelled `deliver` that also have a write path, with the form
 *  that writes. A deliver label alone would hide the write from this table. */
const CLI_ALSO_CAPTURES: Record<string, string> = {
  loot: '`loot scan <text>` posts the text to POST /api/loot/scan, which records what it finds as loot rows'
}

describe('the exit table (Spec 077 FR-113 items 1-2, T021): every CLI subcommand is listed and labelled', () => {
  const subs = extractSubcommands()

  it('the extraction finds the subcommands', () => {
    expect(subs.length, `only ${subs.length} subcommands found in ${CLI}; the extraction is broken`).toBeGreaterThanOrEqual(15)
    expect(subs.map((s) => s.name)).not.toContain('bookmark')
    expect(subs.map((s) => s.name)).not.toContain('bookmarks')
  })

  it('every subcommand is labelled, and every label still names one', () => {
    const names = subs.map((s) => s.name)
    const unlisted = sortedUnique(names).filter((n) => CLI_LABELS[n] === undefined)
      .map((n) => `${n}: unlisted subcommand — add it to CLI_LABELS with a label`)
    const stale = Object.keys(CLI_LABELS).filter((n) => !names.includes(n))
      .map((n) => `${n}: stale: delete it — the subcommand is gone`)
    expect([...unlisted, ...stale], [...unlisted, ...stale].join('\n')).toEqual([])
  })

  it('every label is one of the three shapes, with a specific reason', () => {
    const problems = Object.entries(CLI_LABELS).filter(([, l]) => !isLabel(l)).map(([n, l]) => `${n}: ${JSON.stringify(l)}`)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('every route a subcommand calls is in ROUTES, and the deliver labels agree with the routes', () => {
    const problems: string[] = []
    for (const sub of subs) {
      const label = CLI_LABELS[sub.name]
      if (!label) continue
      const calls = calledRoutes(sub.block)
      const keys: string[] = []
      for (const call of calls) {
        const key = routeKeyFor(call.method, call.path)
        if (!key) {
          problems.push(`${sub.name}: calls ${call.method} ${call.path}, which is not a route in ROUTES`)
          continue
        }
        keys.push(key)
      }
      const deliverCalls = keys.filter((k) => ROUTES[k] === 'deliver')
      if (label === 'deliver' && deliverCalls.length === 0) {
        problems.push(`${sub.name}: labelled deliver but calls no deliver route (calls: ${keys.join(', ') || 'none'})`)
      }
      if (label !== 'deliver' && deliverCalls.length > 0) {
        problems.push(`${sub.name}: labelled ${label} but calls a deliver route: ${deliverCalls.join(', ')}`)
      }
      // A deliver subcommand that also writes says which form writes, and a
      // tabled one still does.
      const captureCalls = keys.filter((k) => ROUTES[k] === 'capture')
      if (label === 'deliver' && captureCalls.length > 0 && !CLI_ALSO_CAPTURES[sub.name]) {
        problems.push(`${sub.name}: labelled deliver but also calls a capture route (${captureCalls.join(', ')}): add it to CLI_ALSO_CAPTURES with the form that writes`)
      }
      if (CLI_ALSO_CAPTURES[sub.name] !== undefined && (label !== 'deliver' || captureCalls.length === 0)) {
        problems.push(`${sub.name}: stale entry in CLI_ALSO_CAPTURES — it is not a deliver subcommand that calls a capture route`)
      }
    }
    expect(problems, problems.join('\n')).toEqual([])
  })


})

// ─────────────────────────────────────────────────────────────────────────────
// Part 3 — every IPC channel
// ─────────────────────────────────────────────────────────────────────────────

/** The IPC label set. `operator` is FR-113's label for a read that serves a
 *  screen of this app, not a caller off it. */
type IpcLabel = Label | 'operator'

function isIpcLabel(v: string): v is IpcLabel {
  return v === 'operator' || isLabel(v)
}

interface Channel {
  /** `ipcMain.handle('<channel>'` — the key of CHANNELS. */
  name: string
  /** The file that registers it, repo-relative. */
  file: string
  /** 1-based line of the `ipcMain.handle` call. */
  line: number
  /** From that line to the line before the next registration in the same file. */
  block: string
}

/** Every `ipcMain.handle('<channel>'` in any .ts file under src/, in file then
 *  line order.
 *
 * The channel must be a string literal. A computed channel name would be a
 * registration this table could not key, so it fails rather than being skipped:
 * the count of `ipcMain.handle(` calls in the text is compared with the number
 * of channels extracted, and a difference means one was not read. */
/** #179: `handle(ipcMain, '<channel>', …)` (src/main/ipc/handle.ts) is a
 *  registration too. The wrapper's own `ipcMain.handle(channel, …)` is the one
 *  call with a computed name, and it registers nothing by itself. */
const REGISTRATION = /\bipc(?:Main)?\.handle\(|(?<![.\w])handle\(\s*ipc(?:Main)?\s*,/g
const REGISTERED_NAME = /(?:\bipc(?:Main)?\.handle\(|(?<![.\w])handle\(\s*ipc(?:Main)?\s*,)\s*'([^']+)'/
const WRAPPER = 'src/main/ipc/handle.ts'

function extractChannels(): { channels: Channel[]; calls: number } {
  const files = glob.sync('src/**/*.ts', { cwd: ROOT, absolute: false, ignore: ['**/*.d.ts'] }).sort()
    .filter((file) => file !== WRAPPER)
  const channels: Channel[] = []
  let calls = 0
  for (const file of files) {
    const lines = stripComments(read(file)).split('\n')
    const starts: number[] = []
    lines.forEach((line, idx) => {
      for (const _ of line.matchAll(REGISTRATION)) {
        calls += 1
        starts.push(idx)
      }
    })
    starts.forEach((start, i) => {
      const next = starts[i + 1] ?? lines.length
      const text = lines.slice(start, next).join('\n')
      const name = text.match(REGISTERED_NAME)?.[1]
      if (!name) {
        throw new Error(
          `${file}:${start + 1}: ipcMain.handle with a channel that is not a string literal. `
            + 'This table keys on the literal, so a computed name cannot be labelled; '
            + 'write the channel as a literal or extend extractChannels.'
        )
      }
      channels.push({ name, file, line: start + 1, block: text })
    })
  }
  return { channels, calls }
}

/** The channels a block names a read primitive in. A helper the block calls is
 *  not followed — that is the blind spot the header names. */
function channelPrimitives(ch: Channel): string[] {
  return primitivesIn(ch.block, localReadNames(ch.file))
}

/** Every IPC channel, with its label. Grouped by label, each group sorted by
 *  channel name, because the label is what a reader is looking for. */
const CHANNELS: Record<string, IpcLabel> = {
  // ── deliver: what the handler produces leaves the app (an export file and
  //    its preview). FR-113 names both. ────────────────────────────────────
  'data:executeExportPlan': 'deliver',
  'data:resolveExportPlan': 'deliver',

  // ── capture: the channel exists to put a row into the record. A settings or
  //    state change that makes the app log a system:* row is not one of these;
  //    it is no-event-content, below. ──────────────────────────────────────
  'artifacts:add': 'capture',
  // Spec 080: writes the operator's chained approval of AI transcripts for one
  // export; the response is that row's id, its export id and its file list.
  'data:approveRawTranscripts': 'capture',
  'artifacts:addDropped': 'capture',
  'delivery:answer': 'capture',
  'delivery:changeActivitySelection': 'capture',
  'events:excludeActivityMatches': 'capture',
  'delivery:setExcluded': 'capture',
  'marker:amend': 'capture',
  'marker:create': 'capture',
  'overlay:addMarker': 'capture',
  'screenshot:capture': 'capture',
  'screenshot:paste': 'capture',

  // ── operator: the response carries stored event content — a field of a row,
  //    a body, a cast, a list of values taken from rows, or the operator's own
  //    note on a row. FR-113's label for a read that serves a screen of this
  //    app. Three are here for a reason their name does not give:
  //    scope:getLastRecompute returns the target names the last recompute
  //    newly flagged and cleared; terminal:list returns the command text
  //    running in each pane; events:setNote returns the note it stored. ─────
  'casts:readRange': 'operator',
  // Spec 080: the masked AI transcript prefixes an export would carry, for the
  // operator to read before approving them.
  'data:rawTranscriptPreview': 'operator',
  'casts:search': 'operator',
  'content:anchor': 'operator',
  'content:copySaved': 'operator',
  'content:find': 'operator',
  'content:list': 'operator',
  'content:read': 'operator',
  'content:resolveAnchor': 'operator',
  'content:scanPreview': 'operator',
  'content:save': 'operator',
  'events:activityMembers': 'operator',
  'events:activityPage': 'operator',
  'events:aggregateTargets': 'operator',
  'events:causalChain': 'operator',
  'events:commandEnds': 'operator',
  'events:commandOutput': 'operator',
  'events:distinctHosts': 'operator',
  'events:getById': 'operator',
  'events:getNote': 'operator',
  'events:query': 'operator',
  'events:queryByFlowId': 'operator',
  'events:queryHttpFlowPage': 'operator',
  'events:queryPage': 'operator',
  'events:queryScreenshotPage': 'operator',
  'events:runQuery': 'operator',
  'events:setNote': 'operator',
  'events:sourceSessions': 'operator',
  'events:toolCauseEvidence': 'operator',
  'events:toolTargets': 'operator',
  'events:toolCounterparts': 'operator',
  'http:backgroundHosts': 'operator',
  'httpBody:read': 'operator',
  'marker:amendments': 'operator',
  'pivots:getActive': 'operator',
  'scope:getLastRecompute': 'operator',
  'scope:getObservations': 'operator',
  'terminal:list': 'operator',
  'terminal:replay': 'operator',
  'terminal:replayAtTime': 'operator',
  'terminal:replaySession': 'operator',

  // ── no-event-content: the response is ids, counts, booleans, timestamps,
  //    paths, config, or the result of opening a dialog or the file manager.
  //    A channel here that names a read primitive needs an entry in
  //    IPC_READS_WITHOUT_CONTENT saying why its response still holds none. ──
  'agents:causeBridge': 'no-event-content:whether Claude Code\'s settings hold the #15 cause bridge hooks, and the settings path, no rows',
  'agents:sessions': 'no-event-content:live capture sessions read from the running tailers — agent kind, session id, working directory and whether each is recording, no rows',
  'environment:scan': 'no-event-content:C2.1 read-only scan: which shells have a hook, whether tmux is on PATH, whether 127.0.0.1:8080 listens and its holder, and whether the AI tools\' directories exist, no rows',
  'agents:setCauseBridge': 'no-event-content:adds or removes the #15 cause bridge hooks in Claude Code\'s settings and returns the same state, no rows',
  'agents:sources': 'no-event-content:the configured AI source roots and their state, no rows',
  'app:autoCheckForUpdates': 'no-event-content:the unasked app-update check; the response is empty',
  'app:cancelUpdate': 'no-event-content:cancels an update download; the response is a boolean',
  'app:checkForUpdates': 'no-event-content:checks for an app update; the response is its state',
  'app:cliPath': 'no-event-content:where the command-line client is installed, or null',
  'app:installUpdate': 'no-event-content:installs a downloaded update; the response is its state',
  'app:openExternal': 'no-event-content:opens a URL in the default browser; the response is whether it opened',
  'app:takeUpdateOutcome': 'no-event-content:the last update outcome, no rows',
  'app:updateStatus': 'no-event-content:the app update\'s state, no rows',
  'artifacts:reveal': 'no-event-content:opens the file manager on an evidence file; the response is a boolean',
  'browser:detect': 'no-event-content:the detected browser\'s name, or null',
  'browser:list': 'no-event-content:the browsers installed here, with their paths and whether RedLog can run them',
  'browser:launch': 'no-event-content:launches the capture browser; the response is its state',
  'browser:status': 'no-event-content:a boolean: whether the capture browser is running',
  'browser:stop': 'no-event-content:stops the capture browser; the response is whether it stopped',
  'storage:breakdown': 'no-event-content:returns the byte size of each project store and the count, bytes and newest write time of the large files the cleanup would remove',
  'storage:cleanLarge': 'no-event-content:deletes the large sidecar files the operator confirmed and logs one *_evicted summary row per store; the response is removed, freed and failed counts',
  'capture:clearUnattributedSpool': 'no-event-content:deletes the set-aside spool files the operator chose; the response is removed and failed counts',
  'capture:health': 'no-event-content:capture verdicts per source and DB error counts, no rows',
  'capture:openPrerequisiteFix': 'no-event-content:opens a macOS settings URL; the response is whether it opened',
  'casts:status': 'no-event-content:cast index counts — total, indexed, pending, no rows',
  'cdp:getTab': 'no-event-content:the active browser tab\'s title and URL, no rows',
  'cdp:setPort': 'no-event-content:sets the CDP port; the response is a boolean',
  'chain:anchorNow': 'no-event-content:writes an anchor row for the chain head; the response is the anchor, or a skip when offline',
  'chain:anchors': 'no-event-content:anchor records, not event rows',
  'chain:length': 'no-event-content:chain length, no rows',
  'chain:upgrade': 'no-event-content:upgrades pending anchors; the response is the upgraded anchor records',
  'chain:verify': 'no-event-content:a verification verdict: walked count, head hash, broken id and clock anomalies, no rows',
  'clipboard:readText': 'no-event-content:the system clipboard, not the record',
  'clipboard:writeText': 'no-event-content:writes the clipboard; the response is a boolean',
  'config:exportProfile': 'no-event-content:the project profile — scope, hooks and settings — never event rows (FR-113 names the profile export here)',
  'config:get': 'no-event-content:the loaded config, not the record',
  'bundleView:cancel': 'no-event-content:stops the running bundle import; the response is whether one was running',
  'bundleView:close': 'no-event-content:closes the open bundle view; the response is whether one was open, or a fixed error and an errno-style code',
  'bundleView:delete': 'no-event-content:removes a finished bundle view\'s folder by its id; the response is ok, or a fixed error and an errno-style code',
  'bundleView:list': 'no-event-content:the finished bundle views\' ids and what each view-complete.json says (verdict category, import date, key fingerprints, the operator ids the bundle claims, sanitized, and counts); no row content',
  'bundleView:info': 'no-event-content:the open view\'s verdict category, import date, key fingerprints, the operator ids the bundle claims (sanitized) and counts, from RedLog\'s own view-complete.json; no row content',
  'bundleView:inexact': 'no-event-content:the ids of the given rows that hold an integer beyond 2^53 or a lone surrogate, with those two fixed reasons; read from the open view\'s own tables',
  'bundleView:withheld': 'no-event-content:the open view\'s stubs: line, sanitized id, the row before and the exporter\'s sanitized reason; no row content',
  'bundleView:open': 'no-event-content:opens a finished bundle view by its id; the response is the id, or a fixed error, an errno-style code and the gate audit\'s sanitized problem lines',
  // C3.2(a) B2d-2. The re-export writes a bundle that leaves the app, but its
  // rows are another exporter's bundle, already delivered once, read from the
  // view's own database; no project's evidence store is read. The response is
  // the output folder, whether it was signed and how many rows the mask
  // changed, or a fixed refusal code.
  'bundleView:reexport': 'no-event-content:re-exports a finished bundle view to a folder chosen in a dialog, in its worker; the response is the output folder, whether it was signed and a count, or a fixed refusal code',
  'bundleView:reexportCancel': 'no-event-content:stops the running re-export; the response is whether one was running',
  'bundleView:reexportSigners': 'no-event-content:this machine\'s signing keys (operator ids and public keys), the live projects\' ids and names, a default for each, and whether the view can be re-exported; no row content',
  'bundleView:pickAndImport': 'no-event-content:a folder or .redlog file chosen in a dialog, imported as a view in its worker; the response is the view id, verdict category and counts, or the refusal\'s stage, reason and sanitized detail',
  'config:importProfile': 'no-event-content:reads a profile file the operator picks and writes it as the config; the response is the import result',
  'config:patch': 'no-event-content:writes config.yaml and logs a system:config_changed row; the response is the new config and its revision',
  'config:save': 'no-event-content:writes the whole config and logs a system:config_changed row; the response is the save result',
  'data:exportDestination': 'no-event-content:the default export folder path',
  'data:pickExportDir': 'no-event-content:a folder chosen in a dialog',
  'data:recentExport': 'no-event-content:the last export\'s receipt — artifact path, format, time, counts and availability, no rows',
  'delivery:activitySelection': 'no-event-content:selection decisions and path-rule availability, no event fields',
  'delivery:isExcluded': 'no-event-content:exclusion flags for one row, no event content',
  'delivery:listRules': 'no-event-content:local policy entries for the operator, no event rows',
  'delivery:removeRule': 'no-event-content:removes local policy and records its audit row, response is a boolean',
  'data:revealExport': 'no-event-content:opens the file manager on an export artifact; the response is a boolean',
  'data:withdrawRawTranscripts': 'no-event-content:forgets the approval held for an export plan; the response is a boolean',
  'debug:reveal': 'no-event-content:reveals the debug log in the file manager',
  'debug:set': 'no-event-content:turns debug logging on or off; the response is its state',
  'debug:status': 'no-event-content:whether debug logging is on and where its file is',
  'events:annotatedIds': 'no-event-content:the ids of rows that carry a note, no rows',
  'events:pins': 'no-event-content:the ids of pinned rows and whether the project is read-only, no rows',
  'events:setPinned': 'no-event-content:writes the local pin side table, off the chain; returns the pinned ids, no rows',
  'events:attributionStats': 'no-event-content:attempted and resolved counts, no rows',
  'events:bodyIndexStatus': 'no-event-content:indexed and pending body counts, no rows',
  'events:cleanupTodoIds': 'no-event-content:which of the named rows are cleanup to-dos (UI v2 §13.7), an id list, no rows',
  'events:commandEvidence': 'no-event-content:two booleans: whether builtin and external shell evidence exist',
  'events:count': 'no-event-content:a count only (countEvents), no rows',
  'events:distinctAgentTypes': 'no-event-content:the distinct agent_type values — the names of source kinds such as shell and http, a vocabulary and not text from a row',
  'events:getCount': 'no-event-content:a count only (getEventCount), no rows',
  'events:matchIds': 'no-event-content:the ids that match a query, no rows',
  'events:span': 'no-event-content:the first and last timestamp of a match (spanEvents), no rows',
  'events:streamCompletion': 'no-event-content:stream-completion counts for a flow — saved, observed, missing — no rows',
  'hookConfig:get': 'no-event-content:the shell hook config — excluded paths, no rows',
  'hookConfig:pickPath': 'no-event-content:a folder chosen in a dialog',
  'hookConfig:save': 'no-event-content:writes the hook config; the response is a boolean',
  'hooks:detect': 'no-event-content:which shell hooks are installed, no rows',
  'hooks:install': 'no-event-content:installs a shell hook and logs a system:config_changed row; the response is the install result',
  'hooks:installPreview': 'no-event-content:the files an install would add lines to and the lines, read from the rc files; no rows',
  'hooks:removeRetiredLines': 'no-event-content:removes retired lines from a shell hook and logs a system:config_changed row; the response is the changed lines',
  'hooks:setTerminalApp': 'no-event-content:writes the terminal-app preference file; the response is the value written',
  'hooks:terminalPolicy': 'no-event-content:the terminal mode, app and class policy, no rows',
  'hooks:uninstall': 'no-event-content:removes a shell hook and logs a system:config_changed row; the response is the uninstall result',
  'local:footprint': 'no-event-content:lists the files that carry a RedLog hook line and the mitmproxy CA fingerprint, and the system CA installs RedLog recorded, no rows',
  'local:caInstall': 'no-event-content:installs the capture CA in the system store behind the administrator prompt; the response is the ledger entry or why not',
  'local:caRemove': 'no-event-content:removes the system CA install RedLog recorded; the response is the entry or why not',
  'local:caExport': 'no-event-content:saves the capture CA as a .pem; the response is the path or why not',
  'local:restore': 'no-event-content:removes every hook line and logs a system:config_changed row for each; the response is what was removed and what is left',
  'localApi:rotateToken': 'no-event-content:replaces the open project\'s operator token and revokes its legacy one; the response names the files, never the token',
  'localApi:setPort': 'no-event-content:moves the local API to another port on 127.0.0.1; the response is where it listens',
  'localApi:status': 'no-event-content:the local API\'s address, its port and the port it asks for at start',
  'httpCapture:start': 'no-event-content:starts the proxy; the response is its state',
  'httpCapture:status': 'no-event-content:the proxy\'s state, port and whether it is running',
  'httpCapture:stop': 'no-event-content:stops the proxy; the response is its state and stale terminal count',
  'httpCapture:verifyInBrowser': 'no-event-content:opens a verification URL; the response is whether a tab opened',
  'httpCapture:checkChain': 'no-event-content:sends the verification URL to a Burp Suite or Caido listener on this machine; the response is how it answered',
  'hudPrefs:get': 'no-event-content:the HUD\'s display preferences, no rows',
  'hudPrefs:set': 'no-event-content:writes the HUD preferences; the response is the new values',
  'ip:getStatus': 'no-event-content:the current external IP and its last check, no rows',
  'loot:countIsPartial': 'no-event-content:a boolean: whether the loot count was truncated',
  'loot:getCount': 'no-event-content:a count of loot matches (getLootCount), no rows',
  'loot:rules': 'no-event-content:the loot rule definitions — id, type, confidence, plugin id and description, no rows',
  'operator:signingKey': 'no-event-content:the open project\'s operator id and the SHA-256 of this machine\'s public key for it, read from the key file; never creates a key',
  'operators:list': 'no-event-content:the operator table, not event rows',
  'overlay:beginMarker': 'no-event-content:starts a HUD marker; the response is its draft binding',
  'overlay:getPrefs': 'no-event-content:the overlay\'s display preferences, no rows',
  'overlay:isVisible': 'no-event-content:a boolean: whether the overlay window is visible',
  'plugins:eventTypes': 'no-event-content:the event type registry, no rows',
  'plugins:grant': 'no-event-content:grants plugin trust and logs a system row; the response is the plugin list',
  'plugins:installOfficialAgent': 'no-event-content:installs an official AI integration, and logs a system row when it re-enables one; the response is the install result',
  'plugins:list': 'no-event-content:plugin manifests and trust state, no rows',
  'plugins:officialAgents': 'no-event-content:the official AI integrations and whether each is installed, no rows',
  'plugins:openFolder': 'no-event-content:opens the plugins folder; the response is its path',
  'plugins:reload': 'no-event-content:reloads plugins; the response is the plugin list',
  'plugins:revoke': 'no-event-content:revokes plugin trust and logs a system row; the response is the plugin list',
  'plugins:setEnabled': 'no-event-content:enables or disables a plugin and logs a system row; the response is the plugin list',
  'plugins:testSample': 'no-event-content:runs the loot rules over text the caller supplies; the response is the matches',
  'plugins:uninstallOfficialAgent': 'no-event-content:removes an official AI integration; the response is the uninstall result',
  'project:active': 'no-event-content:the open project\'s id, name and creation time',
  'project:archive': 'no-event-content:archives a closed project; the response is its index entry',
  'project:availableBytes': 'no-event-content:free space in bytes or null when unknown',
  'project:canRestoreIndex': 'no-event-content:whether the local project list backup can be restored',
  'project:close': 'no-event-content:closes the open project; the response is a boolean',
  'project:create': 'no-event-content:creates a project directory and its config; the response is the project',
  'project:delete': 'no-event-content:deletes a project; the response is the delete result',
  'project:list': 'no-event-content:the project list — ids, names and paths, no rows',
  'project:open': 'no-event-content:opens a project and starts its runtime; the response is the project, or that its database check was cancelled',
  'project:cancelOpen': 'no-event-content:ends the database check an open waits for; the response is a boolean',
  'project:rename': 'no-event-content:renames a project; the response is the renamed project',
  'project:restoreIndex': 'no-event-content:restores the local project list and returns a boolean',
  'project:root': 'no-event-content:the projects directory path',
  'project:unarchive': 'no-event-content:unarchives a closed project; the response is its index entry',
  'project:recover': 'no-event-content:copies the readable rows of a closed project into a new local folder; the response is the folder path and the recovery report (counts, rowid ranges, event ids, key fingerprints)',
  'project:backup': 'no-event-content:copies a closed project folder into a backup folder; the response is the folder path and a file count',
  'project:restore': 'no-event-content:copies a backup folder into a new project folder; the response is the project id, name and path',
  'project:scopeSummaries': 'no-event-content:each project\'s scope summary, read from its config.yaml, no rows',
  'project:inheritableScope': 'no-event-content:the last-opened project\'s exclusions and personal domains, read from its config.yaml, no rows',
  'recording:get': 'no-event-content:a boolean: whether recording is paused',
  'recording:toggle': 'no-event-content:a boolean: whether recording is paused',
  'redaction:stopped': 'no-event-content:the operator\'s own redaction patterns that capture stopped, from config, no rows',
  'redaction:testWords': 'no-event-content:runs the mask words the caller supplies over text the caller supplies; the response is that text masked',
  'runtime:cancelInstall': 'no-event-content:cancels an install; the response is a boolean',
  'runtime:install': 'no-event-content:installs a dependency; the response is its progress',
  'runtime:preflight': 'no-event-content:which dependencies are installed and their versions, no rows',
  'scope:addTarget': 'no-event-content:adds a target to the config\'s scope and logs a system:config_changed row; the response is a boolean or PROJECT_CHANGED',
  'scope:fileInForce': 'no-event-content:the scope file\'s path and entries, no rows',
  'scope:getObservationCount': 'no-event-content:a count of scope observations, no rows',
  'scope:isConfigured': 'no-event-content:a boolean: whether a scope is set',
  'scope:policy': 'no-event-content:the scope target and exclude lists from the config, no rows',
  'screenshot:deleteFile': 'no-event-content:deletes a screenshot file and logs a system:screenshot_deleted row with its pre-delete hash; the response is ok or an error',
  'screenshot:discardPaste': 'no-event-content:drops a pasted image still in its Undo window from main\'s memory; nothing was written; the response is ok or unknown',
  'targetContext:get': 'no-event-content:the operator\'s selected target from the open project, no rows',
  'targetContext:set': 'no-event-content:writes the active target and logs a system:active_target_changed row; the response is ok and the target',
  'terminal:shells': 'no-event-content:the shells installed on this machine, no rows',
  'terminal:spawn': 'no-event-content:starts a shell; the response is its pid and shell name',
  'tools:detection': 'no-event-content:which tools are installed, no rows',
  'tools:rescan': 'no-event-content:re-detects installed tools; the response is the same snapshot',
  'ui:contextMenu': 'no-event-content:builds and shows a context menu, no rows',
  'visibility:signals': 'no-event-content:booleans and counts about whether anything was captured, no rows',
  'wsl:getNetworkMode': 'no-event-content:the WSL network mode, no rows',
  'wsl:installHook': 'no-event-content:installs a WSL shell hook; the response is its result',
  'wsl:installPreview': 'no-event-content:the rc file a WSL install would add lines to and the lines; no rows',
  'wsl:listDistros': 'no-event-content:the WSL distributions on this machine, no rows',
  'wsl:runDiagnostics': 'no-event-content:WSL diagnostics — paths and versions, no rows',
  'wsl:uninstallHook': 'no-event-content:removes a WSL shell hook; the response is its result',
}

/** A channel labelled `no-event-content` or `capture` whose block names a read
 *  primitive, with what it reads and why the response still holds no content.
 *  The check is the other way round from a list of what is dangerous: every
 *  primitive a block names needs a reason here, so a new primitive is caught by
 *  default instead of by someone remembering to add it to a list. An entry is
 *  stale when its block names no primitive, when the channel is `operator` or
 *  `deliver`, or when the channel is gone. */
const IPC_READS_WITHOUT_CONTENT: Record<string, string> = {
  // C3.2(a) B2b: a bundle view's own tables, which the import wrote.
  'bundleView:inexact': 'reads the open view\'s bundle_inexact and bundle_lines tables through getReadonlyDB (inexactRows); the response is, for the given row ids, one of two fixed reason names each, no rows',
  'bundleView:withheld': 'reads the open view\'s bundle_lines and bundle_stubs tables through getReadonlyDB (withheldStubs); the response is each stub\'s line, id, the id before it and the exporter\'s sanitized reason, no row content',
  // A count, a boolean, an id list or a span taken from the stores.
  'events:cleanupTodoIds': 'reads the event tables (cleanupTodoIds); the response is the ids, among those named, of cleanup to-dos, no rows',
  'events:commandEvidence': 'reads the event tables (commandEvidence); the response is two booleans, whether builtin and external shell evidence exist',
  'events:count': 'reads the event tables (countEvents); the response is a number',
  'events:distinctAgentTypes': 'reads the event tables (distinctAgentTypes); the response is the distinct agent_type values, the names of source kinds and not text from a row',
  'events:getCount': 'reads the event tables (getEventCount); the response is a number',
  'events:matchIds': 'reads the event tables (matchEventIds); the response is the ids that match a query, no rows',
  'events:span': 'reads the event tables (spanEvents); the response is the first and last timestamp of a match, no rows',
  'events:streamCompletion': 'reads the stream segments (queryStreamSegments); the response is saved, observed and missing counts for a flow, no rows',
  'loot:countIsPartial': 'reads the loot count (lootCountIsPartial); the response is a boolean, whether the count was truncated',
  'loot:getCount': 'reads the loot table (getLootCount); the response is a count of matches, no rows',
  'events:pins': 'reads the pin side table, joined to the event tables to drop pins of rows no longer stored (getPinnedIds); the response is the pinned ids and a boolean, no rows',
  'events:setPinned': 'checks the event tables that a pinned id is a stored row (setPinned) and writes the local pin side table; the response is the pinned ids, no rows',

  // The row it just created, read back to stamp the target on it.
  'marker:create': 'reads the cited row (queryEventById) to take its target; the response is the marker row it created'
}

/** The number of `deliver` channels. Compared with `toBe`, so it cannot be
 *  lowered by relabelling a channel without the relabelling showing up in the
 *  diff of this file — the same ratchet as EXIT_BASELINE in Part 1. */
const IPC_DELIVER_BASELINE = 2

/** Where main pushes to a window, as `file → number of webContents.send
 *  sites`. Pushes are not tabled and they carry event content, so the claim
 *  that every receiver is one of the app's own two windows is held here. */
const SEND_SITES: Record<string, number> = {
  'src/main/index.ts': 1,
  'src/main/ipc/overlay.ts': 4,
  // project:openCheck to the main window: the project id, the check phase and the database size.
  'src/main/ipc/project.ts': 1,
  'src/main/terminal-manager.ts': 1,
  'src/main/tray.ts': 1
}

describe('the exit table (Spec 077 FR-113 item 2, T021): every IPC channel is listed and labelled', () => {
  const { channels, calls } = extractChannels()

  it('the extraction reads every ipcMain.handle call, so a rewritten registration cannot vanish', () => {
    // A channel registered with a computed name throws inside extractChannels;
    // this catches the other shape of the same failure, a call the scan missed
    // entirely.
    expect(channels.length, `${channels.length} channels extracted from ${calls} ipcMain.handle calls`).toBe(calls)
    expect(channels.length, 'no IPC channels found in src/; the extraction is broken').toBeGreaterThanOrEqual(150)
    // FR-113 names two channels by hand. Both must be found, which is what
    // proves the scan reaches src/main/ipc/ and not only src/main/index.ts.
    for (const name of ['data:resolveExportPlan', 'data:executeExportPlan', 'content:copySaved', 'content:save']) {
      expect(channels.map((c) => c.name), `${name} was not extracted`).toContain(name)
    }
    // The wrapper is left out of the scan, so it may hold its one generic
    // registration and nothing else: a channel written there would be unlisted.
    expect([...stripComments(read(WRAPPER)).matchAll(/\bipc(?:Main)?\.handle\(/g)].length, `${WRAPPER} registers a channel of its own`).toBe(1)
    expect(stripComments(read(WRAPPER)), `${WRAPPER} registers a literal channel`).not.toMatch(/\bipc(?:Main)?\.handle\(\s*'/)
    // Every registration is in a file under src/, which is what the scan covers.
    for (const ch of channels) expect(ch.file.startsWith('src/'), `${ch.name} is registered outside src/: ${ch.file}`).toBe(true)
  })

  it('every channel is labelled, and every label still names a channel', () => {
    const names = channels.map((c) => c.name)
    const unlisted = sortedUnique(names).filter((n) => CHANNELS[n] === undefined)
      .map((n) => `${n}: unlisted IPC channel — add it to CHANNELS with a label (deliver, operator, capture, or no-event-content:<reason>)`)
    const stale = Object.keys(CHANNELS).filter((n) => !names.includes(n))
      .map((n) => `${n}: stale: delete it — no handler answers this channel any more`)
    expect([...unlisted, ...stale], [...unlisted, ...stale].join('\n')).toEqual([])
  })

  it('no channel is registered twice', () => {
    const seen = new Map<string, Channel>()
    const twice: string[] = []
    for (const ch of channels) {
      const first = seen.get(ch.name)
      if (first) twice.push(`${ch.name}: registered at ${first.file}:${first.line} and again at ${ch.file}:${ch.line}`)
      else seen.set(ch.name, ch)
    }
    expect(twice, twice.join('\n')).toEqual([])
  })

  it('every label is one of the four shapes, with a specific reason', () => {
    const problems = Object.entries(CHANNELS).filter(([, l]) => !isIpcLabel(l)).map(([n, l]) => `${n}: ${JSON.stringify(l)}`)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('a channel labelled deliver calls deliver() in its block, or is one of the exits tabled in DELIVER_BELOW_THE_BLOCK', () => {
    const byName = new Map(channels.map((c) => [c.name, c]))
    const deliverNames = Object.keys(CHANNELS).filter((n) => CHANNELS[n] === 'deliver')
    const callsDeliver = (name: string): boolean => /\bdeliver\s*\(/.test(byName.get(name)?.block ?? '')

    const notThrough = deliverNames
      .filter((n) => !callsDeliver(n) && DELIVER_BELOW_THE_BLOCK[n] === undefined)
      .map((n) => {
        const ch = byName.get(n)!
        const refs = channelPrimitives(ch)
        return `${n} (${ch.file}:${ch.line}): a deliver channel that does not call deliver() — it must go through src/core/delivery/. `
          + `Read primitives its block references directly: ${refs.length ? refs.join(', ') : '(none — the read is one call deeper)'}`
      })
    const nowThrough = deliverNames
      .filter((n) => callsDeliver(n) && DELIVER_BELOW_THE_BLOCK[n] !== undefined)
      .map((n) => `${n}: delete it from DELIVER_BELOW_THE_BLOCK — its block now calls deliver()`)
    expect([...notThrough, ...nowThrough], [...notThrough, ...nowThrough].join('\n')).toEqual([])
  })

  it(`IPC_DELIVER_BASELINE: ${IPC_DELIVER_BASELINE} channels produce something that leaves the app`, () => {
    const deliverNames = Object.keys(CHANNELS).filter((n) => CHANNELS[n] === 'deliver')
    expect(deliverNames.sort(), deliverNames.join(', ')).toHaveLength(IPC_DELIVER_BASELINE)
  })

  it('a no-event-content or capture channel that names a read primitive states why its response holds none', () => {
    // The mechanical half of the reading, the other way round from a list of
    // what is dangerous: every primitive a block names needs a reason, so a
    // primitive nobody thought about is caught instead of passing. It sees a
    // primitive named in the block; it does not see a read one call deeper.
    const problems: string[] = []
    for (const ch of channels) {
      const label = CHANNELS[ch.name]
      if (label === undefined || (label !== 'capture' && !label.startsWith('no-event-content:'))) continue
      const refs = channelPrimitives(ch)
      if (refs.length === 0 || IPC_READS_WITHOUT_CONTENT[ch.name]) continue
      problems.push(
        `${ch.name} (${ch.file}:${ch.line}): labelled ${label}, but its block names ${refs.join(', ')}. `
          + 'Label it operator or deliver, or add it to IPC_READS_WITHOUT_CONTENT with what it reads and why the response holds no content.'
      )
    }
    // An entry that checks nothing is a reason nobody re-read.
    const byName = new Map(channels.map((c) => [c.name, c]))
    for (const [name, why] of Object.entries(IPC_READS_WITHOUT_CONTENT)) {
      const ch = byName.get(name)
      if (!ch) {
        problems.push(`${name}: stale entry in IPC_READS_WITHOUT_CONTENT — no handler answers this channel any more`)
        continue
      }
      const label = CHANNELS[name]
      if (label === 'operator' || label === 'deliver') {
        problems.push(`${name}: stale entry in IPC_READS_WITHOUT_CONTENT — it is labelled ${label}, which may read the stores; delete the entry`)
        continue
      }
      const refs = channelPrimitives(ch)
      if (refs.length === 0) {
        problems.push(`${name}: stale entry in IPC_READS_WITHOUT_CONTENT — its block names no read primitive, so there is nothing to explain`)
        continue
      }
      if (!why.trim()) {
        problems.push(`${name}: the IPC_READS_WITHOUT_CONTENT entry says nothing`)
        continue
      }
      // The entry has to name what it reads, or a second primitive added to the
      // same block would ride on the reason written for the first.
      const unexplained = refs.filter((n) => !new RegExp(`\\b${n}\\b`).test(why))
      if (unexplained.length > 0) {
        problems.push(`${name}: its IPC_READS_WITHOUT_CONTENT entry does not name ${unexplained.join(', ')}, which its block reads. Say what it reads and why the response holds no content.`)
      }
    }
    expect(problems, problems.join('\n')).toEqual([])
  })


  it('every webContents.send site is one that was read: it sends to the main window or the overlay', () => {
    const found: Record<string, number> = {}
    for (const file of glob.sync('src/**/*.ts', { cwd: ROOT, absolute: false, ignore: ['**/*.d.ts'] }).sort()) {
      const n = [...stripComments(read(file)).matchAll(/\bwebContents\s*\??\.\s*send\(/g)].length
      if (n > 0) found[file] = n
    }
    expect(
      found,
      'a push to a window was added, moved or removed. Read which window receives it and what it carries '
        + '(a plugin or extension host must never be a receiver), then update SEND_SITES'
    ).toEqual(SEND_SITES)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Where deliver() sits, for the four exits whose block does not call it
// ─────────────────────────────────────────────────────────────────────────────
//
// Four API routes call `deliver()` in their own block (Part 2). Four exits reach
// it deeper, and a text search of the block cannot see that. This table follows
// each by hand, one link at a time, and the test reads the code to check every
// link instead of trusting the table:
//
//   - the block of the route or channel must hold `blockCalls`;
//   - for each link, `fn` is found in `file` and its body must hold `reaches`,
//     the text that leads to the next link (or, in the last link, `deliver(`);
//   - `enteredBy` is the text in a link's own body that selects the branch the
//     previous link's `reaches` lands on. A hop that crosses the export worker
//     (`runTask({ kind: ... })` in main, `executeExportTask` in the worker) is
//     not a call, so that is the only thing that can be checked there.
//
// A link that no longer holds fails, and says which. An exit with two ways to
// `deliver()` lists two chains.

interface Link { file: string; fn: string; reaches: string; enteredBy?: string }
interface Chain { blockCalls: string; links: Link[] }

const PLAN = { file: 'src/core/export-planning.ts' }
const TASK = { file: 'src/core/export-task.ts', fn: 'executeExportTask' }
const BUNDLE_TO_DELIVER: Link[] = [
  { file: 'src/core/bundle-export.ts', fn: 'exportBundle', reaches: 'deliverWholeProject(' },
  { ...PLAN, fn: 'deliverWholeProject', reaches: 'deliver(' }
]

const API_HAR = { file: 'src/core/har-export-stream.ts', fn: 'writeApiHar', reaches: 'deliver(' }
const DELIVER_BELOW_THE_BLOCK: Record<string, Chain[]> = {
  // In-process (no exporter given), and through the export worker the app
  // runs (#19). Both are writeApiHar, which masks with fileDeliveryMask.
  'GET /api/export/har': [
    { blockCalls: 'writeApiHar(', links: [API_HAR] },
    {
      blockCalls: 'harExporterRef(',
      links: [
        { file: 'src/core/har-export-stream.ts', fn: 'createApiHarExporter', reaches: "kind: 'api-har'" },
        { ...TASK, reaches: 'writeApiHar(', enteredBy: "task.kind === 'api-har'" },
        API_HAR
      ]
    }
  ],
  // In-process (no exporter given), and through the export worker the app runs.
  'POST /api/export/bundle': [
    { blockCalls: 'exportBundle(', links: BUNDLE_TO_DELIVER },
    {
      blockCalls: 'exporter(',
      links: [
        { file: 'src/core/export-direct-bundle.ts', fn: 'createDirectBundleExporter', reaches: 'exportDirectBundle(' },
        { file: 'src/core/export-direct-bundle.ts', fn: 'exportDirectBundle', reaches: "kind: 'direct-bundle'" },
        { ...TASK, reaches: 'exportBundle(', enteredBy: "task.kind === 'direct-bundle'" },
        ...BUNDLE_TO_DELIVER
      ]
    }
  ],
  // The plan is built in the worker: the preview's counts and ids are `deliver`'s.
  'data:resolveExportPlan': [
    {
      blockCalls: 'resolveExportPlan(',
      links: [
        { file: 'src/main/ipc/data-export.ts', fn: 'resolveExportPlan', reaches: "kind: 'plan'" },
        { ...TASK, reaches: 'buildExportPlan(', enteredBy: "task.kind === 'plan'" },
        { ...PLAN, fn: 'buildExportPlan', reaches: 'deliver(' }
      ]
    }
  ],
  // The file is written from `deliver`'s stream (json, ndjson, timeline), after the
  // plan's sources were checked against `deliver` again; a HAR and a bundle are
  // written from the ids that check and the plan hold.
  'data:executeExportPlan': [
    {
      blockCalls: "kind: 'events'",
      links: [
        { ...TASK, reaches: 'writeApprovedEvents(', enteredBy: "task.kind === 'events'" },
        { file: 'src/core/export-events-file.ts', fn: 'writeApprovedEvents', reaches: 'deliver(' }
      ]
    },
    {
      blockCalls: "kind: 'validate'",
      links: [
        { ...TASK, reaches: 'validateExportSources(', enteredBy: "task.kind === 'validate'" },
        { ...PLAN, fn: 'validateExportSources', reaches: 'deliver(' }
      ]
    }
  ]
}

/** The body of `export [async] function [*] <fn>(`: from that line to the first
 *  line that is a lone `}`. */
function functionBody(file: string, fn: string): string | null {
  const lines = stripComments(read(file)).split('\n')
  const start = lines.findIndex((l) => new RegExp(`^(export\\s+)?(async\\s+)?function\\*?\\s+${fn}\\s*[(<]`).test(l))
  if (start < 0) return null
  const end = lines.findIndex((l, i) => i > start && l === '}')
  return lines.slice(start, end < 0 ? lines.length : end + 1).join('\n')
}

describe('where deliver() sits for the exits whose block does not call it (Spec 077 T016)', () => {
  const routeKeys = Object.keys(ROUTES).filter((k) => ROUTES[k] === 'deliver')
  const channelNames = Object.keys(CHANNELS).filter((n) => CHANNELS[n] === 'deliver')
  const { routes } = extractRoutes()
  const { channels } = extractChannels()
  const blocks = routeBlocks(routes)
  const byName = new Map(channels.map((c) => [c.name, c]))
  const blockOf = (key: string): string | undefined => blocks.get(key) ?? byName.get(key)?.block

  it('names four exits, each a deliver route or a deliver channel', () => {
    expect(Object.keys(DELIVER_BELOW_THE_BLOCK).sort()).toEqual(['GET /api/export/har', 'POST /api/export/bundle', 'data:executeExportPlan', 'data:resolveExportPlan'])
    for (const key of Object.keys(DELIVER_BELOW_THE_BLOCK)) {
      expect([...routeKeys, ...channelNames], `${key} is not a deliver route or channel`).toContain(key)
    }
  })

  for (const [key, chains] of Object.entries(DELIVER_BELOW_THE_BLOCK)) {
    chains.forEach((chain, n) => {
      it(`${key}: chain ${n + 1} holds from the block to deliver(), link by link`, () => {
        const block = blockOf(key)
        expect(block, `${key}: no block found`).toBeDefined()
        expect(block!.includes(chain.blockCalls), `${key}: its block no longer holds ${JSON.stringify(chain.blockCalls)}`).toBe(true)
        expect(/\bdeliver\s*\(/.test(block!), `${key}: its block calls deliver() itself — take it out of the table`).toBe(false)
        const problems: string[] = []
        chain.links.forEach((link, i) => {
          const body = functionBody(link.file, link.fn)
          if (body === null) { problems.push(`${link.file}: no function ${link.fn}`); return }
          if (link.enteredBy !== undefined && !body.includes(link.enteredBy)) problems.push(`${link.fn} (${link.file}) no longer holds ${JSON.stringify(link.enteredBy)}`)
          const last = i === chain.links.length - 1
          if (!body.includes(link.reaches)) problems.push(`${link.fn} (${link.file}) no longer holds ${JSON.stringify(link.reaches)}`)
          if (last && !/\bdeliver\s*\(/.test(body)) problems.push(`${link.fn} (${link.file}) does not call deliver()`)
        })
        expect(problems, problems.join('\n')).toEqual([])
      })
    })
  }
})
