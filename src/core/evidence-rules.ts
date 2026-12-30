// The verification rules an evidence bundle is judged by, in one place.
//
// Three readers apply them: the exporter (to declare what it leaves out and to
// seal what it ships), the in-app checks (the Integrity walk over the project
// database and the self-check of every bundle the app writes), and the
// standalone tools/redlog-verify.py a recipient runs. The Python file is a port
// of this module, not a second design; test/evidence-vectors.test.ts runs the
// same tampered bundles through both and requires the same verdict. A rule
// changed here and not there fails that test. docs/audit-trail.md says what the
// rules prove and what they cannot.

import crypto from 'crypto'
import { canonicalStringify } from './db/event-write'

/** The newest bundle version both verifiers understand. v5 (Spec 077 FR-042):
 *  every chain position from the first row to the head is a full row or a
 *  stub, the manifest counts what was withheld, and two derived files
 *  (`kinds.json`, `intervals.jsonl`; Spec 072 FR-060) travel in it. Both
 *  verifiers keep verifying v1–v4 bundles as before: those are bundles that
 *  already exist (owner instruction, 2026-12-24). */
export const BUNDLE_VERSION = 5
/** v4: the export seal (system.export_sealed) and declared omissions. Still
 *  what the writer produces when a bundle cannot be written as v5 yet
 *  (`bundle-export.ts` `v5Blockers`). */
export const LEGACY_BUNDLE_VERSION = 4
/** v6 (B2d-4, owner's choice A, 2026-12-30): a re-export that carries its
 *  source's export as a source section (specs/077-personal-content-and-delivery/
 *  reexport-nested-source.md). Every other export is still v5. A verifier from
 *  before v6 stops at the version with exit 2 instead of reading the source's
 *  seal in mid-chain as a break. */
export const SOURCE_SECTION_BUNDLE_VERSION = 6
/** The newest version both verifiers read. */
export const NEWEST_BUNDLE_VERSION = 6
/** Where a v6 bundle carries its source's manifest, byte for byte. */
export const SOURCE_MANIFEST_PATH = 'source/manifest.json'
/** Where a v6 bundle carries its source's operators.json, byte for byte: the
 *  keys the source section is checked with. */
export const SOURCE_OPERATORS_PATH = 'source/operators.json'
export const SEAL_SUBTYPE = 'export_sealed'
export const SEAL_VERSION = 1

/** Exit codes shared by both verifiers. 1, 2 and 3 predate v4 and keep their
 *  meaning; 4 and 5 are new. When several apply the lowest-numbered failure
 *  among 2, 1, 4, 5 is returned, then 3. */
export const VERIFY_EXIT = {
  verified: 0,
  failed: 1,
  malformed: 2,
  notAuthenticated: 3,
  /** an attachment's bytes differ from the digest its event recorded at
   *  capture, or (v4) an attachment an event refers to is absent and the
   *  export did not declare leaving it out */
  attachmentMismatch: 4,
  /** the bundle differs from what its export sealed, or a signed v4 bundle
   *  carries no seal (and `--require-seal` on an unsealed bundle) */
  sealMismatch: 5,
  /** Spec 073 FR-039: everything else verified, but an operator's signing key
   *  changed on the chain without the previous key's endorsement, so the rows
   *  after the change are signed by a key only the change row vouches for.
   *  `--hash-only` accepts it, as it accepts an unsigned chain. */
  keyChangeUnendorsed: 6
} as const
export type VerifyCategory = keyof typeof VERIFY_EXIT

export const ATTACHMENT_DIRS = ['screenshots/', 'casts/', 'http-bodies/', 'artifacts/', 'agent-transcripts/'] as const

/** Body-store pointers whose `sha256` names `http-bodies/<sha256>.body`.
 *  The union of content-contract's BODY_REF_FIELDS and delivery/body-refs's
 *  BODY_REF_FOR values; test/evidence-vectors.test.ts keeps all three equal. */
export const BODY_REF_KEYS = [
  'request_body_ref', 'response_body_ref', 'ws_body_ref', 'tcp_body_ref',
  'stdout_ref', 'stderr_ref', 'output_body_ref', 'output_ref'
] as const

export type AttachmentKind = 'screenshot' | 'cast' | 'httpBody' | 'artifact' | 'agentTranscript'
export interface AttachmentRef {
  /** bundle-relative path */
  path: string
  kind: AttachmentKind
  sha256: string
  /** `prefix`: the digest covers only the first `bytes` of the file (an AI
   *  transcript keeps growing after its snapshot event). Otherwise the whole
   *  file, and `bytes` is its recorded size when the event gave one. */
  bytes: number | null
  prefix: boolean
}

