// Spec 073 FR-039a (owner, 2026-12-25): recovering a damaged project into a
// copy. The original is only read: its database and WAL are first copied byte
// for byte into the new folder's work area, and every read is from that copy,
// so not even a -shm is made beside the original. The rows that can still be
// read go into a new timeline.db with the original's own schema; each row
// keeps its rowid, so the chain order (created_at, rowid) is the same. The
// report says, per table, how many rows were kept and which rowids could not
// be read; walks the chain of what was kept and names every break; and lists
// the signing-key changes kept, against what the key cache says there were.
//
// The folder is written in the backup format (project-backup.ts), report
// included, so "Restore from backup" makes it a project. Nothing is
// registered: a restore refuses an engagement this computer already has, so
// the operator decides what becomes of the damaged original first.

import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import Database from 'better-sqlite3'
import { writePrivateFileAtomic } from './private-fs'
import { BACKUP_FORMAT, BACKUP_MANIFEST, DB, MARGIN, copyHashed, failedDetail, removeStaging, renameWhenFree, sha256Of, stamp, syncDir, walk, type BackupFile, type BackupManifest } from './project-backup'
import { quickCheck } from './db/integrity'
import { chainedRowCanonical } from './evidence-rules'
import { isKeyChangeRow, keyFingerprint } from './signer-keys'

export const RECOVERY_REPORT = 'recovery-report.json'
export const RECOVERY_FORMAT = 1

/** Rowids a table could not be read at. `to` is null when everything from
 *  `from` on was unreadable (the end of the table could not be found). */
export interface UnreadableRange { from: number; to: number | null }
export interface TableRecovery {
  name: string
  kept: number
  unreadable: UnreadableRange[]
  /** The table's last rowid could not be read: the copy stopped after a long
   *  stretch with no row, so rows beyond it, if any, are not in the copy. */
  endUnknown?: true
  error?: string
}
export interface ChainBreak {
  /** The kept row the break is at, and the kept row before it in chain order. */
  eventId: string
  afterEventId: string | null
  /** `missing-link`: its prev_hash is not the hash of the row before it (rows
   *  between were lost). `hash-mismatch`: its own hash does not match what it
   *  holds (the row itself was damaged). */
  kind: 'missing-link' | 'hash-mismatch'
}
export interface RecoveryReport {
  format: number
  createdAt: number
  appVersion: string
  project: { id: string; name: string; path: string }
  /** What quick_check said about the original, as the copy read it. */
  quickCheck: string[]
  tables: TableRecovery[]
  rows: { kept: number; unreadableRanges: number }
  chain: { walked: number; breaks: ChainBreak[] }
  keyChanges: {
    kept: Array<{ eventId: string; operatorId: string; fingerprint: string | null }>
    /** From the key cache (operator_keys), if it could be read: changes it
     *  says happened, and how many of those have no kept row. */
    inCache: number | null
    missing: number | null
  }
  files: { copied: number; unreadable: string[] }
}

export type RecoverFailure = 'no-database' | 'no-space' | 'space-unknown' | 'exists' | 'schema-unreadable' | 'failed'
export type RecoverResult =
  | { ok: true; path: string; report: RecoveryReport }
  | { ok: false; reason: RecoverFailure; detail?: string }

const BATCH = 512
/** A run of unreadable rowids longer than this is taken as the rest of the
 *  table: past the last row a damaged right edge fails every probe. */
const RUN_LIMIT = 100_000
/** With the last rowid unknown, this many empty batches in a row end the
 *  table. Rowids here are handed out one past the largest, and rows are never
 *  deleted, so a gap this long is the end. */
const EMPTY_LIMIT = 2_000

