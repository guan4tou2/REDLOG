import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { pipeline } from 'stream/promises'
import { Transform, Writable } from 'stream'
import Database from 'better-sqlite3'
import { mkdirPrivate, writePrivateFileAtomic } from './private-fs'
import { keyFingerprint } from './signer-keys'
import { RESTORE_STAGING_PREFIX } from './project-restore-staging'

// Spec 073 FR-038, FR-039 (owner, 2026-12-25): a whole-project backup is a
// folder holding a consistent copy of timeline.db, every other file of the
// project and a manifest with each file's size and SHA-256. It is made only
// while the project is closed. Signing keys and the API token are never in it:
// the keys live under ~/.redlog, the project's own copy of the token is left
// out by name (isTokenFile), and the old rows stay verifiable with the public
// keys the database itself holds. A restore checks
// the manifest, every hash and the free space before it writes anything, never
// overwrites a project, and lands in a new folder.

export const BACKUP_MANIFEST = 'redlog-backup.json'
export const BACKUP_FORMAT = 1
/** Kept in a restored project: which backup it came from, and when. */
export const RESTORED_FROM = 'restored-from.json'

export const DB = 'timeline.db'
// Not copied, with the reason the manifest gives. The database's -wal and -shm
// are inside the snapshot; the indexes are rebuilt from the evidence on open;
// the capture browser's profile holds that browser's cookies and sign-ins, which
// are not evidence and are made again on the next launch.
const EXCLUDED: Record<string, string> = {
  'timeline.db-wal': 'in-snapshot', 'timeline.db-shm': 'in-snapshot', 'timeline.db-journal': 'in-snapshot',
  'cast-index.db': 'derived', 'cast-index.db-wal': 'derived', 'cast-index.db-shm': 'derived',
  'http-body-index.db': 'derived', 'http-body-index.db-wal': 'derived', 'http-body-index.db-shm': 'derived',
  'browser-profile': 'browser-profile'
}

/** The project's API credential, which onApiProjectOpen keeps beside the
 *  database, and a temp file it was being replaced through
 *  (writePrivateFileAtomic) that a killed app left. A secret: the manifest
 *  promises none is in a backup, so it is neither copied into one nor, from a
 *  backup made before this was so, restored out of one. The first open of a
 *  restored project makes a new token. Only ever at the top of the folder. */
function isTokenFile(relPath: string): boolean {
  if (relPath.includes('/')) return false
  // APFS and NTFS match names without case, and Windows drops trailing dots
  // and spaces: `API-TOKEN` or `api-token.` restored there is the file
  // onApiProjectOpen reads as `api-token`.
  const name = relPath.toLowerCase().replace(/[. ]+$/, '')
  return name === 'api-token' || (name.startsWith('.api-token.') && name.endsWith('.tmp'))
}

/** True when the project was restored and has not been opened since: the
 *  restore writes `apiToken: 'pending'` into the note it makes (it replaces any
 *  note the backup carried), and the first open issues a token and marks it
 *  `issued`. Whatever token file the folder holds then came from the backup,
 *  under some spelling isTokenFile missed, and is not used. */
export function restoredTokenPending(projectDir: string): boolean {
  try {
    const note = JSON.parse(fs.readFileSync(path.join(projectDir, RESTORED_FROM), 'utf8')) as { apiToken?: unknown }
    return note.apiToken === 'pending'
  } catch { return false }
}

/** The first open of a restored project issued its own token. */
export function markRestoredTokenIssued(projectDir: string): void {
  const file = path.join(projectDir, RESTORED_FROM)
  const note = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  writePrivateFileAtomic(file, JSON.stringify({ ...note, apiToken: 'issued' }, null, 2) + '\n')
}

export interface BackupFile { path: string; bytes: number; sha256: string }
export interface BackupManifest {
  format: number
  appVersion: string
  createdAt: number
  project: { id: string; name: string; createdAt: number }
  files: BackupFile[]
  excluded: Array<{ path: string; reason: string }>
  /** Never in a backup; said here so nobody has to guess. */
  secrets: { signingKeys: 'not-included'; apiToken: 'not-included' }
}

export type BackupFailure = 'no-database' | 'no-space' | 'space-unknown' | 'exists' | 'failed'
export type BackupResult =
  | { ok: true; path: string; files: number; bytes: number }
  | { ok: false; reason: BackupFailure; detail?: string }

export type RestoreFailure = 'not-a-backup' | 'format-newer' | 'engagement-exists' | 'folder-exists'
  | 'no-space' | 'space-unknown' | 'hash-mismatch' | 'signing-key-failed' | 'failed'