const HEX64 = /^[0-9a-f]{64}$/
const plainName = (name: unknown): name is string =>
  typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' && !/[\\/\0]/.test(name)
/** Last component of a path written on any platform. */
const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? ''
const size = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null)
const hex = (v: unknown): v is string => typeof v === 'string' && HEX64.test(v)

/** Spec 071 FR-012: a `session_end` names the built-in terminal's cast
 *  digests only when RedLog wrote it. Those rows are written in-process
 *  (main/terminal-manager.ts); one posted to the API or carried by a spool
 *  file is the producer's word, and could otherwise name a genuine recording
 *  with a wrong digest. A row written before the stamp is read as before.
 *  tools/redlog-verify.py `_casts_are_the_terminals` is the same rule. */
function castsAreTheTerminals(data: Record<string, unknown>): boolean {
  if (!Object.prototype.hasOwnProperty.call(data, '_ingest')) return true
  const stamp = data._ingest
  return stamp !== null && typeof stamp === 'object' && !Array.isArray(stamp) && (stamp as Record<string, unknown>).producer === 'in-process'
}

/** A row as the provenance rule reads it. `hashChecked`: the row's own hash
 *  was recomputed and matched — false for a logged row (the tier is not
 *  hashed row by row) and for a row the export declared transformed. */
export interface ProvenanceRow {
  tier: 'chained' | 'logged'
  hashChecked: boolean
  sessionId: unknown
  agentType: unknown
  /** the parsed `data` column */
  data: unknown
}
/** Receiver provenance by tier (Spec 071 FR-022–024). A logged row is never
 *  proven: its stamp has no per-row tamper protection (FR-024). `stamped`
 *  counts the logged rows among `selfDescribed` that carry `_ingest`. */