/** FR-039a. `projectDir` must not be open: the caller checks. */
export async function recoverProject(
  projectDir: string,
  project: { id: string; name: string; createdAt: number },
  destParent: string,
  deps: { appVersion: string; availableBytes: (dir: string) => Promise<number | null>; now?: number }
): Promise<RecoverResult> {
  const now = deps.now ?? Date.now()
  const dbPath = path.join(projectDir, DB)
  if (!fs.existsSync(dbPath)) return { ok: false, reason: 'no-database' }
  const { files, excluded } = walk(projectDir)
  const dbBytes = ['', '-wal'].reduce((n, s) => { try { return n + fs.statSync(dbPath + s).size } catch { return n } }, 0)
  // The work copy of the original, the new database and the other files.
  const need = 2 * dbBytes + files.reduce((n, f) => n + f.bytes, 0)
  const free = await deps.availableBytes(destParent)
  if (free === null) return { ok: false, reason: 'space-unknown' }
  if (free < need + MARGIN(need)) return { ok: false, reason: 'no-space', detail: `${need} bytes needed, ${free} free` }
  const target = path.join(destParent, `${project.id}-recovered-${stamp(now)}`)
  if (fs.existsSync(target)) return { ok: false, reason: 'exists', detail: target }

  const partial = `${target}.partial`
  const work = path.join(partial, '.work')
  try {
    fs.mkdirSync(work, { recursive: true, mode: 0o700 })
    for (const suffix of ['', '-wal']) {
      if (fs.existsSync(dbPath + suffix)) fs.copyFileSync(dbPath + suffix, path.join(work, DB + suffix))
    }
    const source = new Database(path.join(work, DB), { fileMustExist: true })
    const outPath = path.join(partial, DB)
    let report: Omit<RecoveryReport, 'files' | 'format' | 'createdAt' | 'appVersion' | 'project'> | { error: string }
    try {
      const out = new Database(outPath)
      try {
        const copied = copyDatabase(source, out)
        if ('error' in copied) report = copied
        else {
          report = { quickCheck: copied.quickCheck, tables: copied.tables, rows: copied.rows, chain: walkChain(out), keyChanges: keyChanges(out) }
          out.pragma('journal_mode = DELETE')
        }
      } finally { out.close() }
    } finally { source.close() }
    // Only now, with both handles closed: Windows refuses to remove a file a
    // handle still holds (EBUSY).
    if ('error' in report) {
      await removeStaging(partial)
      return { ok: false, reason: 'schema-unreadable', detail: report.error }
    }
    fs.rmSync(work, { recursive: true, force: true })

    const listed: BackupFile[] = [{ path: DB, bytes: fs.statSync(outPath).size, sha256: await sha256Of(outPath) }]
    const unreadable: string[] = []
    for (const f of files) {
      const to = path.join(partial, ...f.path.split('/'))
      try {
        const sha256 = await copyHashed(path.join(projectDir, ...f.path.split('/')), to)
        listed.push({ path: f.path, bytes: fs.statSync(to).size, sha256 })
      } catch {
        fs.rmSync(to, { force: true })
        unreadable.push(f.path)
      }
    }
    const full: RecoveryReport = {
      format: RECOVERY_FORMAT, createdAt: now, appVersion: deps.appVersion,
      project: { id: project.id, name: project.name, path: projectDir },
      ...report, files: { copied: listed.length - 1, unreadable }
    }
    const reportPath = path.join(partial, RECOVERY_REPORT)
    writePrivateFileAtomic(reportPath, JSON.stringify(full, null, 2) + '\n')
    listed.push({ path: RECOVERY_REPORT, bytes: fs.statSync(reportPath).size, sha256: await sha256Of(reportPath) })
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT, appVersion: deps.appVersion, createdAt: now,
      project: { id: project.id, name: project.name, createdAt: project.createdAt },
      files: listed, excluded, secrets: { signingKeys: 'not-included', apiToken: 'not-included' }
    }
    writePrivateFileAtomic(path.join(partial, BACKUP_MANIFEST), JSON.stringify(manifest, null, 2) + '\n')
    syncDir(partial)
    // As a backup's folder: a scanner holding a file in it refuses the rename
    // for a moment on Windows, and the clean-up must not throw (project-backup.ts).
    await renameWhenFree(partial, target)
    syncDir(destParent)
    return { ok: true, path: target, report: full }
  } catch (error) {
    return { ok: false, reason: 'failed', detail: await failedDetail(error, partial) }
  }
}

