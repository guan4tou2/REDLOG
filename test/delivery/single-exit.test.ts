// Spec 077 T001 (FR-090) and T021 (FR-113 items 1-2): the single-exit ratchet
// and the exit table.
//
// Spec 077 routes everything that leaves this machine through one function,
// `deliver()`, in `src/core/delivery/`. That module does not exist yet. These
// two measurements record TODAY's state so every later change can only move it
// one way.
//
// PART 1 — who reads the evidence stores directly (FR-090).
//
// A "read primitive" is built here from the source text, not from a hand-kept
// list of every name: every value export of the six read modules
// (db/event-queries, activity-queries, event-aggregates, dataset-snapshot,
// stored-links, do-not-export), the five database handles of db/index.ts, the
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
//   delivery     a file under src/core/delivery/. None today. A file under that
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
//                               this file does not table yet.)
//   no-event-content:<reason>   returns no stored event content. The reason is
//                               required and specific.
//
// Both directions fail: an unlisted route or subcommand, and a listed one that
// is gone. A route labelled `deliver` that does not call `deliver()` fails
// unless it is in `NOT_YET_THROUGH_DELIVER` — today none calls it, so that list
// is a recorded set that may only shrink, and an entry whose block now calls
// `deliver()` fails with "delete it from the list".
//
// A route's block is the text from its `if` line to the line before the next
// route's first line. Two routes can share one block: `/api/events/seed` and
// `POST /api/events` are one handler, and the block is the same for both.
//
// What it cannot see:
//
//   - A reader that receives a database handle as an argument and builds SQL
//     from a variable is invisible: it imports nothing from the six modules and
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
//     "(none)" there rather than pretending otherwise.
//   - The CLI is followed through `request(` and `requestRaw(`, which take the
//     same two arguments. A subcommand that reached the API another way would
//     not be seen.
//   - IPC channels are NOT covered yet. T021 also lists every `ipcMain.handle`
//     that returns event content (166 `ipcMain.handle` calls today; FR-113 names
//     two of them, data:resolveExportPlan and data:executeExportPlan, as
//     deliver). They are the next slice.
//   - `require()` of a computed path is not seen, and a name reached through a
//     namespace import is seen only because the module itself is one of the
//     ten.
//   - Part 1 measures the three stores FR-090 names: the two tables and the
//     body store. The terminal casts, the search tables built from content
//     (`cast_fts`, `body_fts`, `body_x_fts`) and `sanitized_events` hold
//     event content too. `src/core/cast-index.ts` reads the first of the
//     search tables and is not a reader here. Those are held at the door
//     only, by Part 2.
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

/** The six evidence stores. Every value export of each is a read primitive. */
const READ_MODULES = [
  'src/core/db/event-queries.ts',
  'src/core/db/activity-queries.ts',
  'src/core/db/event-aggregates.ts',
  'src/core/db/dataset-snapshot.ts',
  'src/core/db/stored-links.ts',
  'src/core/db/do-not-export.ts'
]

/** A barrel of `export * from`. Resolved, never treated as a module of its own. */
const BARREL = 'src/core/db/events.ts'

/** Modules that are mostly not reads, but hand out one or two. Both lists are
 *  asserted to cover every value export, so a new export has to be placed. */