export type RestoreResult =
  | { ok: true; project: { id: string; name: string; createdAt: number }; path: string; files: number; bytes: number; signingKey: SigningKeyChange }
  | { ok: false; reason: RestoreFailure; detail?: string }

/** What the restore did about the operator's signing key (Spec 073 FR-039):
 *  nothing, because the chain has no key or this computer holds the same one;
 *  or this computer's key now signs the operator's new rows, and the old rows
 *  stay verified with the key they were signed with. The chained key-change
 *  row is written when the project is first opened (signing-key-change.ts
 *  `applyRestoredKeyChange`), through the one database the app opens, and
 *  `eventId` and `at` are recorded then. The previous key is on the other
 *  computer, so the change is never endorsed; every verifier says so, and the
 *  user is shown the new key's fingerprint to compare out of band. */
export type SigningKeyChange =
  | { kind: 'unchanged' }
  | { kind: 'added'; operatorId: string; publicKey: string; fingerprint: string; previousFingerprint: string | null; endorsed: false; created: boolean; eventId?: string; at?: number }

export const MARGIN = (bytes: number): number => Math.max(64 * 1024 ** 2, Math.ceil(bytes * 0.05))

/** Every file under `dir`, as forward-slash paths, minus what is not copied.
 *  A link is not followed: it would copy something outside the project. */
export function walk(dir: string, rel = '', out: { files: Array<{ path: string; bytes: number }>; excluded: Array<{ path: string; reason: string }> } = { files: [], excluded: [] }) {
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const p = rel ? `${rel}/${entry.name}` : entry.name
    if (!rel && (entry.name in EXCLUDED)) { out.excluded.push({ path: p, reason: EXCLUDED[entry.name] }); continue }
    if (isTokenFile(p)) { out.excluded.push({ path: p, reason: 'secret' }); continue }
    if (!rel && entry.name === DB) continue
    if (entry.isSymbolicLink()) { out.excluded.push({ path: p, reason: 'link' }); continue }
    if (entry.isDirectory()) { walk(dir, p, out); continue }
    if (!entry.isFile()) { out.excluded.push({ path: p, reason: 'not-a-file' }); continue }
    out.files.push({ path: p, bytes: fs.statSync(path.join(dir, ...p.split('/'))).size })
  }
  return out
}

function hasher(hash: crypto.Hash): Transform {
  return new Transform({ transform(chunk, _enc, done) { hash.update(chunk); done(null, chunk) } })
}

export async function sha256Of(file: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  await pipeline(fs.createReadStream(file), hasher(hash), new Writable({ write(_chunk, _enc, done) { done() } }))
  return hash.digest('hex')
}

/** Copy, hashing what was read, and sync the copy before it counts. The sync
 *  is on the handle that wrote it: Windows refuses FlushFileBuffers on a
 *  handle opened only for reading (EPERM), which is what reopening with 'r'
 *  gave. */
export async function copyHashed(from: string, to: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
  const fd = fs.openSync(to, 'wx', 0o600)
  try {
    await pipeline(fs.createReadStream(from), hasher(hash), fs.createWriteStream('', { fd, autoClose: false }))
    fs.fsyncSync(fd)
  } finally { fs.closeSync(fd) }
  return hash.digest('hex')
}

// Windows: a scanner or an indexer opens a file the moment it is written. While
// it holds one, the folder that file is in cannot be renamed (EPERM) and cannot
// be removed (ENOTEMPTY, EBUSY). It lets go within moments, so both are tried
// again, for about three seconds, without holding the main process meanwhile.
const RENAME_TRIES = 20
const RENAME_WAIT_MS = 150

function held(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY'
}

/** Rename a finished staging folder into place. A failed try leaves the folder
 *  as it was, so trying again cannot leave half of one. */
export async function renameWhenFree(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to)
      return
    } catch (error) {
      if (attempt >= RENAME_TRIES || !held(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, RENAME_WAIT_MS))
    }
  }
}

/** Remove what a backup or a restore that failed had written. Never throws: the
 *  failure being reported is the one that matters. False when it is still there. */
export async function removeStaging(dir: string): Promise<boolean> {
  try {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  } catch { /* said by the return */ }
  return !fs.existsSync(dir)
}

/** The detail of a failed backup or restore: the error, and the staging folder
 *  when that could not be removed, so that it can be found. */