interface SchemaRow { type: string; name: string; tbl_name: string; sql: string | null }

/** The original's schema into `out`, then every readable row, then its
 *  indexes. Triggers are made before the rows so the full-text tables fill as
 *  the rows go in (their insert triggers); no trigger of this schema refuses an
 *  insert. */
function copyDatabase(source: Database.Database, out: Database.Database):
  { quickCheck: string[]; tables: TableRecovery[]; rows: RecoveryReport['rows'] } | { error: string } {
  const check = quickCheck(source)
  let schema: SchemaRow[]
  try {
    schema = source.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid`).all() as SchemaRow[]
  } catch (error) { return { error: (error as Error).message } }
  const virtual = schema.filter((s) => s.type === 'table' && /^CREATE VIRTUAL TABLE/i.test(s.sql!)).map((s) => s.name)
  const shadow = (name: string): boolean => virtual.some((v) => name.startsWith(`${v}_`))
  const tables = schema.filter((s) => s.type === 'table' && !s.name.startsWith('sqlite_') && !shadow(s.name))
  out.exec('PRAGMA foreign_keys = OFF')
  out.transaction(() => {
    for (const t of tables) out.exec(t.sql!)
    for (const s of schema) if (s.type === 'trigger' || s.type === 'view') out.exec(s.sql!)
  })()
  const results: TableRecovery[] = []
  for (const t of tables.filter((x) => !virtual.includes(x.name))) results.push(copyTable(source, out, t))
  out.transaction(() => {
    for (const s of schema) if (s.type === 'index') out.exec(s.sql!)
    try {
      const seq = source.prepare(`SELECT name, seq FROM sqlite_sequence`).all() as Array<{ name: string; seq: number }>
      for (const r of seq) {
        if (out.prepare(`UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = ?`).run(r.seq, r.name).changes === 0) {
          out.prepare(`INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)`).run(r.name, r.seq)
        }
      }
    } catch { /* no AUTOINCREMENT table, or unreadable: the new rowids follow the kept ones */ }
  })()
  return {
    quickCheck: check, tables: results,
    rows: { kept: results.reduce((n, t) => n + t.kept, 0), unreadableRanges: results.reduce((n, t) => n + t.unreadable.length, 0) }
  }
}

const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`

function copyTable(source: Database.Database, out: Database.Database, t: SchemaRow): TableRecovery {
  const result: TableRecovery = { name: t.name, kept: 0, unreadable: [] }
  let columns: string[]
  try {
    columns = (source.prepare(`PRAGMA table_info(${quote(t.name)})`).all() as Array<{ name: string }>).map((c) => c.name)
  } catch (error) { return { ...result, error: (error as Error).message } }
  const list = columns.map(quote).join(', ')
  const withoutRowid = /\)\s*WITHOUT\s+ROWID\s*;?\s*$/i.test(t.sql!)
  if (withoutRowid) {
    // No rowid to step by: all or nothing.
    try {
      const rows = source.prepare(`SELECT ${list} FROM ${quote(t.name)}`).raw().all() as unknown[][]
      const insert = out.prepare(`INSERT INTO ${quote(t.name)} (${list}) VALUES (${columns.map(() => '?').join(', ')})`)
      out.transaction(() => { for (const r of rows) insert.run(...r) })()
      result.kept = rows.length
    } catch (error) { result.error = (error as Error).message }
    return result
  }
  const range = source.prepare(`SELECT rowid, ${list} FROM ${quote(t.name)} WHERE rowid BETWEEN ? AND ? ORDER BY rowid`).raw()
  const insert = out.prepare(`INSERT INTO ${quote(t.name)} (rowid, ${list}) VALUES (?, ${columns.map(() => '?').join(', ')})`)
  const put = out.transaction((rows: unknown[][]) => { for (const r of rows) insert.run(...r) })
  let last: number
  let known = true
  try {
    last = (source.prepare(`SELECT max(rowid) AS m FROM ${quote(t.name)}`).get() as { m: number | null }).m ?? 0
  } catch { last = Number.MAX_SAFE_INTEGER; known = false }
  let empty = 0
  let run: { from: number; count: number } | null = null
  const lost = (id: number): boolean => {
    if (run && run.from + run.count === id) run.count++
    else { closeRun(); run = { from: id, count: 1 } }
    return run.count > RUN_LIMIT
  }
  const closeRun = (): void => {
    if (run) result.unreadable.push({ from: run.from, to: run.from + run.count - 1 })
    run = null
  }
  // Bisect a range that cannot be read down to the rowids that cannot.
  const copy = (lo: number, hi: number): boolean => {
    try {
      const rows = range.all(lo, hi) as unknown[][]
      if (rows.length > 0) { closeRun(); put(rows); result.kept += rows.length; empty = 0 }
      return false
    } catch {
      if (lo === hi) return lost(lo)
      const mid = lo + Math.floor((hi - lo) / 2)
      return copy(lo, mid) || copy(mid + 1, hi)
    }
  }
  for (let lo = 1; lo <= last; lo += BATCH) {
    const before = result.kept
    if (copy(lo, Math.min(last, lo + BATCH - 1))) {
      result.unreadable.push({ from: run!.from, to: null })
      run = null
      break
    }
    if (!known && result.kept === before && run === null && ++empty > EMPTY_LIMIT) { result.endUnknown = true; break }
  }
  closeRun()
  // Rows at rowid 0 or below exist only if a writer chose them; none of ours does.
  return result
}

