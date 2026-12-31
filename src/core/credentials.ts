// Source credentials (Spec 071 G, FR-070–076; plan D7).
//
// One credential per source, machine-level. The source reads its own file,
// `~/.redlog/credentials/<source>.cred`, a single line that is the bearer value:
// `rlc1.<id>.<gen>.<secret>`. The receiver keeps only the registry,
// `~/.redlog/credentials/registry.json`: per credential the class, the kinds a
// plugin may write, the project a remote host is bound to, and per generation
// the SHA-256 of the secret and the handoff MAC key derived from it. The secret
// itself is never stored by the receiver, logged or written to an event.
//
// Every change to the registry holds `registry.lock` from its read to its
// write, so two writers (the app and, later, the CLI) cannot lose each other's
// changes, and replaces the whole file atomically, owner-only. Readers compare
// the file's text with the copy they parsed before each lookup, so a
// revocation is seen by the next request whoever wrote it.
//
// Spec 073's install ledger (`install-ledger.apply`, type `credential-file`) is
// not on main yet (073 T071). Until it is, the credential files are written
// here directly, as FR-072 allows; connecting the ledger is 073 T076.
//
// The operator's per-project token is not verified here. It stays in the
// project database (db/operators.ts) and keeps every capability; this module
// only writes its mirror, `~/.redlog/credentials/operator` (FR-078).
//
// FR-078's upgrade demotes a project's old token to `legacy`. That value is not
// of the `rlc1.` shape and is already in its holders' hands, so it is
// registered as it is: a `legacy` entry bound to that project, with the value's
// SHA-256 and no file (registerLegacyToken, verifyLegacyToken).

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { restrictToOwner, restrictToOwnerOnce } from './fs-acl'
import { BUILTIN_TERMINAL_TAG } from './kinds/types'
import { retryBusy, writePrivateFileAtomic } from './private-fs'

/** FR-071. A plugin's credential is `plugin:<id>`, a remote host's
 *  `remote:<name>`; the other classes have one credential each. */
export type SourceClass =
  | 'shell' | typeof BUILTIN_TERMINAL_TAG | 'http-proxy' | 'pcap-agent'
  | 'plugin' | 'remote' | 'agent-tools' | 'legacy'

const SINGLE_CLASSES: readonly SourceClass[] = ['shell', BUILTIN_TERMINAL_TAG, 'http-proxy', 'pcap-agent', 'agent-tools', 'legacy']
const NAMED_CLASSES: readonly SourceClass[] = ['plugin', 'remote']
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const KIND_RE = /^[a-z0-9_]{1,64}:[A-Za-z0-9_.*-]{0,64}$/

/** FR-075: the previous generation still authenticates a bearer for this long
 *  after a rotation. */
export const ROTATION_GRACE_MS = 10 * 60 * 1000

/** FR-075 (owner, 2026-12-25): how long after a rotation a handoff file observed
 *  before it is still accepted under the retired generation's MAC key. Longer
 *  than the bearer grace: a file can sit in the spool while the app is closed,
 *  and quarantining it after 10 minutes would lose a real capture. */
export const HANDOFF_MAC_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

const BEARER_PREFIX = 'rlc1'
const BEARER_RE = /^rlc1\.([A-Za-z0-9_-]{22})\.([1-9][0-9]{0,8})\.([A-Za-z0-9_-]{43})$/
const BEARER_MAX = 128
const MAC_LABEL = 'redlog-handoff-mac/1'
const HEX64_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{22}$/
const LEGACY_MAX = 256
const LOCK_STALE_MS = 10_000
const LOCK_WAIT_MS = 2_000

interface Generation {
  gen: number
  secret_sha256: string
  mac_key: string
  issued_at: number
  retired_at?: number
}

interface Entry {
  id: string
  producer: string
  class: SourceClass
  /** Plugin credentials only: the kinds its manifest `emits`. The other classes
   *  take their kinds from the kind registry's `writers` (FR-065). */
  kinds?: string[]
  /** Remote credentials: the one project they may write to. A demoted
   *  project token (`legacy`): the one project it authenticates against. */
  project?: string
  generations: Generation[]
  revoked_at?: number
}

