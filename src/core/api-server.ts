import http from 'http'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'crypto'
import { isOwnWrite, markOwnWrite, restrictToOwner } from './fs-acl'
import { appendRefusal, isExternalEventAllowed, mayWriteKind } from './external-event-policy'
import { externalMarkerCategory } from './marker-category'
import { mkdirPrivate, writePrivateFileAtomic } from './private-fs'
import { markRestoredTokenIssued, restoredTokenPending } from './project-backup'
import { ensureCredentialsDir, looksLikeSourceBearer, registerLegacyToken, revokeProjectLegacy, verifyBearer, verifyLegacyToken, writeOperatorMirror, type SourceClass, type SourceCredential } from './credentials'
import type { KindTag } from './kinds/types'
import { queryEvents, queryEventById, queryBuiltinTerminalSessionStart, queryBuiltinTerminalSessionEnd, queryCommandRowsOfRecording, queryPreviousBuiltinCommandEndAt, getEventCount, executeEventQuery, PAUSE_EXEMPT_AGENT_TYPES } from './db/events'
import { withoutRowId } from './db/event-types'
import { parseQuery } from './query/contract'
import { decodeCursor, toQueryPage } from './query-page'
import { kindTagOf } from './kinds/tag'
import {
  ensurePrimaryOperator,
  resolveOperatorByToken,
  listOperators,
  generateToken,
  getPrimaryOperator,
  updateOperatorToken,
  type Operator
} from './db/operators'
import { eventBus } from './event-bus'
import { detectCredentialUse } from './credential-detector'
import { extractTargetWithProvenance } from './target-extractor'
import { detectCleanup, detectFileTransfer } from './technique-tagger'
import { tagCommand } from './command-tagger'
import { anchorNow, listAnchors, verifyLatestAnchor, verifyChainFullAsync, getAnchorById, buildOtsBundle, upgradeAnchor, upgradeAllPending } from './chain-anchor'
import { getChainLength } from './evidence-chain'
import { readCastSlice, readCastRange, type CastSlice } from './cast-slice'
import { kindOf } from './kinds/registry'
import { getNtpOffsetMs, getLastNtpQuery } from './clock'
import { redact, getRules } from './redaction'
import { loadConfig, snapshotScope } from './config'
import { exportScopePolicy } from './export-config'
import { exportBundle } from './bundle-export'
import { observeEffectiveScope } from './scope-version'
import type { DirectBundleExporter } from './export-direct-bundle'
import { writeApiHar, type ApiHarExporter } from './har-export-stream'
import type { EventQueryRequest, EventQueryResult } from './db/event-queries'
import { parseVerifyReport, type HttpVerifyReport } from './http-verify'
import { sealExportedFile } from './export-file-seal'
import { fileDeliveryMask } from './delivery/file-mask'
import { deliver } from './delivery/deliver'
import type { ScopeBasis } from './delivery/deliver'
import { collectDelivery, requestForRows } from './delivery/read-answer'
import { eventIdsReferencingBody } from './http-body-index'
import { getCaptureHealth, getCaptureError, noteDbError } from './capture-health'
import { resolveIncomingCauses, noteStartEvent } from './causes-resolver'
import { committedEventOf, END_SETTLE_MS, ingest, START_SKEW_MS, terminalReadCaughtUp, type LootDetectorLike } from './ingest'
import { EVENT_NESTING_CEILING, NESTED_TOO_DEEP } from './ingest/depth'
import { CEILING_TEXT, flushNestingRefusals, noteNestingRefusal } from './ingest/nesting-ceiling'
import { LEGACY_API, withEntrance } from './ingest/stamp'
import { DEFAULT_ARTIFACT_MAX_BYTES, type AddArtifactError } from './artifacts'
import { addArtifactRow } from './artifact-row'
import { bodyTargetId } from './ingest/body-target'
import { isInsideDir } from './paths'
import { getProjectDir } from './db/index'
import { BODY_REF_FIELDS, extractBodyToSidecar, readBodyForDelivery as readHttpBody, type BodyRef } from './http-body-store'
import { parseJsonObjectBody, parseRecordingAction, parseLimitParam, parseTimeParam, API_LIMITS, LOOT_SCAN_MAX_CHARS } from './api-request'
import { resolveContainedFile } from './contained-file'
import { MARKER_TITLE_MAX, MARKER_NOTES_MAX, capMarkerText } from './marker-text'
import { DEFAULT_API_PORT, isApiPort } from './api-prefs'

let appVersion = 'dev'
export function setAppVersion(v: string): void { appVersion = v }

const TOKEN_PATH = path.join(os.homedir(), '.redlog', 'api-token')
const PORT_PATH = path.join(os.homedir(), '.redlog', 'api-port')

let server: http.Server | null = null
let primaryToken = ''
let listeningPort = DEFAULT_API_PORT
// Set by configureApi at every open, before onApiProjectOpen lets a request
// through. Empty until then: a write that named it with no database bound is
// refused as `no-project` (ingest/stamp.ts engagementForWrite).
let engagementId = ''
let projectOpen = false

let primaryOperatorId = ''
let primaryOperatorName = ''

let configLoaderRef: { getConfig: () => unknown; getTargets: () => string[] } | null = null

// The loot scan endpoint is the only use here.
let lootDetectorRef: Pick<LootDetectorLike, 'scan'> | null = null
let screenshotAgentRef: { captureNow: (trigger: string) => Promise<string | null> } | null = null

/** Duck-typed slice of AlertRuntime the api-server needs. Kept minimal so
 *  core doesn't have to import the runtime class (which would drag main
 *  services into core). main/index.ts hands the real runtime in via
 *  configureApi; from here it's just an object with these three methods. */
interface AlertRuntimeSlice {
  ipStatus(): unknown
  scopeObservationCount(): number
  dispatchTargetHit(input: {
    target: string
    source: 'shell' | 'dns' | 'http' | 'scanner' | 'agent_tool'
    action: string
    sourceEventId?: string | null
  }): void
}
let alertRuntimeRef: AlertRuntimeSlice | null = null

/** Where the mitmproxy addon's capture checks go (#220). Main forwards them
 *  to the renderer; nothing here writes them to the record. */
let httpVerifySinkRef: ((report: HttpVerifyReport) => void) | null = null
/** #695: main runs the bundle's scans in its export worker. Without one (CLI,
 *  tests) the bundle is built in-process. */
let bundleExporterRef: DirectBundleExporter | null = null
let harExporterRef: ApiHarExporter | null = null
/** GET /api/events/search in the query worker (Spec 074 T030), as the app's
 *  search makes it. Without one (CLI, tests) the search runs here. */
let eventSearchRef: ((request: EventQueryRequest) => Promise<EventQueryResult>) | null = null

/** Shape a scope-check signal from an incoming event by (agentType, subtype).
 *  Returns null when the event doesn't carry a checkable target — most
 *  agent types don't (marker, session_start, capture_health, …), and even
 *  within a checkable type only certain subtypes matter (dns_query but not
 *  dns_response; command_start but not command_end). Keeping the mapping
 *  in one function means adding a new source is a one-line edit here, not
 *  a hunt through the dispatch site. */
/** v0.9.6 (T2): lets main wire terminal-manager's live cast position in
 *  without core importing main. Same shape as setPluginHost / the tailer
 *  contribution sink. */
type CastProbe = (terminalId: string) => { castPath: string; offset: number; truncated: boolean } | null
let castProbe: CastProbe | null = null
export function setCastProbe(fn: CastProbe | null): void { castProbe = fn }

// Byte offset in the session cast at each command_start, keyed by terminalId.
// Bounded by the number of live terminals, and overwritten per command, so it
// needs no eviction beyond dropping the key when the pair completes.
const castOffsetAtStart = new Map<string, number>()

// Main's test-hooks decision, handed in rather than read here: core runs
// outside Electron too (CLI, tests) and has no build variant of its own.
let testHooksEnabled = false

const ARTIFACT_PATH_MAX = 4096
const ARTIFACT_TERMINAL_MAX = 200
const ARTIFACT_FAILURES: Record<AddArtifactError, { status: number; text: string }> = {
  'not-a-file': { status: 400, text: 'not a regular file' },
  unreadable: { status: 400, text: 'the file could not be read' },
  empty: { status: 400, text: 'the file is empty' },
  'too-large': { status: 413, text: `the file is larger than ${DEFAULT_ARTIFACT_MAX_BYTES / (1024 * 1024)} MiB` },
  'no-space': { status: 507, text: 'no space left in the project folder' },
  'copy-failed': { status: 500, text: 'the file could not be copied' }
}

export function configureApi(opts: {
  engagementId: string
  operatorId: string
  operatorName?: string
  /** e2e fixture routes (`/api/events/seed`). Kept as it was when omitted; off until set. */
  testHooks?: boolean
  configLoader?: typeof configLoaderRef
  lootDetector?: typeof lootDetectorRef
  screenshotAgent?: typeof screenshotAgentRef
  alertRuntime?: AlertRuntimeSlice
  httpVerifySink?: typeof httpVerifySinkRef
  bundleExporter?: typeof bundleExporterRef
  /** GET /api/export/har in the export worker; without it the HAR is written here. */
  harExporter?: typeof harExporterRef
  /** GET /api/events/search in the query worker; null runs it here again. */
  eventSearch?: typeof eventSearchRef
}): void {
  engagementId = opts.engagementId
  primaryOperatorId = opts.operatorId
  if (opts.operatorName) primaryOperatorName = opts.operatorName
  if (opts.testHooks !== undefined) testHooksEnabled = opts.testHooks
  if (opts.configLoader) configLoaderRef = opts.configLoader
  if (opts.lootDetector) lootDetectorRef = opts.lootDetector
  if (opts.screenshotAgent) screenshotAgentRef = opts.screenshotAgent
  if (opts.alertRuntime) alertRuntimeRef = opts.alertRuntime
  if (opts.httpVerifySink) httpVerifySinkRef = opts.httpVerifySink
  if (opts.bundleExporter) bundleExporterRef = opts.bundleExporter
  if (opts.harExporter) harExporterRef = opts.harExporter
  if (opts.eventSearch !== undefined) eventSearchRef = opts.eventSearch
}

/** Settings changed the operator while the project stays open. The token is
 *  the project's and keeps working; what arrives with it is the new
 *  operator's from now on. With no project open, the next open applies it.
 *  False, with nothing changed, when the id is another live operator's. */
export function setPrimaryOperator(id: string, name: string): boolean {
  if (projectOpen) {
    try { ensurePrimaryOperator(id, name || primaryOperatorName, primaryToken) } catch (error) {
      console.error('[api] operator not changed:', (error as Error).message)
      return false
    }
  }
  primaryOperatorId = id
  if (name) primaryOperatorName = name
  return true
}

function writePrimaryToken(): string {
  const token = generateToken()
  writeMachineToken(token)
  mirrorOperatorToken(token)
  primaryToken = token
  return token
}

/** A project's operator token minted since the FR-078 upgrade. The prefix only
 *  marks the project as upgraded; the token is still looked up by its hash in
 *  the project database, and is not of a source credential's `rlc1.` shape. */
const OPERATOR_PREFIX = 'rlo1.'
function newOperatorToken(): string {
  return `${OPERATOR_PREFIX}${generateToken()}`
}

/** FR-078: the operator credential's new home. `~/.redlog/api-token` keeps the
 *  same value until T044 gives the hooks their own credentials (owner,
 *  2026-12-25, option B), so a failure here costs nothing today. */