interface ChainRow {
  id: string; hash: string; prev_hash: string | null; data: string
  timestamp: unknown; engagement_id: unknown; session_id: unknown; operator_id: unknown; agent_type: unknown
  hostname: unknown; source_ip: unknown; target_id: unknown; created_at: unknown; monotonic_ns: unknown; ntp_offset_ms: unknown
}

/** The kept chained rows in chain order: each must link to the one before it
 *  and match its own hash. */
function walkChain(out: Database.Database): RecoveryReport['chain'] {
  const breaks: ChainBreak[] = []
  let walked = 0
  let previous: { id: string; hash: string } | null = null
  let rows: Iterable<ChainRow>
  try {
    rows = out.prepare(`SELECT * FROM events WHERE hash IS NOT NULL ORDER BY created_at ASC, rowid ASC`).iterate() as Iterable<ChainRow>
  } catch { return { walked: 0, breaks } }
  for (const row of rows) {
    walked++
    let data: unknown
    try { data = JSON.parse(row.data) } catch { data = undefined }
    const computed = crypto.createHash('sha256').update(chainedRowCanonical(row, data)).digest('hex')
    if (computed !== row.hash) breaks.push({ eventId: row.id, afterEventId: previous?.id ?? null, kind: 'hash-mismatch' })
    else if (previous && row.prev_hash !== previous.hash) breaks.push({ eventId: row.id, afterEventId: previous.id, kind: 'missing-link' })
    previous = { id: row.id, hash: row.hash }
  }
  return { walked, breaks }
}

function keyChanges(out: Database.Database): RecoveryReport['keyChanges'] {
  const kept: RecoveryReport['keyChanges']['kept'] = []
  try {
    for (const row of out.prepare(`SELECT id, agent_type, operator_id, data FROM events ORDER BY created_at, rowid`).iterate() as Iterable<{ id: string; agent_type: string; operator_id: string; data: string }>) {
      let data: Record<string, unknown>
      try { data = JSON.parse(row.data) as Record<string, unknown> } catch { continue }
      if (!isKeyChangeRow(row, data)) continue
      kept.push({ eventId: row.id, operatorId: row.operator_id, fingerprint: typeof data.publicKey === 'string' ? keyFingerprint(data.publicKey) : null })
    }
  } catch { /* no events table kept */ }
  let inCache: number | null = null
  try {
    const r = out.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT operator_id) AS ops FROM operator_keys`).get() as { n: number; ops: number }
    inCache = r.n - r.ops
  } catch { inCache = null }
  return { kept, inCache, missing: inCache === null ? null : Math.max(0, inCache - kept.length) }
}