interface Registry {
  v: 1
  credentials: Entry[]
}

/** What a verified bearer is. Carries no secret. */
export interface SourceCredential {
  id: string
  producer: string
  class: SourceClass
  generation: number
  kinds: readonly string[] | null
  project: string | null
}

export type BearerVerdict =
  | { ok: true; credential: SourceCredential }
  | { ok: false; reason: 'malformed' | 'invalid' | 'revoked' | 'retired' | 'registry-unreadable' }

function credentialsDir(): string {
  return path.join(os.homedir(), '.redlog', 'credentials')
}

function registryPath(): string {
  return path.join(credentialsDir(), 'registry.json')
}

function classOf(producer: string): SourceClass | null {
  if ((SINGLE_CLASSES as readonly string[]).includes(producer)) return producer as SourceClass
  const colon = producer.indexOf(':')
  if (colon < 0) return null
  const cls = producer.slice(0, colon)
  if (!(NAMED_CLASSES as readonly string[]).includes(cls)) return null
  // A plugin or remote name may not be a single class's name or look like a
  // remote's heartbeat name: heartbeats are told apart by name alone.
  const name = producer.slice(colon + 1)
  if (!NAME_RE.test(name) || (SINGLE_CLASSES as readonly string[]).includes(name) || name.startsWith('remote-')) return null
  return cls as SourceClass
}

/** Where a source finds its credential. `plugin:x` is `plugin.x.cred`: a colon
 *  is not a file name character on Windows, and no single-class name has a dot. */
export function credentialFilePath(producer: string): string {
  if (!classOf(producer)) throw new Error('not a source name')
  return path.join(credentialsDir(), `${producer.replace(':', '.')}.cred`)
}

function sha256(text: string): Buffer {
  return crypto.createHash('sha256').update(text, 'utf8').digest()
}

/** The handoff MAC key (plan D6): HMAC-SHA256 keyed with the secret, over a
 *  fixed label. The key is the secret's text as it appears in the credential
 *  file, so a shell helper, Python and .NET need no base64 decoder to agree. */
export function deriveMacKey(secret: string): Buffer {
  return crypto.createHmac('sha256', Buffer.from(secret, 'utf8')).update(MAC_LABEL, 'utf8').digest()
}

// ---------------------------------------------------------------------------
// The directory and the lock

/** `~/.redlog/credentials`, created owner-only. An existing one is checked:
 *  a symlink or another user's directory is refused, a wider mode is narrowed.
 *  On Windows the ACL is made owner-only and inheritable before any secret is
 *  written into it, so the temp files inherit it. */
function ensureDir(acl: 'always' | 'once' = 'always'): string {
  const dir = credentialsDir()
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 })
  try { fs.mkdirSync(dir, { mode: 0o700 }) } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  const st = fs.lstatSync(dir)
  if (!st.isDirectory()) throw new Error('the credentials directory is not a directory')
  if (process.platform === 'win32') {
    if (acl === 'once') restrictToOwnerOnce(dir, 'inheritable')
    else restrictToOwner(dir, 'inheritable')
  } else {
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error('the credentials directory belongs to another user')
    if ((st.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700)
  }
  return dir
}

/** ~/.redlog/credentials, made and narrowed as ensureDir('once') does: on
 *  Windows owner-only and inheritable, once per process. Throws when it could
 *  not be. The API writes ~/.redlog/api-token through a temp file made here,
 *  which inherits that ACL and keeps it across the rename. */
export function ensureCredentialsDir(): string {
  return ensureDir('once')
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Hold `registry.lock` around a read-modify-write. A lock older than
 *  LOCK_STALE_MS was left by a writer that died, and is taken over. */
function withRegistryLock<T>(fn: () => T): T {
  const lock = path.join(ensureDir(), 'registry.lock')
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx', 0o600))
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) { fs.rmSync(lock, { force: true }); continue }
      } catch { continue }
      if (Date.now() > deadline) throw new Error('the credential registry is locked by another writer')
      sleepSync(20)
    }
  }
  try {
    return fn()
  } finally {
    try { retryBusy(() => fs.rmSync(lock, { force: true })) } catch { /* taken over as stale */ }
  }
}