const HANDLE_MODULES: Record<string, { reads: string[]; notReads: string[] }> = {
  'src/core/db/index.ts': {
    reads: ['getDB', 'getReadonlyDB', 'openReadOnlyDB', 'openReadonlyProjectDB', 'openFrozenProjectDB'],
    notReads: ['bindDBEngagement', 'dbEngagement', 'dbGeneration', 'dbOpenedAt', 'initDB', 'closeDB', 'getProjectDir']
  },
  'src/core/http-body-store.ts': {
    reads: ['readBody', 'readBodyForDelivery'],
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

/** The four modules the barrel re-exports that are not evidence stores for this
 *  test, with one reason each. If one of them ever returns event rows, the
 *  reason is false and this table is wrong — the check below is a comment, not
 *  a measurement, so it is written where a reader of the code will see it. */
const NOT_EVIDENCE_STORES: Record<string, string> = {
  'src/core/db/event-types.ts': 'types and pure helpers (rowToEvent, withoutRowId); no query',
  'src/core/db/bookmarks.ts': "the operator's own bookmark table, not the event log",
  'src/core/db/operators.ts': 'the operator table, not the event log',
  'src/core/db/event-notes.ts': 'annotations kept outside the event rows, keyed by event id'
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
  'src/core/export-planning.ts': {
    role: 'exit',
    why: 'walks the snapshot to count and select what the export will contain, applying the do-not-export marks; called by export-task'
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
    why: 'streams the approved HAR to a file; called by export-task'
  },
  'src/core/har-export.ts': {
    role: 'exit',
    why: 'builds the HAR document from stored rows and body bytes; called by GET /api/export/har and by har-export-stream'
  },
  'src/core/http-body-index.ts': {
    role: 'maintenance',
    why: 'builds and catches up the body index from stored rows; the lookups it answers come from its own tables, and the HAR export, the body route and search call them'
  },
  'src/core/sanitize.ts': {
    role: 'exit',
    why: 'the layer-4 masked copy: bundle-export and redact-export call getSanitizedFields for the bytes they write; also the write path behind POST /api/sanitize'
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
  'src/main/ipc/artifacts.ts': {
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
  'src/core/capture-health.ts': {
    role: 'maintenance',
    why: 'capture health: last row per source, spool summary, per-source verdicts'
  },
  'src/core/retention.ts': {
    role: 'maintenance',
    why: 'the retention sweep: which rows and artifacts are past their window'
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
  'src/main/active-pivots.ts': {
    role: 'operator',
    why: 'recent pivot nodes for the floating HUD overlay'
  },
  'src/main/ipc/events.ts': {
    role: 'operator',
    why: 'events:* and content:* IPC — the timeline, the reader panel and the operator\'s copy/save (FR-113 names these operator)'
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

/** The number of `exit` entries. A ratchet: it may only fall. */
const EXIT_BASELINE = 12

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

  it('the four modules that are not evidence stores for this test still return no event rows', () => {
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
const NOT_A_ROUTE: Record<string, string> = {
  "if (req.method === 'OPTIONS') {": 'the CORS preflight: it answers OPTIONS and returns before any route is matched'
}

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
  'POST /api/terminal/replay': 'deliver',
  'POST /api/export/bundle': 'deliver',

  // ── capture: a write entry; the response carries only what it created ────
  'POST /api/events': 'capture',
  'POST /api/events/seed': 'capture',
  'POST /api/marker': 'capture',
  'POST /api/screenshot': 'capture',
  'POST /api/loot/scan': 'capture',

  // ── no-event-content: returns no stored event content ────────────────────
  'GET /api/health': 'no-event-content:liveness only: ok, version and whether a project is open',
  'GET /api/whoami': 'no-event-content:the caller\'s own operator record and the engagement id',
  'GET /api/events/count': 'no-event-content:a count only (getEventCount), no rows',
  'POST /api/http-verify': 'no-event-content:a report about the proxy path, validated and handed to the sink, never ingested',
  'GET /api/status': 'no-event-content:an event count, scope-violation count and capture verdicts, no rows',
  'GET /api/capture': 'no-event-content:capture health verdicts per source, no rows',
  'GET /api/config': 'no-event-content:the loaded config, not the record',
  // FR-113 lists this route under no-event-content. Its response carries
  // `violations`: one `{ target, command, timestamp, distance }` for every
  // scope verdict that was not in scope (ObservationLogRow,
  // src/core/alert/surface.ts), where `command` is the first 200 characters
  // of what was done. Those are the host and the text of exactly the rows a
  // delivery withholds by default. The log is kept in memory and is not read
  // from the two tables, which is why Part 1 does not see it. What the route
  // should answer is an open question, put to the owner on 2026-12-04; until
  // it is answered the label says what the code does.
  'GET /api/scope': 'deliver',
  'GET /api/bookmarks': 'no-event-content:the operator\'s bookmark table, not event rows',
  'POST /api/bookmarks': 'no-event-content:creates a bookmark; the response is the bookmark it created',
  'GET /api/recording': 'no-event-content:a boolean: whether recording is paused',
  'POST /api/recording': 'no-event-content:a boolean: whether recording is paused',
  'GET /api/operators': 'no-event-content:the operator table, not event rows',
  'GET /api/chain': 'no-event-content:chain length and the last anchor, no rows',
  'GET /api/anchors': 'no-event-content:anchor records, not event rows',
  'POST /api/anchors': 'no-event-content:creates an anchor; the response is the anchor it created',
  'POST /api/sanitize': 'no-event-content:ids, field names, span counts and replacement hashes; the masked values stay in sanitized_events (Spec 077 Phase 4 deletes this route)',
  'GET /api/clock': 'no-event-content:clock readings only: NTP offset, last query, host wall time',
  'GET /api/anchors/verify': 'no-event-content:a verification verdict: walked count, head hash, broken id and clock anomalies, no rows',
  'POST /api/anchors/upgrade-all': 'no-event-content:upgrade counts per calendar, no rows',
  'POST /api/anchors/:id/upgrade': 'no-event-content:the upgraded anchor record, no rows',
  'GET /api/anchors/:id/ots': 'no-event-content:the OpenTimestamps receipt for an anchor head hash, not event content'
}

/** The `deliver` routes that do not call `deliver()` yet. A recorded set: it
 *  may only shrink, and an entry whose block now calls `deliver()` fails. */
const NOT_YET_THROUGH_DELIVER = [
  'GET /api/events',
  'GET /api/events/search',
  'GET /api/export/har',
  'GET /api/http-body/:sha',
  'POST /api/terminal/replay',
  'POST /api/export/bundle',
  'GET /api/scope'
]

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

  it('a deliver route calls deliver(), or is recorded as not yet doing so', () => {
    const blocks = routeBlocks(routes)
    const localNames = localReadNames(API_SERVER)
    const deliverKeys = Object.keys(ROUTES).filter((k) => ROUTES[k] === 'deliver')
    const callsDeliver = (key: string): boolean => /\bdeliver\s*\(/.test(blocks.get(key) ?? '')

    const notThrough = deliverKeys
      .filter((k) => !callsDeliver(k) && !NOT_YET_THROUGH_DELIVER.includes(k))
      .map((k) => {
        const refs = primitivesIn(blocks.get(k) ?? '', localNames)
        return `${k}: a deliver route that does not call deliver() — it must go through src/core/delivery/. `
          + `Read primitives its block references directly: ${refs.length ? refs.join(', ') : '(none — the read is one call deeper)'}`
      })
    const nowThrough = NOT_YET_THROUGH_DELIVER
      .filter((k) => callsDeliver(k))
      .map((k) => `${k}: delete it from NOT_YET_THROUGH_DELIVER — its block now calls deliver()`)
    const gone = NOT_YET_THROUGH_DELIVER
      .filter((k) => !deliverKeys.includes(k))
      .map((k) => `${k}: delete it from NOT_YET_THROUGH_DELIVER — it is no longer a deliver route`)
    expect([...notThrough, ...nowThrough, ...gone], [...notThrough, ...nowThrough, ...gone].join('\n')).toEqual([])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Part 2 — the CLI
// ─────────────────────────────────────────────────────────────────────────────

interface Subcommand {
  name: string
  /** The text of its `case` block, from the `case` line to the line before the
   *  next `case` (or `default`). `bookmark` and `bookmarks` share one block. */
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

  // ── capture: a write entry ──────────────────────────────────────────────
  log: 'capture',
  mark: 'capture',
  loot: 'capture',
  screenshot: 'capture',

  // ── no-event-content ────────────────────────────────────────────────────
  recording: 'no-event-content:toggles or reports the pause flag, a boolean',
  bookmark: 'no-event-content:the operator\'s bookmark table, not event rows',
  bookmarks: 'no-event-content:the operator\'s bookmark table, not event rows',
  status: 'no-event-content:an event count, scope-violation count and capture verdicts',
  health: 'no-event-content:whether the API answers at all',
  token: 'no-event-content:prints the local API token; it calls no route',
  whoami: 'no-event-content:the caller\'s own operator record and engagement id',
  operators: 'no-event-content:the operator table, not event rows',
  sanitize: 'no-event-content:ids, field names, span counts and replacement hashes',
  chain: 'no-event-content:chain length, anchors, verification verdicts and the .ots receipt'
}

describe('the exit table (Spec 077 FR-113 items 1-2, T021): every CLI subcommand is listed and labelled', () => {
  const subs = extractSubcommands()

  it('the extraction finds the subcommands', () => {
    expect(subs.length, `only ${subs.length} subcommands found in ${CLI}; the extraction is broken`).toBeGreaterThanOrEqual(15)
    // `bookmark` and `bookmarks` share one block; both are still two names.
    expect(subs.map((s) => s.name)).toContain('bookmarks')
    expect(subs.map((s) => s.name)).toContain('bookmark')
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
    }
    expect(problems, problems.join('\n')).toEqual([])
  })
})
