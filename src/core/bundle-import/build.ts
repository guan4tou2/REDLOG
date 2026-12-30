// #315 revision 3, B1 and B2: build a view database from a staged bundle, from
// exactly the lines the verifier read, then prove the database reproduces the
// verified files before anything may open it.
//
// Must run where no project database is open (the import worker, PR B):
// initDB holds the process's one database handle.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { initDB, closeDB, getDB, dbOpenedAt } from '../db/index'
import { verifyBundleDir, type BundleVerdict, type VerifiedLine } from '../bundle-verify'
import { writeArchiveMarker } from '../project-archive'
import { ImportRefused, type RefusalReason } from './refusal'
import { relativePathProblem } from './names'
import { bundleText } from './sanitize'
import type { ImportLimits } from './limits'

const EVENT_FILES = ['events.jsonl', 'events_logged.jsonl'] as const
type EventFile = typeof EVENT_FILES[number]
const TABLE: Record<EventFile, 'events' | 'events_logged'> = { 'events.jsonl': 'events', 'events_logged.jsonl': 'events_logged' }
/** Verdicts a view opens with; every other one is refused (#315 "Verdict wording"). */
const OPENS = new Set<BundleVerdict['category']>(['verified', 'notAuthenticated', 'keyChangeUnendorsed'])

export interface BuiltView {
  verdict: BundleVerdict
  /** Rows in each event file, stubs and export rows included. */
  lines: Record<EventFile, number>
  /** Values accepted on purpose and flagged (B1): integers beyond 2^53, lone surrogates. */
  inexact: number
}

const fail = (stage: 'verify' | 'build' | 'recheck', reason: RefusalReason, detail: string): never => {
  throw new ImportRefused(stage, reason, detail)
}

/** Deepest nesting of arrays and objects in JSON text, strings skipped. */
export function jsonDepth(text: string): number {
  let depth = 0, max = 0, inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (inString) {
      if (c === 0x5c) i++
      else if (c === 0x22) inString = false
    } else if (c === 0x22) inString = true
    else if (c === 0x7b || c === 0x5b) { if (++depth > max) max = depth }
    else if (c === 0x7d || c === 0x5d) depth--
  }
  return max
}

/** Before the verifier: each event file is strict UTF-8, within the line and
 *  row caps, and nested no deeper than the cap, in the line and in its `data`.
 *  The depth is counted without recursion, so a line of 200,000 `[` is refused
 *  here instead of overflowing the stack of a recursive parser later. A line is
 *  parsed here only to reach its `data` string; what is built comes from the
 *  verifier's own reading (gap 2). */
function checkEventBytes(staging: string, limits: ImportLimits): void {
  let rows = 0
  for (const file of EVENT_FILES) {
    const abs = path.join(staging, file)
    if (!fs.existsSync(abs)) continue
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const fd = fs.openSync(abs, 'r')
    const buf = Buffer.allocUnsafe(1 << 20)
    let line = 1, lineBytes = 0
    let parts: Buffer[] = []
    // A newline byte is never inside a UTF-8 sequence, so each line decodes alone.
    const endLine = (): void => {
      const bytes = Buffer.concat(parts)
      parts = []
      if (bytes.length > 0) {
        if (++rows > limits.rows) fail('build', 'too-many-rows', `more than ${limits.rows} rows`)
        let text: string
        try { text = decoder.decode(bytes) } catch { return fail('build', 'not-utf8', `${file} line ${line} is not valid UTF-8`) }
        if (jsonDepth(text) > limits.jsonDepth) fail('build', 'json-too-deep', `${file} line ${line} nests deeper than ${limits.jsonDepth}`)
        let row: unknown
        try { row = JSON.parse(text) } catch { row = null } // the verifier reports a line that is not JSON
        const data = row && typeof row === 'object' ? (row as Record<string, unknown>).data : undefined
        if (typeof data === 'string' && jsonDepth(data) > limits.jsonDepth) fail('build', 'json-too-deep', `${file} line ${line} has data nested deeper than ${limits.jsonDepth}`)
      }
      line++; lineBytes = 0
    }
    try {
      for (;;) {
        const n = fs.readSync(fd, buf, 0, buf.length, null)
        if (n <= 0) break
        let from = 0
        for (let i = 0; i < n; i++) {
          if (buf[i] === 0x0a) {
            parts.push(Buffer.from(buf.subarray(from, i)))
            from = i + 1
            endLine()
          } else if (++lineBytes > limits.lineBytes) fail('build', 'line-too-long', `${file} line ${line} is longer than ${limits.lineBytes} bytes`)
        }
        if (from < n) parts.push(Buffer.from(buf.subarray(from, n)))
      }
      endLine()
    } finally { fs.closeSync(fd) }
  }
}

/** Before the verifier: every path the manifest names stays inside the bundle,
 *  and the bundle is version 5, or 6 (a re-export carrying its source's
 *  export, B2d-4). The verifier runs with `confine` as well. */