// ---------------------------------------------------------------------------
// Registry I/O

let cache: { text: string; registry: Registry } | null = null

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function isGeneration(value: unknown): value is Generation {
  if (!value || typeof value !== 'object') return false
  const g = value as Record<string, unknown>
  return Number.isSafeInteger(g.gen) && (g.gen as number) >= 1
    && typeof g.secret_sha256 === 'string' && HEX64_RE.test(g.secret_sha256)
    && typeof g.mac_key === 'string' && HEX64_RE.test(g.mac_key)
    && isTime(g.issued_at) && (g.retired_at === undefined || isTime(g.retired_at))
}

function isEntry(value: unknown): value is Entry {
  if (!value || typeof value !== 'object') return false
  const e = value as Record<string, unknown>
  if (typeof e.id !== 'string' || !ID_RE.test(e.id) || typeof e.producer !== 'string') return false
  const cls = classOf(e.producer)
  if (!cls || e.class !== cls) return false
  if (cls === 'plugin' ? !(Array.isArray(e.kinds) && e.kinds.length > 0 && e.kinds.every((k) => typeof k === 'string' && KIND_RE.test(k))) : e.kinds !== undefined) return false
  const projectOk = typeof e.project === 'string' && PROJECT_RE.test(e.project)
  if (cls === 'remote' ? !projectOk : cls === 'legacy' ? !(e.project === undefined || projectOk) : e.project !== undefined) return false
  if (e.revoked_at !== undefined && !isTime(e.revoked_at)) return false
  if (!Array.isArray(e.generations) || e.generations.length === 0 || !e.generations.every(isGeneration)) return false
  return new Set(e.generations.map((g) => (g as Generation).gen)).size === e.generations.length
}

/** The registry as it is on disk. A missing file is an empty registry; a file
 *  in any other shape throws, so that no write replaces it with less. The
 *  error never quotes the file: it holds MAC keys. */
function readRegistry(): Registry {
  let text: string
  try { text = fs.readFileSync(registryPath(), 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') { cache = null; return { v: 1, credentials: [] } }
    throw new Error('the credential registry could not be read')
  }
  if (cache && cache.text === text) return cache.registry
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('the credential registry is not valid JSON') }
  const p = parsed as Partial<Registry> | null
  const valid = !!p && typeof p === 'object' && p.v === 1 && Array.isArray(p.credentials) && p.credentials.every(isEntry)
    && new Set(p.credentials.map((e) => e.id)).size === p.credentials.length
    && new Set(p.credentials.filter((e) => e.revoked_at === undefined).map(liveKey)).size
      === p.credentials.filter((e) => e.revoked_at === undefined).length
  if (!valid) throw new Error('the credential registry is not in a known format')
  cache = { text, registry: parsed as Registry }
  return cache.registry
}

function writePrivate(file: string, text: string): void {
  writePrivateFileAtomic(file, text)
  if (process.platform === 'win32') restrictToOwner(file)
}

function writeRegistry(registry: Registry): void {
  ensureDir()
  writePrivate(registryPath(), `${JSON.stringify(registry, null, 2)}\n`)
  cache = null
}

/** Write the registry, then the source's file. An error writing the file puts
 *  the registry back. A crash between the two leaves the source with the
 *  previous generation, which keeps working for the rotation grace only; the
 *  app's start (T044) re-issues a source whose file does not match. */
function commit(before: Registry, after: Registry, producer: string, bearer: string): void {
  writeRegistry(after)
  try {
    writePrivate(credentialFilePath(producer), `${bearer}\n`)
  } catch (e) {
    try { writeRegistry(before) } catch { /* the throw below reports the original failure */ }
    throw e
  }
}

/** One live credential per producer; a demoted project token is one per
 *  project, apart from the machine-level `legacy` credential. */
function liveKey(e: Entry): string {
  return e.class === 'legacy' && e.project !== undefined ? `legacy@${e.project}` : e.producer
}

