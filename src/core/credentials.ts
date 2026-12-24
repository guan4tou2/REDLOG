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
// Only the app writes the registry. Every write replaces the whole file
// atomically, owner-only. Readers stat the file before each lookup, so a
// revocation is seen by the next request even if it was written by another
// copy of this module.
//
// Spec 073's install ledger (`install-ledger.apply`, type `credential-file`) is
// not on main yet (073 T071). Until it is, the credential files are written
// here directly, as FR-072 allows; connecting the ledger is 073 T076.
//
// The operator's per-project token is not handled here. It stays in the
// project database (db/operators.ts) and keeps every capability.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { restrictToOwner } from './fs-acl'
import { mkdirPrivate, writePrivateFileAtomic } from './private-fs'

/** FR-071. A plugin's credential is `plugin:<id>`, a remote host's
 *  `remote:<name>`; the other classes have one credential each. */
export type SourceClass =
  | 'shell' | 'builtin-terminal' | 'http-proxy' | 'pcap-agent'
  | 'plugin' | 'remote' | 'agent-tools' | 'legacy'

const SINGLE_CLASSES: readonly SourceClass[] = ['shell', 'builtin-terminal', 'http-proxy', 'pcap-agent', 'agent-tools', 'legacy']
const NAMED_CLASSES: readonly SourceClass[] = ['plugin', 'remote']
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** FR-075: the previous generation still authenticates a bearer for this long
 *  after a rotation. */
export const ROTATION_GRACE_MS = 10 * 60 * 1000

const BEARER_PREFIX = 'rlc1'
const BEARER_RE = /^rlc1\.([A-Za-z0-9_-]{22})\.([1-9][0-9]{0,8})\.([A-Za-z0-9_-]{43})$/
const BEARER_MAX = 128
const MAC_LABEL = 'redlog-handoff-mac/1'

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
  /** Remote credentials only: the one project they may write to. */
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
  return NAME_RE.test(producer.slice(colon + 1)) ? cls as SourceClass : null
}

/** Where a source finds its credential. `plugin:x` is `plugin.x.cred`: a colon
 *  is not a file name character on Windows, and no single-class name has a dot. */
export function credentialFilePath(producer: string): string {
  if (!classOf(producer)) throw new Error(`not a source name: ${JSON.stringify(producer)}`)
  return path.join(credentialsDir(), `${producer.replace(':', '.')}.cred`)
}

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

/** The handoff MAC key (plan D6): HMAC-SHA256 keyed with the secret, over a
 *  fixed label. The key is the secret's text as it appears in the credential
 *  file, so a shell helper, Python and .NET need no base64 decoder to agree. */
export function deriveMacKey(secret: string): Buffer {
  return crypto.createHmac('sha256', Buffer.from(secret, 'utf8')).update(MAC_LABEL, 'utf8').digest()
}

// ---------------------------------------------------------------------------
// Registry I/O

let cache: { key: string; registry: Registry } | null = null