function mirrorOperatorToken(token: string): void {
  try { writeOperatorMirror(token) } catch (e) { console.error('[api] the operator credential was not mirrored:', (e as Error).message) }
}

/** POSIX: an existing ~/.redlog wider than 0700, made before mkdirPrivate set
 *  the mode or widened since, goes back to 0700. Opened without following a
 *  link and changed through that handle, so what is checked is what is
 *  changed; a link or a folder of another user is left alone. Windows: left
 *  as it is. ~/.redlog holds the projects, and an inheritable owner-only ACL
 *  on it would be re-applied to every project's files and take the access
 *  SYSTEM-run backup and endpoint tools have. */
function tightenMachineDir(): void {
  const dir = path.dirname(TOKEN_PATH)
  mkdirPrivate(dir)
  if (process.platform === 'win32') return
  let fd: number | null = null
  try {
    fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW)
    const st = fs.fstatSync(fd)
    const mine = typeof process.getuid !== 'function' || st.uid === process.getuid()
    if (st.isDirectory() && mine && (st.mode & 0o077) !== 0) fs.fchmodSync(fd, 0o700)
  } catch (e) {
    console.error('[api] ~/.redlog was not set to 0700:', (e as Error).message)
  } finally {
    if (fd !== null) { try { fs.closeSync(fd) } catch { /* nothing left to do */ } }
  }
}

/** ~/.redlog/api-token, which the hooks and the CLI read on every call.
 *  Replaced whole on every OS (a reader sees the old token or the new one,
 *  never part of one); on POSIX it is 0600 every time.
 *
 *  The temp file is made in ~/.redlog/credentials, which is owner-only and
 *  inheritable on Windows (ensureCredentialsDir), and renamed onto the token.
 *  A rename on one volume keeps the file's ACL, so a token this process wrote
 *  needs no icacls and a project switch starts none
 *  (test/acl-lifecycle-count.test.ts). The token file is narrowed itself when
 *  that folder could not be prepared, or when the file at the path is not the
 *  one this process last wrote: the first write of a run, or a file moved in
 *  from elsewhere on the volume, which keeps its own ACL. */
function writeMachineToken(token: string): void {
  tightenMachineDir()
  let via: string | null = null
  try { via = ensureCredentialsDir() } catch (e) {
    console.error('[api] ~/.redlog/credentials was not prepared; the token file is narrowed itself:', (e as Error).message)
  }
  let ours = via !== null && isOwnWrite(TOKEN_PATH)
  try {
    writePrivateFileAtomic(TOKEN_PATH, token, via !== null ? { tmpDir: via } : {})
  } catch (e) {
    if (via === null || (e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    // credentials is on another volume (a mount or a junction): write beside the token.
    writePrivateFileAtomic(TOKEN_PATH, token)
    ours = false
  }
  if (!ours) { try { restrictToOwner(TOKEN_PATH) } catch { /* best-effort on win32 */ } }
  markOwnWrite(TOKEN_PATH)
}

/** `.api-token.<pid>.<ts>.tmp`, the name writePrivateFileAtomic gives the
 *  token's temp file. */
const TOKEN_TEMP = /^\.api-token\.\d+\.[0-9a-z]+\.tmp$/

/** Temp files a write of ~/.redlog/api-token left when the app was killed
 *  between the write and the rename, in ~/.redlog/credentials (now) or
 *  ~/.redlog (before, and when credentials cannot be used). Each holds a
 *  token. Older than a minute, so a write another RedLog process is making
 *  right now is not touched. */
function removeStaleTokenTemps(now = Date.now()): void {
  const rc = path.dirname(TOKEN_PATH)
  for (const dir of [rc, path.join(rc, 'credentials')]) {
    let names: string[]
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const name of names) {
      if (!TOKEN_TEMP.test(name)) continue
      const file = path.join(dir, name)
      try {
        const st = fs.lstatSync(file)
        if (st.isFile() && now - st.mtimeMs > 60_000) fs.rmSync(file, { force: true })
      } catch { /* gone already, or not ours to remove */ }
    }
  }
}

/** FR-078, once per project: the project's token from before the upgrade
 *  becomes `legacy` for this project (append only) and the project gets a new
 *  operator token, returned. Holders of the old value (a copied hook, a VPS, a
 *  plugin) keep recording and lose read, control and export. Anything that
 *  reads ~/.redlog/api-token on each call, as the hooks and the CLI do, gets the
 *  new value with the mirror below, as on a project switch.
 *
 *  A token minted since carries OPERATOR_PREFIX, so the file says whether it
 *  was done. A crash after the registration and before the new token is
 *  written is finished on the next open: the file still holds the demoted
 *  value, which the registry recognises. A registry that cannot be read or
 *  written leaves the token as it is, the operator's, and is tried again on the
 *  next open. A project whose demoted token is not the one in its file (a
 *  restored backup) keeps the file's token as the operator's: one legacy
 *  value per project. */
function upgradeProjectToken(file: string, token: string): string {
  if (token.startsWith(OPERATOR_PREFIX)) return token
  let state: { registered: boolean; matches: boolean }
  try { state = registerLegacyToken(token, engagementId) } catch (e) {
    console.error('[api] the project token was not demoted; it stays the operator\'s:', (e as Error).message)
    return token
  }
  if (!state.matches) {
    // A second token of the old shape for a project already upgraded: a
    // restored backup, or two projects with one engagement id. Not demoted.
    console.error('[api] the project token is of the old shape but this project was already upgraded; it stays the operator\'s')
    return token
  }
  const fresh = newOperatorToken()
  try {
    writePrivateFileAtomic(file, fresh)
  } catch (e) {
    // The old value is still the operator's in the database, and the file
    // still holds it: the next open finishes the upgrade (`matches`).
    console.error('[api] the new operator token was not written; the old one stays the operator\'s:', (e as Error).message)
    return token
  }
  try { restrictToOwner(file) } catch { /* best-effort on win32 */ }
  return fresh
}

/** Written beside itself and renamed over: a reader never sees half a port,
 *  and a link planted at api-port is replaced, not followed (C3.2 review). */
function writePort(port: number): void {
  mkdirPrivate(path.dirname(PORT_PATH))
  // writePrivateFileAtomic checks the target it replaces, through a link; a
  // link is not ours to check, so it goes first.
  try { if (!fs.lstatSync(PORT_PATH).isFile()) fs.rmSync(PORT_PATH, { force: true }) } catch { /* not there */ }
  writePrivateFileAtomic(PORT_PATH, String(port))
  try { restrictToOwner(PORT_PATH) } catch { /* best-effort on win32 */ }
}

function extractBearerToken(req: http.IncomingMessage): string | null {
  const header = req.headers.authorization
  if (!header) return null
  const parts = header.split(' ')
  if (parts.length !== 2 || parts[0] !== 'Bearer') return null
  return parts[1]
}

// ---------------------------------------------------------------------------
// Capabilities (Spec 071 FR-070). Every route names the one capability it
// needs. A request that matches no row is a 404 before any handler runs, so a
// handler reached is one whose row was matched and authorized.

/** FR-070's closed set. */
export type Capability = 'append' | 'read' | 'control' | 'export' | 'admin' | 'seed'

interface RouteRule {
  readonly method: 'GET' | 'POST'
  /** `:sha` is 64 lowercase hex; `:id` is one path segment. */
  readonly path: string
  readonly capability: Capability | 'public'
  /** An `append` route only these source classes may call (the operator always may). */
  readonly sources?: readonly SourceClass[]
  /** What an `append` route writes: `body` when the kind comes from the request,
   *  or the one kind the route writes. Absent on a route that writes nothing
   *  (whoami, the proxy's capture check). */
  readonly writes?: 'body' | KindTag
  /** Declared only while main has test hooks on (never in a release build). */
  readonly testOnly?: true
}

/** The table. The dispatch conditions in handleRequest and
 *  `docs/api-reference.md` §"Endpoint Summary" list the same rows
 *  (test/route-capabilities.test.ts holds the three together).
 *
 *  `whoami` and the proxy's capture check are `append`: FR-070 lets every
 *  source ask who it is, and the HTTP proxy report its capture checks, and a
 *  source holds `append` only. */
export const ROUTES = [
  { method: 'GET', path: '/api/health', capability: 'public' },
  { method: 'GET', path: '/api/whoami', capability: 'append' },
  { method: 'POST', path: '/api/events', capability: 'append', writes: 'body' },
  { method: 'POST', path: '/api/events/seed', capability: 'seed', testOnly: true },
  { method: 'GET', path: '/api/events', capability: 'read' },
  { method: 'GET', path: '/api/events/search', capability: 'read' },
  { method: 'GET', path: '/api/events/count', capability: 'read' },
  { method: 'GET', path: '/api/export/har', capability: 'export' },
  { method: 'GET', path: '/api/http-body/:sha', capability: 'read' },
  { method: 'GET', path: '/api/http/flows', capability: 'read' },
  { method: 'POST', path: '/api/marker', capability: 'append', writes: 'marker:' },
  { method: 'POST', path: '/api/artifact', capability: 'append', writes: 'file_transfer:artifact_added' },
  { method: 'POST', path: '/api/loot/scan', capability: 'control' },
  { method: 'POST', path: '/api/http-verify', capability: 'append', sources: ['http-proxy'] },
  { method: 'POST', path: '/api/screenshot', capability: 'control' },
  { method: 'GET', path: '/api/status', capability: 'read' },
  { method: 'GET', path: '/api/capture', capability: 'read' },
  { method: 'GET', path: '/api/config', capability: 'read' },
  { method: 'GET', path: '/api/scope', capability: 'read' },
  { method: 'GET', path: '/api/recording', capability: 'read' },
  { method: 'POST', path: '/api/recording', capability: 'control' },
  { method: 'GET', path: '/api/operators', capability: 'admin' },
  { method: 'POST', path: '/api/terminal/replay', capability: 'read' },
  { method: 'GET', path: '/api/chain', capability: 'read' },
  { method: 'GET', path: '/api/anchors', capability: 'read' },
  { method: 'POST', path: '/api/anchors', capability: 'control' },
  { method: 'POST', path: '/api/export/bundle', capability: 'export' },
  { method: 'GET', path: '/api/clock', capability: 'read' },
  { method: 'GET', path: '/api/anchors/verify', capability: 'read' },
  { method: 'POST', path: '/api/anchors/upgrade-all', capability: 'control' },
  { method: 'POST', path: '/api/anchors/:id/upgrade', capability: 'control' },
  { method: 'GET', path: '/api/anchors/:id/ots', capability: 'read' }
] as const satisfies readonly RouteRule[]

interface MatchedRoute { rule: RouteRule }

const ROUTE_MATCHERS: ReadonlyArray<{ rule: RouteRule; pattern: RegExp }> = ROUTES.map((r) => ({
  rule: r,
  pattern: new RegExp(`^${r.path.split('/').map((seg) =>
    seg === ':sha' ? '([a-f0-9]{64})' : seg === ':id' ? '([^/]+)' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/')}$`)
}))

/** The declared route for this method and path, or null: a path is matched
 *  exactly as the URL parser normalised it, case and trailing slash included,
 *  and HEAD, PUT or any other method is no route. */
function matchRoute(method: string | undefined, pathname: string): MatchedRoute | null {
  for (const { rule, pattern } of ROUTE_MATCHERS) {
    if (rule.method !== method || (rule.testOnly && !testHooksEnabled)) continue
    if (pattern.test(pathname)) return { rule }
  }
  return null
}

/** Who sent a request: the operator's token (the project's, or a secondary
 *  operator's), or a source credential (credentials.ts). */
type Principal =
  | { kind: 'operator'; operator: Operator }
  | { kind: 'source'; credential: SourceCredential }

const OPERATOR_CAPABILITIES: readonly Capability[] = ['append', 'read', 'control', 'export', 'admin']

/** FR-070. The operator holds every capability but `seed`, and `seed` too
 *  while test hooks are on, which is how e2e plants fixture rows. A source
 *  holds `append` only. */
function capabilitiesOf(principal: Principal): readonly Capability[] {
  if (principal.kind === 'source') return ['append']
  return testHooksEnabled ? [...OPERATOR_CAPABILITIES, 'seed'] : OPERATOR_CAPABILITIES
}

/** The one check every request passes before its handler runs. Null lets it
 *  through; otherwise the 403 body. */
export function authorize(rule: RouteRule, principal: Principal): { error: string; capability: Capability } | null {
  if (rule.capability === 'public') return null
  const capability = rule.capability
  const refused = { error: `this credential may not call ${rule.method} ${rule.path}`, capability }
  if (!capabilitiesOf(principal).includes(capability)) return refused
  if (principal.kind === 'operator') return null
  const { credential } = principal
  if (rule.sources && !rule.sources.includes(credential.class)) return refused
  if (rule.writes) {
    // A remote host's credential writes to the one project it was issued for.
    if (credential.project !== null && credential.project !== engagementId) {
      return { error: 'this credential is bound to another project', capability }
    }
    if (rule.writes !== 'body') {
      const agentType = rule.writes.slice(0, rule.writes.indexOf(':'))
      if (!mayWriteKind(credential, rule.writes, agentType)) return refused
    }
  }
  return null
}

/** What a write answers. The operator gets the stored row, as always. A source
 *  gets the row's id and time only: the row carries the engagement, the
 *  operator, the host and RedLog's enrichment, none of which a source needs,
 *  and a remote host must never learn the project (FR-131). */
function writtenRow(principal: Principal, event: import('./db/events').RedLogEvent): object {
  if (principal.kind === 'operator') return withoutRowId(event)
  return { id: event.id, timestamp: event.timestamp }
}

function authenticate(req: http.IncomingMessage): Principal | null {
  const token = extractBearerToken(req)
  if (!token) return null
  if (looksLikeSourceBearer(token)) {
    const verdict = verifyBearer(token)
    if (verdict.ok) return { kind: 'source', credential: verdict.credential }
  }
  // Also for a value of a source's shape that did not verify: an operator token
  // is whatever its file holds, and one that happens to start `rlc1.` still works.
  const operator = resolveOperatorByToken(token)
  if (operator) return { kind: 'operator', operator }
  // FR-078: a project's token from before the upgrade appends to that project
  // only. Against another project it is unknown, as it was before (401).
  const legacy = engagementId ? verifyLegacyToken(token, engagementId) : null
  return legacy ? { kind: 'source', credential: legacy } : null
}

function json(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(data))
}