function activeEntry(registry: Registry, producer: string): Entry | undefined {
  return registry.credentials.find((e) => liveKey(e) === producer && e.revoked_at === undefined)
}

function projectLegacy(registry: Registry, project: string): Entry | undefined {
  return registry.credentials.find((e) => e.class === 'legacy' && e.project === project && e.revoked_at === undefined)
}

function newGeneration(id: string, gen: number, now: number): { generation: Generation; bearer: string } {
  const secret = crypto.randomBytes(32).toString('base64url')
  return {
    generation: { gen, secret_sha256: sha256(secret).toString('hex'), mac_key: deriveMacKey(secret).toString('hex'), issued_at: now },
    bearer: `${BEARER_PREFIX}.${id}.${gen}.${secret}`
  }
}

function currentGeneration(entry: Entry): Generation {
  return entry.generations.reduce((a, b) => (b.gen > a.gen ? b : a))
}

// ---------------------------------------------------------------------------
// Issue, rotate, revoke

export interface IssueOptions {
  /** A single-class name such as `shell`, or `plugin:<id>`, `remote:<name>`. */
  producer: string
  /** Required for a plugin (its manifest `emits`), refused for every other class. */
  kinds?: readonly string[]
  /** Required for a remote host, refused for every other class. */
  project?: string
  now?: number
}

/** Issue a source its first credential and write its file. A source that already
 *  holds a live credential is refused: rotate it instead. After a revocation the
 *  source gets a new id. */
export function issueCredential(opts: IssueOptions): SourceCredential {
  const cls = classOf(opts.producer)
  if (!cls) throw new Error('not a source name')
  if (cls === 'plugin') {
    if (!opts.kinds?.length || !opts.kinds.every((k) => typeof k === 'string' && KIND_RE.test(k))) {
      throw new Error('a plugin credential needs the kinds its manifest emits')
    }
  } else if (opts.kinds !== undefined) {
    throw new Error(`a ${cls} credential takes its kinds from the kind registry`)
  }
  if (cls === 'remote') {
    if (typeof opts.project !== 'string' || !PROJECT_RE.test(opts.project)) throw new Error('a remote credential is bound to one project')
  } else if (opts.project !== undefined) {
    throw new Error(`a ${cls} credential is not bound to a project`)
  }
  const now = opts.now ?? Date.now()
  return withRegistryLock(() => {
    const before = readRegistry()
    if (activeEntry(before, opts.producer)) throw new Error(`${opts.producer} already holds a credential; rotate it`)
    const id = crypto.randomBytes(16).toString('base64url')
    const { generation, bearer } = newGeneration(id, 1, now)
    const entry: Entry = {
      id, producer: opts.producer, class: cls,
      ...(cls === 'plugin' ? { kinds: [...new Set(opts.kinds)] } : {}),
      ...(cls === 'remote' ? { project: opts.project } : {}),
      generations: [generation]
    }
    const after = structuredClone(before)
    after.credentials.push(entry)
    commit(before, after, opts.producer, bearer)
    return describe(entry, generation.gen)
  })
}

/** FR-075: a new generation replaces the file. The one before it keeps
 *  authenticating a bearer for ROTATION_GRACE_MS from now; any older one does
 *  not, so rotating twice does not extend the first. */
export function rotateCredential(producer: string, now = Date.now()): SourceCredential {
  return withRegistryLock(() => {
    const before = readRegistry()
    const after = structuredClone(before)
    const entry = activeEntry(after, producer)
    if (!entry) throw new Error(`${producer} holds no credential to rotate`)
    const current = currentGeneration(entry)
    current.retired_at = now
    const { generation, bearer } = newGeneration(entry.id, current.gen + 1, now)
    entry.generations.push(generation)
    commit(before, after, producer, bearer)
    return describe(entry, generation.gen)
  })
}

/** FR-076: takes effect on the next request. The source's file is removed; the
 *  registry keeps the entry so later arrivals can be counted as
 *  `credential-revoked`. False when there was nothing live to revoke. */