export async function failedDetail(error: unknown, staging: string): Promise<string> {
  const message = (error as Error).message
  return await removeStaging(staging) ? message : `${message}; ${path.basename(staging)} could not be removed`
}

// A staging folder this old belongs to no restore that is still running: one
// that failed and could not remove it, or an app that was killed. A newer one
// may be a restore in progress, in this window or another, and is left.
const STALE_STAGING_MS = 24 * 3600 * 1000

/** Remove this project's old staging folders: `<prefix><8 hex digits>` and
 *  nothing else, so not the staging of a project whose id starts with this
 *  one's. */
async function removeStaleStaging(projectsRoot: string, prefix: string): Promise<void> {
  for (const name of fs.readdirSync(projectsRoot)) {
    if (!name.startsWith(prefix) || !/^[0-9a-f]{8}$/.test(name.slice(prefix.length))) continue
    const dir = path.join(projectsRoot, name)
    const at = fs.statSync(dir, { throwIfNoEntry: false })
    if (at && Date.now() - at.mtimeMs > STALE_STAGING_MS) await removeStaging(dir)
  }
}

/** Make a rename into `dir` durable. POSIX needs the directory itself synced;
 *  Windows has no directory fsync (opening a directory as a file fails, and
 *  NTFS journals its metadata), so there it is skipped. */
export function syncDir(dir: string): void {
  if (process.platform === 'win32') return
  const fd = fs.openSync(dir, 'r')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

export function stamp(now: number): string {
  return new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-')
}

/** FR-038. `projectDir` must not be open: the caller checks. The database is
 *  copied with SQLite's backup API from a read-only connection, so a WAL left by
 *  a killed process is in the copy and the source keeps its bytes. */
export async function backupProject(
  projectDir: string,
  project: { id: string; name: string; createdAt: number },
  destParent: string,
  deps: { appVersion: string; availableBytes: (dir: string) => Promise<number | null>; now?: number }
): Promise<BackupResult> {
  const now = deps.now ?? Date.now()
  const dbPath = path.join(projectDir, DB)
  if (!fs.existsSync(dbPath)) return { ok: false, reason: 'no-database' }
  const { files, excluded } = walk(projectDir)
  const dbBytes = ['', '-wal'].reduce((n, s) => { try { return n + fs.statSync(dbPath + s).size } catch { return n } }, 0)
  const need = files.reduce((n, f) => n + f.bytes, dbBytes)
  const free = await deps.availableBytes(destParent)
  if (free === null) return { ok: false, reason: 'space-unknown' }
  if (free < need + MARGIN(need)) return { ok: false, reason: 'no-space', detail: `${need} bytes needed, ${free} free` }

  const target = path.join(destParent, `${project.id}-backup-${stamp(now)}`)
  if (fs.existsSync(target)) return { ok: false, reason: 'exists', detail: target }
  const partial = `${target}.partial`
  try {
    fs.mkdirSync(partial, { mode: 0o700 })
    const source = new Database(dbPath, { readonly: true, fileMustExist: true })
    try { await source.backup(path.join(partial, DB)) } finally { source.close() }
    const dbCopy = path.join(partial, DB)
    // The copy keeps the source's WAL flag, and a WAL database makes -wal and
    // -shm beside itself even when it is only read. A rollback-journal copy can
    // be read, by a restore or by anyone checking it, without one byte written
    // into the backup. An open in the app turns WAL back on.
    const copy = new Database(dbCopy, { fileMustExist: true })
    try { copy.pragma('journal_mode = DELETE') } finally { copy.close() }
    const listed: BackupFile[] = []
    listed.push({ path: DB, bytes: fs.statSync(dbCopy).size, sha256: await sha256Of(dbCopy) })
    for (const f of files) {
      const sha256 = await copyHashed(path.join(projectDir, ...f.path.split('/')), path.join(partial, ...f.path.split('/')))
      listed.push({ path: f.path, bytes: fs.statSync(path.join(partial, ...f.path.split('/'))).size, sha256 })
    }
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT, appVersion: deps.appVersion, createdAt: now,
      project: { id: project.id, name: project.name, createdAt: project.createdAt },
      files: listed, excluded, secrets: { signingKeys: 'not-included', apiToken: 'not-included' }
    }
    writePrivateFileAtomic(path.join(partial, BACKUP_MANIFEST), JSON.stringify(manifest, null, 2) + '\n')
    syncDir(partial)
    await renameWhenFree(partial, target)
    syncDir(destParent)
    return { ok: true, path: target, files: listed.length, bytes: listed.reduce((n, f) => n + f.bytes, 0) }
  } catch (error) {
    return { ok: false, reason: 'failed', detail: await failedDetail(error, partial) }
  }
}

