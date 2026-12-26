// First: SQLite reads URI filenames only if this ran before the addon loaded.
import './sqlite-uri-env'
import Database from 'better-sqlite3'
import { BODY_SOURCE_PREDICATE } from '../content-contract'
import { FTS_TOKENIZE } from '../query/fts-match'
import path from 'path'
import fs from 'fs'
import { mkdirPrivate, ensurePrivateFile, restrictFile } from '../private-fs'
import { resetSession, assertEventsAppendOnly } from './events'
import { migrateManualReplacements } from './retired-manual-replacements'
import { isProjectArchived } from '../project-archive'
import { ProjectArchivedError } from '../project-archive-marker'
import type { ViewFiles } from '../bundle-import/resolver'
import { checkOnOpen } from './integrity'
import { registerCleanupTodoFunction } from '../marker-category'
import { archivedOpenTarget } from './sqlite-uri'

function hasRows(db: import('better-sqlite3').Database, table: string): boolean {
  try { return ((db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c) > 0 } catch { return false }
}

let db: Database.Database | null = null
let currentDbPath: string | null = null
let currentProjectDir: string | null = null
// v0.15: cached read-only handle for heavy/long read queries — see
// getReadonlyDB. Tied to currentDbPath and reset by closeDB, so a project
// switch (which always goes through closeDB before reopening) never serves a
// stale handle from the previous project.
let roDb: Database.Database | null = null
// What the open database is bound to, as the main process opened it: its
// engagement, and for a bundle view (C3.2(a)) the view's files, through which
// alone its bodies, attachments, screenshots and casts are read (#315 B3),
// never by a path a row names. In memory, not in the file: it changes no
// schema, and closeDB forgets it, so a switch can never carry one project's
// binding onto the next database.
let bound: { engagement: string | null; viewFiles: ViewFiles | null } = { engagement: null, viewFiles: null }

/** The open bundle view's files, or null when the open project is not a view. */
export function viewFiles(): ViewFiles | null { return bound.viewFiles }

/** Say which engagement the open database belongs to. From then until it
 *  closes, a row that names another engagement is refused at insertEvent —
 *  whichever path it came by. A database opened without this (tests, tools)
 *  checks nothing. docs/design/DESIGN-project-runtime.md. */
export function bindDBEngagement(engagementId: string): void {
  if (!db) throw new Error('Database not initialized')
  bound = { engagement: engagementId, viewFiles: null }
}

export function dbEngagement(): string | null { return bound.engagement }

// Moves on every open and close. Core code that reads, awaits, then writes and
// cannot see the main process's ProjectRuntime takes this before the await and
// compares after: a different number means the database it read is not the one
// it would write to.
let generation = 0
export function dbGeneration(): number { return generation }

// When the open database was opened, ms since the epoch; 0 while none is. A
// pause recorded in a project with no resume after it ended, at the latest,
// when the project was next opened while recording (core/recording-state.ts).
let openedAt = 0
export function dbOpenedAt(): number { return openedAt }


// Every nullable column of the two event tables, added to an older project
// that predates it.
//
// `CREATE TABLE IF NOT EXISTS` does nothing to a database that exists, so a
// column added to the statement later never appears in an older project — and
// the CREATE INDEX that names it fails on open. That is what "no such column:
// subtype" was: v0.16 denormalized the column out of the JSON, and every
// engagement recorded before it became unopenable by every build after it.
//
// The list is every nullable column rather than only the ones known to have
// been added late, because a column that is already there is skipped -- listing
// one that was always present costs nothing, and leaving one out is how this
// bug happened. NOT NULL columns cannot be listed: ALTER TABLE ADD COLUMN
// refuses them without a default, and their absence is a louder problem than
// this function should paper over.
//
// A column denormalized out of existing data needs a `backfill`, because the
// queries read the column now: without it every older row answers NULL and the
// timeline drops its own history silently, which is worse than refusing to
// open (constitution I and II).
const NULLABLE_COLUMNS: Record<string, Array<{ name: string; decl: string; backfill?: string }>> = {
  events: [
    { name: 'subtype', decl: 'TEXT', backfill: `json_extract(data, '$.subtype')` },
    { name: 'source_ip', decl: 'TEXT' },
    { name: 'target_id', decl: 'TEXT' },
    { name: 'hash', decl: 'TEXT' },
    { name: 'prev_hash', decl: 'TEXT' },
    { name: 'monotonic_ns', decl: 'TEXT' },
    { name: 'ntp_offset_ms', decl: 'INTEGER' },
    { name: 'signature', decl: 'TEXT' },
    { name: 'raw_ref', decl: 'TEXT' },
    { name: 'mapper', decl: 'TEXT' },
    { name: 'schema_version', decl: 'INTEGER' },
    { name: 'ts_source', decl: 'INTEGER' },
    { name: 'source', decl: 'TEXT' },
    { name: 'transcript_uuid', decl: 'TEXT' }
  ],
  events_logged: [
    { name: 'subtype', decl: 'TEXT', backfill: `json_extract(data, '$.subtype')` },
    { name: 'source_ip', decl: 'TEXT' },
    { name: 'target_id', decl: 'TEXT' },
    { name: 'raw_ref', decl: 'TEXT' },
    { name: 'mapper', decl: 'TEXT' },
    { name: 'schema_version', decl: 'INTEGER' },
    { name: 'ts_source', decl: 'INTEGER' },
    { name: 'source', decl: 'TEXT' }
  ]
}

function migrateAddedColumns(database: Database.Database): void {
  const tableExists = database.prepare(
    `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`
  )
  for (const [table, columns] of Object.entries(NULLABLE_COLUMNS)) {
    if (!tableExists.get(table)) continue   // fresh project: CREATE TABLE has them
    const present = new Set(
      (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name)
    )
    for (const column of columns) {
      if (present.has(column.name)) continue
      database.exec(`ALTER TABLE ${table} ADD COLUMN ${column.name} ${column.decl}`)
      if (!column.backfill) continue
      // Every value is NULL a moment after the ALTER, so this cannot overwrite
      // anything; a later open finds the column present and skips it.
      //
      // The append-only trigger names `subtype` among the immutable fields, so
      // it has to come off first. Two things make that safe here. It is
      // reinstalled unconditionally at the end of initDB by
      // assertEventsAppendOnly(), before anything can write. And the chain does
      // not see this column at all: the hash is taken over the event's `data`,
      // and the denormalized copy is written afterwards from `data.subtype`
      // (event-write.ts). The backfill writes exactly what the current code
      // would have written, from the same bytes the hash covers.
      database.exec('DROP TRIGGER IF EXISTS no_update_events_hash')
      database.exec(`UPDATE ${table} SET ${column.name} = ${column.backfill}`)
    }
  }
}

/** `checked`: the integrity worker has just run this open's check on the file
 *  (Spec 073 FR-039a), so it is not read a second time here. */
export type OpenOptions = { checked?: boolean }

export function initDB(projectDir: string, options: OpenOptions = {}): Database.Database {
  // Spec 073 FR-032: an archived project is never opened for writing, by any
  // caller. Checked before anything is created or migrated, so its database,
  // WAL and folders are left exactly as they are; openArchivedProjectDB is the
  // only way in.
  if (isProjectArchived(projectDir)) throw new ProjectArchivedError('opening the database for writing')
  if (db) closeDB()
  // Every project open is a fresh session — regenerate sessionId so events
  // written after a project switch don't share the previous session's id
  // (v0.6.87 audit A4).
  resetSession()

  mkdirPrivate(projectDir)
  mkdirPrivate(path.join(projectDir, 'screenshots'))
  mkdirPrivate(path.join(projectDir, 'http-bodies'))

  const dbPath = path.join(projectDir, 'timeline.db')
  currentDbPath = dbPath
  openedAt = Date.now()
  // SQLite gives -wal and -shm the mode of the main file, so it is made first.
  ensurePrivateFile(dbPath)
  db = new Database(dbPath)
  registerCleanupTodoFunction(db)
  // Spec 073 FR-039a: checked before anything else reads or writes it. A
  // damaged database is closed again and the open refused.
  if (!options.checked) {
    try { checkOnOpen(db, projectDir) } catch (error) { closeDB(); throw error }
  }

  db.pragma('journal_mode = WAL')
  // Spec 071 FR-032/FR-062: a producer is told `accepted`, and deletes its
  // handoff file, only after the commit. FULL syncs the WAL on every commit, so
  // that commit survives an OS crash as well as an app crash; NORMAL, which
  // better-sqlite3 builds in as the WAL default, syncs only at checkpoints and
  // can lose the newest commits. Set explicitly, before the first write: SQLite
  // keeps an explicit setting when it finds the file in WAL mode.
  // `fullfsync` stays off: on macOS a plain fsync does not flush the drive's
  // cache, so a power cut can still take the newest commits, but F_FULLFSYNC
  // measured 4-5 ms a commit, 12-19x today, where FULL measured no more than
  // NORMAL (spec 071 Q6).
  // Only this writer: the read-only connections never commit, and the derived
  // indexes (http-body-index.db, cast index) are rebuilt from evidence.
  db.pragma('synchronous = FULL')
  restrictFile(`${dbPath}-wal`)
  restrictFile(`${dbPath}-shm`)
  db.pragma('foreign_keys = ON')

  // The whole schema step is one transaction. As separate autocommits an old
  // project paid ~40 WAL commits on its first open (each one a sync, which is
  // what a Windows runner with a scanner on the file is slow at), and a failure
  // part-way, e.g. after the backfill dropped the append-only trigger, left a
  // half-migrated file. IMMEDIATE so the write lock is taken up front rather
  // than by a stale read snapshot being upgraded half-way. When nothing is
  // missing nothing is written, so a reopen commits nothing.
  db.transaction(applySchema).immediate()

  currentProjectDir = projectDir
  return db
}

function applySchema(): void {
  const db = getDB()
  migrateAddedColumns(db)

  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      timestamp INTEGER NOT NULL,
      engagement_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      operator_id TEXT NOT NULL,
      agent_type TEXT NOT NULL,
      subtype TEXT,
      hostname TEXT NOT NULL DEFAULT '',
      source_ip TEXT,
      target_id TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      hash TEXT,
      prev_hash TEXT,
      created_at INTEGER NOT NULL,
      monotonic_ns TEXT,
      ntp_offset_ms INTEGER,
      signature TEXT,
      -- Envelope (docs/DESIGN-plugin-kernel.md §3-4). raw_ref points at the
      -- verbatim producer bytes in <project>/raw/. mapper and source are no
      -- longer written (NULL on rows from Spec 071 T036 on; older rows keep
      -- theirs): outside the hash, not exported, read by nothing.
      raw_ref TEXT,
      mapper TEXT,
      schema_version INTEGER,
      ts_source INTEGER,
      source TEXT,
      transcript_uuid TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_events_ts ON events(timestamp);
    CREATE INDEX IF NOT EXISTS idx_events_type ON events(agent_type);
    -- v0.9.8: (agent_type, timestamp DESC). Both hot paths filter by
    -- agent_type and then want the NEWEST rows, and neither single-column
    -- index serves both halves:
    --   * insertEvent's dedup window (agent_type IN (shell,agent) AND
    --     timestamp >= ? ORDER BY timestamp DESC LIMIT 20) planned as
    --     "SEARCH USING idx_events_type + USE TEMP B-TREE FOR ORDER BY" --
    --     it pulled every shell row into a sort to find 20. Measured at
    --     50k rows: 2.8 ms, on every single insert.
    --   * capture-health's eleven MAX(timestamp) WHERE agent_type = ?
    --     probes scanned the whole agent_type bucket each. 23 ms per call,
    --     and it runs on every agent status request.
    -- With the composite index the order comes from the index, so both
    -- become bounded walks from the newest row.
    CREATE INDEX IF NOT EXISTS idx_events_type_ts ON events(agent_type, timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_events_engagement ON events(engagement_id);
    CREATE INDEX IF NOT EXISTS idx_events_target ON events(target_id);
    -- (agent_type, target_id): answers "are there two distinct command-derived
    -- targets yet" in two index seeks. idx_events_target orders by target_id
    -- alone, so the same question there walks every row of the first target
    -- before it can emit a second.
    CREATE INDEX IF NOT EXISTS idx_events_type_target ON events(agent_type, target_id);
    -- v0.6.95 P0-4b: every insertEvent looks up the previous row hash via
    -- ORDER BY created_at DESC, rowid DESC LIMIT 1. Without this index the
    -- query degrades to a table scan at 100k+ events, adding O(N) latency
    -- per write. The lastHash in-memory cache in db/events.ts avoids the
    -- query on the hot path; this index protects the cold path (first
    -- insert after boot, cache invalidation, and the SAMPLE walker
    -- prev-hash lookup). SQLite rejects rowid in indexes because rowid is
    -- an implicit alias, so we index on created_at only and let SQLite use
    -- the implicit rowid as the tiebreak for ORDER BY.
    CREATE INDEX IF NOT EXISTS idx_events_created_at ON events(created_at);
    -- v0.9.8: partial index so chain-head COUNT walks index pages instead of
    -- the table. computeChainHead() ends with
    -- "SELECT COUNT(*) FROM events WHERE hash IS NOT NULL", which planned as
    -- a bare SCAN — and scanning the table means paging in the whole data
    -- column. On a 131k-event project with 151 MB of data that was 43 ms per
    -- call, and verifyLatestAnchor pays it twice.
    CREATE INDEX IF NOT EXISTS idx_events_hashed ON events(created_at) WHERE hash IS NOT NULL;
    -- v0.16: denormalized subtype column. The most-queried JSON property,
    -- previously accessed via json_extract(data,'$.subtype') on every
    -- Timeline page load, evidence filter, chain-turning-point scan, tier
    -- classifier, and capture-health probe. Composite with agent_type +
    -- timestamp DESC so the hot (agent_type, subtype, newest-first) pattern
    -- is a single bounded index walk.
    CREATE INDEX IF NOT EXISTS idx_events_agent_subtype_ts ON events(agent_type, subtype, timestamp DESC);

    -- (event_annotations removed v0.15: created in an early version but never
    --  given a read or write path — dead schema. Existing DBs keep the empty
    --  table harmlessly; new DBs no longer create it.)

    CREATE TABLE IF NOT EXISTS operators (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      is_primary INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      revoked_at INTEGER,
      signer_pub_key TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_operator_token ON operators(token_hash);

    CREATE TABLE IF NOT EXISTS chain_anchors (
      id TEXT PRIMARY KEY,
      head_event_id TEXT,
      head_hash TEXT NOT NULL,
      event_count INTEGER NOT NULL,
      calendar_receipts TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_anchor_ts ON chain_anchors(created_at);

    -- Spec 077 T055 (Q32): the operator's manual replacements, as delivery
    -- reads them. Every export masks a delivered row with these first, then
    -- with the current policy. The values were made by the retired sanitize
    -- action and are copied in by migrateManualReplacements
    -- (retired-manual-replacements.ts); audit_event_id is the chained
    -- system.sanitized row that recorded the replacement.
    CREATE TABLE IF NOT EXISTS delivery_replacements (
      event_id TEXT NOT NULL,
      field TEXT NOT NULL,
      value TEXT NOT NULL,
      value_sha256 TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      audit_event_id TEXT NOT NULL,
      PRIMARY KEY (event_id, field)
    );

    -- Operator commentary on one event: "this 404 is the interesting one",
    -- "ran this twice by mistake". A side table because events rows are
    -- immutable and hashed, and a note written an hour later must not change
    -- the row it is about or the chain would no longer verify.
    --
    -- It is an ANNOTATION, not evidence. The event says what happened; the
    -- note says what the operator made of it, and it carries its own
    -- timestamps so a reader can see it was written after the fact.
    -- Empty text deletes the row rather than storing an empty note: a note
    -- someone cleared should leave nothing behind, not a blank one.
    CREATE TABLE IF NOT EXISTS event_notes (
      event_id   TEXT PRIMARY KEY,
      note       TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- The operator's evidence basket (UI v2 spec section 13.1, DECISIONS
    -- 2026-12-25 section 4 item 3): which rows they pinned to hand over
    -- together. Local and private, as event_notes: off the chain, never
    -- read by an export. A pin is a pick, not a delivery decision; an export
    -- of the pinned rows still goes through deliver(), so "do not deliver"
    -- wins over a pin. An archived project opened before this table existed
    -- has none, and reads as no pins.
    CREATE TABLE IF NOT EXISTS event_pins (
      event_id   TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL
    );

    -- v0.13.0 two-tier chain (docs/DESIGN-two-tier-chain.md sec.3): the
    -- logged tier for supporting evidence -- DNS lookups, HTTP flow
    -- bookkeeping, CDP console lines, agent thinking, ip_verdict
    -- unchanged-tick heartbeats. Rows here are NOT hash-chained, NOT
    -- Ed25519-signed, and NOT covered by the OTS anchor. The absence of
    -- prev_hash + hash + signature + monotonic_ns + ntp_offset_ms is
    -- the tier -- every reader that unions the two tables discovers
    -- that at compile time (no hash field to reference on the row).
    --
    -- Retention (docs/DESIGN-logged-tier-retention.md): unlike events,
    -- this table has NO append-only trigger. Sweep code path deletes
    -- rows past retention.loggedTier.keepDays (default 30d), emitting
    -- one chained system.retention_pruned_logged summary per sweep.
    CREATE TABLE IF NOT EXISTS events_logged (
      id            TEXT PRIMARY KEY,
      timestamp     INTEGER NOT NULL,
      engagement_id TEXT NOT NULL,
      session_id    TEXT NOT NULL,
      operator_id   TEXT NOT NULL,
      agent_type    TEXT NOT NULL,
      subtype       TEXT,
      hostname      TEXT NOT NULL DEFAULT '',
      source_ip     TEXT,
      target_id     TEXT,
      data          TEXT NOT NULL DEFAULT '{}',
      created_at    INTEGER NOT NULL,
      raw_ref       TEXT,
      mapper        TEXT,
      schema_version INTEGER,
      ts_source     INTEGER,
      source        TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_events_logged_ts         ON events_logged(timestamp);
    CREATE INDEX IF NOT EXISTS idx_events_logged_type_ts    ON events_logged(agent_type, timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_events_logged_engagement ON events_logged(engagement_id);
    CREATE INDEX IF NOT EXISTS idx_events_logged_target     ON events_logged(target_id);
    -- Retention sweep uses created_at (not timestamp) -- see
    -- DESIGN-logged-tier-retention.md sec.5.2. created_at is monotonic
    -- in wall-clock terms since it is set inside the insert transaction
    -- from Date.now(); timestamp can lag or lead per producer clock.
    CREATE INDEX IF NOT EXISTS idx_events_logged_created_at ON events_logged(created_at);
    CREATE INDEX IF NOT EXISTS idx_events_logged_agent_subtype_ts ON events_logged(agent_type, subtype, timestamp DESC);
  `)

  for (const table of ['events', 'events_logged']) {
    // The predicate is the index: a project whose index was built from an
    // older predicate gets it rebuilt, since the body index reads it with
    // INDEXED BY and a query cannot use a partial index its WHERE does not imply.
    const name = `idx_${table}_content_refs`
    const built = (db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(name) as { sql: string } | undefined)?.sql
    if (built !== undefined && !built.endsWith(`WHERE ${BODY_SOURCE_PREDICATE}`)) db.exec(`DROP INDEX ${name}`)
    db.exec(`CREATE INDEX IF NOT EXISTS ${name} ON ${table}(id) WHERE ${BODY_SOURCE_PREDICATE}`)
  }

  // The Capture Health probes (src/core/capture-health.ts, newestEvent). Each
  // is an equality seek on one of these, and SQLite uses a partial index only
  // when the query repeats its WHERE terms and its expressions character for
  // character, so the probe SQL and these definitions are one contract; the
  // plan guard in test/query-plans.test.ts fails when they drift. The repeated
  // expression column in the last key is load-bearing: keyed as
  // (subtype, timestamp) the planner chose idx_*_agent_subtype_ts instead.
  for (const table of ['events', 'events_logged']) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_agent_kind_ts ON ${table}(json_extract(data,'$.agent'), timestamp DESC) WHERE agent_type = 'agent'`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_own_shell_ts ON ${table}(json_extract(data,'$.shell'), subtype, timestamp DESC) WHERE agent_type = 'shell' AND COALESCE(json_extract(data,'$.source'), '') != 'builtin-terminal'`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_own_shell_output_ts ON ${table}(json_extract(data,'$.shell'), subtype, json_extract(data,'$.output_disposition'), timestamp DESC) WHERE agent_type = 'shell' AND COALESCE(json_extract(data,'$.source'), '') != 'builtin-terminal' AND json_extract(data,'$.output_disposition') = 'captured'`)
  }

  db.exec('CREATE INDEX IF NOT EXISTS idx_events_source_ts ON events(source, timestamp DESC)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_events_logged_source_ts ON events_logged(source, timestamp DESC)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_events_transcript_uuid ON events(agent_type, transcript_uuid) WHERE transcript_uuid IS NOT NULL')
  // A command's rows by the id the shell hook minted for it (Spec 071 SC-003):
  // what a command_end or a late chunk finds its command by, and a resent
  // chunk its earlier copy by, when memory has lost them (db/stored-links.ts).
  // Shell rows are all chained, so `events` only. The second index holds only
  // final chunks. Built inside this open's transaction, on the main thread,
  // the first time a project opens (nothing here builds an index later):
  // measured on a bare table of 60% shell rows, 1M rows took 1.1 s +
  // 0.45 s (100k: 85 + 42 ms); the review measured 3.8 s at 1M for the earlier
  // two-column form on fuller rows. About 2 µs more per shell insert.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_shell_command
    ON events(json_extract(data, '$.command_id'), subtype, json_extract(data, '$.seq'))
    WHERE agent_type = 'shell' AND json_extract(data, '$.command_id') IS NOT NULL`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_shell_command_final
    ON events(json_extract(data, '$.command_id'))
    WHERE agent_type = 'shell' AND subtype = 'command_output' AND json_type(data, '$.final') = 'true'`)
  // A session's start row, by the terminal id the recorder minted for it
  // (Spec 077 FR-022 item 3): what a `session_output` or `session_end` row of
  // that session reads its target from, when the row has none of its own
  // (db/stored-links.ts storedSessionStart). Shell rows are all chained, so
  // `events` only, and the index holds only start rows — one per session.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_shell_session_start
    ON events(json_extract(data, '$.terminalId'))
    WHERE agent_type = 'shell' AND subtype = 'session_start'`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_logged_http_flow
    ON events_logged(json_extract(data, '$.flow_id'), timestamp DESC)
    WHERE agent_type = 'scanner' AND subtype IN ('http_request_start', 'http_response')`)
  // Stream segments and closes, for counting what a flow kept (#291). The
  // reader repeats this IN list verbatim: SQLite uses a partial index only
  // when the query's terms match it. Raw TCP joined the list (#290); the
  // index's name changed with it, since IF NOT EXISTS keeps an old predicate.
  db.exec('DROP INDEX IF EXISTS idx_events_logged_stream_flow')
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_logged_stream_flows
    ON events_logged(json_extract(data, '$.flow_id'))
    WHERE agent_type = 'scanner' AND subtype IN ('http_response_chunk', 'ws_message', 'websocket_end', 'http_error', 'tcp_message', 'tcp_end')`)

  // Spec 017: the query language's identifier conditions. The agent session
  // and tool-use id live in `data`, not in columns — `session_id` the COLUMN
  // is RedLog's own capture session, which nothing filters on. `events` has a
  // `transcript_uuid` column already indexed above; `events_logged` does not,
  // so its transcript condition reads the same value out of `data`.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_agent_session
    ON events(json_extract(data, '$.session_id'), timestamp DESC)
    WHERE json_extract(data, '$.session_id') IS NOT NULL`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_logged_agent_session
    ON events_logged(json_extract(data, '$.session_id'), timestamp DESC)
    WHERE json_extract(data, '$.session_id') IS NOT NULL`)
  // Composite, because a tool-use id is unique only within its session.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_tool_use
    ON events(json_extract(data, '$.tool_use_id'), json_extract(data, '$.session_id'))
    WHERE json_extract(data, '$.tool_use_id') IS NOT NULL`)
  // Deliberately no tool-use or transcript index on the logged tier. A partial
  // index still evaluates its expression on every insert to decide whether the
  // row belongs, and the logged tier is the HTTP/DNS capture hot path — but
  // `tool_call`/`tool_result` and agent transcripts are chained-tier (see
  // LOGGED_TIER in event-write), so those two indexes would have cost every
  // proxied request and indexed nothing. The conditions still resolve there;
  // they scan a set that is empty in practice. The agent session index stays
  // because `agent:thinking` IS logged and carries one.

  // Index decoded values, not JSON serialization: `\\nword` otherwise
  // becomes the FTS token "nword". Only rowids are read from these contentless
  // indexes; the original evidence remains in the event tables, once.
  //
  // Spec 071 FR-025: the receiver's stamp `data._ingest` is left out, key and
  // values — every new row carries one, so `door` or `in-process` would
  // otherwise find every row. json_tree spells the key `$."_ingest"` (it
  // quotes a key that starts with `_`); the unquoted form is matched too, in
  // case a SQLite build spells it that way. `substr` rather than LIKE: `_` is
  // a LIKE wildcard. Only the top-level key is the stamp; `_ingest` deeper in
  // a producer's payload is content.
  {
    const decoded = (data: string): string => `(SELECT group_concat(
      CASE WHEN typeof(key) = 'text' THEN key || ' ' ELSE '' END ||
      CASE type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
        WHEN 'null' THEN 'null' ELSE COALESCE(CAST(atom AS TEXT), '') END, ' ')
      FROM json_tree(${data})
      WHERE fullkey NOT IN ('$."_ingest"', '$._ingest')
        AND substr(fullkey, 1, 12) NOT IN ('$."_ingest".', '$."_ingest"[')
        AND substr(fullkey, 1, 10) NOT IN ('$._ingest.', '$._ingest['))`
    // The insert trigger every project had before T033. It indexed `_ingest`,
    // but no row written before T033 has a receiver stamp, so what it indexed
    // is what the trigger above would have: swapping it needs no rebuild.
    const preT033Decoded = (data: string): string => `(SELECT group_concat(
      CASE WHEN typeof(key) = 'text' THEN key || ' ' ELSE '' END ||
      CASE type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
        WHEN 'null' THEN 'null' ELSE COALESCE(CAST(atom AS TEXT), '') END, ' ')
      FROM json_tree(${data}))`
    db.transaction(() => {
      for (const table of ['events', 'events_logged']) {
        const fts = `${table}_fts`
        const ftsSql = `CREATE VIRTUAL TABLE ${fts} USING fts5(
          data, target_id, agent_type, content='', contentless_delete=1,
          tokenize='${FTS_TOKENIZE}', prefix='2 3')`
        const insertTrigger = (text: (data: string) => string): string => `CREATE TRIGGER ${fts}_ai AFTER INSERT ON ${table} BEGIN
          INSERT INTO ${fts}(rowid, data, target_id, agent_type)
          VALUES (new.rowid, ${text('new.data')}, new.target_id, new.agent_type);
        END`
        const insertSql = insertTrigger(decoded)
        const definition = db!.prepare('SELECT sql FROM sqlite_master WHERE name = ?')
        // A changed derived definition is rebuilt atomically. An ordinary
        // reopen must not rescan a large project or touch its evidence. The
        // pre-T033 insert trigger is replaced without a rebuild (see above).
        const storedInsert = (definition.get(`${fts}_ai`) as { sql: string } | undefined)?.sql
        const rebuild = (definition.get(fts) as { sql: string } | undefined)?.sql !== ftsSql
          || (storedInsert !== insertSql && storedInsert !== insertTrigger(preT033Decoded))
        // Only the logged tier cleans its index on DELETE; the chained tier is
        // append-only, so `events_fts_ad` must not exist at all.
        const deleteSql = table === 'events_logged'
          ? `CREATE TRIGGER ${fts}_ad AFTER DELETE ON ${table} BEGIN
          DELETE FROM ${fts} WHERE rowid = old.rowid;
        END`
          : null
        const triggersCurrent = !rebuild && storedInsert === insertSql
          && (definition.get(`${fts}_ad`) as { sql: string } | undefined)?.sql === (deleteSql ?? undefined)
        // A current definition is not dropped and recreated: that was a write
        // on every open of an unchanged project.
        if (!triggersCurrent) {
          db!.exec(`DROP TRIGGER IF EXISTS ${fts}_ai; DROP TRIGGER IF EXISTS ${fts}_ad;`)
          if (rebuild) db!.exec(`DROP TABLE IF EXISTS ${fts}; ${ftsSql};`)
          db!.exec(insertSql)
          if (deleteSql) db!.exec(deleteSql)
        }
        if (rebuild && hasRows(db!, table)) db!.exec(`INSERT INTO ${fts}(rowid, data, target_id, agent_type)
          SELECT e.rowid, ${decoded('e.data')}, e.target_id, e.agent_type FROM ${table} e`)
      }
    })()
  }

  migrateManualReplacements(db)
  ensureOperatorKeys(db)

  // v0.6.88 P1-B: install append-only triggers on events table so
  // DELETE / UPDATE-of-immutable-fields raise instead of silently corrupting
  // the chain. Idempotent — safe to call every project open.
  assertEventsAppendOnly()
}