export function revokeCredential(producer: string, now = Date.now()): boolean {
  return withRegistryLock(() => {
    const after = structuredClone(readRegistry())
    const entry = activeEntry(after, producer)
    if (!entry) return false
    entry.revoked_at = now
    writeRegistry(after)
    try { fs.rmSync(credentialFilePath(producer), { force: true }) } catch { /* the registry already refuses it */ }
    return true
  })
}

/** C3.2 token rotation: a project's demoted token from before the upgrade
 *  (registerLegacyToken) stops being accepted, from the next request on. A
 *  rotation is for a token that may have leaked, and the legacy value is an
 *  older copy of the same secret, so it goes too (owner, 2026-12-26, option A).
 *  This is the only step of a rotation that touches it. The entry stays, as a
 *  revoked one, so the project is not upgraded again. Returns how many were
 *  revoked; 0 when the project has none. Throws when the registry cannot be
 *  read or written. */
export function revokeProjectLegacy(project: string, now = Date.now()): number {
  if (!PROJECT_RE.test(project)) throw new Error('not a project id')
  return withRegistryLock(() => {
    const before = readRegistry()
    const after = structuredClone(before)
    let revoked = 0
    for (const e of after.credentials) {
      if (e.class !== 'legacy' || e.project !== project || e.revoked_at !== undefined) continue
      e.revoked_at = now
      revoked++
    }
    if (revoked) writeRegistry(after)
    return revoked
  })
}

// ---------------------------------------------------------------------------
// The upgrade (FR-078)

/** Register a project's old token as `legacy`, bound to that project: it keeps
 *  appending, and no longer reads, controls or exports. No file is written; the
 *  holders already have the value. A project that already has one keeps it, and
 *  the answer says whether the value given is that one. */
export function registerLegacyToken(value: string, project: string, now = Date.now()): { registered: boolean; matches: boolean } {
  if (!PROJECT_RE.test(project)) throw new Error('not a project id')
  if (!value || value.length > LEGACY_MAX || looksLikeSourceBearer(value) || value.startsWith('rlo1.')) throw new Error('not a project token from before the upgrade')
  return withRegistryLock(() => {
    const before = readRegistry()
    const existing = projectLegacy(before, project)
    if (existing) return { registered: false, matches: crypto.timingSafeEqual(sha256(value), Buffer.from(currentGeneration(existing).secret_sha256, 'hex')) }
    const after = structuredClone(before)
    after.credentials.push({
      id: crypto.randomBytes(16).toString('base64url'),
      producer: 'legacy', class: 'legacy', project,
      generations: [{ gen: 1, secret_sha256: sha256(value).toString('hex'), mac_key: deriveMacKey(value).toString('hex'), issued_at: now }]
    })
    writeRegistry(after)
    return { registered: true, matches: true }
  })
}

/** FR-078: the operator credential's mirror, for the CLI and the hooks once
 *  they read it (T044, T047). The value is the open project's operator token. */
export function writeOperatorMirror(token: string): void {
  // The directory is checked on every call (owner, mode, not a link); on
  // Windows its inheritable owner-only ACL is set once per process
  // (test/acl-lifecycle-count.test.ts), and the file, made in it and renamed
  // over the old one, inherits it.
  const file = path.join(ensureDir('once'), 'operator')
  const text = `${token}\n`
  try {
    const st = fs.lstatSync(file)
    if (st.isFile() && (process.platform === 'win32' || (st.mode & 0o077) === 0) && fs.readFileSync(file, 'utf8') === text) return
  } catch { /* missing: written below */ }
  writePrivateFileAtomic(file, text)
}

// ---------------------------------------------------------------------------
// Verification

function describe(entry: Entry, gen: number): SourceCredential {
  return {
    id: entry.id, producer: entry.producer, class: entry.class, generation: gen,
    kinds: entry.kinds ? [...entry.kinds] : null,
    project: entry.project ?? null
  }
}

const DUMMY_DIGEST = Buffer.alloc(32)

/** Is this an `Authorization: Bearer` value of a source credential's shape?
 *  Anything else is not a source credential (the operator token is 64 hex). */
export function looksLikeSourceBearer(value: string): boolean {
  return value.startsWith(`${BEARER_PREFIX}.`)
}