export interface ProvenanceCounts {
  chained: { proven: number; selfDescribed: number; undetermined: number }
  logged: { selfDescribed: number; stamped: number; undetermined: number }
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
/** The receiver's stamp: an object under `_ingest`. Anything else there is
 *  not one the receiver wrote. */
const hasStamp = (data: unknown): boolean => isObject(data) && Object.prototype.hasOwnProperty.call(data, '_ingest') && isObject(data._ingest)

/**
 * Spec 071 FR-022: a row's receiver provenance is proven if and only if the
 * row carries `_ingest` and the `system` `session_start` of its `session_id`
 * carries it too; other rows are self-described; a row whose session has no
 * `session_start` in the bundle cannot be determined.
 *
 * Read conservatively where the spec is silent:
 *  - a stamp counts only under a checked hash, on the row and on the start:
 *    a logged row (FR-024) or a transformed row is at most self-described,
 *    and a transformed start proves none of its session;
 *  - only a chained `system` row is a session start (the writer never puts
 *    one in the logged tier, event-write.ts LOGGED_TIER);
 *  - a session with several starts is proven only when every one of them is
 *    stamped;
 *  - order does not matter: a start after its session's rows still decides
 *    them.
 * tools/redlog-verify.py `receiver_provenance` is the same rule;
 * test/receiver-provenance.test.ts runs both over the same vectors.
 */
export function receiverProvenance(rows: readonly ProvenanceRow[]): ProvenanceCounts {
  /** session id → every start of it carries a checked stamp */
  const starts = new Map<string, boolean>()
  for (const r of rows) {
    if (r.tier !== 'chained' || r.agentType !== 'system' || typeof r.sessionId !== 'string' || !isObject(r.data) || r.data.subtype !== 'session_start') continue
    starts.set(r.sessionId, (starts.get(r.sessionId) ?? true) && r.hashChecked && hasStamp(r.data))
  }
  const out: ProvenanceCounts = { chained: { proven: 0, selfDescribed: 0, undetermined: 0 }, logged: { selfDescribed: 0, stamped: 0, undetermined: 0 } }
  for (const r of rows) {
    const start = typeof r.sessionId === 'string' ? starts.get(r.sessionId) : undefined
    const tier = r.tier === 'logged' ? out.logged : out.chained
    if (start === undefined) tier.undetermined++
    else if (r.tier === 'logged') { out.logged.selfDescribed++; if (hasStamp(r.data)) out.logged.stamped++ }
    else if (start && r.hashChecked && hasStamp(r.data)) out.chained.proven++
    else out.chained.selfDescribed++
  }
  return out
}

/** The attachment digests an event recorded when it was captured. */
export function attachmentRefs(agentType: string, data: Record<string, unknown>): AttachmentRef[] {
  const out: AttachmentRef[] = []
  const subtype = data.subtype
  if (agentType === 'screenshot' && plainName(data.filename) && hex(data.sha256)) {
    out.push({ path: `screenshots/${data.filename}`, kind: 'screenshot', sha256: data.sha256, bytes: size(data.size), prefix: false })
  }
  if (agentType === 'shell' && subtype === 'session_end' && castsAreTheTerminals(data)) {
    const segments = Array.isArray(data.castSegments) ? data.castSegments as Array<Record<string, unknown>> : []
    if (segments.length > 0) {
      for (const s of segments) {
        const name = typeof s?.path === 'string' ? baseName(s.path) : ''
        if (plainName(name) && hex(s.sha256)) out.push({ path: `casts/${name}`, kind: 'cast', sha256: s.sha256, bytes: size(s.bytes), prefix: false })
      }
    } else if (typeof data.castPath === 'string' && hex(data.castSha256)) {
      // Recordings that predate segments: one file, one digest.
      const name = baseName(data.castPath)
      if (plainName(name)) out.push({ path: `casts/${name}`, kind: 'cast', sha256: data.castSha256, bytes: size(data.castBytes), prefix: false })
    }
  }
  if (agentType === 'file_transfer' && subtype === 'artifact_added' && typeof data.stored === 'string' && hex(data.sha256)) {
    const [dir, name, ...rest] = data.stored.split('/')
    if (dir === 'artifacts' && plainName(name) && rest.length === 0) out.push({ path: data.stored, kind: 'artifact', sha256: data.sha256, bytes: size(data.size), prefix: false })
  }
  if (agentType === 'agent' && subtype === 'transcript_snapshot' && typeof data.snapshot_path === 'string' && hex(data.cumulative_sha256)) {
    const name = baseName(data.snapshot_path), bytes = size(data.cumulative_bytes)
    if (plainName(name) && bytes !== null) out.push({ path: `agent-transcripts/${name}`, kind: 'agentTranscript', sha256: data.cumulative_sha256, bytes, prefix: true })
  }
  for (const key of BODY_REF_KEYS) {
    const ref = data[key] as Record<string, unknown> | undefined
    if (ref && typeof ref === 'object' && hex(ref.sha256)) {
      out.push({ path: `http-bodies/${ref.sha256}.body`, kind: 'httpBody', sha256: ref.sha256, bytes: size(ref.size), prefix: false })
    }
  }
  return out
}

export const sha256Hex = (s: string | Buffer): string => crypto.createHash('sha256').update(s).digest('hex')

/** What a seal's `manifestSha256` covers: the manifest as written, without its
 *  `seal` block and without the `events.jsonl` file entry. Both are written
 *  after the seal row exists (that row is the last line of events.jsonl, and
 *  the seal commits to the lines before it separately), so they cannot be in
 *  what it commits to. Everything else the manifest says — the file list,
 *  declared omissions, tiers, evidence kind, plan, scope policy — is. */
export function sealedManifestDigest(manifest: Record<string, unknown>): string {
  const copy = JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>
  delete copy.seal
  if (Array.isArray(copy.files)) copy.files = (copy.files as Array<{ path?: unknown }>).filter((f) => f?.path !== 'events.jsonl')
  return sha256Hex(canonicalStringify(copy))
}

/** The canonical payload a chained row's hash and signature cover. The
 *  writer builds the same object in db/event-write.ts. */
export function chainedRowCanonical(row: {
  id: unknown; timestamp: unknown; engagement_id: unknown; session_id: unknown; operator_id: unknown; agent_type: unknown
  hostname: unknown; source_ip: unknown; target_id: unknown; prev_hash: unknown; created_at: unknown; monotonic_ns: unknown; ntp_offset_ms: unknown
}, parsedData: unknown): string {
  return canonicalStringify({
    id: row.id,
    timestamp: row.timestamp,
    engagementId: row.engagement_id,
    sessionId: row.session_id,
    operatorId: row.operator_id,
    agentType: row.agent_type,
    hostname: row.hostname,
    sourceIP: row.source_ip,
    targetId: row.target_id,
    data: parsedData,
    prevHash: row.prev_hash,
    createdAt: row.created_at,
    monotonicNs: row.monotonic_ns,
    ntpOffsetMs: row.ntp_offset_ms,
    tier: 'chained'
  })
}

/** Authentication of a chain. Hashes can be recomputed by anyone, so once
 *  signing is in use (a row carries a signature, or an operator has a signer
 *  key) an unsigned row, or a signed row whose operator has no key to check it
 *  against, is a failure, not a counter. `hashOnly` accepts that explicitly
 *  and reports the chain as not authenticated instead. */
export function authenticationVerdict(c: {
  signingInUse: boolean; unsigned: number; noPubKey: number; uncheckable?: number; hashOnly?: boolean
}): { state: 'verified' | 'none' | 'failed'; reasons: string[] } {
  if (!c.signingInUse) return { state: 'none', reasons: [] }
  const reasons: string[] = []
  if (c.unsigned) reasons.push(`${c.unsigned} event(s) carry no signature although signing was in use`)
  if (c.noPubKey) reasons.push(`${c.noPubKey} signed event(s) cannot be checked: their operator has no signer public key`)
  if (c.uncheckable) reasons.push(`${c.uncheckable} signed event(s) cannot be checked: the signature library is unavailable`)
  if (reasons.length === 0) return { state: 'verified', reasons }
  return { state: c.hashOnly ? 'none' : 'failed', reasons }
}

// ── Bundle v5: stubs and what was withheld (Spec 077 FR-042, FR-043, FR-114) ──

/** Why a chain position holds a stub instead of its row. */
export const WITHHELD_REASONS = ['operator-excluded', 'out-of-scope', 'unanswered', 'cleared'] as const
export type StubReason = typeof WITHHELD_REASONS[number]
/** The same four, as the manifest and the delivery record count them. */
export const WITHHELD_COUNT_KEYS = ['operatorExcluded', 'outOfScope', 'unanswered', 'cleared'] as const
export type WithheldTally = Record<typeof WITHHELD_COUNT_KEYS[number], number>
export const countKeyOf = (reason: StubReason): typeof WITHHELD_COUNT_KEYS[number] =>
  WITHHELD_COUNT_KEYS[WITHHELD_REASONS.indexOf(reason)]

/** A stub has exactly these four keys (plan D8): enough to hold the link and
 *  say whose decision it was, nothing about the row itself. */
export const STUB_KEYS = ['hash', 'id', 'prev_hash', 'withheld'] as const

/** A line of events.jsonl is read as a stub when it names a `withheld`
 *  reason; whether it is a well-formed one is `stubProblem`. */
export const looksLikeStub = (row: Record<string, unknown>): boolean => Object.prototype.hasOwnProperty.call(row, 'withheld')

/** Why a line that looks like a stub is not one, or null. */
export function stubProblem(row: Record<string, unknown>): string | null {
  const keys = Object.keys(row).sort()
  if (keys.length !== STUB_KEYS.length || keys.some((k, i) => k !== STUB_KEYS[i])) return `stub ${String(row.id)} has fields other than ${STUB_KEYS.join(', ')}`
  if (typeof row.id !== 'string' || !row.id) return 'stub has no identity'
  if (!(WITHHELD_REASONS as readonly unknown[]).includes(row.withheld)) return `stub ${row.id} names an unknown withheld reason`
  if (!hex(row.hash)) return `stub ${row.id} has no valid hash`
  if (!(row.prev_hash === null || hex(row.prev_hash))) return `stub ${row.id} has no valid prev_hash`
  return null
}

export const emptyTally = (): WithheldTally => ({ operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 })
const tallyTotal = (t: WithheldTally): number => WITHHELD_COUNT_KEYS.reduce((n, k) => n + t[k], 0)

/** A manifest's or a record's count block, when it is one: the four counts,
 *  each a non-negative integer, and nothing else. */
export function readTally(v: unknown): WithheldTally | null {
  if (!isObject(v)) return null
  const keys = Object.keys(v).sort()
  const want = [...WITHHELD_COUNT_KEYS].sort()
  if (keys.length !== want.length || keys.some((k, i) => k !== want[i])) return null
  for (const k of WITHHELD_COUNT_KEYS) if (size(v[k]) === null) return null
  return v as WithheldTally
}
export const sameTally = (a: WithheldTally, b: WithheldTally): boolean => WITHHELD_COUNT_KEYS.every((k) => a[k] === b[k])

/** v5 manifest fields. Anything else is a field this verifier would be
 *  ignoring, so it refuses rather than passes. `unredactable` is Phase 4's
 *  (FR-054) and may be absent. */
export const V5_MANIFEST_KEYS = new Set([
  'evidence', 'bundleVersion', 'createdAt', 'hostname', 'engagementId', 'signedBy', 'chainHead', 'lastAnchor',
  'withheld', 'includedOutOfScope', 'redacted', 'unredactable', 'exportPlan', 'tiers', 'attachments',
  'attachmentScopePolicy', 'eventSourceBreakdown', 'rawAgentTranscripts', 'files', 'seal', 'omittedAttachments'
])
/** v6 manifest fields: v5's and the source section (B2d-4). */
export const V6_MANIFEST_KEYS = new Set([...V5_MANIFEST_KEYS, 'source'])
/** `evidence` in a v5 manifest. `window` (FR-042 item 2) is not written yet,
 *  so a v5 verifier does not claim to understand it. */
export const V5_EVIDENCE_KEYS = new Set(['kind', 'selection', 'sourceChain'])
/** Files every v5 bundle carries and lists (Spec 072 FR-060, FR-065 item 1). */
export const V5_REQUIRED_FILES = ['events.jsonl', 'events_logged.jsonl', 'kinds.json', 'intervals.jsonl'] as const

/** FR-043: the line both verifiers print for a v5 bundle. */
export function withheldLine(chained: WithheldTally, logged: WithheldTally): string {
  const t = (k: typeof WITHHELD_COUNT_KEYS[number]): number => chained[k] + logged[k]
  return `${tallyTotal(chained) + tallyTotal(logged)} rows withheld by the operator (operator-excluded ${t('operatorExcluded')}, out-of-scope ${t('outOfScope')}, unanswered ${t('unanswered')}, content cleared ${t('cleared')})`
}

/** FR-114 (b): printed after `withheldLine` when `evidence.selection` is
 *  `filtered`. The policy and scope version are named when the seal's
 *  delivery record carries them; neither is recorded yet (FR-113 S23). */
export function filteredLine(stubs: number, positions: number, policyVersion: unknown, scopeVersion: unknown): string {
  const policy = typeof policyVersion === 'string' && policyVersion ? policyVersion : 'not recorded'
  const scope = isObject(scopeVersion) && typeof scopeVersion.id === 'string' ? scopeVersion.id : 'not recorded'
  return `This is a filtered delivery, not the complete original chain: ${stubs} of ${positions} chain positions are withheld placeholders (policy ${policy}, scope version ${scope})`
}

/** FR-113 `stubIdsSha256` and `selectedIdsSha256`: the ids sorted by their
 *  UTF-8 bytes, each followed by one LF. delivery/record.ts `idListSha256`
 *  is the writer's copy; test/evidence-vectors.test.ts keeps them equal. */
export function idListDigest(ids: readonly string[]): string {
  const ordered = ids.map((id) => Buffer.from(id, 'utf8')).sort(Buffer.compare)
  const h = crypto.createHash('sha256')
  for (const id of ordered) { h.update(id); h.update('\n') }
  return h.digest('hex')
}

// ── Bundle v5: rows delivered with replaced values (Spec 077 FR-053) ─────────

/** The chained row a v5 export writes, after its boundary and just before its
 *  seal, when any delivered row carries a replaced value. */
export const REDACTION_SUBTYPE = 'redacted'
/** Its fields, plus the two receiver keys every chained row written by main
 *  can carry (as SEAL_DATA_KEYS). tools/redlog-verify.py holds the same set. */
export const REDACTION_DATA_KEYS = new Set(['subtype', 'exportId', 'policyVersion', 'replacements', 'description', '_ingest', '_clock_anomaly'])
export const REDACTION_ENTRY_KEYS = ['event', 'field', 'sha256'] as const

/** One delivered leaf whose bytes are not the chain's: `field` is a JSON
 *  Pointer (RFC 6901) from the row's `data`; `sha256` is the digest of the
 *  delivered string's UTF-8 bytes, or null when the member was removed. */
export interface RedactionEntry { event: string; field: string; sha256: string | null }
export interface RedactionRecord { exportId: string; policyVersion: string; replacements: RedactionEntry[] }

/** The record a `system:redacted` row's data holds, or why it is not one. */
export function readRedactionRecord(data: unknown): RedactionRecord | string {
  if (!isObject(data)) return 'the redaction row has no data'
  const unknown = Object.keys(data).filter((k) => !REDACTION_DATA_KEYS.has(k)).sort()
  if (unknown.length) return `the redaction row has field(s) this verifier does not understand: ${unknown.join(', ')}`
  if (typeof data.exportId !== 'string' || !data.exportId) return 'the redaction row names no export'
  if (typeof data.policyVersion !== 'string' || !/^[0-9a-f]{12}$/.test(data.policyVersion)) return 'the redaction row has no valid policyVersion'
  const list = data.replacements
  if (!Array.isArray(list) || list.length === 0) return 'the redaction row has no replacements'
  const seen = new Set<string>()
  for (const e of list) {
    if (!isObject(e)) return 'a redaction entry is not an object'
    const keys = Object.keys(e).sort()
    if (keys.length !== REDACTION_ENTRY_KEYS.length || keys.some((k, i) => k !== REDACTION_ENTRY_KEYS[i])) return 'a redaction entry has fields other than event, field, sha256'
    if (typeof e.event !== 'string' || !e.event) return 'a redaction entry names no row'
    if (typeof e.field !== 'string' || !e.field.startsWith('/')) return `a redaction entry of ${e.event} has no valid field pointer`
    if (!(e.sha256 === null || hex(e.sha256))) return `a redaction entry of ${e.event} has no valid sha256`
    const key = `${e.event}\n${e.field}`
    if (seen.has(key)) return `a redaction entry of ${e.event} is listed twice`
    seen.add(key)
  }
  return { exportId: data.exportId, policyVersion: data.policyVersion, replacements: list as RedactionEntry[] }
}

/** One RFC 6901 segment, escaped. */
export const pointerSegment = (key: string): string => key.replace(/~/g, '~0').replace(/\//g, '~1')

/** What `pointer` names in `data`: `{ found: false }` when any segment is
 *  absent. Own members only; an array index is a canonical decimal. */
export function resolvePointer(data: unknown, pointer: string): { found: true; value: unknown } | { found: false } {
  if (pointer === '') return { found: true, value: data }
  let node: unknown = data
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (Array.isArray(node)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) >= node.length) return { found: false }
      node = node[Number(key)]
    } else if (isObject(node)) {
      if (!Object.prototype.hasOwnProperty.call(node, key)) return { found: false }
      node = node[key]
    } else return { found: false }
  }
  return { found: true, value: node }
}