/** Spec 073 FR-039: a cache of the periods the chain's key-change rows give
 *  each operator (ms; valid_from inclusive, valid_until exclusive, NULL open).
 *  The chain is the authority: the walk derives the periods from it and fails
 *  when this table says otherwise (signer-keys.ts KeyLedger).
 *  operators.signer_pub_key stays the current key. An operator from before key
 *  history gets one entry valid for every row. Writes nothing once each such
 *  operator has its entry. A key can have more than one period (a project
 *  that goes back to a computer it was on), so there is no key on the pair. */
export function ensureOperatorKeys(database: Database.Database): void {
  database.exec(`CREATE TABLE IF NOT EXISTS operator_keys (
      operator_id TEXT NOT NULL,
      public_key TEXT NOT NULL,
      valid_from INTEGER,
      valid_until INTEGER,
      added_at INTEGER NOT NULL,
      reason TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_operator_keys_operator ON operator_keys(operator_id)`)
  database.prepare(`INSERT INTO operator_keys (operator_id, public_key, valid_from, valid_until, added_at, reason)
    SELECT o.id, o.signer_pub_key, NULL, NULL, o.created_at, 'initial' FROM operators o
    WHERE o.signer_pub_key IS NOT NULL AND o.signer_pub_key <> ''
      AND NOT EXISTS (SELECT 1 FROM operator_keys k WHERE k.operator_id = o.id)`).run()
}