const MAX_REQUEST_BYTES = 20 * 1024 * 1024

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (c: Buffer) => {
      total += c.length
      if (total > MAX_REQUEST_BYTES) {
        req.destroy()
        reject(new Error('request body too large'))
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString()))
    req.on('error', reject)
  })
}

function rejectUnknownFields(res: http.ServerResponse, fields: Iterable<string>, allowed: string[], suggestions: Record<string, string> = {}): boolean {
  const unknown = [...new Set(fields)].filter(field => !allowed.includes(field))
  if (!unknown.length) return false
  const names = unknown.map(field =>
    Object.hasOwn(suggestions, field) ? `${field} (use ${suggestions[field]})` : field)
  json(res, 400, { error: `Unknown field(s): ${names.join(', ')}` })
  return true
}

/**
 * The one way a route reads a JSON body. The read yields, and a project switch
 * or close can land during it; the bearer token that authorised the request
 * belonged to the project open when it arrived. So the engagement is
 * snapshotted before the read and rechecked after it, here, and a route that
 * reads its body through this helper cannot forget to.
 *
 * Order: the 409 (`engagement changed; ${what} refused`) comes BEFORE the 400s
 * for bad JSON or unknown fields. The request no longer belongs to this
 * project, so its shape is beside the point. Both answer `null`; the caller
 * returns. `what` names the refused action for the error text.
 *
 * A route that does more work after another `await` still rechecks itself
 * after that await.
 */
async function readJsonObject(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  what: string,
  fields: string[],
  suggestions?: Record<string, string>,
  optional = false
): Promise<Record<string, unknown> | null> {
  const requestEngagement = engagementId
  const raw = await readBody(req)
  if (!projectOpen || requestEngagement !== engagementId) {
    json(res, 409, { error: `engagement changed; ${what} refused` })
    return null
  }
  if (optional && !raw.length) return {}
  const parsed = parseJsonObjectBody(raw)
  if (!parsed.ok) { json(res, 400, { error: parsed.error }); return null }
  if (rejectUnknownFields(res, Object.keys(parsed.body), fields, suggestions)) return null
  return parsed.body
}

/** Spec 077 FR-118: `scope_basis`, which scope an export judges rows by.
 *  Absent is `current`, the scope now; `at-event` is each row's scope at the
 *  time it happened. */
function parseScopeBasis(value: unknown): { ok: true; value: ScopeBasis | undefined } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: undefined }
  if (value === 'current' || value === 'at-event') return { ok: true, value }
  return { ok: false, error: 'scope_basis must be current or at-event' }
}

/** A 500 says that something failed, never what: the message can carry paths,
 *  SQL and module layout. The detail goes to the main-process log. */
function internalError(res: http.ServerResponse, where: string, err: unknown): void {
  console.error(`[api] ${where} failed:`, (err as Error)?.stack || err)
  if (res.headersSent) { res.end(); return }
  json(res, 500, { error: 'internal error' })
}

function publicOperator(op: Operator): Record<string, unknown> {
  return {
    id: op.id,
    name: op.name,
    isPrimary: op.isPrimary,
    createdAt: op.createdAt,
    revokedAt: op.revokedAt
  }
}

function activeExportConfig() {
  return loadConfig(getProjectDir())
}

function activeExportScope(config = activeExportConfig()) {
  return exportScopePolicy(snapshotScope(config))
}

// ── Page cursors ───────────────────────────────────────────────────────────
// A store cursor names the last row a page READ, before `deliver` judged it:
// its time, rowid and tier. That row can be one the delivery withheld, so the
// cursor that leaves is sealed: AES-256-GCM under a key made at start-up and
// never written anywhere. It reveals nothing, a changed one does not open, and
// one from before a restart is refused rather than read as the first page.
const CURSOR_KEY = randomBytes(32)
const CURSOR_REFUSED = 'Invalid cursor: it was changed, or RedLog restarted since it was issued. Run the query again without the cursor.'