/** Why `entry` does not describe what `data` delivers, or null. */
export function redactionEntryProblem(data: unknown, entry: RedactionEntry): string | null {
  const at = resolvePointer(data, entry.field)
  if (entry.sha256 === null) return at.found ? `${entry.event} ${entry.field} is declared removed but is delivered` : null
  if (!at.found || typeof at.value !== 'string') return `${entry.event} ${entry.field} is declared replaced but no string is delivered there`
  return sha256Hex(Buffer.from(at.value, 'utf8')) === entry.sha256 ? null : `${entry.event} ${entry.field} differs from the value the export declared`
}

/** v6: what the source section says, as both verifiers print it, one line each
 *  (tools/redlog-verify.py `source_lines` prints the same). */
export interface SourceSectionReport {
  signer: { operatorId: string; fingerprint: string | null; signed: boolean }
  exportId: string
  positions: number
  stubs: number
  redactedRows: number
  policyVersion: string | null
  logged: number
  loggedCarried: boolean
  remasked: number
}
export function sourceLines(s: SourceSectionReport): string[] {
  const op = s.signer.operatorId
  const sealed = !s.signer.signed ? `sealed unsigned, export ${s.exportId}; the operator id ${op} is the source's own claim`
    : s.signer.fingerprint === null ? `sealed by ${op}, export ${s.exportId}; operators.json lists no key for ${op}`
      : `sealed by ${op} sha256:${s.signer.fingerprint}, export ${s.exportId}; checked with the source's key`
  const out = [
    sealed,
    `${s.positions} chain positions, ${s.stubs} withheld placeholders; ${s.policyVersion === null ? 'no row redacted' : `${s.redactedRows} rows redacted by policy ${s.policyVersion}`}`,
    s.loggedCarried ? `${s.logged} logged rows carried as the source sealed them` : `${s.logged} logged rows withheld by the re-exporter`,
  ]
  if (s.remasked > 0) out.push(`the re-export changed ${s.remasked} of the source's rows: what those rows hold and which reason each withheld placeholder gives are the re-exporter's claims, and the source's seal is not checked against the bytes before it`)
  return out
}