/** v0.11.1: a second, read-only handle on the same file.
 *
 *  better-sqlite3 is synchronous, and its iterator holds the connection open
 *  for as long as it is being consumed. `verifyChainFullAsync` walks the whole
 *  chain and yields with setImmediate between chunks so the UI keeps painting
 *  — but the iterator stays open across those yields, and better-sqlite3
 *  rejects any `.run()` on a connection with a live iterator:
 *
 *    Error: This database connection is busy executing a query
 *
 *  So every capture write during a full verify failed: REST returned 500,
 *  the shell hook spooled, capture-health went dark. Reproduced with 40
 *  inserts against a 6000-row walk — the first one threw.
 *
 *  The old comment argued this was safe "as long as no interleaving statement
 *  is issued against the same DB". Background capture is precisely an
 *  interleaving statement; the premise was wrong, not the reasoning.
 *
 *  WAL mode lets a reader run concurrently with a writer, so the walk gets its
 *  own connection and the write path keeps the primary one to itself. Opened
 *  on demand and closed by closeDB. */
export function openReadOnlyDB(): Database.Database {
  if (!currentDbPath) throw new Error('Database not initialized')
  // An archived session's file has no writer, so this open creates nothing
  // either (FR-032). A live project's stays the normal one: a writer has it.
  const archived = dbReadOnly() && currentProjectDir !== null && isProjectArchived(currentProjectDir)
  const handle = new Database(archived ? archivedOpenTarget(currentDbPath) : currentDbPath, { readonly: true })
  registerCleanupTodoFunction(handle)
  return handle
}