function sealCursor(cursor: string | null): string | null {
  if (!cursor) return null
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', CURSOR_KEY, iv)
  const sealed = Buffer.concat([cipher.update(cursor, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url')
}

/** The store cursor inside a sealed one; null when none was given; false when
 *  it does not open or what it holds is not a cursor the store can read. */
function openCursor(raw: string | null): string | null | false {
  if (!raw) return null
  try {
    const bytes = Buffer.from(raw, 'base64url')
    if (bytes.length < 29) return false
    const decipher = createDecipheriv('aes-256-gcm', CURSOR_KEY, bytes.subarray(0, 12))
    decipher.setAuthTag(bytes.subarray(12, 28))
    const cursor = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    return decodeCursor(cursor) ? cursor : false
  } catch {
    return false
  }
}

/** One page of `queryEvents`, newest first, after `cursor` (already checked by
 *  `decodeCursor`). One row more than `limit` is read to say whether there is
 *  another page. */
function readPage(filter: Omit<import('./db/events').EventQueryOptions, 'limit' | 'after' | 'order'>, limit: number, cursor: string | null) {
  const after = cursor ? decodeCursor(cursor) ?? undefined : undefined
  const rows = queryEvents({ ...filter, limit: limit + 1, ...(after ? { after } : {}) })
  return toQueryPage(rows, limit, (row) => ({ ts: row.timestamp, row: row.rowId ?? 0, tier: row.tier }))
}

/** The HTTP exchange kinds `GET /api/http/flows` answers with. */
const HTTP_FLOW_KINDS: ReadonlySet<string> = new Set(['scanner:http_request_start', 'scanner:http_response'])

/** The exchange rows of delivered scanner rows, flow by flow, keeping a flow
 *  when its rows meet every filter given. */
function httpFlowsOf(
  rows: readonly import('./db/events').RedLogEvent[],
  filter: { method?: string; status?: string; host?: string; text?: string }
): { rows: import('./db/events').RedLogEvent[]; flowCount: number } {
  const flows = new Map<string, import('./db/events').RedLogEvent[]>()
  for (const row of rows) {
    if (!HTTP_FLOW_KINDS.has(kindTagOf(row.agentType, row.data))) continue
    const id = typeof row.data.flow_id === 'string' && row.data.flow_id ? row.data.flow_id : row.id
    flows.set(id, [...(flows.get(id) ?? []), row])
  }
  const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
  const kept: import('./db/events').RedLogEvent[] = []
  let flowCount = 0
  for (const flow of flows.values()) {
    const any = (test: (d: Record<string, unknown>) => boolean): boolean => flow.some((r) => test(r.data))
    if (filter.method && !any((d) => str(d.method).toUpperCase() === filter.method)) continue
    if (filter.status && !any((d) => str(d.status).startsWith(filter.status!))) continue
    if (filter.host && !any((d) => str(d.host).toLowerCase() === filter.host)) continue
    if (filter.text && !any((d) => [d.url, d.host, d.content_type].some((v) => str(v).toLowerCase().includes(filter.text!)))) continue
    flowCount++
    kept.push(...flow)
  }
  return { rows: kept, flowCount }
}

function activeReadDelivery(rows: readonly import('./db/events').RedLogEvent[]) {
  const config = activeExportConfig()
  const loaded = requestForRows(rows, activeExportScope(config))
  loaded.redact = fileDeliveryMask(config, loaded.basis, false)
  return loaded
}

/** True when a replay slice would carry output of a command deliver()
 *  withholds (#328). The slice's byte range is the producer's word, so what it
 *  covers is read from the cast's own frame times, and what fell in that time
 *  from the command rows' times. The tolerances widen the withheld command, not
 *  the slice: a command whose rows come within START_SKEW_MS before the last
 *  frame or END_SETTLE_MS after the first refuses it, so a short one in the
 *  slice's last moments does too. Frames whose times cannot be placed count as
 *  all time.
 *
 *  How long a withheld command runs: one the operator left out (`do-not-export`)
 *  or cleared runs from its first withheld row (a start, an end or output)
 *  until its recording ends, or for ever while
 *  the recording is live, whatever end rows say, because an end row is the
 *  producer's word and a forged one would open the rest of its output. Any
 *  other withheld command runs to its last end row, or for ever when it has
 *  started and has none. */
function replayOverlapsWithheld(
  session: { recordingId: string; terminalId: string; startedAt: number }, slice: CastSlice
): boolean {
  if (slice.frameSpanMs === null) return false
  const first = slice.frameSpanMs ? slice.frameSpanMs.first : -Infinity
  const last = slice.frameSpanMs ? slice.frameSpanMs.last : Infinity
  const endedAt = queryBuiltinTerminalSessionEnd(session.recordingId)?.timestamp ?? Infinity
  const until = Math.min(last + END_SETTLE_MS, Number.MAX_SAFE_INTEGER)
  const rows = queryCommandRowsOfRecording({
    recordingId: session.recordingId, terminalId: session.terminalId,
    fromMs: session.startedAt, toMs: Math.min(endedAt, Number.MAX_SAFE_INTEGER)
  }, until)
  if (!rows.length) return false
  const loaded = activeReadDelivery(rows)
  const delivered = new Set<string>()
  const reasonOf = new Map<string, string>()
  for (const item of deliver(loaded)) {
    if (item.kind === 'row') delivered.add(item.row.id)
    else if (item.kind === 'stub') reasonOf.set(item.id, item.withheld)
  }
  const ended = new Map<string, number>()
  const held = new Map<string, { from: number; to: number; started: boolean; strict: boolean }>()
  for (const row of rows) {
    const d = row.data as Record<string, unknown>
    const id = typeof d.command_id === 'string' && d.command_id ? d.command_id : null
    const kind = kindOf(row)?.id
    if (id && kind === 'shell:command_end') ended.set(id, Math.max(ended.get(id) ?? -Infinity, row.timestamp))
    if (delivered.has(row.id)) continue
    const key = id ?? `row:${row.id}`
    const group = held.get(key) ?? { from: row.timestamp, to: row.timestamp, started: false, strict: false }
    group.from = Math.min(group.from, row.timestamp)
    group.to = Math.max(group.to, row.timestamp)
    group.started ||= kind === 'shell:command_start'
    const reason = reasonOf.get(row.id)
    group.strict ||= reason === 'operator-excluded' || reason === 'cleared'
    held.set(key, group)
  }
  for (const [key, group] of held) {
    const end = ended.get(key)
    const to = group.strict ? endedAt
      : group.started && end === undefined ? Infinity
        : Math.max(group.to, end ?? -Infinity)
    if (group.from - START_SKEW_MS < last && to + END_SETTLE_MS > first) return true
  }
  return false
}

// The loopback names a local client writes in Host. A page that DNS-rebinds
// its own hostname to 127.0.0.1 sends that hostname here, so the name decides.
// The port is not compared: a remote hook reaches this listener through
// `ssh -R <remote port>:127.0.0.1:<port>` (Spec 071 FR-130) and writes the
// remote port, and a wrong port on a loopback name is no rebinding.
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

/** Who may talk to this server is a local process, never a web page. Every
 *  client RedLog ships (the shell hooks over curl and PowerShell, the relay,
 *  the proxy addon and pcap agent over urllib, the CLI, the plugins over Node
 *  `fetch`) sends a loopback Host and no `Origin`, and neither the renderer nor
 *  main calls this API. So any `Origin` at all is a page: a cross-site one, a
 *  sandboxed frame's `null`, or another local web app on a loopback port. No
 *  response carries CORS headers, so a preflight never succeeds either. */
function refuseBrowserRequest(req: Pick<http.IncomingMessage, 'headers'>): { status: number; text: string } | null {
  const host = req.headers.host
  if (typeof host !== 'string' || !LOOPBACK_HOST.test(host)) return { status: 400, text: 'bad host' }
  if (req.headers.origin !== undefined) return { status: 403, text: 'cross-site request refused' }
  // A no-cors request (an <img>, a form post) carries no Origin on GET, but a
  // browser marks it. `none` is a typed URL; `same-origin` is only reachable
  // from a page on this listener, which serves no pages.
  const site = req.headers['sec-fetch-site']
  if (site !== undefined && site !== 'none' && site !== 'same-origin') return { status: 403, text: 'cross-site request refused' }
  return null
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  // A dropped sidecar file (see selfHealSidecarFiles for why) would leave
  // `redlog-cli` unable to authenticate even though the server is happily
  // handling requests. Rewrite on every request — no-op when both files
  // exist.
  selfHealSidecarFiles()

  const url = new URL(req.url || '/', `http://localhost`)
  const route = url.pathname

  // The browser boundary, before anything else is said (DNS rebinding and
  // cross-site requests from a page the operator has open; FR-070 holds the
  // token, this holds the browser out even of the one route without it).
  const crossSite = refuseBrowserRequest(req)
  if (crossSite) {
    res.writeHead(crossSite.status)
    res.end(crossSite.text)
    return
  }

  if (route === '/api/health' && req.method === 'GET') {
    json(res, 200, { ok: true, version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev', projectOpen })
    return
  }

  if (!projectOpen) {
    json(res, 503, { error: 'No project open. Open a project in the RedLog UI first.' })
    return
  }

  const matched = matchRoute(req.method, route)
  const principal = authenticate(req)
  if (!principal) {
    json(res, 401, { error: 'Unauthorized. Set Authorization: Bearer <token>' })
    return
  }
  // Rows a source writes are the primary operator's, as they were when every
  // source held the operator's token.
  const actorId = principal.kind === 'operator' ? principal.operator.id : primaryOperatorId

  try {
    if (!matched) {
      json(res, 404, { error: `Unknown route: ${req.method} ${route}` })
      return
    }
    // Every handler below is reached only through the row matched here: the
    // dispatch conditions and ROUTES are the same set, held together by
    // test/route-capabilities.test.ts and test/api-entry-contract.test.ts.
    const refusal = authorize(matched.rule, principal)
    if (refusal) {
      json(res, 403, refusal)
      return
    }

    if (route === '/api/whoami' && req.method === 'GET') {
      if (principal.kind === 'operator') {
        json(res, 200, { operator: publicOperator(principal.operator), engagementId })
        return
      }
      // FR-07B. The source's state comes from Spec 075, which has not landed:
      // `unknown` until then. No engagement name: a remote host never learns it.
      const { credential } = principal
      json(res, 200, { credential: { id: credential.id, class: credential.class, generation: credential.generation }, status: 'unknown' })
      return
    }

    // `/api/events/seed` is the E2E fixture door: same handler, allowlist
    // skipped, and it does not exist unless main configured test hooks on
    // (src/main/test-hooks.ts; never in a packaged release build). Off, it
    // answers exactly like any other unknown route. Specs need to plant
    // derived rows (pivot, cleanup, a scope violation, eighteen lanes' worth
    // of types) that in production only RedLog's own analysis writes.
    //
    // A flag on `/api/events` would have been fewer lines and wrong: the
    // production route's refusal is itself under test
    // (e2e/recording-pause.spec.ts, "a forged system event is refused"), and a
    // bypass reachable on the same route would have made that test pass while
    // the door stood open.
    // The seed route is declared only while test hooks are on, and needs the
    // `seed` capability, which only the operator's token holds then.
    const e2eSeed = testHooksEnabled && route === '/api/events/seed' && req.method === 'POST'
    if ((route === '/api/events' || e2eSeed) && req.method === 'POST') {
      const pinnedEngagement = req.headers['x-redlog-engagement']
      if (pinnedEngagement != null && pinnedEngagement !== engagementId) {
        json(res, 409, { error: 'engagement changed; session capture refused' })
        return
      }
      const requestEngagement = engagementId
      // No 64-level gate on this route (Spec 071 FR-097, owner 2026-11-14
      // 「收下並摺疊」): an over-deep `data` is accepted and the writer collapses
      // it. What reads the body before insertEvent bounds it reads scalars
      // only: every field it coerces goes through ingest/field-text.ts, which
      // answers a container with nothing instead of stringifying it level by
      // level. The 201 echoes the stored, bounded row. The 20 MiB body cap
      // stays.
      // Past EVENT_NESTING_CEILING levels it is refused before the parse, and
      // the refusal is a capture gap (ingest/nesting-ceiling.ts; owner
      // 2026-11-14). `reason` names it for the sender.
      const raw = await readBody(req)
      // Reading a streamed body yields to project switching. Recheck at the
      // write boundary, not only when the authenticated headers arrived.
      if (!projectOpen || requestEngagement !== engagementId || (pinnedEngagement != null && pinnedEngagement !== engagementId)) {
        json(res, 409, { error: 'engagement changed; session capture refused' })
        return
      }
      const parsed = parseJsonObjectBody(raw, { maxDepth: EVENT_NESTING_CEILING })
      if (!parsed.ok && parsed.tooDeep) {
        noteNestingRefusal({ engagementId, operatorId: actorId, paused: eventBus.paused }, Buffer.byteLength(raw))
        json(res, 413, { error: `request nested more than ${CEILING_TEXT} levels deep; not parsed, not recorded`, reason: NESTED_TOO_DEEP })
        return
      }
      if (!parsed.ok) { json(res, 400, { error: parsed.error }); return }
      const body = parsed.body
      if (rejectUnknownFields(res, Object.keys(body),
        ['agent_type', 'agentType', 'data', 'target_id', 'targetId', '_identity', 'operator_id', 'operatorId'],
        { target: 'target_id', type: 'agent_type' })) return
      const capturedIdentity = body._identity as { engagementId?: unknown } | undefined
      if (capturedIdentity?.engagementId != null && capturedIdentity.engagementId !== engagementId) {
        json(res, 409, { error: 'engagement changed; captured event refused' })
        return
      }
      // A type is a string. String() of a nested array recursed once per level
      // (ingest/field-text.ts), and a spool file without one is set aside.
      const rawType: unknown = body.agent_type || body.agentType || 'external'
      if (typeof rawType !== 'string') {
        json(res, 400, { error: 'agent_type must be a string' })
        return
      }
      const agentType = rawType
      // What a writer may append is one rule, `appendRefusal` in
      // external-event-policy.ts: the types an outside tool may report (the
      // only `system` row is the producer heartbeat), never a marker amendment,
      // and for a source credential only its own kinds. The seed route holds
      // `seed` and skips it. The type is judged before the shape of `data`, as
      // it always was, so a forged type is a 403 whatever its data.
      const writer = principal.kind === 'operator'
        ? { class: 'operator' as const }
        : { class: principal.credential.class, producer: principal.credential.producer, kinds: principal.credential.kinds }
      const refuseKind = (why: 'type' | 'amendment' | 'scope'): void => {
        // Bound the sender-controlled type named in the error.
        const named = agentType.length > 64 ? `${agentType.slice(0, 64)}…` : agentType
        json(res, 403, why === 'type'
          ? { error: `agent_type "${named}" is not allowed via external API` }
          : why === 'amendment'
            ? { error: 'marker amendments are written only from the app' }
            : { error: `agent_type "${named}" is outside this credential's kinds`, capability: 'append' })
      }
      if (!e2eSeed && !isExternalEventAllowed(agentType, body.data)) { refuseKind('type'); return }
      // `data` holds everything the readers index on — subtype, command,
      // output, url, tool. An assertion here is not a check: a caller that
      // posts `"data": "str"` used to be stored, and the Activity projection
      // computed its key by throwing, which failed the page for every row in
      // the project. Refuse the shape where the caller can still see why.
      const rawData: unknown = body.data ?? {}
      if (rawData === null || typeof rawData !== 'object' || Array.isArray(rawData)) {
        json(res, 400, { error: 'data must be a JSON object' })
        return
      }
      const data = rawData as Record<string, unknown>
      // A marker is the one operator-authored, authoritative type an outside
      // tool may report — and an amendment claims to be an operator changing
      // what a finding says. Validating a forged one would only make it
      // well-formed; any token holder could still re-title someone else's
      // finding, and the chain would record it as the operator's own words.
      // Amendments are written from the Inspector or not at all. The E2E seed
      // door stays open so specs can plant amendment history.
      if (!e2eSeed) {
        const why = appendRefusal(writer, agentType, data)
        if (why) { refuseKind(why); return }
        // Spec 081 FR-004: a marker's category is written only from the app,
        // so an outside tool cannot add to the cleanup list a client receives.
        if (externalMarkerCategory(agentType, data)) {
          json(res, 400, { error: 'data.category is not accepted on a marker; a cleanup to-do is written only from the app', field: 'category' })
          return
        }
      }
      let targetId = bodyTargetId(body)

      // Causal links, enrichment, redaction, insert, publish, scope and
      // companions all run inside ingest() below (docs/design/DESIGN-plugin-kernel.md
      // §3) — the same pipeline the in-process producers use.
      // v0.6.88 P0-B: strip any caller-supplied operator id from body/data.
      // The operator was already resolved from the Bearer token above
      // (`operator.id`) — accepting a body field would let any token holder
      // forge attribution. Warn once per stripped payload for audit trail.
      const forgedFields = ['operator_id', 'operatorId'].filter((k) => body[k] != null || data[k] != null)
      if (forgedFields.length > 0) {
        console.warn(`[api] stripped forged operator field from ${req.socket.remoteAddress || 'unknown'}: ${forgedFields.join(',')}`)
        for (const k of forgedFields) { delete body[k]; delete data[k] }
      }

      // One pipeline for every producer. What was ~300 lines inline here —
      // shell tagging / pivot / cleanup / file-transfer / target extraction /
      // loot scan / scanner body sidecar / HTTP-cred detection / redaction /
      // insert / publish / scope dispatch / companion events — now lives in
      // ingest(), so a command means the same thing whether it arrives here or
      // from an in-process producer.
      // A step after the commit that fails does not fail this call: ingest
      // isolates each one and returns the written row (ingest.ts afterCommit).
      // A built-in terminal's command_end closes its byte range at the cast
      // size: let the pane read the output its shell already wrote first.
      // That wait yields to project switching as reading the body does, so
      // the write boundary is checked again after it.
      await terminalReadCaughtUp(agentType, data)
      if (!projectOpen || requestEngagement !== engagementId || (pinnedEngagement != null && pinnedEngagement !== engagementId)
        || (capturedIdentity?.engagementId != null && capturedIdentity.engagementId !== engagementId)) {
        json(res, 409, { error: 'engagement changed; session capture refused' })
        return
      }
      let result: ReturnType<typeof ingest>
      try {
        result = ingest({ agentType, data, operatorId: actorId, engagementId, targetId, entrance: LEGACY_API })
      } catch (error) {
        if (!committedEventOf(error)) noteDbError('api-event-write', error)
        throw error
      }
      if (!result.event) {
        // A deliberate pause/unrecorded interval is acknowledged so the hook
        // never spools it. Before its gate ingest settles only the terminal
        // hints (cwd, terminal key); a refused row leaves the causal links as
        // they were, as its absence from the record does.
        if (result.skipped === 'paused') {
          json(res, 200, { ok: true, recording: false, skipped: 'recording paused' })
          return
        }
        if (result.skipped === 'unrecorded') {
          json(res, 200, { ok: true, recording: false, skipped: 'terminal not recording' })
          return
        }
        // A paused recording is already answered 200 above; the only way to
        // reach here with no event is the 2 s dedup window.
        json(res, 409, { error: 'Duplicate event (dedup window)' })
        return
      }
      // A command that hit a target the scope explicitly excludes: the shell
      // hook says so at the next prompt. The key comes first (the hook matches
      // that prefix) and only a host-like value is offered; it is not stored.
      // Not to a remote host: it would learn the scope's exclusions host by host.
      if (result.scopeExcluded && /^[A-Za-z0-9._:-]{1,253}$/.test(result.scopeExcluded)
        && !(principal.kind === 'source' && principal.credential.class === 'remote')) {
        json(res, 201, { scope_excluded: result.scopeExcluded, ...writtenRow(principal, result.event) })
        return
      }
      json(res, 201, writtenRow(principal, result.event))
      return
    }
    if (route === '/api/events' && req.method === 'GET') {
      const agentType = url.searchParams.get('agent_type') || undefined
      const limit = parseLimitParam(url.searchParams.get('limit'), 'limit', API_LIMITS.events.fallback, API_LIMITS.events.max)
      const since = parseTimeParam(url.searchParams.get('since'), 'since')
      const before = parseTimeParam(url.searchParams.get('before'), 'before')
      for (const p of [limit, since, before]) if (!p.ok) { json(res, 400, { error: p.error }); return }
      const targetId = url.searchParams.get('target_id') || undefined
      // Constitution IV: a page says whether it is the whole answer. A cursor the
      // store cannot read is a 400, never the first page again.
      const cursor = openCursor(url.searchParams.get('cursor'))
      if (cursor === false) { json(res, 400, { error: CURSOR_REFUSED }); return }
      const page = readPage({ agentType, since: since.ok ? since.value : undefined, before: before.ok ? before.value : undefined, targetId }, (limit.ok ? limit.value : undefined) ?? API_LIMITS.events.fallback, cursor)
      // What leaves is what `deliver` lets leave, judged at a snapshot taken after
      // the read. `limit` bounds the rows read, so an answer can hold fewer.
      const loaded = activeReadDelivery(page.items)
      const answer = collectDelivery(loaded, deliver(loaded))
      json(res, 200, { count: answer.rows.length, events: answer.rows.map(withoutRowId), excluded: answer.excluded, delivery: answer.delivery, hasMore: page.hasMore, nextCursor: sealCursor(page.nextCursor) })
      return
    }

    // C4.1: captured HTTP exchanges, newest first. Paging is over the scanner
    // rows read; the filters apply to the rows `deliver` yielded, so a masked
    // value cannot be found by filtering on it, and a page can hold fewer flows
    // than `limit` while `hasMore` is true. A flow split across two pages shows
    // its request on one and its response on the other.
    if (route === '/api/http/flows' && req.method === 'GET') {
      if (rejectUnknownFields(res, url.searchParams.keys(), ['target_id', 'since', 'before', 'method', 'status', 'host', 'q', 'limit', 'cursor'], { target: 'target_id' })) return
      const limit = parseLimitParam(url.searchParams.get('limit'), 'limit', API_LIMITS.http.fallback, API_LIMITS.http.max)
      const since = parseTimeParam(url.searchParams.get('since'), 'since')
      const before = parseTimeParam(url.searchParams.get('before'), 'before')
      if (!limit.ok || !since.ok || !before.ok) { json(res, 400, { error: [limit, since, before].map((p) => (p.ok ? '' : p.error)).filter(Boolean)[0] }); return }
      const status = url.searchParams.get('status') || undefined
      if (status !== undefined && !/^[1-5]\d{0,2}$/.test(status)) { json(res, 400, { error: 'status must be an HTTP status or its first digits (2, 40, 404)' }); return }
      const cursor = openCursor(url.searchParams.get('cursor'))
      if (cursor === false) { json(res, 400, { error: CURSOR_REFUSED }); return }
      const filter = {
        method: url.searchParams.get('method')?.toUpperCase() || undefined, status,
        host: url.searchParams.get('host')?.toLowerCase() || undefined, text: url.searchParams.get('q')?.toLowerCase() || undefined
      }
      const targetId = url.searchParams.get('target_id') || undefined
      const page = readPage({ agentType: 'scanner', targetId, since: since.value, before: before.value }, limit.value ?? API_LIMITS.http.fallback, cursor)
      const loaded = activeReadDelivery(page.items)
      const answer = collectDelivery(loaded, deliver(loaded))
      const flows = httpFlowsOf(answer.rows, filter)
      json(res, 200, {
        count: flows.rows.length, flowCount: flows.flowCount, scanned: page.items.length, events: flows.rows.map(withoutRowId),
        excluded: answer.excluded, delivery: answer.delivery, hasMore: page.hasMore, nextCursor: sealCursor(page.nextCursor)
      })
      return
    }

    if (route === '/api/events/search' && req.method === 'GET') {
      const q = url.searchParams.get('q') || ''
      const limitParam = parseLimitParam(url.searchParams.get('limit'), 'limit', API_LIMITS.search.fallback, API_LIMITS.search.max)
      if (!limitParam.ok) { json(res, 400, { error: limitParam.error }); return }
      const limit = limitParam.value
      if (q.length < 2) {
        json(res, 400, { error: 'Query must be at least 2 characters' })
        return
      }
      // Spec 026: the same query language the app uses. A half-typed
      // condition is refused rather than searched for as text, and a query
      // that fails reports the failure — `searchEvents` returned an empty list
      // for both, which a script cannot tell from "no events matched".
      const outcome = parseQuery(q)
      if (!outcome.ok) {
        json(res, 400, { error: 'Query could not be parsed', reason: outcome.reason, token: outcome.token })
        return
      }
      // `status:500` reads as a condition and was matched as text: an agent
      // asking for failed requests got whatever output happened to contain
      // the string. Only this one word is refused. Any other `word:value` is
      // text an operator does search for (`root:x`, `admin:admin`,
      // `localhost:8080`), and quoting `"status:500"` searches for it as text.
      const unsupported = outcome.parsed.tokens.find(({ raw, read }) => read === 'text' && /^status:\S/i.test(raw))
      if (unsupported) {
        json(res, 400, {
          error: 'Unsupported search field: status. Use HTTP history or HAR export for HTTP status codes',
          reason: 'unsupported-field', token: unsupported.raw
        })
        return
      }
      // Constitution IV: a page says whether it is the whole answer. A cursor
      // the store cannot read is refused rather than read as "first page",
      // which would hand a paging script the same page forever.
      const cursor = openCursor(url.searchParams.get('cursor'))
      if (cursor === false) { json(res, 400, { error: CURSOR_REFUSED }); return }
      try {
        // Through the worker a refusal keeps its message (the worker's
        // allowlist, query-protocol.ts READ_MESSAGES); any other failure
        // arrives as 'failed' or 'project-changed', never as raw error text.
        const request = { parsed: outcome.parsed, limit, cursor }
        const page = eventSearchRef ? await eventSearchRef(request) : executeEventQuery(request)
        // Paging is over the rows read; `deliver` judges them at a snapshot taken
        // after the query, which a search is not bounded by.
        const loaded = activeReadDelivery(page.items)
        const answer = collectDelivery(loaded, deliver(loaded))
        json(res, 200, {
          count: answer.rows.length,
          events: answer.rows.map(withoutRowId),
          excluded: answer.excluded,
          delivery: answer.delivery,
          hasMore: page.hasMore,
          nextCursor: sealCursor(page.nextCursor),
          ...(page.bodyCoverage?.behind ? { behind: page.bodyCoverage.behind } : {}),
          ...(page.toolSession ? { toolSession: page.toolSession } : {})
        })
      } catch (e) {
        json(res, 500, { error: 'Search failed', detail: (e as Error).message })
      }
      return
    }

    if (route === '/api/events/count' && req.method === 'GET') {
      json(res, 200, { count: getEventCount() })
      return
    }

    if (route === '/api/export/har' && req.method === 'GET') {
      if (rejectUnknownFields(res, url.searchParams.keys(), ['since', 'before', 'target_id', 'limit', 'scope_basis'], { target: 'target_id', scopeBasis: 'scope_basis' })) return
      const scopeBasisP = parseScopeBasis(url.searchParams.get('scope_basis'))
      if (!scopeBasisP.ok) { json(res, 400, { error: scopeBasisP.error }); return }
      const sinceP = parseTimeParam(url.searchParams.get('since'), 'since')
      const beforeP = parseTimeParam(url.searchParams.get('before'), 'before')
      const limitP = parseLimitParam(url.searchParams.get('limit'), 'limit', API_LIMITS.har.fallback, API_LIMITS.har.max)
      if (!sinceP.ok || !beforeP.ok || !limitP.ok) {
        json(res, 400, { error: [sinceP, beforeP, limitP].map((p) => (p.ok ? '' : p.error)).filter(Boolean)[0] })
        return
      }
      const since = sinceP.value, before = beforeP.value, limit = limitP.value
      const targetId = url.searchParams.get('target_id') || undefined
      // The rows an ad-hoc HAR has always read (scanner, logged tier, the same cap),
      // judged by `deliver` at a snapshot taken after the read. The file is then
      // written by the planned HAR's own writer from the delivered ids, sealed
      // (one `system:export_sealed` row, destination `api`, ruling 29) and only
      // then sent. A seal that cannot be written sends nothing.
      const requestEngagement = engagementId
      const config = activeExportConfig()
      // The scope this file is judged by is put on the chain first, if it is
      // not the chain's last scope version (Spec 077 FR-115 item 2).
      try { withEntrance(LEGACY_API, () => observeEffectiveScope(config, { engagementId, operatorId: primaryOperatorId })) }
      catch (e) { console.error('[export/har] scope version not recorded:', (e as Error).message); json(res, 500, { error: 'export failed' }); return }
      // Written to a private temp directory (0700, the file 0600) and removed in
      // `finally`: by the export worker the app gives the server (#19), or here.
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-har-'))
      try {
        const query = { since, before, targetId, limit, scopeBasis: scopeBasisP.value }
        const config = activeExportConfig()
        const written = harExporterRef ? await harExporterRef(query, config, workDir) : writeApiHar(query, config, path.join(workDir, 'redlog-export.har'))
        const { file, loaded, summary: delivered } = written
        // The file as it was written, read once: the digest the seal names is of
        // these bytes, and these bytes are what is sent.
        const bytes = fs.readFileSync(file)
        if (!projectOpen || requestEngagement !== engagementId) { json(res, 409, { error: 'engagement changed; export refused' }); return }
        withEntrance(LEGACY_API, () => sealExportedFile(engagementId,
          { exportId: randomUUID(), format: 'har', destination: 'api', artifactSha256: createHash('sha256').update(bytes).digest('hex') },
          loaded, delivered))
        // A send that fails from here on leaves the seal: the row records that the file was made.
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="redlog-export.har"' })
        res.end(bytes)
      } catch (e) {
        console.error('[export/har] failed:', (e as Error).stack || (e as Error).message)
        if (res.headersSent) res.end()
        else json(res, 500, { error: 'export failed' })
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true })
      }
      return
    }

    const bodyMatch = route.match(/^\/api\/http-body\/([a-f0-9]{64})$/)
    if (bodyMatch && req.method === 'GET') {
      const sha256 = bodyMatch[1]
      const file = `${sha256}.body`
      const encoding = url.searchParams.get('encoding') || 'text'
      if (encoding !== 'text' && encoding !== 'base64') { json(res, 400, { error: 'encoding must be text or base64' }); return }
      const referencing = eventIdsReferencingBody(sha256).flatMap((id) => queryEventById(id) ?? [])
      const loaded = activeReadDelivery(referencing)
      const answer = collectDelivery(loaded, deliver(loaded))
      const originalById = new Map(referencing.map(row => [row.id, row]))
      let unchanged = false
      let unchangedText = false
      let changed = false
      let replacement: string | undefined
      for (const row of answer.rows) {
        const original = originalById.get(row.id)!
        for (const refField of BODY_REF_FIELDS) {
          const ref = original.data[refField] as BodyRef | undefined
          if (ref?.file !== file || ref.sha256 !== sha256) continue
          if ((row.data[refField] as BodyRef | undefined)?.file === file) {
            unchanged = true
            unchangedText ||= ref.encoding === 'text'
            continue
          }
          changed = true
          const field = refField.slice(0, -4)
          const value = row.data[field]
          const inline = typeof value === 'string' ? value : (value as { data?: unknown } | undefined)?.data
          // A removed reference can point to a different body than the inline
          // field. Only a newly inlined replacement represents this file.
          if (typeof inline === 'string' && original.data[field] === undefined) replacement = inline
        }
      }
      // If any delivered reference required masking, a second reference to
      // the same body must not let the requester get the original bytes.
      const alsoStoredAsText = unchanged && !unchangedText && referencing.some(row => BODY_REF_FIELDS.some(field => {
        const ref = row.data[field] as BodyRef | undefined
        return ref?.file === file && ref.sha256 === sha256 && ref.encoding === 'text'
      }))
      const content = changed
        ? replacement === undefined ? null : Buffer.from(replacement).toString(encoding === 'base64' ? 'base64' : 'utf8')
        : unchanged && !alsoStoredAsText ? readHttpBody({ sha256, size: 0, file, encoding }) : null
      if (content === null) { json(res, 404, { error: 'body not found' }); return }
      json(res, 200, { data: content, encoding, file, ...(changed && { redacted: true }), delivery: answer.delivery })
      return
    }

    if (route === '/api/marker' && req.method === 'POST') {
      const body = await readJsonObject(req, res, 'marker', ['title', 'notes', 'target_id', 'targetId'], { target: 'target_id', note: 'notes' })
      if (!body) return
      const event = ingest({ agentType: 'marker', data: {
        title: capMarkerText(body.title, MARKER_TITLE_MAX) || 'Untitled',
        notes: capMarkerText(body.notes, MARKER_NOTES_MAX) || ''
      }, engagementId, operatorId: actorId,
      targetId: (body.target_id || body.targetId) as string | undefined, entrance: LEGACY_API }).event
      json(res, 201, event && writtenRow(principal, event))
      return
    }

    // A file the operator named in a `redlog attach` command (ruling 91): typing
    // the command is the pick, so there is no dialog. The row is written under
    // the legacy-api entrance, as every row this door writes is.
    if (route === '/api/artifact' && req.method === 'POST') {
      const body = await readJsonObject(req, res, 'artifact', ['path', 'terminal_id'])
      if (!body) return
      const filePath = body.path
      if (typeof filePath !== 'string' || !filePath || filePath.length > ARTIFACT_PATH_MAX || !path.isAbsolute(filePath)) {
        json(res, 400, { error: 'path must be an absolute path' })
        return
      }
      const terminalId = body.terminal_id
      if (terminalId !== undefined && (typeof terminalId !== 'string' || terminalId.length > ARTIFACT_TERMINAL_MAX)) {
        json(res, 400, { error: 'terminal_id must be a string of at most 200 characters' })
        return
      }
      const outcome = withEntrance(LEGACY_API, () => addArtifactRow(getProjectDir(), filePath, {
        source: 'terminal', engagementId, operatorId: actorId, refuseEmpty: true,
        ...(terminalId ? { terminalId } : {})
      }))
      if (!outcome.ok) {
        const failure = ARTIFACT_FAILURES[outcome.error]
        json(res, failure.status, { error: failure.text, code: outcome.error })
        return
      }
      if (outcome.eventId === null) {
        json(res, 500, { error: 'the file was copied but no row was recorded', code: 'not-recorded' })
        return
      }
      json(res, 201, {
        stored: outcome.stored, sha256: outcome.sha256, size: outcome.bytes,
        duplicate: outcome.duplicate, event_id: outcome.eventId
      })
      return
    }

    if (route === '/api/loot/scan' && req.method === 'POST') {
      const body = await readJsonObject(req, res, 'loot scan', ['text', 'targetId', 'source'], { target: 'targetId', target_id: 'targetId' })
      if (!body) return
      if (!lootDetectorRef) {
        json(res, 503, { error: 'Loot detector not available' })
        return
      }
      const text = String(body.text ?? '')
      if (text.length > LOOT_SCAN_MAX_CHARS) {
        json(res, 413, { error: `text exceeds ${LOOT_SCAN_MAX_CHARS} characters` })
        return
      }
      const loot = lootDetectorRef
      const findings = withEntrance(LEGACY_API, () => loot.scan(text, body.targetId as string | undefined, body.source as string | undefined))
      json(res, 200, { findings })
      return
    }

    // A capture check from the mitmproxy addon. It is a report about the
    // proxy path, not engagement traffic, so it is validated and handed on
    // and never ingested.
    if (route === '/api/http-verify' && req.method === 'POST') {
      const body = await readJsonObject(req, res, 'capture check', ['scheme', 'nonce', 'user_agent', 'rejected'], { userAgent: 'user_agent' })
      if (!body) return
      const report = parseVerifyReport(body)
      if (!report) { json(res, 400, { error: 'Not a verification report' }); return }
      // Same answer as an ingest while paused. A check is evidence that the
      // path records; with recording paused it would show "verified" for
      // traffic that is being dropped.
      if (eventBus.paused) { json(res, 200, { ok: true, skipped: 'recording paused' }); return }
      httpVerifySinkRef?.(report)
      json(res, 200, { ok: true })
      return
    }

    if (route === '/api/screenshot' && req.method === 'POST') {
      if (!screenshotAgentRef) {
        json(res, 503, { error: 'Screenshot agent not available' })
        return
      }
      const agent = screenshotAgentRef
      const filePath = await withEntrance(LEGACY_API, () => agent.captureNow('api'))
      if (filePath) { json(res, 200, { captured: true, filePath }); return }
      // A bare `captured: false` told the caller nothing — on Windows this
      // endpoint returned it for weeks while every screen thumbnail came back
      // empty, and no caller could tell that from "the screen had not changed".
      const why = getCaptureError('screenshot')
      json(res, 200, { captured: false, filePath: null, error: why?.message ?? 'screenshot not captured' })
      return
    }

    if (route === '/api/status' && req.method === 'GET') {
      json(res, 200, {
        ip: alertRuntimeRef?.ipStatus() || null,
        eventCount: getEventCount(),
        // Public response field: keeps its spelling (see scope-vocabulary.ts).
        scopeViolations: alertRuntimeRef?.scopeObservationCount() || 0,
        capture: getCaptureHealth()
      })
      return
    }

    if (route === '/api/capture' && req.method === 'GET') {
      json(res, 200, getCaptureHealth())
      return
    }

    if (route === '/api/config' && req.method === 'GET') {
      // The project's exclusion rules hold their pattern text and its salt.
      // Neither is delivered content (Spec 077 FR-024, FR-098): with both, the
      // salted hash a delivered rule row carries says which host was withheld.
      // The redaction lists are left out too: a mask word is, by definition,
      // a value the operator does not want read, such as a client name.
      const config = configLoaderRef?.getConfig()
      if (config && typeof config === 'object') {
        const { delivery: _deliveryRules, redaction: _maskWords, ...rest } = config as Record<string, unknown>
        json(res, 200, rest)
        return
      }
      json(res, 200, {})
      return
    }

    if (route === '/api/scope' && req.method === 'GET') {
      json(res, 200, {
        configured: !!alertRuntimeRef,
        targets: configLoaderRef?.getTargets() || [],
        // A count, and nothing about what was observed: the hosts and the
        // command text of out-of-scope activity do not leave through this
        // route (owner ruling 2026-12-04, Spec 077 Q15).
        // Public response field: keeps its spelling (see scope-vocabulary.ts).
        violationCount: alertRuntimeRef?.scopeObservationCount() || 0
      })
      return
    }

    if (route === '/api/recording' && req.method === 'GET') {
      json(res, 200, { recording: !eventBus.paused })
      return
    }

    if (route === '/api/recording' && req.method === 'POST') {
      // An explicit action or nothing changes: any body used to flip recording,
      // so a malformed post from a broken integration paused capture.
      const body = await readJsonObject(req, res, 'recording change', ['action'])
      if (!body) return
      const action = parseRecordingAction(body)
      if (!action) { json(res, 400, { error: 'action must be "pause", "resume" or "toggle"' }); return }
      if (action === 'pause') eventBus.pause('api')
      else if (action === 'resume') eventBus.resume('api')
      else {
        if (eventBus.paused) eventBus.resume('api'); else eventBus.pause('api')
      }
      json(res, 200, { recording: !eventBus.paused })
      return
    }

    if (route === '/api/operators' && req.method === 'GET') {
      json(res, 200, { operators: listOperators().map(publicOperator) })
      return
    }

    // Replay a builtin-terminal command by pulling its stdout out of the
    // asciinema .cast on disk instead of storing it in the chain. Given a
    // command_end event id, we find the matching session_start (same
    // terminalId) to get its castPath, then slice the .cast from the
    // preceding command_start to command_end.
    if (route === '/api/terminal/replay' && req.method === 'POST') {
      const requestEngagement = engagementId
      const body = await readJsonObject(req, res, 'replay', ['eventId'], { event_id: 'eventId' })
      if (!body) return
      const eventId = body.eventId
      if (typeof eventId !== 'string' || !eventId) { json(res, 400, { error: 'eventId required' }); return }
      const found = queryEventById(eventId)
      if (!found) { json(res, 404, { error: 'event not found' }); return }
      const fd = found.data as Record<string, unknown>
      if (found.agentType !== 'shell' || fd.subtype !== 'command_end' || fd.source !== 'builtin-terminal' || !fd.terminalId) {
        json(res, 400, { error: 'not a builtin-terminal command_end event' }); return
      }
      // The command_end row goes through `deliver`. A withheld row answers like a
      // missing one, and what is read out of it below is the row as delivered.
      const loaded = activeReadDelivery([found])
      const answer = collectDelivery(loaded, deliver(loaded))
      const target = answer.rows[0]
      if (!target) { json(res, 404, { error: 'event not found' }); return }
      const td = target.data as Record<string, unknown>
      const sess = typeof fd.recordingId === 'string' ? queryBuiltinTerminalSessionStart(fd.recordingId) : null
      const castPath = sess?.data?.castPath as string | undefined
      if (!castPath) { json(res, 404, { error: 'no cast file for this recording' }); return }
      // v0.6.93 P0-D: castPath comes from an event whose `data` was written
      // by an attacker with a valid token — verify the resolved path is
      // inside the project's casts/ directory before reading. Was:
      // arbitrary-file-read via forged session_start `{castPath:"/…/.ssh/id_ed25519"}`.
      let castsDir: string
      try { castsDir = path.join(getProjectDir(), 'casts') } catch { json(res, 500, { error: 'no active project' }); return }
      // A name inside casts/ is not enough: a link planted there reads the
      // file it points at. Real path, regular file, inside the real casts/.
      const resolvedCast = isInsideDir(castsDir, path.resolve(castPath)) ? resolveContainedFile(castsDir, castPath) : null
      if (!resolvedCast) {
        json(res, 403, { error: 'castPath outside project casts directory' })
        return
      }
      const duration = Number(td.duration_sec ?? 0) * 1000
      // Guard against zero-duration events (instantaneous commands still get
      // a small window so echoed prompt/output isn't lost to rounding).
      // #328: never before the previous command's end in this recording. A
      // window wider than its own command reads the one before, which may be
      // withheld; one with nothing left between the two ends reads nothing.
      const floorMs = typeof fd.recordingId === 'string' && typeof sess?.rowId === 'number' && typeof found.rowId === 'number'
        ? queryPreviousBuiltinCommandEndAt(fd.recordingId, sess.rowId, found.rowId) : null
      const startMs = Math.max(target.timestamp - Math.max(duration, 100), floorMs ?? -Infinity)
      // v0.9.6 (T2): prefer the byte range stamped at capture time — O(len)
      // instead of streaming the file from 0. Unbracketed pairs use the time window.
      const io = td.io as { off?: number; len?: number } | undefined
      const bracketed = typeof io?.off === 'number' && typeof io.len === 'number' && io.len > 0
        ? await readCastRange(resolvedCast, io.off, io.len)
        : null
      // Defence in depth for a bad bracket. `readCastRange` returns a valid
      // slice containing zero complete cast events when the range lands
      // mid-line, and `?? fallback` does not fire on that — so replay answered
      // "0 bytes" rather than dropping to the time window that exists for
      // exactly this case. An empty bracket is a failed bracket.
      //
      // The bracket that made this reachable (offsets short by the cast
      // header's length) is fixed in terminal-manager; this stays because a
      // range can also be invalidated by a truncated or rotated cast, and
      // silently returning nothing is the worst available answer.
      const slice = bracketed && bracketed.bytes > 0
        ? bracketed
        : startMs >= target.timestamp
          ? { events: [], text: '', bytes: 0, truncated: false, castStartMs: 0, frameSpanMs: null }
          : await readCastSlice(resolvedCast, startMs, target.timestamp)
      if (!projectOpen || requestEngagement !== engagementId) { json(res, 409, { error: 'engagement changed; replay refused' }); return }
      if (!slice) { json(res, 500, { error: 'failed to read cast file' }); return }
      // Both the byte range and the time window answer to the same check.
      if (typeof fd.recordingId === 'string' && sess && replayOverlapsWithheld({
        recordingId: fd.recordingId, terminalId: String(sess.data.terminalId ?? fd.terminalId), startedAt: sess.timestamp
      }, slice)) {
        json(res, 403, { error: 'replay would carry a withheld command' }); return
      }
      const replay = { ...target, data: { subtype: td.subtype as string, output: slice.text, castPath } }
      const masked = loaded.redact?.(replay).data ?? replay.data
      if (masked !== replay.data) answer.delivery.result.redacted = 1
      json(res, 200, {
        command: td.command,
        exitCode: td.exit_code,
        durationSec: td.duration_sec,
        castPath: masked.castPath,
        startMs,
        endMs: target.timestamp,
        bytes: slice.bytes,
        text: masked.output,
        truncated: slice.truncated,
        delivery: answer.delivery
      })
      return
    }

    if (route === '/api/chain' && req.method === 'GET') {
      const last = listAnchors(1)[0] ?? null
      json(res, 200, { length: getChainLength(), lastAnchor: last })
      return
    }

    if (route === '/api/anchors' && req.method === 'GET') {
      const limit = parseLimitParam(url.searchParams.get('limit'), 'limit', API_LIMITS.anchors.fallback, API_LIMITS.anchors.max)
      if (!limit.ok) { json(res, 400, { error: limit.error }); return }
      json(res, 200, { anchors: listAnchors(limit.value) })
      return
    }

    if (route === '/api/anchors' && req.method === 'POST') {
      const anchor = await withEntrance(LEGACY_API, () => anchorNow())
      if (anchor && 'skipped' in anchor) { json(res, 409, { skipped: anchor.skipped }); return }
      json(res, anchor ? 201 : 400, { anchor })
      return
    }

    if (route === '/api/export/bundle' && req.method === 'POST') {
      if (rejectUnknownFields(res, url.searchParams.keys(), [])) return
      const body = await readJsonObject(req, res, 'export', ['scope_basis'], { scopeBasis: 'scope_basis' }, true)
      if (!body) return
      const scopeBasisP = parseScopeBasis(body.scope_basis)
      if (!scopeBasisP.ok) { json(res, 400, { error: scopeBasisP.error }); return }
      const scopeBasis = scopeBasisP.value
      try {
        const config = activeExportConfig()
        // Spec 077 FR-115 item 2, as for the HAR above.
        withEntrance(LEGACY_API, () => observeEffectiveScope(config, { engagementId, operatorId: primaryOperatorId }))
        const scope = activeExportScope(config)
        const exporter = bundleExporterRef
        const basisOpt = scopeBasis ? { scopeBasis } : {}
        const bundle = await withEntrance(LEGACY_API, () => exporter ? exporter(engagementId, { scope, ...basisOpt }) : exportBundle(engagementId, { scope, requireScopeVersion: true, ...basisOpt }))
        json(res, 201, { outDir: bundle.outDir, manifest: bundle.manifest })
      } catch (e) {
        const err = e as Error
        // Log stack to main-process stderr so the failure is diagnosable
        // from an installed .app (`Console.app` or CLI). The JSON body still
        // gets only the message so tokens/paths don't leak to logs the caller
        // may forward.
        // v0.6.96 Sec-1: don't return err.stack in the HTTP response — leaks
        // absolute paths + module layout to any token holder. Stack stays in
        // console.error for local debugging.
        console.error('[export/bundle] failed:', err.stack || err.message)
        json(res, 500, { error: 'export failed' })
      }
      return
    }

    if (route === '/api/clock' && req.method === 'GET') {
      json(res, 200, {
        ntpOffsetMs: getNtpOffsetMs(),
        lastQueryAt: getLastNtpQuery(),
        hostWallMs: Date.now()
      })
      return
    }

    if (route === '/api/anchors/verify' && req.method === 'GET') {
      const full = url.searchParams.get('full') === '1'
      // v0.6.95 P0-4a: full walk goes through the async, chunked variant so
      // the main loop keeps servicing other HTTP requests while it runs.
      json(res, 200, full ? await withEntrance(LEGACY_API, () => verifyChainFullAsync()) : verifyLatestAnchor())
      return
    }

    if (route === '/api/anchors/upgrade-all' && req.method === 'POST') {
      const result = await withEntrance(LEGACY_API, () => upgradeAllPending())
      json(res, 200, result)
      return
    }

    const upgradeMatch = route.match(/^\/api\/anchors\/([^/]+)\/upgrade$/)
    if (upgradeMatch && req.method === 'POST') {
      const result = await withEntrance(LEGACY_API, () => upgradeAnchor(decodeURIComponent(upgradeMatch[1])))
      if (result && 'skipped' in result) { json(res, 200, { skipped: result.skipped }); return }
      json(res, result ? 200 : 404, { anchor: result })
      return
    }

    const otsMatch = route.match(/^\/api\/anchors\/([^/]+)\/ots$/)
    if (otsMatch && req.method === 'GET') {
      const anchor = getAnchorById(decodeURIComponent(otsMatch[1]))
      if (!anchor) { json(res, 404, { error: 'Anchor not found' }); return }
      const calendarFilter = url.searchParams.get('calendar')
      const receipt = anchor.calendarReceipts.find((r) =>
        r.ok && r.receiptB64 && (!calendarFilter || r.calendar === calendarFilter)
      )
      if (!receipt || !receipt.receiptB64) {
        json(res, 404, { error: 'No successful calendar receipt available for this anchor' })
        return
      }
      const bundle = buildOtsBundle(anchor.headHash, receipt.receiptB64)
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="redlog-anchor-${anchor.id}.ots"`,
        'Content-Length': String(bundle.length),
        'X-Redlog-Head-Hash': anchor.headHash,
        'X-Redlog-Calendar': receipt.calendar
      })
      res.end(bundle)
      return
    }

    json(res, 404, { error: `Unknown route: ${req.method} ${route}` })
  } catch (err) {
    // Includes a body nested past the stack (RangeError) that slipped the depth
    // check: the client learns that the request failed, not the internals.
    internalError(res, route, err)
  }
}

function createApiHttpServer(): http.Server {
  return http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => internalError(res, 'request', err))
  })
}

function boundPort(s: http.Server, fallback: number): number {
  const addr = s.address()
  return typeof addr === 'object' && addr ? addr.port : fallback
}

/** At start a port that is taken gives a free one instead: the hooks follow
 *  `api-port`, so recording works wherever the API landed. The address is
 *  127.0.0.1 and nothing else (test/api-cross-site.test.ts reads every listen). */
export function startApiServer(port = DEFAULT_API_PORT): Promise<number> {
  return new Promise((resolve, reject) => {
    removeStaleTokenTemps()
    writePrimaryToken()

    server = createApiHttpServer()

    server.listen(port, '127.0.0.1', () => {
      const actualPort = boundPort(server!, port)
      listeningPort = actualPort
      writePort(actualPort)
      resolve(actualPort)
    })

    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        server!.listen(0, '127.0.0.1')
      } else {
        reject(err)
      }
    })
  })
}

export type ApiMoveResult = { ok: true; port: number } | { ok: false; port: number; error: 'invalid-port' | 'in-use' | 'not-running' | 'failed' }

/** C3.2: Settings moved the API to another port. The new listener is bound,
 *  on 127.0.0.1 only, before the old one stops, and `api-port` names the
 *  new port only once it answers. A port that cannot be bound leaves the API
 *  where it was, and says why: unlike a start, a move does not fall back to a
 *  free port the operator did not choose.
 *
 *  Every reader takes the port from `api-port` per event (the shell hooks,
 *  the outbox sender, PowerShell, the CLI, the plugins), so the next event
 *  goes to the new port. One already on its way to the old port is refused
 *  once the old listener closes, and is spooled and replayed like any event
 *  sent while RedLog was closed. */
export function moveApiServer(port: number): Promise<ApiMoveResult> {
  const from = listeningPort
  if (!isApiPort(port)) return Promise.resolve({ ok: false, port: from, error: 'invalid-port' })
  const old = server
  if (!old) return Promise.resolve({ ok: false, port: from, error: 'not-running' })
  if (port === from) return Promise.resolve({ ok: true, port })
  return new Promise((resolve) => {
    const next = createApiHttpServer()
    const bindFailed = (err: NodeJS.ErrnoException): void => {
      next.close()
      resolve({ ok: false, port: from, error: err.code === 'EADDRINUSE' || err.code === 'EACCES' ? 'in-use' : 'failed' })
    }
    next.once('error', bindFailed)
    next.listen(port, '127.0.0.1', () => {
      // Bound: an error from here on is the live API's, not this move's, and
      // must not close it (C3.2 review).
      next.removeListener('error', bindFailed)
      next.on('error', (err) => console.error('[api] server error:', err))
      const actualPort = boundPort(next, port)
      try {
        writePort(actualPort)
      } catch (e) {
        // The hooks would keep sending to the old port: stay there.
        console.error('[api] the new port was not written; the API stays on', from, (e as Error).message)
        next.close()
        resolve({ ok: false, port: from, error: 'failed' })
        return
      }
      server = next
      listeningPort = actualPort
      old.close()
      old.closeIdleConnections()
      resolve({ ok: true, port: actualPort })
    })
  })
}

export function onApiProjectOpen(): void {
  // Per-project token isolation (docs/archive/DESIGN-OPEN-ITEMS.md §2). Each engagement
  // carries its own API secret under its project dir; it is mirrored to the
  // global ~/.redlog/api-token so the shell hook and CLI — which read that path
  // on every call — pick up the current project's token on a switch. A token
  // from one engagement therefore does not authenticate against another, and a
  // finished engagement's token can be revoked without touching the others.
  // Only one project is served at a time, so this is secret hygiene, not
  // concurrent isolation. Falls back to the bootstrap token if the project dir
  // is unavailable.
  let ownToken = false
  try {
    const projectDir = getProjectDir()
    const projTokenPath = path.join(projectDir, 'api-token')
    // A restored project never takes a token from its backup: the restore
    // leaves token files out, and on the first open after it any file still
    // found here (a spelling the filter missed) is replaced, not read.
    const restoredFirstOpen = restoredTokenPending(projectDir)
    let token = ''
    if (!restoredFirstOpen && fs.existsSync(projTokenPath)) {
      token = fs.readFileSync(projTokenPath, 'utf-8').trim()
    }
    if (token) {
      token = upgradeProjectToken(projTokenPath, token)
    } else {
      // A new project has no token to demote; its first is of the new shape.
      token = newOperatorToken()
      // Removed first: a backup's file may be read-only, and on APFS or NTFS
      // `API-TOKEN` is this path. `wx` then refuses anything still in the way.
      if (restoredFirstOpen) fs.rmSync(projTokenPath, { force: true })
      fs.writeFileSync(projTokenPath, token, { mode: 0o600, flag: restoredFirstOpen ? 'wx' : 'w' })
      try { restrictToOwner(projTokenPath) } catch { /* best-effort on win32 */ }
      if (restoredFirstOpen) {
        try { markRestoredTokenIssued(projectDir) } catch (e) {
          // The next open replaces the token once more; nothing is read from the backup.
          console.error('[api] the restored project has a new token; marking restored-from.json failed:', e)
        }
      }
    }
    primaryToken = token
    ownToken = true
    writeMachineToken(token)
    mirrorOperatorToken(token)
  } catch (e) {
    if (!ownToken) {
      // The project's token could not be read or written (a directory named
      // api-token, a read-only folder). What is in memory is the previous
      // project's token, or the bootstrap one: registered for this project it
      // would let one token into two projects. A fresh one, kept in memory
      // only, serves this session; the next open tries the file again.
      primaryToken = newOperatorToken()
      console.error('[api] the project token was not read or written; this session uses a new token kept in memory only:', (e as Error).message)
      try { writeMachineToken(primaryToken) } catch (w) { console.error('[api] ~/.redlog/api-token was not written:', (w as Error).message) }
      mirrorOperatorToken(primaryToken)
    } else {
      console.error('[api] ~/.redlog/api-token was not written:', (e as Error).message)
    }
  }
  ensurePrimaryOperator(primaryOperatorId, primaryOperatorName, primaryToken)
  projectOpen = true
}

export function onApiProjectClose(): void {
  projectOpen = false
  // Before stopProject closes the database: refusals counted in this project
  // are written to it (ingest/nesting-ceiling.ts).
  try { flushNestingRefusals() } catch (e) { console.error('[api] the refusal count could not be written before close:', e) }
}

export type TokenRotation =
  | { ok: true; revokedLegacy: number; projectFile: string; machineFile: string }
  | { ok: false; error: 'no-project' | 'failed' | 'mirror-failed'; detail?: string }

/** C3.2: Settings rotated the open project's operator token. From the moment
 *  this returns, the old value is refused (401) and so is the project's legacy
 *  value from before the upgrade, if it has one; no grace period. The order
 *  keeps every failure on the safe side:
 *
 *  1. The legacy value is revoked. If the registry cannot be written, nothing
 *     else changes and the rotation fails: no old value may stay accepted.
 *  2. The new value goes into the project's api-token, the file each open
 *     takes the operator's token from (ensurePrimaryOperator). A crash after
 *     this step is finished by the next open.
 *  3. The database takes the new value: the old one is refused from the next
 *     request on (resolveOperatorByToken). On failure the project file is put
 *     back and the old token stays in force.
 *  4. ~/.redlog/api-token and the operator mirror take the new value. The
 *     hooks, the outbox sender, PowerShell, the CLI and the plugins read it for
 *     every event. An event sent with the old value between 3 and 4 gets a 401
 *     and is spooled with its identity and replayed by RedLog itself, which
 *     needs no token. If this step fails the old token is already refused, and
 *     the answer says so: rotate again.
 *
 *  A request authenticated before step 3 finishes as the principal it was
 *  authenticated as; none outlives its own response (the API has no streams).
 *  Source credentials (`rlc1.`) are not touched: each has its own rotation. */
export function rotateOperatorToken(): TokenRotation {
  if (!projectOpen || !engagementId || !primaryOperatorId) return { ok: false, error: 'no-project' }
  const projectFile = path.join(getProjectDir(), 'api-token')
  const before = primaryToken
  let revokedLegacy: number
  try { revokedLegacy = revokeProjectLegacy(engagementId) } catch (e) {
    return { ok: false, error: 'failed', detail: `the legacy token was not revoked: ${(e as Error).message}` }
  }
  const fresh = newOperatorToken()
  try {
    writePrivateFileAtomic(projectFile, fresh)
    try { restrictToOwner(projectFile) } catch { /* best-effort on win32 */ }
  } catch (e) {
    return { ok: false, error: 'failed', detail: `the project token file was not written: ${(e as Error).message}` }
  }
  let stored = false
  try { stored = updateOperatorToken(primaryOperatorId, fresh) } catch (e) {
    console.error('[api] the rotated token was not stored:', (e as Error).message)
  }
  if (!stored) {
    try { writePrivateFileAtomic(projectFile, before) } catch (e) {
      // The next open takes the file's value: the new one, which is then
      // finished as a rotation. The old one stays in force until then.
      console.error('[api] the project token file was not restored:', (e as Error).message)
    }
    return { ok: false, error: 'failed', detail: 'the database did not take the new token; the old one is still in force' }
  }
  primaryToken = fresh
  try {
    writeMachineToken(fresh)
  } catch (e) {
    return { ok: false, error: 'mirror-failed', detail: (e as Error).message }
  }
  mirrorOperatorToken(fresh)
  return { ok: true, revokedLegacy, projectFile, machineFile: TOKEN_PATH }
}

export function stopApiServer(): void {
  server?.close()
  server = null
  projectOpen = false
  // Deliberately NOT deleting TOKEN_PATH / PORT_PATH here anymore. Rationale:
  // the previous behaviour caused a class of hard-to-diagnose CLI failures
  // where the operator saw a live API on 6660 (via `lsof` / curl `/api/health`)
  // but `redlog-cli` bailed with "no api-token found". Root cause: on this box
  // the app process outlived what looked like a normal shutdown handshake, then
  // something (macOS session restore, a Finder move, an operator cleanup)
  // dropped the files while the port was still bound — and `stopApiServer`'s
  // eager delete matched that same shape. The files are mode 0600 anyway, so
  // leaving them around across restarts costs nothing; a future startApiServer
  // rewrites them unconditionally. Self-heal below rewrites on demand too.
}

/**
 * Idempotent — writes the token/port files if either is missing. Called from
 * the request handler so a live server always has matching sidecar files even
 * if the operator deleted them (or macOS did). Cheap: two `fs.existsSync`
 * calls per request; only writes when actually missing.
 */
function selfHealSidecarFiles(): void {
  if (!primaryToken) return
  try {
    if (!fs.existsSync(TOKEN_PATH)) writeMachineToken(primaryToken)
    if (listeningPort && !fs.existsSync(PORT_PATH)) writePort(listeningPort)
  } catch { /* best effort */ }
}

export function getApiToken(): string {
  return primaryToken
}

export function getApiPort(): number {
  return listeningPort
}

// v0.6.96 Clean-2: removed getPrimaryOperatorSnapshot() — was never called.
// Callers that want the primary operator import getPrimaryOperator from
// './db/operators' directly.