/** FR-053: the line both verifiers print when a v5 bundle carries redacted rows. */
export function redactedLine(rows: number, policyVersion: string): string {
  return `${rows} rows redacted by policy ${policyVersion}; their content cannot be checked against the chain`
}

// ── Bundle v5: AI transcripts included by the operator's approval (Spec 080) ──

/** The chained row the operator's approval writes, before the export runs.
 *  The bundle carries it after its boundary, before the redaction row (when
 *  there is one) and the seal. */
export const RAW_TRANSCRIPT_APPROVAL_SUBTYPE = 'raw_transcripts_approved'
export const RAW_TRANSCRIPT_APPROVAL_VERSION = 1
/** Its fields, plus the two receiver keys every chained row written by main
 *  can carry (as SEAL_DATA_KEYS). tools/redlog-verify.py holds the same set. */
export const RAW_TRANSCRIPT_APPROVAL_KEYS = new Set(['subtype', 'approvalVersion', 'exportId', 'planId', 'planFingerprint', 'policyVersion',
  'files', 'description', '_ingest', '_clock_anomaly'])
/** One approved file, exactly these members. */
export const RAW_TRANSCRIPT_FILE_KEYS = ['agentKind', 'bytes', 'path', 'replacements', 'sessionId', 'sha256', 'sourceBytes', 'sourceSha256'] as const
/** The manifest block of a bundle that carries approved transcripts. */
export const RAW_TRANSCRIPT_MANIFEST_KEYS = ['approvalId', 'files'] as const