/** A worker may inspect an existing project but cannot migrate or append to it.
 *  `archived`: main opened the project as an archived session. With the marker
 *  as well, the open creates no file (FR-032, sqlite-uri.ts). Otherwise it is
 *  the normal read-only open: main may be writing the file meanwhile, and the
 *  marker alone does not say it is not. The export worker's open
 *  (openFrozenProjectDB) passes no flag, so it is always the normal one. */
export function openReadonlyProjectDB(projectDir: string, engagementId: string, options: { archived?: boolean; viewFiles?: ViewFiles; view?: boolean } = {}): void {
  // A bundle view's worker reads through the view's files or not at all: never
  // by the paths its rows name (#315 B3).
  if (options.view && !options.viewFiles) throw new Error('view-files-unreadable')
  closeDB()
  const dbPath = path.join(projectDir, 'timeline.db')
  const archived = options.archived === true && isProjectArchived(projectDir)
  db = new Database(archived ? archivedOpenTarget(dbPath) : dbPath, { readonly: true, fileMustExist: true })
  registerCleanupTodoFunction(db)
  roDb = db
  currentDbPath = dbPath
  currentProjectDir = projectDir
  bound = { engagement: engagementId, viewFiles: options.viewFiles ?? null }
  generation++
}

/** Spec 073 FR-032: the read-only session of an archived project. The handle
 *  is SQLite read-only, so every write through getDB() fails in SQLite itself;
 *  insertEvent and the sweeps refuse before that (dbReadOnly). Nothing is
 *  created, restricted or migrated: the database and WAL keep their bytes. The
 *  open is `immutable=1`, so SQLite makes no -wal or -shm either; the one known
 *  exception is a -wal that still holds frames after a crash, opened the
 *  normal way so its rows are read, and SQLite then creates -shm (sqlite-uri.ts).
 *  A database older than this build's columns is refused rather than migrated,
 *  since migrating is a write. */