function checkManifest(staging: string, limits: ImportLimits): void {
  let manifest: Record<string, unknown>
  try { manifest = JSON.parse(fs.readFileSync(path.join(staging, 'manifest.json'), 'utf8')) as Record<string, unknown> }
  catch { return fail('verify', 'verify-failed', 'manifest.json is missing or unreadable') }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return fail('verify', 'verify-failed', 'manifest.json is not an object')
  if (manifest.bundleVersion !== 5 && manifest.bundleVersion !== 6) fail('verify', 'version', `bundle version ${bundleText(JSON.stringify(manifest.bundleVersion) ?? 'missing')} is not 5 or 6, the versions a view opens`)
  const named: unknown[] = []
  for (const list of [manifest.files, manifest.omittedAttachments]) if (Array.isArray(list)) for (const e of list) named.push((e as Record<string, unknown>)?.path)
  const raw = manifest.rawAgentTranscripts as Record<string, unknown> | undefined
  if (raw && typeof raw === 'object' && Array.isArray(raw.files)) for (const f of raw.files) named.push((f as Record<string, unknown>)?.path)
  for (const p of named) {
    const problem = typeof p === 'string' ? relativePathProblem(p, limits.depth) : 'a path that is not a string'
    if (problem) fail('verify', 'manifest-path', `the manifest names ${bundleText(String(p))}: ${problem}`)
  }
}

/** Where a parsed value cannot round-trip through SQL or the screen exactly
 *  (B1): integers JS rounded at capture, and lone surrogates. */
export function inexactPaths(value: unknown, at = '', out: Array<{ path: string; reason: string }> = []): Array<{ path: string; reason: string }> {
  if (typeof value === 'number') { if (Number.isInteger(value) && !Number.isSafeInteger(value)) out.push({ path: at || '/', reason: 'integer-beyond-2^53' }) }
  else if (typeof value === 'string') { if (!value.isWellFormed()) out.push({ path: at || '/', reason: 'lone-surrogate' }) }
  else if (Array.isArray(value)) value.forEach((v, i) => inexactPaths(v, `${at}/${i}`, out))
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
    if (!k.isWellFormed()) out.push({ path: `${at}/${k.toWellFormed()}`, reason: 'lone-surrogate' })
    inexactPaths(v, `${at}/${k}`, out)
  }
  return out
}

const VIEW_TABLES = `
  CREATE TABLE bundle_lines(file TEXT NOT NULL, line INTEGER NOT NULL, kind TEXT NOT NULL, row_id TEXT NOT NULL, keys TEXT NOT NULL, PRIMARY KEY (file, line));
  CREATE TABLE bundle_stubs(id TEXT PRIMARY KEY, hash TEXT, prev_hash TEXT, withheld TEXT);
  CREATE TABLE bundle_inexact(file TEXT NOT NULL, line INTEGER NOT NULL, path TEXT NOT NULL, reason TEXT NOT NULL);
`

/** Verify the staged bundle and build its view database in `projectDir`,
 *  which must not hold one. Refuses (ImportRefused) on any rule; the caller
 *  deletes what was made. */