/** One transcript as the operator approved it: the masked bytes that leave
 *  (`bytes`, `sha256`), the prefix of the saved copy they were made from
 *  (`sourceBytes`, `sourceSha256`, a digest a chained `transcript_snapshot`
 *  row recorded), and how many values each rule replaced. */
export interface RawTranscriptFile {
  path: string
  sessionId: string | null
  agentKind: string | null
  bytes: number
  sha256: string
  sourceBytes: number
  sourceSha256: string
  replacements: Record<string, number>
}
export interface RawTranscriptApproval {
  exportId: string
  planId: string
  planFingerprint: string
  policyVersion: string
  files: RawTranscriptFile[]
}

const TRANSCRIPT_PATH = /^agent-transcripts\/([^/\\\0]+\.jsonl)$/
const nullableName = (v: unknown): boolean => v === null || (typeof v === 'string' && v.length > 0 && v.length <= 256)

/** What JSON.parse hides in `text`: the JSON Pointer of every number written
 *  with a fraction or an exponent (`1.0`, `8e1`, which it cannot tell from an
 *  integer), and every key written twice in one object (it keeps the last).
 *  Python's json reads the first as a float and keeps the last duplicate too,
 *  but its verifier reads the parsed value, so the two would see different
 *  things. Both verifiers refuse both where the writer never writes them
 *  (Spec 080). `text` is JSON that JSON.parse accepted. */