/** Check a bearer value against the registry. The secret is compared by its
 *  SHA-256 in constant time, also when the id or generation is unknown, and an
 *  unknown id, an unknown generation and a wrong secret all answer `invalid`. */
export function verifyBearer(value: string, now = Date.now()): BearerVerdict {
  if (value.length > BEARER_MAX) return { ok: false, reason: 'malformed' }
  const m = BEARER_RE.exec(value)
  if (!m) return { ok: false, reason: 'malformed' }
  const [, id, genText, secret] = m
  const gen = Number(genText)
  let registry: Registry
  try { registry = readRegistry() } catch { return { ok: false, reason: 'registry-unreadable' } }
  const entry = registry.credentials.find((e) => e.id === id)
  const generation = entry?.generations.find((g) => g.gen === gen)
  const stored = generation ? Buffer.from(generation.secret_sha256, 'hex') : DUMMY_DIGEST
  const match = crypto.timingSafeEqual(sha256(secret), stored)
  if (!entry || !generation || !match) return { ok: false, reason: 'invalid' }
  if (entry.revoked_at !== undefined) return { ok: false, reason: 'revoked' }
  const current = currentGeneration(entry)
  if (generation.gen !== current.gen) {
    // Only the generation just before the current one, only from its
    // retirement on: a clock set back does not stretch the grace.
    const inGrace = generation.gen === current.gen - 1 && generation.retired_at !== undefined
      && now >= generation.retired_at && now < generation.retired_at + ROTATION_GRACE_MS
    if (!inGrace) return { ok: false, reason: 'retired' }
  }
  return { ok: true, credential: describe(entry, generation.gen) }
}

/** A demoted token of the open project (registerLegacyToken). Only that
 *  project's entry counts, compared in constant time. Null for anything else,
 *  a revoked one included. */
export function verifyLegacyToken(value: string, project: string): SourceCredential | null {
  if (!value || value.length > LEGACY_MAX || looksLikeSourceBearer(value)) return null
  let registry: Registry
  try { registry = readRegistry() } catch { return null }
  const digest = sha256(value)
  let found: Entry | null = null
  for (const e of registry.credentials) {
    if (e.class !== 'legacy' || e.project !== project) continue
    const match = crypto.timingSafeEqual(digest, Buffer.from(currentGeneration(e).secret_sha256, 'hex'))
    if (match && e.revoked_at === undefined) found = e
  }
  return found ? describe(found, currentGeneration(found).gen) : null
}

/** FR-075: the MAC key that authenticates a handoff file written under this
 *  credential and generation. A retired generation still counts for a file
 *  observed while it was current, and only until HANDOFF_MAC_WINDOW_MS after
 *  its retirement, measured by the receiver's clock; a revoked credential
 *  counts for none.
 *
 *  `observedAt` must be a time the receiver establishes (when it first saw the
 *  file), not one the file states: a stated time would let a leaked old secret
 *  backdate files. */
export function handoffMacKey(id: string, gen: number, observedAt: number, now = Date.now()): Buffer | null {
  let registry: Registry
  try { registry = readRegistry() } catch { return null }
  const entry = registry.credentials.find((e) => e.id === id)
  if (!entry || entry.revoked_at !== undefined) return null
  // A demoted project token signs nothing: it writes through the old door only.
  if (entry.class === 'legacy' && entry.project !== undefined) return null
  const generation = entry.generations.find((g) => g.gen === gen)
  if (!generation || observedAt < generation.issued_at || observedAt > now) return null
  // A generation that is not the current one is retired; one without a
  // retirement time is a registry nobody here wrote, and counts for nothing.
  if (generation.gen !== currentGeneration(entry).gen && generation.retired_at === undefined) return null
  if (generation.retired_at !== undefined) {
    if (!(observedAt < generation.retired_at)) return null
    // From the rotation on only: a clock set back before it does not let an
    // old secret sign files again (verifyBearer's grace, the same rule).
    if (!(now >= generation.retired_at && now < generation.retired_at + HANDOFF_MAC_WINDOW_MS)) return null
  }
  return Buffer.from(generation.mac_key, 'hex')
}