export function buildView(staging: string, projectDir: string, limits: ImportLimits,
  /** Test seam: runs on the built database before the recheck. */
  _beforeRecheck?: (db: import('better-sqlite3').Database) => void,
  onRecheck?: () => void): BuiltView {
  checkManifest(staging, limits)
  checkEventBytes(staging, limits)
  if (fs.existsSync(path.join(projectDir, 'timeline.db'))) throw new Error('buildView: the view already has a database')
  // initDB would replace the open project's handle, and closeDB close it.
  if (dbOpenedAt() !== 0) throw new Error('buildView: a project database is open in this process; build views in the import worker')
  const db = initDB(projectDir)
  try {
    db.exec(VIEW_TABLES)
    const columns = Object.fromEntries((Object.values(TABLE)).map((t) => [t, new Set((db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name))]))
    const insertLine = db.prepare('INSERT INTO bundle_lines(file, line, kind, row_id, keys) VALUES (?, ?, ?, ?, ?)')
    const insertStub = db.prepare('INSERT INTO bundle_stubs(id, hash, prev_hash, withheld) VALUES (?, ?, ?, ?)')
    const insertInexact = db.prepare('INSERT INTO bundle_inexact(file, line, path, reason) VALUES (?, ?, ?, ?)')
    const inserts = new Map<string, import('better-sqlite3').Statement>()
    const lines: Record<EventFile, number> = { 'events.jsonl': 0, 'events_logged.jsonl': 0 }
    let inexact = 0
    const at = (l: VerifiedLine): string => `${l.file} line ${l.n}`
    const onLine = (l: VerifiedLine): void => {
      // B1: only the writer's own form, so the line has one meaning.
      if (JSON.stringify(JSON.parse(l.text)) !== l.text) fail('build', 'not-canonical', `${at(l)} is not in the form the bundle writer writes`)
      if (jsonDepth(l.text) > limits.jsonDepth) fail('build', 'json-too-deep', `${at(l)} nests deeper than ${limits.jsonDepth}`)
      const keys = Object.keys(l.row)
      const id = l.row.id
      if (typeof id !== 'string') fail('build', 'not-canonical', `${at(l)} has no row id`)
      lines[l.file]++
      if (l.kind === 'stub') {
        try { insertStub.run(id, l.row.hash ?? null, l.row.prev_hash ?? null, l.row.withheld ?? null) }
        catch (e) { fail('build', 'not-canonical', `${at(l)} is a stub that could not be stored as written: ${bundleText((e as Error).message)}`) }
      } else {
        if (typeof l.row.data === 'string') {
          let data: unknown
          try { data = JSON.parse(l.row.data) } catch { return fail('build', 'not-canonical', `${at(l)} has data that is not JSON`) }
          if (JSON.stringify(data) !== l.row.data) fail('build', 'not-canonical', `${at(l)} has data not in the form the bundle writer writes`)
          if (jsonDepth(l.row.data) > limits.jsonDepth) fail('build', 'json-too-deep', `${at(l)} has data nested deeper than ${limits.jsonDepth}`)
          for (const x of inexactPaths(data)) { insertInexact.run(l.file, l.n, bundleText(x.path), x.reason); inexact++ }
        }
        const table = TABLE[l.file]
        const unknown = keys.filter((k) => !columns[table].has(k))
        if (unknown.length) fail('build', 'unknown-column', `${at(l)} has a field the ${table} table does not: ${bundleText(unknown[0])}`)
        const sig = `${table}:${keys.join(',')}`
        let stmt = inserts.get(sig)
        if (!stmt) { stmt = db.prepare(`INSERT INTO ${table}(${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`); inserts.set(sig, stmt) }
        // A value SQLite cannot hold as written (a boolean, an object) is not
        // the writer's: refused here, and the recheck would refuse it too.
        const values = keys.map((k) => l.row[k])
        if (values.some((v) => v !== null && typeof v !== 'string' && typeof v !== 'number')) fail('build', 'not-canonical', `${at(l)} has a field that is not text, a number or null`)
        try { stmt.run(...values) } catch (e) { fail('build', 'not-canonical', `${at(l)} could not be stored as written: ${bundleText((e as Error).message)}`) }
      }
      insertLine.run(l.file, l.n, l.kind, id, JSON.stringify(keys))
    }
    let verdict!: BundleVerdict
    // One transaction: a refused bundle leaves no row behind. A RangeError is
    // a recursion the depth checks above did not foresee: refused the same way.
    try { db.transaction(() => {
      verdict = verifyBundleDir(staging, { confine: true, onLine })
      if (!OPENS.has(verdict.category)) {
        const shown = verdict.problems.slice(0, limits.problems).map((p) => bundleText(p))
        const more = verdict.problems.length - shown.length
        fail('verify', 'verify-failed', `${verdict.category} (exit ${verdict.exitCode}): ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}`)
      }
    }).immediate() } catch (e) {
      if (e instanceof RangeError) fail('build', 'json-too-deep', 'the bundle nests deeper than the import can read')
      throw e
    }
    _beforeRecheck?.(db)
    onRecheck?.()
    recheck(staging, lines)
    writeArchiveMarker(projectDir, 'bundle-view')
    return { verdict, lines, inexact }
  } finally {
    closeDB()
  }
}

/** B2: the database, written back out line by line with the writer's own
 *  JSON, must be the verified files byte for byte. The verifier checked those
 *  files against the manifest's digests, so the manifest's digest is the
 *  verified bytes' digest. */
function recheck(staging: string, lines: Record<EventFile, number>): void {
  const db = getDB()
  const manifest = JSON.parse(fs.readFileSync(path.join(staging, 'manifest.json'), 'utf8')) as { files: Array<{ path: string; sha256: string; bytes: number }> }
  const stub = db.prepare('SELECT id, hash, prev_hash, withheld FROM bundle_stubs WHERE id = ?')
  for (const file of EVENT_FILES) {
    const entry = manifest.files.find((f) => f.path === file)
    if (!entry) fail('recheck', 'recheck-mismatch', `the manifest has no digest for ${file}`)
    const row = db.prepare(`SELECT * FROM ${TABLE[file]} WHERE id = ?`)
    const hash = crypto.createHash('sha256')
    let bytes = 0, n = 0
    for (const l of db.prepare('SELECT line, kind, row_id, keys FROM bundle_lines WHERE file = ? ORDER BY line').iterate(file) as Iterable<{ line: number; kind: string; row_id: string; keys: string }>) {
      n++
      const stored = (l.kind === 'stub' ? stub.get(l.row_id) : row.get(l.row_id)) as Record<string, unknown> | undefined
      if (!stored) fail('recheck', 'recheck-mismatch', `the database built from the bundle has no row for ${file} line ${l.line}`)
      const out: Record<string, unknown> = {}
      for (const k of JSON.parse(l.keys) as string[]) Object.defineProperty(out, k, { value: stored![k], enumerable: true, writable: true, configurable: true })
      const text = Buffer.from(JSON.stringify(out) + '\n')
      hash.update(text); bytes += text.length
    }
    if (n !== lines[file] || hash.digest('hex') !== entry!.sha256 || bytes !== entry!.bytes) {
      fail('recheck', 'recheck-mismatch', `the database built from the bundle does not reproduce ${file}`)
    }
  }
}