function scanJsonText(text: string): { fractional: string[]; duplicateKeys: string[] } {
  const fractional: string[] = [], duplicateKeys: string[] = []
  const path: Array<string | number> = []
  /** Per open container: whether it is an object, the path length at its opening, its keys. */
  const stack: Array<{ object: boolean; base: number; keys: Set<string> }> = []
  let i = 0, expectKey = false
  const pointer = (): string => path.map((p) => '/' + String(p).replace(/~/g, '~0').replace(/\//g, '~1')).join('')
  while (i < text.length) {
    const c = text[i]
    if (c === '{' || c === '[') {
      stack.push({ object: c === '{', base: path.length, keys: new Set() })
      if (c === '[') path.push(0)
      expectKey = c === '{'
      i++
    } else if (c === '}' || c === ']') {
      path.length = stack.pop()!.base
      expectKey = false
      i++
    } else if (c === ',') {
      const top = stack[stack.length - 1]
      if (top.object) { path.length = top.base; expectKey = true } else path[path.length - 1] = (path[path.length - 1] as number) + 1
      i++
    } else if (c === '"') {
      const start = i++
      while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1
      i++
      if (expectKey) {
        const key = JSON.parse(text.slice(start, i)) as string
        const top = stack[stack.length - 1]
        if (top.keys.has(key)) duplicateKeys.push(key)
        top.keys.add(key)
        path.push(key); expectKey = false
      }
    } else if (c === '-' || (c >= '0' && c <= '9')) {
      const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 400))!
      if (m[1] !== undefined || m[2] !== undefined) fractional.push(pointer())
      i += m[0].length
    } else i++
  }
  return { fractional, duplicateKeys }
}

/** The JSON Pointer of every number in `text` written with a fraction or an exponent. */
export function fractionalNumberPaths(text: string): string[] {
  return scanJsonText(text).fractional
}

/** Every key `text` writes twice in one object, in order. */
export function duplicateJsonKeys(text: string): string[] {
  return scanJsonText(text).duplicateKeys
}

/** A key from a bundle, fit to print in a problem message: control and bidi
 *  characters removed, a lone surrogate replaced with U+FFFD, and at most 200
 *  code points, then "…". Same rule as key_for_message in
 *  tools/redlog-verify.py, so both verifiers print the same text. */