function safeRelative(p: unknown): p is string {
  if (typeof p !== 'string' || p === '' || p.length > 1024 || p.includes('\\') || p.includes('\0') || p.startsWith('/')) return false
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && !/[:<>"|?*]/.test(s))
}

/** The manifest, or why the folder is not a backup this build can restore. */
export function readBackupManifest(dir: string): { ok: true; manifest: BackupManifest } | { ok: false; reason: 'not-a-backup' | 'format-newer'; detail?: string } {
  let value: Partial<BackupManifest>
  try { value = JSON.parse(fs.readFileSync(path.join(dir, BACKUP_MANIFEST), 'utf8')) } catch (error) {
    return { ok: false, reason: 'not-a-backup', detail: (error as Error).message }
  }
  if (typeof value.format !== 'number') return { ok: false, reason: 'not-a-backup' }
  if (value.format > BACKUP_FORMAT) return { ok: false, reason: 'format-newer', detail: String(value.format) }
  const p = value.project
  const files = value.files
  const ok = p && typeof p.id === 'string' && /^[a-z0-9-]+$/.test(p.id) && typeof p.name === 'string' && p.name.trim() !== ''
    && Number.isSafeInteger(p.createdAt) && Array.isArray(files) && files.length > 0
    && files.every((f) => f && safeRelative(f.path) && Number.isSafeInteger(f.bytes) && f.bytes >= 0 && typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256))
    && new Set(files.map((f) => f.path)).size === files.length
    && files.some((f) => f.path === DB) && !files.some((f) => f.path === BACKUP_MANIFEST)
  if (!ok) return { ok: false, reason: 'not-a-backup' }
  return { ok: true, manifest: value as BackupManifest }
}

/** Every listed file is a plain file of the listed size and hash. */
async function verifyFiles(dir: string, files: BackupFile[]): Promise<string | null> {
  for (const f of files) {
    const file = path.join(dir, ...f.path.split('/'))
    let stat: fs.Stats
    try { stat = fs.lstatSync(file) } catch { return `${f.path}: missing` }
    if (!stat.isFile()) return `${f.path}: not a plain file`
    if (stat.size !== f.bytes) return `${f.path}: ${stat.size} bytes, manifest says ${f.bytes}`
    if (await sha256Of(file) !== f.sha256) return `${f.path}: SHA-256 differs from the manifest`
  }
  return null
}

/** SQLite header bytes 18 and 19 are 2 for a WAL database. */
function walFlag(file: string): boolean {
  const header = Buffer.alloc(20)
  const fd = fs.openSync(file, 'r')
  try { fs.readSync(fd, header, 0, 20, 0) } finally { fs.closeSync(fd) }
  return header[18] === 2 || header[19] === 2
}

/** Whether the restored chain needs a key entry for this computer. A chain
 *  with no key for the operator writes as it did; the same key needs nothing. */
export function signingNeed(chainKey: string | null | undefined, localKey: string | null): 'none' | 'create' | 'add' {
  if (chainKey === undefined || chainKey === null || chainKey === '') return 'none'
  if (localKey === null) return 'create'
  return localKey === chainKey ? 'none' : 'add'
}

/** FR-039. Nothing is written until the manifest, every hash, the engagement,
 *  the target folder and the free space have been checked; the copy is then
 *  made beside the target, checked again, given this computer's signing key if
 *  the chain was signed with another (or this computer has none for the
 *  operator), and renamed into place. The backup folder is only read. */