export function openArchivedProjectDB(projectDir: string, engagementId: string, options: OpenOptions & { viewFiles?: ViewFiles } = {}): void {
  closeDB()
  resetSession()
  const dbPath = path.join(projectDir, 'timeline.db')
  const handle = new Database(archivedOpenTarget(dbPath), { readonly: true, fileMustExist: true })
  registerCleanupTodoFunction(handle)
  try {
    // Spec 073 FR-039a: read-only, so a damaged one is refused, never reindexed.
    if (!options.checked) checkOnOpen(handle, projectDir)
    const missing = missingAddedColumns(handle)
    if (missing.length > 0) throw new Error(`archived-schema-outdated: ${missing.join(', ')}`)
  } catch (error) { handle.close(); throw error }
  db = handle
  roDb = handle
  currentDbPath = dbPath
  currentProjectDir = projectDir
  bound = { engagement: engagementId, viewFiles: options.viewFiles ?? null }
  openedAt = Date.now()
  generation++
}

/** True while the open database is a read-only handle: an archived project's
 *  session, or a worker's. */
export function dbReadOnly(): boolean {
  return db?.readonly === true
}

function missingAddedColumns(database: Database.Database): string[] {
  const tableExists = database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
  const missing: string[] = []
  for (const [table, columns] of Object.entries(NULLABLE_COLUMNS)) {
    if (!tableExists.get(table)) { missing.push(table); continue }
    const present = new Set((database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name))
    for (const column of columns) if (!present.has(column.name)) missing.push(`${table}.${column.name}`)
  }
  return missing
}