export const MESSAGE_KEY_MAX = 200
export function keyForMessage(key: string): string {
  const out: string[] = []
  for (const ch of key) {
    const c = ch.codePointAt(0) as number
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x200e || c === 0x200f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) continue
    out.push(c >= 0xd800 && c <= 0xdfff ? '\ufffd' : ch)
  }
  return out.length > MESSAGE_KEY_MAX ? out.slice(0, MESSAGE_KEY_MAX).join('') + '\u2026' : out.join('')
}

/** The record a `system:raw_transcripts_approved` row's data holds, or why it
 *  is not one. A field this reader does not know is "does not understand". */
export function readRawTranscriptApproval(data: unknown): RawTranscriptApproval | string {
  if (!isObject(data)) return 'the approval row has no data'
  const unknown = Object.keys(data).filter((k) => !RAW_TRANSCRIPT_APPROVAL_KEYS.has(k)).sort()
  if (unknown.length) return `the approval row has field(s) this verifier does not understand: ${unknown.join(', ')}`
  if (data.approvalVersion !== RAW_TRANSCRIPT_APPROVAL_VERSION) return `the approval row is of a version this verifier does not understand: ${JSON.stringify(data.approvalVersion)}`
  for (const k of ['exportId', 'planId', 'planFingerprint'] as const) {
    if (typeof data[k] !== 'string' || !(data[k] as string)) return `the approval row has no ${k}`
  }
  if (typeof data.policyVersion !== 'string' || !/^[0-9a-f]{12}$/.test(data.policyVersion)) return 'the approval row has no valid policyVersion'
  const list = data.files
  if (!Array.isArray(list) || list.length === 0) return 'the approval row names no file'
  const seen = new Set<string>()
  for (const f of list) {
    if (!isObject(f)) return 'an approved file is not an object'
    const keys = Object.keys(f).sort()
    if (keys.length !== RAW_TRANSCRIPT_FILE_KEYS.length || keys.some((k, i) => k !== RAW_TRANSCRIPT_FILE_KEYS[i])) return `an approved file has fields other than ${RAW_TRANSCRIPT_FILE_KEYS.join(', ')}`
    const m = typeof f.path === 'string' ? TRANSCRIPT_PATH.exec(f.path) : null
    if (!m || !plainName(m[1])) return 'an approved file has no valid path'
    if (seen.has(f.path as string)) return `${String(f.path)} is approved twice`
    seen.add(f.path as string)
    if (!nullableName(f.sessionId) || !nullableName(f.agentKind)) return `${String(f.path)} has no valid session or agent`
    if (size(f.bytes) === null || !hex(f.sha256) || size(f.sourceBytes) === null || !hex(f.sourceSha256)) return `${String(f.path)} has no valid digests`
    const r = f.replacements
    if (!isObject(r) || Object.values(r).some((n) => size(n) === null || n === 0)) return `${String(f.path)} has no valid replacement counts`
  }
  return {
    exportId: data.exportId as string, planId: data.planId as string, planFingerprint: data.planFingerprint as string,
    policyVersion: data.policyVersion, files: list as RawTranscriptFile[]
  }
}

/** Why a v5 manifest's `rawAgentTranscripts` block does not say what the
 *  approval row says, or null. Compared member by member, in canonical form. */
export function rawTranscriptManifestProblem(block: unknown, approvalId: string, approval: RawTranscriptApproval): string | null {
  if (!isObject(block)) return 'manifest.rawAgentTranscripts is not an object'
  const keys = Object.keys(block).sort()
  if (keys.length !== RAW_TRANSCRIPT_MANIFEST_KEYS.length || keys.some((k, i) => k !== RAW_TRANSCRIPT_MANIFEST_KEYS[i])) return 'manifest.rawAgentTranscripts has fields other than approvalId, files'
  if (block.approvalId !== approvalId) return 'manifest.rawAgentTranscripts names another approval'
  if (canonicalStringify(block.files) !== canonicalStringify(approval.files)) return 'manifest.rawAgentTranscripts lists other files than the approval'
  return null
}

/** The line both verifiers print for a v5 bundle carrying approved transcripts. */
export function rawTranscriptLine(files: number, approvalId: string, operatorId: unknown, policyVersion: string): string {
  return `${files} AI transcript file(s) included by the operator's approval ${approvalId} (operator ${String(operatorId)}), masked by policy ${policyVersion}; digests match the approval`
}