export async function restoreBackup(
  backupDir: string,
  deps: {
    projectsRoot: string
    /** Engagement ids of the projects on this machine. */
    engagementInUse: (engagementId: string) => boolean
    /** The restored project's engagement and operator, read from its config.yaml. */
    readIdentity: (dir: string) => { engagementId: string; operatorId: string }
    localPublicKey: (operatorId: string) => string | null
    /** Make this computer's key for the operator; returns its public key. */
    createLocalKey: (operatorId: string) => string
    availableBytes: (dir: string) => Promise<number | null>
    now?: number
  }
): Promise<RestoreResult> {
  const read = readBackupManifest(backupDir)
  if (!read.ok) return read
  const { manifest } = read
  const target = path.join(deps.projectsRoot, manifest.project.id)
  if (fs.existsSync(target)) return { ok: false, reason: 'folder-exists', detail: target }
  const bad = await verifyFiles(backupDir, manifest.files)
  if (bad) return { ok: false, reason: 'hash-mismatch', detail: bad }

  let identity: { engagementId: string; operatorId: string }
  let chainKey: string | null | undefined
  try {
    // A WAL database would write -wal and -shm into the backup when read; a
    // backup this module made is never one (see backupProject).
    if (walFlag(path.join(backupDir, DB))) return { ok: false, reason: 'not-a-backup', detail: `${DB} is in WAL mode` }
    identity = deps.readIdentity(backupDir)
    const db = new Database(path.join(backupDir, DB), { readonly: true, fileMustExist: true })
    try {
      const row = db.prepare(`SELECT signer_pub_key FROM operators WHERE id = ?`).get(identity.operatorId) as { signer_pub_key: string | null } | undefined
      chainKey = row ? row.signer_pub_key : undefined
    } finally { db.close() }
  } catch (error) { return { ok: false, reason: 'not-a-backup', detail: (error as Error).message } }
  if (deps.engagementInUse(identity.engagementId)) return { ok: false, reason: 'engagement-exists', detail: identity.engagementId }
  const localKey = deps.localPublicKey(identity.operatorId)
  const need = signingNeed(chainKey, localKey)

  const bytes = manifest.files.reduce((n, f) => n + f.bytes, 0)
  mkdirPrivate(deps.projectsRoot)
  const free = await deps.availableBytes(deps.projectsRoot)
  if (free === null) return { ok: false, reason: 'space-unknown' }
  if (free < bytes + MARGIN(bytes)) return { ok: false, reason: 'no-space', detail: `${bytes} bytes needed, ${free} free` }
  const now = deps.now ?? Date.now()

  let signingKey: SigningKeyChange = { kind: 'unchanged' }
  const stagingPrefix = `${RESTORE_STAGING_PREFIX}${manifest.project.id}-`
  const partial = path.join(deps.projectsRoot, `${stagingPrefix}${crypto.randomBytes(4).toString('hex')}`)
  const restored = manifest.files.filter((f) => !isTokenFile(f.path))
  const notRestored = manifest.files.filter((f) => isTokenFile(f.path)).map((f) => f.path)
  try {
    await removeStaleStaging(deps.projectsRoot, stagingPrefix)
    fs.mkdirSync(partial, { mode: 0o700 })
    for (const f of restored) {
      const sha256 = await copyHashed(path.join(backupDir, ...f.path.split('/')), path.join(partial, ...f.path.split('/')))
      if (sha256 !== f.sha256) throw new Error(`${f.path}: changed while it was copied`)
    }
    // The operator id stays, and this computer's key signs from the first open
    // on, starting with the chained change row (applyRestoredKeyChange).
    if (need !== 'none') {
      try {
        const publicKey = need === 'create' ? deps.createLocalKey(identity.operatorId) : localKey!
        signingKey = {
          kind: 'added', operatorId: identity.operatorId, publicKey, fingerprint: keyFingerprint(publicKey),
          previousFingerprint: chainKey ? keyFingerprint(chainKey) : null, endorsed: false, created: need === 'create'
        }
      } catch (error) {
        throw Object.assign(new Error((error as Error).message), { signingKeyFailed: true })
      }
    }
    writePrivateFileAtomic(path.join(partial, RESTORED_FROM), JSON.stringify({
      restoredAt: now, from: path.resolve(backupDir), manifest, signingKey, apiToken: 'pending', ...(notRestored.length > 0 ? { notRestored } : {})
    }, null, 2) + '\n')
    // Every file is still there at its size: nothing removed one under this
    // restore while it copied the rest. Not the note just written above, which
    // replaces the one a backup of a restored project carries.
    for (const f of restored) {
      if (f.path === RESTORED_FROM) continue
      const at = fs.statSync(path.join(partial, ...f.path.split('/')), { throwIfNoEntry: false })
      if (!at || at.size !== f.bytes) throw new Error(`${f.path}: gone or changed before the restore finished`)
    }
    if (fs.existsSync(target)) throw new Error(`${target} appeared during the restore`)
    syncDir(partial)
    await renameWhenFree(partial, target)
    syncDir(deps.projectsRoot)
  } catch (error) {
    const reason = (error as { signingKeyFailed?: boolean }).signingKeyFailed ? 'signing-key-failed' : 'failed'
    return { ok: false, reason, detail: await failedDetail(error, partial) }
  }
  return { ok: true, project: manifest.project, path: target, files: restored.length, bytes: restored.reduce((n, f) => n + f.bytes, 0), signingKey }
}
