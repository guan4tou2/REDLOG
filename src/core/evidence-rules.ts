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
  sealMismatch: 5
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
  'attachmentScopePolicy', 'eventSourceBreakdown', 'files', 'seal', 'omittedAttachments'
])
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