/** How an export worker opens the project: read-only, inside one read
 *  transaction it holds for the whole export, so every read sees the same
 *  rows (export-worker.ts). The caller ends it with `ROLLBACK`. */
export function openFrozenProjectDB(projectDir: string, engagementId: string): void {
  openReadonlyProjectDB(projectDir, engagementId)
  getDB().exec('BEGIN')
}

export function getDB(): Database.Database {
  if (!db) throw new Error('Database not initialized')
  return db
}

/** v0.15: a cached read-only handle for heavy/long-running READ queries
 *  (queryEvents, the export/scope LIMIT-100000 scan, target/host aggregates,
 *  full-text search). getDB() is the single read-WRITE connection, and
 *  better-sqlite3 runs one statement per connection at a time — so a heavy
 *  scan on getDB() serialises every capture write behind it. WAL lets a
 *  separate reader run concurrently with the writer, so the heavy readers get
 *  their own connection and the write path keeps getDB() to itself.
 *
 *  Distinct from openReadOnlyDB(), which hands out a FRESH connection per call:
 *  the hash-walk holds an iterator open across setImmediate yields and must not
 *  pin a shared handle. The heavy readers here are short, non-overlapping
 *  statements that don't need isolation from each other, so they share one
 *  cached handle. Cached and invalidated exactly like `db` — closeDB() drops
 *  it, and initDB() reopens through closeDB(). */
export function getReadonlyDB(): Database.Database {
  if (!currentDbPath) throw new Error('Database not initialized')
  if (roDb) return roDb
  roDb = new Database(currentDbPath, { readonly: true })
  registerCleanupTodoFunction(roDb)
  return roDb
}

export function closeDB(): void {
  const writable = db
  const readonly = roDb
  // Revoke access first, even if closing a partially initialized handle fails.
  db = null
  roDb = null
  bound = { engagement: null, viewFiles: null }
  generation++
  openedAt = 0
  currentProjectDir = null
  currentDbPath = null
  try { writable?.close() } finally { if (readonly !== writable) readonly?.close() }
}

export function getProjectDir(): string {
  if (!currentProjectDir) throw new Error('No project loaded')
  return currentProjectDir
}