function statKey(file: string): string | null {
  try {
    const st = fs.statSync(file)
    return `${file}\0${st.ino}\0${st.size}\0${st.mtimeMs}\0${st.ctimeMs}`
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

function isEntry(value: unknown): value is Entry {
  if (!value || typeof value !== 'object') return false
  const e = value as Record<string, unknown>
  return typeof e.id === 'string' && typeof e.producer === 'string' && typeof e.class === 'string'
    && classOf(e.producer) === e.class && Array.isArray(e.generations)
    && e.generations.every((g) => !!g && typeof g === 'object'
      && Number.isSafeInteger((g as Generation).gen) && typeof (g as Generation).secret_sha256 === 'string'
      && typeof (g as Generation).mac_key === 'string')
}

/** The registry as it is on disk. A missing file is an empty registry; a file
 *  that does not parse throws, so that no write replaces it with less. */
function readRegistry(): Registry {
  const file = registryPath()
  const key = statKey(file)
  if (key === null) { cache = null; return { v: 1, credentials: [] } }
  if (cache && cache.key === key) return cache.registry
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
  const p = parsed as Partial<Registry> | null
  if (!p || p.v !== 1 || !Array.isArray(p.credentials) || !p.credentials.every(isEntry)) {
    throw new Error('credential registry is not in a known format')
  }
  const registry = parsed as Registry
  cache = { key, registry }
  return registry
}

function writeRegistry(registry: Registry): void {
  mkdirPrivate(credentialsDir())
  const file = registryPath()
  writePrivateFileAtomic(file, `${JSON.stringify(registry, null, 2)}\n`)
  if (process.platform === 'win32') { try { restrictToOwner(file) } catch { /* best effort, as for api-token */ } }
  cache = null
}

function writeCredentialFile(producer: string, bearer: string): void {
  mkdirPrivate(credentialsDir())
  const file = credentialFilePath(producer)
  writePrivateFileAtomic(file, `${bearer}\n`)
  if (process.platform === 'win32') { try { restrictToOwner(file) } catch { /* best effort, as for api-token */ } }
}

/** Write the registry, then the source's file. A failure on the file puts the
 *  registry back, so the two never disagree about the current generation. */
function commit(before: Registry, after: Registry, producer: string, bearer: string): void {
  writeRegistry(after)
  try {
    writeCredentialFile(producer, bearer)
  } catch (e) {
    try { writeRegistry(before) } catch { /* the throw below reports the original failure */ }
    throw e
  }
}

function clone(registry: Registry): Registry {
  return JSON.parse(JSON.stringify(registry)) as Registry
}

function activeEntry(registry: Registry, producer: string): Entry | undefined {
  return registry.credentials.find((e) => e.producer === producer && e.revoked_at === undefined)
}

function newGeneration(id: string, gen: number, now: number): { generation: Generation; bearer: string } {
  const secret = crypto.randomBytes(32).toString('base64url')
  return {
    generation: { gen, secret_sha256: sha256Hex(secret), mac_key: deriveMacKey(secret).toString('hex'), issued_at: now },
    bearer: `${BEARER_PREFIX}.${id}.${gen}.${secret}`
  }
}

function currentGeneration(entry: Entry): Generation {
  return entry.generations.reduce((a, b) => (b.gen > a.gen ? b : a))
}

// ---------------------------------------------------------------------------
// Issue, rotate, revoke

export interface IssueOptions {
  /** `shell`, `builtin-terminal`, … or `plugin:<id>`, `remote:<name>`. */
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
  if (!cls) throw new Error(`not a source name: ${JSON.stringify(opts.producer)}`)
  if (cls === 'plugin') {
    if (!opts.kinds?.length || !opts.kinds.every((k) => typeof k === 'string' && k.length > 0 && k.length <= 128)) {
      throw new Error('a plugin credential needs the kinds its manifest emits')
    }
  } else if (opts.kinds !== undefined) {
    throw new Error(`a ${cls} credential takes its kinds from the kind registry`)
  }
  if (cls === 'remote') {
    if (typeof opts.project !== 'string' || !opts.project) throw new Error('a remote credential is bound to one project')
  } else if (opts.project !== undefined) {
    throw new Error(`a ${cls} credential is not bound to a project`)
  }
  const now = opts.now ?? Date.now()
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
  const after = clone(before)
  after.credentials.push(entry)
  commit(before, after, opts.producer, bearer)
  return describe(entry, generation.gen)
}

/** FR-075: a new generation replaces the file. The one before it keeps
 *  authenticating a bearer for ROTATION_GRACE_MS from now; any older one does
 *  not, so rotating twice does not extend the first. */
export function rotateCredential(producer: string, now = Date.now()): SourceCredential {
  const before = readRegistry()
  const after = clone(before)
  const entry = activeEntry(after, producer)
  if (!entry) throw new Error(`${producer} holds no credential to rotate`)
  const current = currentGeneration(entry)
  current.retired_at = now
  const { generation, bearer } = newGeneration(entry.id, current.gen + 1, now)
  entry.generations.push(generation)
  commit(before, after, producer, bearer)
  return describe(entry, generation.gen)
}

/** FR-076: takes effect on the next request. The source's file is removed; the
 *  registry keeps the entry so later arrivals can be counted as
 *  `credential-revoked`. False when there was nothing live to revoke. */
export function revokeCredential(producer: string, now = Date.now()): boolean {
  const before = readRegistry()
  const after = clone(before)
  const entry = activeEntry(after, producer)
  if (!entry) return false
  entry.revoked_at = now
  writeRegistry(after)
  try { fs.rmSync(credentialFilePath(producer), { force: true }) } catch { /* the registry already refuses it */ }
  return true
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

function sameDigest(secret: string, storedHex: string): boolean {
  const actual = crypto.createHash('sha256').update(secret, 'utf8').digest()
  const stored = Buffer.from(storedHex, 'hex')
  return stored.length === actual.length && crypto.timingSafeEqual(actual, stored)
}

/** Is this an `Authorization: Bearer` value of a source credential's shape?
 *  Anything else is not a source credential (the operator token is 64 hex). */
export function looksLikeSourceBearer(value: string): boolean {
  return value.startsWith(`${BEARER_PREFIX}.`)
}

/** Check a bearer value against the registry. The secret is compared by its
 *  SHA-256 in constant time; an unknown id, an unknown generation and a wrong
 *  secret answer the same `invalid`. */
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
  if (!entry || !generation || !sameDigest(secret, generation.secret_sha256)) return { ok: false, reason: 'invalid' }
  if (entry.revoked_at !== undefined) return { ok: false, reason: 'revoked' }
  const current = currentGeneration(entry)
  if (generation.gen !== current.gen) {
    const inGrace = generation.gen === current.gen - 1
      && generation.retired_at !== undefined && now < generation.retired_at + ROTATION_GRACE_MS
    if (!inGrace) return { ok: false, reason: 'retired' }
  }
  return { ok: true, credential: describe(entry, generation.gen) }
}

/** FR-075: the MAC key that authenticates a handoff file written under this
 *  credential and generation. A retired generation still counts for a file
 *  observed before it was retired; a revoked credential counts for none. */
export function handoffMacKey(id: string, gen: number, observedAt: number): Buffer | null {
  let registry: Registry
  try { registry = readRegistry() } catch { return null }
  const entry = registry.credentials.find((e) => e.id === id)
  if (!entry || entry.revoked_at !== undefined) return null
  const generation = entry.generations.find((g) => g.gen === gen)
  if (!generation) return null
  if (generation.retired_at !== undefined && !(observedAt < generation.retired_at)) return null
  return Buffer.from(generation.mac_key, 'hex')
}
