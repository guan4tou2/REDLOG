import { deliverWholeProject, deliverySelection, attachmentVerdict, withheldReasonOf } from './export-planning'
import { loadDeliveryRequest } from './delivery/load'
import type { RedLogEvent } from './db/event-types'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import os from 'os'
import { getDB, getProjectDir } from './db/index'
import { mkdirPrivate, restrictTree } from './private-fs'
import { queryEvents, loggedTierDigest } from './db/events'
import { ingestEvent } from './ingest'
import type { ExportCounts, ExportSnapshot, NormalizedExportRequest } from './export-plan'
import { takeExportSnapshot } from './export-plan'
import { deliveryRecord, idListSha256, type ChainHead } from './delivery/record'
import type { DeliverySummary, WithheldReason } from './delivery/deliver'
import { canonicalStringify } from './db/event-write'
import { rebuildBundleCompanions } from './bundle-companions'
import type { ScopeBasis } from './delivery/deliver'
import { requireScopeVersion, type ScopeVersionRef } from './scope-version'
import { listAnchors, computeChainHead, chainHeadHash } from './chain-anchor'
import { listOperators, getPrimaryOperator, getPrimaryOperatorTokenHash, operatorSignerPeriods } from './db/operators'
import { manualReplacementsOf, countManuallyReplacedEvents } from './delivery/replacements'
import type { ScopeForSanitize } from './scope-sanitize'
import { BODY_REF_FOR } from './delivery/body-refs'
import { isAutomaticShotFile } from './delivery/state'
import { isAttachmentId, withheldAttachments, withheldCastCount, type ExportAttachment } from './export-attachments'
import { iterateSnapshotEvents } from './export-selection'
import { BUNDLE_VERSION, LEGACY_BUNDLE_VERSION, RAW_TRANSCRIPT_APPROVAL_SUBTYPE, REDACTION_SUBTYPE, SEAL_SUBTYPE, SEAL_VERSION, attachmentRefs, chainedRowCanonical, readRawTranscriptApproval, fractionalNumberPaths, duplicateJsonKeys, type RawTranscriptApproval, countKeyOf, emptyTally, pointerSegment, sealedManifestDigest, sha256Hex, type RedactionEntry, type WithheldTally } from './evidence-rules'
import { fileDeliveryMask, fileDeliveryPolicy } from './delivery/file-mask'
import { prepareRawTranscripts, rawTranscriptSessions } from './delivery/raw-transcripts'
import { maskDeliveredRow, type DeliverableRow } from './delivery/deliver'
import { deliveryRedactionPolicy } from './delivery/redact'
import { loadConfig } from './config'
import { verifyBundleDir } from './bundle-verify'
import { findBundleVerifier } from './bundle-verifier-path'
import { compareCodeUnits } from './code-unit-order'
import { compareEventOrder } from './event-order'
import { ROW_ADDITIONS_README } from './bundle-readme-rows'

export interface ManifestFile {
  path: string
  bytes: number
  sha256: string
}

export interface EvidenceBundle {
  outDir: string
  manifest: ManifestPayload | ManifestV5
}

/** Spec 077 FR-042: the v5 manifest. No `sanitized*`, `personalDropped`,
 *  `doNotExportDropped` or `transformedEventIds`: every chain position is in
 *  events.jsonl, as its row or as a stub, and `withheld` counts the stubs and
 *  the logged rows left out. */
interface ManifestV5 {
  evidence: { kind: 'complete-chain'; selection: 'all' | 'filtered'; sourceChain: { hash: string; eventCount: number } | null }
  bundleVersion: 5
  createdAt: string
  hostname: string
  engagementId: string
  signedBy: ManifestPayload['signedBy']
  chainHead: ManifestPayload['chainHead']
  lastAnchor: ManifestPayload['lastAnchor']
  withheld: { chained: WithheldTally; logged: WithheldTally }
  includedOutOfScope: number
  /** Delivered rows, both tiers, with a value that is not the chain's. Each is
   *  declared, field by field, by the `system.redacted` row just before the
   *  seal (FR-053), which also names the policy version. */
  redacted: { rows: number }
  /** Files carried as they were captured, which the mask cannot read: a
   *  screenshot, a recording, a body stored as bytes, an added artifact
   *  (FR-054). The operator could leave each out on the export surface. */
  unredactable: string[]
  exportPlan?: ManifestPayload['exportPlan']
  /** `chained` counts every line of events.jsonl: stubs, the redaction row and the seal included.
   *  `loggedDigest` covers the delivered logged rows only (FR-042 item 5). */
  tiers: { chained: number; logged: number; loggedDigest?: { count: number; sha256: string } }
  attachments?: ManifestPayload['attachments']
  attachmentScopePolicy?: ManifestPayload['attachmentScopePolicy']
  eventSourceBreakdown?: Record<string, number>
  /** Spec 080: the AI transcripts this export carries by the operator's
   *  approval, as the approval row lists them, masked by the export's policy. */
  rawAgentTranscripts?: { approvalId: string; files: RawTranscriptApproval['files'] }
  files: ManifestFile[]
  seal: { exportId: string }
  omittedAttachments: Array<{ path: string; reason: string }>
}

interface ManifestPayload {
  evidence: { kind: 'complete-chain' | 'projection'; transformedEventIds: string[]; sourceChain: { hash: string; eventCount: number } | null }
  bundleVersion: number
  createdAt: string
  hostname: string
  engagementId: string
  signedBy: { operatorId: string; operatorName: string; tokenHashPrefix: string } | null
  chainHead: { hash: string; eventCount: number } | null
  lastAnchor: { id: string; headHash: string; eventCount: number; status: string; createdAt: number } | null
  /** How many events in this bundle carry sanitized bytes instead of raw
   *  captured bytes (four-layer redaction, layer 4). Every one has a paired
   *  system.sanitized event in events.jsonl proving the swap was audited. */
  sanitized: { events: number; totalInDb: number }
  /** Always 0: an out-of-scope row is not delivered, so none is masked. Kept for v4. */
  sanitizedOutOfScope: number
  personalDropped: number
  doNotExportDropped: number
  exportPlan?: { id: string; fingerprint: string; counts: ExportCounts; request?: NormalizedExportRequest }
  /** Row counts per tier. `chained` matches chainHead.eventCount and is the
   *  count the OTS anchor covers. `logged` is the events_logged row count. */
  tiers: { chained: number; logged: number; loggedDigest?: { count: number; sha256: string } }
  /** #222: what the operator left out, and which targets each included cast
   *  spans. Cast content is not rewritten (only its approved byte prefix is copied); one that spans several targets says so
   *  here rather than being presented as scope-clean. */
  attachments?: {
    excludedByOperator: string[]
    casts: Array<{ path: string; targets: string[]; attribution: ExportAttachment['attribution'] }>
    /** operator-added evidence files (#221) copied into `artifacts/` */
    artifacts: number
  }
  attachmentScopePolicy?: {
    screenshots: { included: number; excludedOutOfScope: number; unattributed: number }
    casts: { included: number; scopeFiltered: false; reason: string }
    httpBodies: { included: number; excludedOutOfScope: number }
  }
  /** §3.3: per-agent_type event count so consumers know which events are
   *  AI-reported (agent_type 'agent') versus directly observed. */
  eventSourceBreakdown?: Record<string, number>
  /** Present only when raw agent transcripts were copied in. They are the
   *  agent's transcript as written — not redacted, not scope-trimmed. */
  rawAgentTranscripts?: { redacted: false; files: RawTranscriptFile[] }
  files: ManifestFile[]
  /** v4. The id of the `system.export_sealed` row that is the last line of
   *  events.jsonl. A v4 bundle without it fails verification. */
  seal: { exportId: string }
  /** v4. Every attachment an event in this bundle refers to that the bundle
   *  does not carry, with why. Sealed, so a recipient can tell an omission
   *  the export made from a file removed afterwards. */
  omittedAttachments: Array<{ path: string; reason: string }>
}

/** Records this export's seal in the chain and returns the row as the bundle
 *  serialises it. In-process this is `writeExportSeal`; the export worker,
 *  whose database is read-only, asks main to run it (export-worker.ts). */
export type SealWriter = (engagementId: string, data: Record<string, unknown>) => Record<string, unknown>

const UNATTRIBUTED_EXPORT_OPERATOR = 'unattributed-export'

const EXPORTED_EVENT_COLUMNS = `id, timestamp, engagement_id, session_id, operator_id, agent_type,
            hostname, source_ip, target_id, data, hash, prev_hash, created_at,
            monotonic_ns, ntp_offset_ms, signature`

/** Append the seal: a chained, signed `system.export_sealed` row by the
 *  primary operator. System rows are not held by a recording pause. Throws
 *  rather than returning an unsealed bundle that claims to be sealed.
 *  A v5 bundle's `system.redacted` row (Spec 077 FR-053) is written the same
 *  way, just before its seal, and through the same channel from the worker. */
export function writeExportSeal(engagementId: string, data: Record<string, unknown>): Record<string, unknown> {
  if (data.subtype !== SEAL_SUBTYPE && data.subtype !== REDACTION_SUBTYPE) throw new Error('Not an export seal')
  // A project with no primary operator has no key to sign with either; its
  // seal is an unsigned row like the rest of its chain, so the bundle still
  // verifies as consistent and NOT AUTHENTICATED rather than as unsealed.
  const operatorId = getPrimaryOperator()?.id ?? UNATTRIBUTED_EXPORT_OPERATOR
  const ev = ingestEvent('system', data, { engagementId, operatorId })
  if (!ev) throw new Error('Export seal could not be recorded')
  const row = getDB().prepare(`SELECT ${EXPORTED_EVENT_COLUMNS} FROM events WHERE id = ?`).get(ev.id) as Record<string, unknown> | undefined
  if (!row) throw new Error('Export seal could not be read back')
  return row
}

/** The approval row `id` names, read back for the writer (Spec 080): a
 *  `system:raw_transcripts_approved` row whose record reads, whose hash is its
 *  own, and whose export id no seal has used. A second export with the same
 *  approval is refused here, as is an approval that is not on the chain. */
function loadRawTranscriptApproval(id: string): { row: Record<string, unknown>; approval: RawTranscriptApproval } {
  const db = getDB()
  const row = db.prepare(`SELECT ${EXPORTED_EVENT_COLUMNS} FROM events WHERE id = ?`).get(id) as Record<string, unknown> | undefined
  if (!row || row.agent_type !== 'system' || typeof row.data !== 'string' || typeof row.hash !== 'string') throw new Error('raw-transcripts-approval-missing')
  const data = JSON.parse(row.data) as Record<string, unknown>
  if (data.subtype !== RAW_TRANSCRIPT_APPROVAL_SUBTYPE) throw new Error('raw-transcripts-approval-missing')
  if (fractionalNumberPaths(row.data).length) throw new Error('raw-transcripts-approval-malformed: a number is not an integer')
  if (duplicateJsonKeys(row.data).length) throw new Error('raw-transcripts-approval-malformed: a key is written twice')
  const read = readRawTranscriptApproval(data)
  if (typeof read === 'string') throw new Error(`raw-transcripts-approval-malformed: ${read}`)
  if (sha256Hex(chainedRowCanonical(row as Parameters<typeof chainedRowCanonical>[0], data)) !== row.hash) throw new Error('raw-transcripts-approval-malformed: hash')
  const used = db.prepare(`SELECT 1 FROM events WHERE agent_type = 'system' AND subtype = ? AND json_extract(data, '$.exportId') = ? LIMIT 1`).get(SEAL_SUBTYPE, read.exportId)
  if (used) throw new Error('raw-transcripts-approval-used')
  return { row, approval: read }
}

interface RawTranscriptFile extends ManifestFile {
  /** Read from the sidecar name when it has the tailer's shape. */
  agentKind?: string
  sessionId?: string
}

/** The tailer names a sidecar `${agentKind}-${sessionId}[-${activation}].jsonl`
 *  (tailer-host.ts). Agent kinds and session ids both contain dashes, so the
 *  split is only trusted when the session id is a UUID; any other name is
 *  listed by path alone rather than guessed at. */
const SIDECAR_NAME = /^(.+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-\d+)?\.jsonl$/i
function transcriptNameParts(name: string): { agentKind?: string; sessionId?: string } {
  const m = SIDECAR_NAME.exec(name)
  return m ? { agentKind: m[1], sessionId: m[2] } : {}
}

function sha256File(p: string): { bytes: number; sha256: string } {
  const fd = fs.openSync(p, 'r')
  const hash = crypto.createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024)
  let bytes = 0, read = 0
  try {
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) { hash.update(buffer.subarray(0, read)); bytes += read }
  } finally { fs.closeSync(fd) }
  return { bytes, sha256: hash.digest('hex') }
}

/** The verifier, from this app (never a bundle's own copy), and its two OS
 *  wrappers, written into `bundleDir`. Their manifest entries, in order. The
 *  re-export of a bundle view writes them too (bundle-import/reexport.ts). */
export function writeVerifierFiles(bundleDir: string, verifierPath: string): ManifestFile[] {
  const out: ManifestFile[] = []
  const verifierBytes = fs.readFileSync(verifierPath)
  const verifierDest = path.join(bundleDir, 'redlog-verify.py')
  fs.writeFileSync(verifierDest, verifierBytes)
  const info = sha256File(verifierDest)
  out.push({ path: 'redlog-verify.py', ...info })

  const shWrapper = [
    '#!/usr/bin/env bash',
    '# RedLog bundle verifier — thin wrapper around redlog-verify.py.',
    'set -euo pipefail',
    'python3 -c "import sys; sys.exit(sys.version_info < (3, 8))" >/dev/null 2>&1 || { echo "CANNOT CHECK: Python 3.8 or later is not usable" >&2; exit 2; }',
    'DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'exec python3 "$DIR/redlog-verify.py" "$DIR" "$@"',
    ''
  ].join('\n')
  const shDest = path.join(bundleDir, 'verify.sh')
  fs.writeFileSync(shDest, shWrapper, { mode: 0o755 })
  out.push({ path: 'verify.sh', ...sha256File(shDest) })

  // A tiny cmd.exe wrapper so Windows recipients can double-click / run
  // `verify.cmd` — same UX as `bash verify.sh`.
  const cmdWrapper = [
    '@echo off',
    'REM RedLog bundle verifier — thin wrapper around redlog-verify.py.',
    'python -c "import sys; sys.exit(int(sys.version_info < (3, 8)))" >nul 2>&1',
    'if errorlevel 1 (',
    '  echo CANNOT CHECK: Python 3.8 or later is not usable 1>&2',
    '  exit /b 2',
    ')',
    'python "%~dp0redlog-verify.py" "%~dp0." %*',
    ''
  ].join('\r\n')
  const cmdDest = path.join(bundleDir, 'verify.cmd')
  fs.writeFileSync(cmdDest, cmdWrapper)
  out.push({ path: 'verify.cmd', ...sha256File(cmdDest) })
  return out
}

/** One line of a bundle's JSON Lines file: events.jsonl, events_logged.jsonl
 *  and (v5) intervals.jsonl are all written through it. */
const jsonLine = (value: unknown): Buffer => Buffer.from(JSON.stringify(value) + '\n')

function writeAndHash(dest: string, contents: string | Buffer): ManifestFile {
  fs.writeFileSync(dest, contents)
  const info = sha256File(dest)
  return { path: path.basename(dest), bytes: info.bytes, sha256: info.sha256 }
}

export interface ExportBundleOpts {
  outRoot?: string
  /** The direct path only (no plan): refuse the bundle when its scope is not a
   *  version on the chain (FR-116), as a plan is refused. `POST
   *  /api/export/bundle` sets it after writing the version (FR-115 item 2);
   *  without it the seal's `basis.scopeVersion` is `null` when there is none. */
  requireScopeVersion?: boolean
  /** The direct path only (no plan): judge each row by the scope at the time
   *  it happened (Spec 077 FR-118), as `POST /api/export/bundle` asks with
   *  `scope_basis`. The seal's record says which (`basis.scopeBasis`). */
  scopeBasis?: ScopeBasis
  /** The engagement scope `deliver` judges rows by (and the personal domains it
   *  names). Omit it and every row with a target is asked about, not delivered. */
  scope?: ScopeForSanitize
  /** v0.7.2 F: include the raw Claude Code and Codex
   *  transcripts from `<projectDir>/agent-transcripts/` in the bundle.
   *  DEFAULT FALSE. The sidecar `.jsonl` files are verbatim copies of the
   *  agent's own transcript, which may include operator-pasted secrets
   *  (API keys the operator typed into a Claude Code chat to test auth,
   *  passwords used in an example, etc.). The `agent.transcript_snapshot`
   *  event's sha256 lets an auditor verify the sidecar hasn't been
   *  tampered with WITHOUT them needing the raw file — so redacted export
   *  is the safe default, and this flag is the opt-in for engagements that
   *  legitimately need the pre-redaction content.
   *
   *  Refused (throws) together with `includeEventIds`: a sidecar is whole, so it
   *  cannot be trimmed to a plan-approved selection or time/session range;
   *  and together with a snapshot, personal domains, or a delivery that withholds
   *  any row, none of which a sidecar can honour.
   *  Only `*.jsonl` transcripts are copied, and the manifest lists each under
   *  `rawAgentTranscripts` with `redacted: false`. */
  includeAgentTranscripts?: boolean
  /** Spec 080: the AI transcripts the operator approved for this export, by
   *  the id of the `system:raw_transcripts_approved` row the approval wrote.
   *  A planned v5 bundle only: the approval names the plan, and its export id
   *  becomes this export's. The transcripts are prepared again here with the
   *  plan's snapshot, delivered ids and policy; when they do not give the
   *  bytes the approval names, the export fails (`raw-transcripts-changed`).
   *  The approval row is carried after the boundary, before the redaction row
   *  and the seal. No caller but the operator's IPC handler gives it. */
  rawTranscripts?: { approvalEventId: string }
  snapshot?: ExportSnapshot
  /** Exact event selection approved by ExportPlan. When present, later policy
   * changes cannot silently widen or narrow the bundle. */
  includeEventIds?: ReadonlySet<string>
  exportPlan?: { id: string; fingerprint: string; counts: ExportCounts; request?: NormalizedExportRequest }
  /** What `deliver` said about the approved selection, and the chain head the
   *  plan was worked out at. Given together with `includeEventIds` by the planned
   *  path: the seal then carries FR-113's delivery record, and the export fails
   *  (`source-unavailable`) when the rows it wrote are not the ones the summary
   *  names. The direct bundle gives none and its seal has no `delivery` (Spec 077
   *  rulings 25 and 26 leave `/api/export/*` to a later owner question). Not in
   *  the manifest: the summary is the project's, the manifest is the bundle's. */
  delivery?: { summary: DeliverySummary; chainHead: ChainHead | null; scopeVersion: ScopeVersionRef | null; scopeBasis?: ScopeBasis }
  /** Files the operator left out, by bundle-relative path (#222). */
  excludeAttachments?: ReadonlySet<string>
  /** The approved preview's attachment rows, recorded in the manifest so a
   *  recipient can see which targets each cast spans. */
  attachments?: readonly ExportAttachment[]
  /** The logged-tier digest, already computed by the caller over
   *  `snapshot.loggedMaxRowId` and already appended to the chain below
   *  `snapshot.chainedMaxRowId` (export-direct-bundle.ts). Recorded in the
   *  manifest as given; no digest is computed and no event is inserted. */
  loggedDigest?: LoggedTierDigest
  /** Where the seal is written. Defaults to `writeExportSeal` on this thread. */
  sealWriter?: SealWriter
  /** The format to write. Default: 5 (Spec 077 FR-042), or 4 when `v5Blockers`
   *  names a reason. 4 writes v4 whatever the export is, as earlier versions
   *  wrote it: without the delivery mask (only manual replacements), for the
   *  pinned vectors of that format. No production caller asks for it.
   *  Asking for 5 when `v5Blockers` names a reason throws before anything is
   *  written. */
  bundleVersion?: 4 | 5
  /** The literal denylist entries of the plugins registered when the export
   *  was asked for (Spec 077 ruling 47). The export worker has no plugins of
   *  its own, so main passes them (export-runner.ts). Default: this process's. */
  pluginLiterals?: readonly string[]
}
export type LoggedTierDigest = ReturnType<typeof loggedTierDigest>

/** Copy the first `limit` bytes of `src` (all of it when `limit` is not smaller). */
function copyPrefix(src: string, dst: string, limit: number): void {
  if (limit >= fs.statSync(src).size) { fs.copyFileSync(src, dst); return }
  const fd = fs.openSync(src, 'r')
  try {
    const out = fs.openSync(dst, 'w')
    try {
      const buf = Buffer.allocUnsafe(Math.min(limit, 64 * 1024))
      let got = 0
      while (got < limit) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, limit - got), got)
        if (n === 0) throw new Error('Recording became shorter than its approved snapshot')
        fs.writeFileSync(out, buf.subarray(0, n))
        got += n
      }
    } finally { fs.closeSync(out) }
  } finally { fs.closeSync(fd) }
}

/** The scope a direct export is judged by: the caller's, which is the project's
 *  as the session holds it. A caller that supplies none gives `deliver` nothing to
 *  place a row by, and every row with a target is asked about, not delivered. */
function deliveryScope(scope: ScopeForSanitize | undefined): { targets: string[]; excludeTargets: string[]; personalDomains: string[] } {
  return { targets: scope?.targets ?? [], excludeTargets: scope?.excludeTargets ?? [], personalDomains: scope?.personalDomains ?? [] }
}

/** Why this export cannot be written as a v5 bundle yet, one reason each.
 *  Empty when it can. What v5 needs that is not there yet:
 *   - a narrowed selection (time range, query, activity, session) leaves rows
 *     out that `deliver` did not withhold, and FR-042 gives such a position no
 *     stub reason; `window` is defined only for one contiguous segment;
 *   - the legacy whole-folder copy of the saved AI transcripts
 *     (`includeAgentTranscripts`), which only the v4 vectors ask for; a v5
 *     bundle carries transcripts only by the operator's approval (Spec 080).
 *  A delivered row with replaced values is no reason: its replacements are
 *  declared by the export's `system:redacted` row (FR-053). */
export function v5Blockers(opts: ExportBundleOpts): string[] {
  const out: string[] = []
  if (opts.includeAgentTranscripts) out.push('the unmasked whole-folder transcript copy is never part of a v5 bundle (Spec 080)')
  if (opts.includeEventIds) {
    const kind = opts.exportPlan?.request?.subset.kind
    if (kind !== 'all') out.push(`a ${kind ?? 'planless'} selection is not the whole chain, and v5 has no stub reason for a row the selection left out`)
    if (!opts.delivery) out.push('an approved selection without its delivery summary cannot be checked against its stubs')
  }
  return out
}

/** Every delivered leaf of `delivered` that is not the chain's: a string that
 *  differs from the stored row's, or is not in it (a saved body put in place
 *  of its reference), and every member of the stored row that is gone (a
 *  reference whose bytes were replaced). Pointers are RFC 6901 from `data`. A
 *  number or a boolean is not listed: nothing can check it against the chain. */
export function redactionEntries(event: string, stored: unknown, delivered: Record<string, unknown>): RedactionEntry[] {
  const out: RedactionEntry[] = []
  const isContainer = (v: unknown): v is Record<string, unknown> | unknown[] => v !== null && typeof v === 'object'
  const walk = (before: unknown, after: unknown, ptr: string): void => {
    if (typeof after === 'string') {
      if (before !== after) out.push({ event, field: ptr, sha256: sha256Hex(Buffer.from(after, 'utf8')) })
      return
    }
    if (!isContainer(after)) return
    const same = isContainer(before) && Array.isArray(before) === Array.isArray(after) ? before as Record<string, unknown> : null
    for (const key of Object.keys(after)) {
      walk(same && Object.prototype.hasOwnProperty.call(same, key) ? same[key] : undefined, (after as Record<string, unknown>)[key], `${ptr}/${pointerSegment(key)}`)
    }
    if (same) for (const key of Object.keys(same)) {
      if (!Object.prototype.hasOwnProperty.call(after, key)) out.push({ event, field: `${ptr}/${pointerSegment(key)}`, sha256: null })
    }
  }
  walk(stored, delivered, '')
  return out
}

/** `policyVersion` of the built-in rules: the same for every input. */
const builtInPolicyVersion = (): string => deliveryRedactionPolicy({ denylist: [], lootValues: [] }).policyVersion

/** The delivered rows of both tiers at `snap`, in event order (event-order.ts),
 *  as the companion rebuild reads them. Each tier is read in pages along its
 *  (timestamp, rowid) order and the two are merged here: better-sqlite3 runs
 *  one statement at a time per connection, so two open iterators would not. */
function* deliveredInEventOrder(snap: ExportSnapshot, delivered: ReadonlySet<string>,
  maskedData: (id: string, agentType: string, tier: 'chained' | 'logged', timestamp: number, raw: string) => Record<string, unknown> | null) {
  const db = getDB()
  const PAGE = 512
  type Raw = { _row: number; id: string; timestamp: number; engagement_id: string; session_id: string; agent_type: string; data: string }
  function* tier(table: 'events' | 'events_logged', name: 'chained' | 'logged', max: number) {
    const cols = `rowid AS _row, id, timestamp, engagement_id, session_id, agent_type, data FROM ${table} WHERE rowid <= ?`
    const first = db.prepare(`SELECT ${cols} ORDER BY timestamp, rowid LIMIT ${PAGE}`)
    const next = db.prepare(`SELECT ${cols} AND (timestamp > ? OR (timestamp = ? AND rowid > ?)) ORDER BY timestamp, rowid LIMIT ${PAGE}`)
    let last: Raw | undefined
    for (;;) {
      const page = (last ? next.all(max, last.timestamp, last.timestamp, last._row) : first.all(max)) as Raw[]
      for (const r of page) {
        if (!delivered.has(r.id)) continue
        yield {
          id: r.id, timestamp: r.timestamp, rowId: r._row, tier: name, engagementId: r.engagement_id, sessionId: r.session_id,
          agentType: r.agent_type, data: maskedData(r.id, r.agent_type, name, r.timestamp, r.data) ?? JSON.parse(r.data) as Record<string, unknown>
        }
      }
      if (page.length < PAGE) return
      last = page[page.length - 1]
    }
  }
  const a = tier('events', 'chained', snap.chainedMaxRowId), b = tier('events_logged', 'logged', snap.loggedMaxRowId)
  let x = a.next(), y = b.next()
  while (!x.done || !y.done) {
    const takeA = y.done || (!x.done && compareEventOrder(x.value, y.value) < 0)
    const row = takeA ? x.value! : y.value!
    yield { kind: 'row' as const, row, reason: 'in-scope' as const, redacted: false }
    if (takeA) x = a.next(); else y = b.next()
  }
}

export function exportBundle(engagementId: string, opts: ExportBundleOpts): EvidenceBundle {
  // v5 unless the caller asked for v4 or `v5Blockers` names a reason (Spec 077
  // FR-042). Asked for v5 explicitly, a blocker is an error; otherwise the
  // bundle is written as v4, which both verifiers keep reading.
  let v5 = opts.bundleVersion !== LEGACY_BUNDLE_VERSION
  {
    const blockers = v5 ? v5Blockers(opts) : []
    if (blockers.length && opts.bundleVersion === BUNDLE_VERSION) throw new Error(`Cannot write a v5 evidence bundle: ${blockers.join('; ')}`)
    if (blockers.length) v5 = false
  }
  // Spec 080: approved transcripts travel in a planned v5 bundle only.
  let approvalRow: Record<string, unknown> | null = null
  let approval: RawTranscriptApproval | null = null
  if (opts.rawTranscripts) {
    if (!v5 || opts.includeAgentTranscripts || !opts.includeEventIds || !opts.snapshot || !opts.exportPlan || !opts.delivery) {
      throw new Error('Approved AI transcripts travel only in a planned bundle of the whole project (version 5)')
    }
    const loaded = loadRawTranscriptApproval(opts.rawTranscripts.approvalEventId)
    if (loaded.approval.planId !== opts.exportPlan.id || loaded.approval.planFingerprint !== opts.exportPlan.fingerprint) {
      throw new Error('raw-transcripts-approval-mismatch')
    }
    approvalRow = loaded.row
    approval = loaded.approval
  }
  // Before anything is written. A sidecar is the whole conversation, so it
  // cannot ride along with a selection that approved exact events.
  if (opts.includeAgentTranscripts && opts.includeEventIds) {
    throw new Error('Raw agent transcripts cannot be exported with a selection: a sidecar holds the whole conversation, not only the approved events.')
  }
  // The rest narrow events.jsonl without a selection: a snapshot stops at the
  // approved row, personal domains and do-not-export marks drop rows. The
  // sidecar is copied live and whole, so it would still carry all of it.
  if (opts.includeAgentTranscripts && opts.snapshot) {
    throw new Error('Raw agent transcripts cannot be exported with a snapshot: a sidecar is copied live and would carry what was recorded after it.')
  }
  if (opts.includeAgentTranscripts && opts.scope?.personalDomains?.length) {
    throw new Error('Raw agent transcripts cannot be exported with personal domains: those events are dropped, but the sidecar would still carry them.')
  }
  // Nor when the delivery withholds any row, whatever the reason: the sidecar is
  // copied whole, so it would carry what the events leave out.
  if (opts.includeAgentTranscripts) {
    const w = deliverWholeProject(takeExportSnapshot(), deliveryScope(opts.scope)).summary.withheld
    if (w.operatorExcluded + w.outOfScope + w.unanswered + w.cleared > 0) {
      throw new Error('Raw agent transcripts cannot be exported while the delivery withholds rows: those events are left out, but the sidecar would still carry them.')
    }
  }
  const verifierResolved = findBundleVerifier(__dirname)
  const outRoot = opts.outRoot
  const projectDir = getProjectDir()
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const bundleRoot = outRoot ?? path.join(projectDir, 'exports')
  const baseBundleDir = path.join(bundleRoot, `bundle-${ts}`)
  let finalBundleDir = baseBundleDir
  let suffix = 2
  while (fs.existsSync(finalBundleDir)) finalBundleDir = `${baseBundleDir}-${suffix++}`
  // Build under an unmistakably incomplete name. A failed copy or manifest
  // write can leave useful diagnostics behind, but recipients and callers must
  // never mistake that directory for a completed evidence bundle.
  const bundleDir = `${finalBundleDir}.partial-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  mkdirPrivate(bundleDir)

  const files: ManifestFile[] = []
  const excluded = opts.excludeAttachments ?? new Set<string>()
  // Why a file an exported event refers to was not copied; declared in the
  // manifest's sealed `omittedAttachments`.
  const omitReason = new Map<string, string>()
  /** The operator left it out, or the approved preview did not include it. */
  const leftOutByOperatorOrPlan = (id: string): boolean => {
    if (excluded.has(id)) { omitReason.set(id, 'excluded-by-operator'); return true }
    if (opts.attachments && !opts.attachments.some((a) => a.id === id && a.status === 'included')) {
      omitReason.set(id, opts.attachments.find((a) => a.id === id)?.status ?? 'not-in-approved-preview')
      return true
    }
    return false
  }

  const db = getDB()

  // v0.15 (docs/design/DESIGN-two-tier-chain.md §7.5 / §8): fold one cheap digest over
  // the logged tier and append it as a chained `system.logged_tier_digest`
  // event BEFORE the events.jsonl dump below for direct API exports, so
  // the snapshot ships inside that bundle's chained tier and the next OTS
  // anchor covers it. Planned exports cannot append a post-approval event to
  // their frozen selection; they record the bounded digest in the manifest.
  // This wires §8's own
  // escape hatch ("hash the logged tier and anchor the hash") into the automatic
  // anchor loop instead of leaving it a manual step, without touching the hot
  // logged write path. Skipped on an empty tier, mirroring the retention sweep's
  // "no rows → no event" rule. With ExportSnapshot this is bounded to the
  // exact logged tier approved by the operator; direct exports use the live tier.
  // the byte integrity of the (possibly sanitized) events_logged.jsonl copy is
  // the separate files[].sha256 entry recorded further down.
  // Resolve the signing operator up front: the digest snapshot below is a
  // chained `system` event and must carry an operatorId like any chained row
  // (insertEvent rejects a system event without one), and the manifest's
  // signedBy further down reuses this same primary. No primary operator → the
  // bundle is unsigned and the snapshot is skipped, not force-attributed.
  const primary = getPrimaryOperator()

  if (opts.loggedDigest && !opts.snapshot) throw new Error('A precomputed logged-tier digest needs the snapshot it was taken under')
  const loggedDigest = opts.loggedDigest ?? loggedTierDigest(opts.snapshot?.loggedMaxRowId)
  if (!opts.snapshot && loggedDigest.count > 0 && primary) {
    ingestEvent('system', {
      subtype: 'logged_tier_digest',
      count: loggedDigest.count,
      sha256: loggedDigest.sha256,
      oldest_at: loggedDigest.oldest,
      newest_at: loggedDigest.newest,
      reason: 'export',
      description: `export: logged-tier snapshot — ${loggedDigest.count} row(s), sha256 ${loggedDigest.sha256.slice(0, 12)}…`
    }, { engagementId, operatorId: primary.id })
  }

  // 1. events.jsonl (in insertion order)
  const eventsPath = path.join(bundleDir, 'events.jsonl')
  const fd = fs.openSync(eventsPath, 'w')
  // events.jsonl is hashed as it is written: the seal commits to the bytes
  // before its own line, and the manifest to the whole file after it.
  const eventsHash = crypto.createHash('sha256')
  let eventsBytes = 0
  let lastDeliveredHash: string | null = null
  const writeEventLine = (row: Record<string, unknown>): void => {
    const line = jsonLine(row)
    fs.writeSync(fd, line)
    eventsHash.update(line)
    eventsBytes += line.length
  }
  // Attachments the delivered rows refer to, and why any of them is left out.
  const referencedAttachments = new Set<string>()
  const noteRefs = (agentType: string, d: Record<string, unknown>): void => {
    for (const ref of attachmentRefs(agentType, d)) referencedAttachments.add(ref.path)
  }
  // A v5 bundle is bounded on both tiers: every chained row up to the boundary
  // is a full row or a stub, so a row recorded during the export must not be
  // read as one `deliver` did not see. Taken after the digest event above.
  const snap = opts.snapshot ?? (v5 ? takeExportSnapshot() : undefined)
  const chainedBound = snap ? ' WHERE rowid <= ?' : ''
  let chainedRowCount = 0
  /** The ids of every delivered row this export wrote, both tiers. */
  const writtenIds: string[] = []
  const transformedEventIds: string[] = []
  // A delivered row is masked as written to the bundle (Spec 077 FR-051):
  // the operator's manual replacements (delivery_replacements), then the
  // current policy. The source DB row is untouched. The row's `hash` still
  // refers to the original bytes; v5 declares each replaced leaf in the
  // system.redacted row before the seal (FR-053).
  let sanitizedRowsWritten = 0
  // What leaves is what `deliver` lets leave. An approved plan carries its ids;
  // a direct export asks `deliver` itself, over both tiers at its snapshot (taken
  // here, after the digest event above, when the caller gave none).
  let deliveredIds: ReadonlySet<string>
  // The attachments follow the same verdict (Spec 077 FR-046). The approved plan
  // asks for its own request's context: one more judging read here.
  let verdict: ReturnType<typeof attachmentVerdict>
  let doNotExportDropped: number
  // What the seal's `delivery` is worked out from when no plan gave it: the
  // direct path's own summary and the chain head it was loaded at.
  let directDelivery: { summary: DeliverySummary; chainHead: ChainHead | null; scopeVersion: ScopeVersionRef | null; scopeBasis: ScopeBasis } | null = null
  /** v5: why each chained row that is not delivered is withheld. */
  let stubReasonOf: (id: string) => WithheldReason | null = () => null
  if (opts.includeEventIds) {
    deliveredIds = opts.includeEventIds
    doNotExportDropped = opts.exportPlan?.counts.operatorExcluded ?? 0
    const shot = snap ?? takeExportSnapshot()
    const planScope = { ...deliveryScope(opts.scope) }
    const loaded = opts.exportPlan?.request
      ? deliverySelection(opts.exportPlan.request, shot, planScope)
      : loadDeliveryRequest({ rows: [] as RedLogEvent[], basis: shot, scope: planScope, includeOutOfScope: false })
    verdict = attachmentVerdict(loaded)
    if (v5) stubReasonOf = withheldReasonOf(loaded)
  } else {
    const direct = deliverWholeProject(snap ?? takeExportSnapshot(), deliveryScope(opts.scope), opts.scopeBasis)
    deliveredIds = direct.ids
    verdict = direct.attachmentVerdict
    doNotExportDropped = direct.summary.withheld.operatorExcluded
    // FR-116, as for a plan, when the caller asks: the direct bundle is a
    // file, so its scope is a version on the chain or there is no bundle.
    directDelivery = {
      summary: direct.summary, chainHead: direct.chainHead,
      scopeVersion: opts.requireScopeVersion ? requireScopeVersion(direct.scopeVersion) : direct.scopeVersion,
      scopeBasis: direct.scopeBasis
    }
    stubReasonOf = (id) => direct.stubs.get(id) ?? null
  }
  // Spec 077 FR-051: every delivered row of both tiers is masked the way the
  // other formats mask it — the operator's manual replacements first, then the
  // current policy over every string leaf, saved bodies read in — and the plan
  // was judged with the same mask (export-planning.ts). Built before the row
  // iterator opens: the loot values are read from the snapshot here.
  // An explicit `bundleVersion: 4` is the earlier format as earlier versions
  // wrote it, manual replacements only: the pinned vectors of that format ask
  // for it, and no production caller does. A narrowed selection that falls
  // back to v4 is masked like everything else.
  const masking = opts.bundleVersion !== LEGACY_BUNDLE_VERSION
  // One read of the config: the approved transcripts below are masked by the same policy.
  const maskConfig = masking ? loadConfig(projectDir) : undefined
  const mask = maskConfig ? fileDeliveryMask(maskConfig, snap ?? takeExportSnapshot(), false, opts.pluginLiterals) : undefined
  /** v5: what each redacted delivered row carries that the chain does not. */
  const redactions: RedactionEntry[] = []
  let redactedRows = 0
  /** The row as it leaves and what in it is not the chain's, or null when
   *  nothing in it was replaced. */
  const maskOf = (id: string, agentType: string, tier: 'chained' | 'logged', timestamp: unknown, raw: string) => {
    let stored: Record<string, unknown>
    try { stored = JSON.parse(raw) as Record<string, unknown> } catch { return null }
    const row = { id, agentType, tier, timestamp, data: stored } as unknown as DeliverableRow
    const out = maskDeliveredRow(row, manualReplacementsOf(id), mask)
    if (!out.changed) return null
    const entries = redactionEntries(id, stored, out.row.data)
    return entries.length ? { data: out.row.data, entries } : null
  }
  const remask = (...a: Parameters<typeof maskOf>): Record<string, unknown> | null => maskOf(...a)?.data ?? null
  const masked = (...a: Parameters<typeof maskOf>): Record<string, unknown> | null => {
    const out = maskOf(...a)
    if (!out) return null
    redactions.push(...out.entries)
    redactedRows++
    return out.data
  }
  /** v5: the stubs written, by reason, and their ids for the seal's check. */
  const stubTally = emptyTally()
  const stubIds: string[] = []
  // Opened after the delivery is worked out: an open iterator holds the
  // connection, and the v5 check above reads it.
  const rowIter = db.prepare(
    `SELECT ${EXPORTED_EVENT_COLUMNS}
     FROM events${chainedBound} ORDER BY created_at ASC, rowid ASC`
  ).iterate(...(snap ? [snap.chainedMaxRowId] : [])) as IterableIterator<Record<string, unknown>>
  const survivingBodyRefs = new Set<string>()
  /** Bodies stored as bytes, not text: the mask cannot read them (FR-054). */
  const binaryBodyRefs = new Set<string>()
  // Operator-added artifacts (#221) travel only with an exported event.
  const survivingArtifacts = new Set<string>()
  const sourceBreakdown: Record<string, number> = {}
  for (const row of rowIter) {
    if (!deliveredIds.has(row.id as string)) {
      if (!v5) continue
      // FR-042 item 1: the position stays, as exactly four fields. A chained
      // row that is neither delivered nor withheld is one `deliver` never saw.
      const reason = stubReasonOf(row.id as string)
      if (!reason) throw new Error('source-unavailable')
      writeEventLine({ id: row.id, withheld: reason, hash: row.hash, prev_hash: row.prev_hash })
      stubTally[countKeyOf(reason)]++
      stubIds.push(row.id as string)
      lastDeliveredHash = (row.hash as string | null) ?? null
      chainedRowCount++
      continue
    }
    const eventId = row.id as string
    const agentType = (row.agent_type as string) ?? 'unknown'
    sourceBreakdown[agentType] = (sourceBreakdown[agentType] ?? 0) + 1
    if (Object.keys(manualReplacementsOf(eventId)).length > 0) sanitizedRowsWritten++
    const data = masked(eventId, agentType, 'chained', row.timestamp, row.data as string)
    if (data) {
      const delivered = JSON.stringify(data)
      if (delivered !== row.data) transformedEventIds.push(row.id as string)
      row.data = delivered
    }
    // Collect surviving body-store refs so http-bodies/ carries only what a written row refs.
    try {
      const d = data ?? (JSON.parse(row.data as string) as Record<string, unknown>)
      for (const refKey of Object.values(BODY_REF_FOR)) {
        const ref = d[refKey]
        if (ref && typeof ref === 'object' && typeof (ref as Record<string, unknown>).sha256 === 'string') {
          survivingBodyRefs.add((ref as Record<string, unknown>).sha256 as string)
          if ((ref as Record<string, unknown>).encoding !== 'text') binaryBodyRefs.add((ref as Record<string, unknown>).sha256 as string)
        }
      }
      if (agentType === 'file_transfer' && d.subtype === 'artifact_added' && isAttachmentId(d.stored) && d.stored.startsWith('artifacts/')) {
        survivingArtifacts.add(d.stored)
      }
      noteRefs(agentType, d)
    } catch {
      // Unreadable data: this row names no attachment and refs no body. The
      // body rule fails closed, so a body no delivered row refs is still not
      // copied — one unreadable row does not turn the exclusion off.
    }
    writeEventLine(row)
    writtenIds.push(eventId)
    lastDeliveredHash = (row.hash as string | null) ?? null
    chainedRowCount++
  }

  // 1b. v0.13.0: events_logged.jsonl — the supporting-evidence tier
  // (docs/design/DESIGN-two-tier-chain.md sec.7.1). Same insertion-order dump as
  // events.jsonl, minus the chain columns (they are always NULL on
  // logged rows). The bundled verifier IGNORES this file with a summary
  // line; only the chained tier is part of the audit-verified chain.
  //
  // Logged rows are masked the same way, since a DNS query URL can carry a
  // token. They have no per-row hash, so the in-memory rewrite is enough.
  const eventsLoggedPath = path.join(bundleDir, 'events_logged.jsonl')
  const loggedFd = fs.openSync(eventsLoggedPath, 'w')
  const loggedBound = snap ? ' WHERE rowid <= ?' : ''
  const loggedIter = db.prepare(
    `SELECT id, timestamp, engagement_id, session_id, operator_id, agent_type,
            hostname, source_ip, target_id, data, created_at
     FROM events_logged${loggedBound} ORDER BY created_at ASC, rowid ASC`
  ).iterate(...(snap ? [snap.loggedMaxRowId] : [])) as IterableIterator<Record<string, unknown>>
  let loggedRowCount = 0
  /** Logged rows this export leaves out; with the stubs, what closes AI transcripts (Spec 080). */
  let loggedRowsLeftOut = 0
  // v5: `tiers.loggedDigest` covers the delivered logged rows only, folded the
  // way both verifiers fold the file (FR-042 item 5).
  const deliveredLoggedHash = crypto.createHash('sha256')
  for (const row of loggedIter) {
    if (!deliveredIds.has(row.id as string)) { loggedRowsLeftOut++; continue }
    const eventId = row.id as string
    if (Object.keys(manualReplacementsOf(eventId)).length > 0) sanitizedRowsWritten++
    const data = masked(eventId, (row.agent_type as string) ?? 'unknown', 'logged', row.timestamp, row.data as string)
    if (data) {
      const delivered = JSON.stringify(data)
      if (delivered !== row.data) transformedEventIds.push(row.id as string)
      row.data = delivered
    }
    // Collect surviving body-store refs from logged tier too.
    try {
      const d = data ?? (JSON.parse(row.data as string) as Record<string, unknown>)
      for (const refKey of Object.values(BODY_REF_FOR)) {
        const ref = d[refKey]
        if (ref && typeof ref === 'object' && typeof (ref as Record<string, unknown>).sha256 === 'string') {
          survivingBodyRefs.add((ref as Record<string, unknown>).sha256 as string)
          if ((ref as Record<string, unknown>).encoding !== 'text') binaryBodyRefs.add((ref as Record<string, unknown>).sha256 as string)
        }
      }
      noteRefs((row.agent_type as string) ?? 'unknown', d)
    } catch {
      // Same as the chained tier: an unreadable logged row contributes no refs,
      // and the body rule fails closed regardless.
    }
    fs.writeSync(loggedFd, jsonLine(row))
    if (v5) { deliveredLoggedHash.update(canonicalStringify(row)); deliveredLoggedHash.update('\n') }
    writtenIds.push(eventId)
    loggedRowCount++
  }
  fs.closeSync(loggedFd)
  files.push({ path: 'events_logged.jsonl', ...sha256File(eventsLoggedPath) })

  // 1c. v5: kinds.json and intervals.jsonl (Spec 072 FR-060–FR-064, plan D12),
  // rebuilt from the delivered full rows of both tiers in event order and
  // nothing else: no stub, no withheld logged row, not the seal. Not read from
  // derived.db, which holds the whole project.
  if (v5) {
    const intervalsPath = path.join(bundleDir, 'intervals.jsonl')
    const intervalsFd = fs.openSync(intervalsPath, 'w')
    let kindsJson: string
    try {
      // The rows as they were delivered: a companion never carries a value the
      // rows do not. Only the rows that were redacted are masked again.
      const redactedIds = new Set(redactions.map((e) => e.event))
      kindsJson = rebuildBundleCompanions(deliveredInEventOrder(snap!, deliveredIds,
        (id, agentType, tier, timestamp, raw) => redactedIds.has(id) ? remask(id, agentType, tier, timestamp, raw) : null),
        (span) => { fs.writeSync(intervalsFd, jsonLine(span)) })
    } finally { fs.closeSync(intervalsFd) }
    files.push({ path: 'intervals.jsonl', ...sha256File(intervalsPath) })
    files.push(writeAndHash(path.join(bundleDir, 'kinds.json'), kindsJson))
  }

  // 3. chain_anchors.json — includes calendar receipts (verifiable off-machine)
  files.push(writeAndHash(
    path.join(bundleDir, 'chain_anchors.json'),
    JSON.stringify(listAnchors(10000), null, 2)
  ))

  // 4. operators.json — public fields only (no token hashes).
  // v0.6.94: include signerPubKey so a standalone verifier (tools/redlog-verify.py)
  // can validate Ed25519 signatures without touching the RedLog DB. The pubkey
  // is not secret — it's the counterpart to the private signing key that stays
  // in ~/.redlog/keys/<operator>.key.
  files.push(writeAndHash(
    path.join(bundleDir, 'operators.json'),
    // Spec 073 FR-039: an operator whose key changed also lists every key
    // with its period (signer-keys.ts), as the app's own walk reads them. The
    // list is a cache of the chain's key-change rows, and both verifiers fail
    // it unless it equals them. One unbounded key, the common case, writes the
    // file exactly as before, so a verifier that predates the list reads it.
    JSON.stringify(listOperators().map((op) => {
      const keys = operatorSignerPeriods(op.id)
      const bounded = keys.some((k) => k.validFrom !== null || k.validUntil !== null)
      return {
        id: op.id, name: op.name, isPrimary: op.isPrimary,
        createdAt: op.createdAt, revokedAt: op.revokedAt,
        signerPubKey: op.signerPubKey,
        ...(bounded || keys.length > 1 ? { signerKeys: keys } : {})
      }
    }), null, 2)
  ))

  // 5. screenshots/ — a screenshot file follows its own row (Spec 077 FR-046):
  // the row withheld (do-not-export, out of scope, unanswered, cleared, or a
  // personal domain) takes its file with it, and `withheldAttachments` is the
  // one place that says so, for the plan's listing and for this writer alike.
  // `opts.attachments` (the approved preview) carries the same verdict as a
  // status. Asked of every screenshot row, not only the delivered ones; the
  // rest of the snapshot is read only when the operator excluded something,
  // because only that holds a recording back.
  const shotSnap = snap ?? takeExportSnapshot()
  const withheld = withheldAttachments((filter) => iterateSnapshotEvents(shotSnap, filter), {
    scope: opts.scope, ...verdict
  })
  const srcShots = path.join(projectDir, 'screenshots')
  const dstShots = path.join(bundleDir, 'screenshots')
  let screenshotsIncluded = 0
  let screenshotsExcluded = 0
  let screenshotsUnattributed = 0
  if (fs.existsSync(srcShots)) {
    const shotFilenameToTarget = new Map<string, string | null>()
    const shotRows = db.prepare(
      `SELECT json_extract(data, '$.filename') AS filename, target_id, rowid AS row_id
       FROM events WHERE agent_type = 'screenshot'`
    ).all() as Array<{ filename: string | null; target_id: string | null; row_id: number }>
    // The screenshot files a row inside the snapshot names. An automatic file
    // with none is not judged by any row, so it is not delivered (owner
    // ruling 2026-12-25 §3); `isAutomaticShotFile` says why.
    const shotsInSnapshot = new Set<string>()
    for (const r of shotRows) {
      if (!r.filename) continue
      shotFilenameToTarget.set(r.filename, r.target_id)
      if (r.row_id <= shotSnap.chainedMaxRowId) shotsInSnapshot.add(r.filename)
    }
    let dirCreated = false
    for (const name of fs.readdirSync(srcShots).sort(compareCodeUnits)) {
      const s = path.join(srcShots, name)
      if (!fs.statSync(s).isFile()) continue
      if (withheld.screenshots.has(name)) {
        const reason = withheld.screenshots.get(name) as string
        // `excludedOutOfScope` counts what scope policy leaves out. A
        // do-not-export screenshot is left out for the operator's mark, and an
        // unanswered one for want of a target; neither is counted here.
        if (reason === 'out-of-scope' || reason === 'personal-domain') screenshotsExcluded++
        omitReason.set(`screenshots/${name}`, reason)
        continue
      }
      if (isAutomaticShotFile(name) && !shotsInSnapshot.has(name)) {
        omitReason.set(`screenshots/${name}`, 'operator-excluded')
        continue
      }
      if (leftOutByOperatorOrPlan(`screenshots/${name}`)) continue
      if (!shotFilenameToTarget.get(name)) screenshotsUnattributed++
      if (!dirCreated) { fs.mkdirSync(dstShots, { recursive: true }); dirCreated = true }
      const d = path.join(dstShots, name)
      fs.copyFileSync(s, d)
      const info = sha256File(d)
      files.push({ path: `screenshots/${name}`, ...info })
      screenshotsIncluded++
    }
  }

  // 6. casts/ — copy every asciinema cast if present.
  // Audit 2026-09-18 §2.3: casts span multiple commands/targets within a single
  // terminal session — automatic scope filtering would require byte-level
  // splitting, which the audit explicitly deems unsafe ("不承諾自動裁切即可安全").
  // Preserve the approved prefix byte-for-byte. Bundle does not support
  // operator-PII scrubbing; a silent rewrite would invalidate io offsets.
  const srcCasts = path.join(projectDir, 'casts')
  const dstCasts = path.join(bundleDir, 'casts')
  let castsIncluded = 0
  if (fs.existsSync(srcCasts)) {
    fs.mkdirSync(dstCasts, { recursive: true })
    for (const name of fs.readdirSync(srcCasts).sort(compareCodeUnits)) {
      const id = `casts/${name}`
      // A recording is never trimmed, so one that holds a do-not-export command
      // does not travel at all (Spec 077 FR-046). It is declared only when this
      // bundle would otherwise have carried or listed it: the direct path carries
      // every cast, and an approved plan lists the ones it approved. A bounded
      // export of one activity never listed another terminal's recording, so
      // naming it would tell the recipient it holds something withheld when the
      // export never went near it. The skip itself is unconditional — a withheld
      // recording never travels — and a cast the plan does not list is left out
      // by `leftOutByOperatorOrPlan` below, as before.
      if (withheldCastCount(withheld, name) > 0) {
        if (!opts.attachments || opts.attachments.some((a) => a.id === id && a.status === 'contains-withheld')) {
          referencedAttachments.add(id)
          omitReason.set(id, 'contains-withheld')
        }
        continue
      }
      if (leftOutByOperatorOrPlan(id)) continue
      const s = path.join(srcCasts, name)
      const d = path.join(dstCasts, name)
      if (fs.statSync(s).isFile()) {
        copyPrefix(s, d, opts.attachments?.find((a) => a.id === id)?.frozenBytes ?? Infinity)
        const info = sha256File(d)
        files.push({ path: `casts/${name}`, ...info })
        castsIncluded++
      }
    }
  }

  // 6a. http-bodies/ — copy referenced body files so the bundle is self-contained.
  // A body is the bytes of the row that carries its ref, so a body no delivered
  // row refs is not the bundle's to carry: the row it belonged to was left out.
  // A delivered row whose data cannot be read refs nothing, so it brings no body
  // with it and does not switch the rule off for the others. A body no written
  // row refs is neither declared nor counted: `omittedAttachments` lists only
  // what an event in the bundle refers to.
  const srcBodies = path.join(projectDir, 'http-bodies')
  let httpBodiesIncluded = 0
  if (fs.existsSync(srcBodies)) {
    const dstBodies = path.join(bundleDir, 'http-bodies')
    const bodyFiles = fs.readdirSync(srcBodies).filter((n) => n.endsWith('.body')).sort(compareCodeUnits)
    if (bodyFiles.length > 0) {
      let dirCreated = false
      for (const name of bodyFiles) {
        if (leftOutByOperatorOrPlan(`http-bodies/${name}`)) continue
        const hash = name.replace(/\.body$/, '')
        if (!survivingBodyRefs.has(hash)) continue
        if (!dirCreated) { fs.mkdirSync(dstBodies, { recursive: true }); dirCreated = true }
        const s = path.join(srcBodies, name)
        const d = path.join(dstBodies, name)
        if (fs.statSync(s).isFile()) {
          fs.copyFileSync(s, d)
          const info = sha256File(d)
          files.push({ path: `http-bodies/${name}`, ...info })
          httpBodiesIncluded++
        }
      }
    }
  }

  // 6c. artifacts/ — files the operator added as evidence (#221). Copied
  // byte-for-byte: the sha256 in the event that added each one must match.
  let artifactsIncluded = 0
  for (const id of [...survivingArtifacts].sort()) {
    if (leftOutByOperatorOrPlan(id)) continue
    const s = path.join(projectDir, id)
    if (!fs.existsSync(s) || !fs.statSync(s).isFile()) continue
    const d = path.join(bundleDir, id)
    fs.mkdirSync(path.dirname(d), { recursive: true })
    fs.copyFileSync(s, d)
    files.push({ path: id, ...sha256File(d) })
    artifactsIncluded++
  }

  // 6b. agent-transcripts/ — copied ONLY when opts.includeAgentTranscripts.
  // Default-exclude rationale: the raw sidecar `.jsonl` files hold verbatim
  // conversation content (user prompts + assistant responses + tool_use +
  // tool_result), which may include operator-pasted secrets. The DB-side
  // events these transcripts derive are already redacted (v0.7.2 A ports
  // the shell-hook regex into src/core/redaction.ts) and DO ship in
  // events.jsonl. Whole-file sha256 lives in `agent.transcript_snapshot`
  // events, so an auditor can prove tamper-freedom without seeing the
  // raw bytes — they only need the raw file for content review, which is
  // an opt-in choice.
  // Only the transcripts themselves (`*.jsonl`): the tailer's `.offset.json`
  // checkpoints and boundary file are bookkeeping, not conversation. Each one
  // copied is listed in `manifest.rawAgentTranscripts`, marked unredacted.
  let rawAgentTranscripts: ManifestPayload['rawAgentTranscripts']
  if (opts.includeAgentTranscripts) {
    const srcAgent = path.join(projectDir, 'agent-transcripts')
    const dstAgent = path.join(bundleDir, 'agent-transcripts')
    const raw: RawTranscriptFile[] = []
    if (fs.existsSync(srcAgent)) {
      for (const name of fs.readdirSync(srcAgent).filter((n) => n.endsWith('.jsonl')).sort()) {
        const s = path.join(srcAgent, name)
        if (!fs.statSync(s).isFile()) continue
        fs.mkdirSync(dstAgent, { recursive: true })
        const d = path.join(dstAgent, name)
        fs.copyFileSync(s, d)
        const info = sha256File(d)
        files.push({ path: `agent-transcripts/${name}`, ...info })
        raw.push({ path: `agent-transcripts/${name}`, sha256: info.sha256, bytes: info.bytes, ...transcriptNameParts(name) })
      }
    }
    rawAgentTranscripts = { redacted: false, files: raw }
  }

  // 6d. Spec 080: the transcripts the operator approved, masked by this
  // export's policy, prepared by the same function the preview used. What is
  // written must be what the approval names, or nothing is.
  if (approval) {
    // An approval needs a v5 bundle, which is masked: maskConfig is read.
    const policy = fileDeliveryPolicy(maskConfig!, snap!, false, opts.pluginLiterals)
    // The built-in masking rules changed since the approval: the operator
    // approved other output, and approves again (not "a transcript changed").
    if (policy.policyVersion !== approval.policyVersion) throw new Error('raw-transcripts-policy-changed')
    // A transcript may hold any withheld row's content (Spec 080 FR-004): what
    // this run left out, and what the plan's deliver() counted, both close it.
    const gate = { withheld: opts.delivery!.summary.withheld }
    const w = gate.withheld
    if (stubIds.length + loggedRowsLeftOut + w.operatorExcluded + w.outOfScope + w.unanswered + w.cleared > 0) {
      throw new Error('raw-transcripts-withheld')
    }
    const sessions = rawTranscriptSessions(projectDir, snap!, gate)
    const prepared = prepareRawTranscripts(projectDir, sessions, policy, new Set(approval.files.map((f) => f.path)))
    if (canonicalStringify(prepared.map((p) => p.file)) !== canonicalStringify(approval.files)) throw new Error('raw-transcripts-changed')
    fs.mkdirSync(path.join(bundleDir, 'agent-transcripts'), { recursive: true })
    for (const p of prepared) {
      const d = path.join(bundleDir, p.path)
      fs.writeFileSync(d, p.content)
      const info = sha256File(d)
      if (info.sha256 !== p.file.sha256) throw new Error('raw-transcripts-changed')
      files.push({ path: p.path, ...info })
    }
  }

  // v0.6.94 C: ship a standalone chain verifier inside the bundle so the
  // recipient can prove tamper-freedom without installing Node/Electron/
  // better-sqlite3. Python's standard library can check hashes and signatures.
  // See tools/redlog-verify.py and docs/audit-trail.md.
  // The verifier, its OS wrappers and the recipient README.
  {
    files.push(...writeVerifierFiles(bundleDir, verifierResolved))

    // Tiny README so the recipient knows what button to press.
    const readme = [
      '# RedLog evidence bundle',
      '',
      '## What is in this bundle',
      '',
      '- **events.jsonl** — the audit chain. Every row is SHA-256-linked to the',
      '  previous row, Ed25519-signed by the operator key, and covered by the',
      '  OpenTimestamps anchor in `chain_anchors.json`. Treat this as **primary',
      '  evidence** — the rows a court or auditor should read for facts.',
      '- **events_logged.jsonl** — supporting footprint (v0.13.0+). DNS lookups,',
      '  HTTP flow bookkeeping, CDP console lines, agent thinking, alert-bus',
      '  heartbeats. Linked back into `events.jsonl` via `_causes` where a causal',
      '  relationship is known. **NOT hash-chained, NOT signed, NOT anchored.**',
      '  Treat as investigative context, not primary evidence.',
      '',
      'The verifier below walks `events.jsonl` only; the logged tier is present',
      'for completeness but is not part of the audit-verified chain.',
      '',
      ...ROW_ADDITIONS_README,
      ...(v5 ? [
        'Every chain position from the first row to the export boundary is in',
        '`events.jsonl`: the row itself, or a stub of exactly four fields',
        '(`id`, `withheld`, `hash`, `prev_hash`) where the row was withheld. A',
        'stub says why (`operator-excluded`, `out-of-scope`, `unanswered`,',
        '`cleared`) and nothing about the row. The verifier checks every link,',
        'stubs included; a stub\'s hash is proven by the next row\'s `prev_hash`,',
        'and the last position by the seal. It cannot show that a reason was',
        'right: that needs the withheld content.',
        '',
        '`manifest.withheld` counts the stubs and the logged rows left out (a',
        'logged row has no chain position, so it leaves no stub).',
        '`manifest.evidence.selection` is `filtered` when anything was withheld;',
        'the verifier then says this is a filtered delivery, not the complete',
        'original chain.',
        '',
        'A delivered row may carry values replaced by the export\'s redaction',
        'policy (`[REDACTED:<rule>]`). Each such value is declared by the',
        '`system.redacted` row just before the seal: the field and the sha256',
        'of what was delivered. The verifier checks those rows\' links and',
        'declared values, not their hashes, and says how many there are; it',
        'cannot show that the fields not replaced equal the original.',
        '`manifest.unredactable` lists the files carried as captured.',
        '',
        '`kinds.json` and `intervals.jsonl` are an interpretation of the delivered',
        'rows (what each kind of row is, and the spans they open and close),',
        'rebuilt from those rows alone. They are covered by the manifest and the',
        'seal, but they are not evidence: the rows are.',
        '',
        'A whole-session cast is not trimmed by an event filter and may span',
        'other targets.',
        ''
      ] : [
      '`manifest.evidence` declares complete-chain versus projection, and lists',
      'the transformed IDs. A projection omits records or transforms delivery',
      'fields; its original hashes are retained, not recomputed into an invented',
      'chain. The verifier checks file digests and unchanged source rows — it',
      'cannot verify the source bytes of a transformed row, nor prove the',
      'original chain was complete from a subset. A whole-session cast is not',
      'trimmed by an event filter and may span other targets.',
      '',
      'A complete-chain bundle contains the entire source chain and verifies',
      'its links and head. A projection retains original row identities and',
      'hashes, but intentionally omits or masks evidence according to the',
      'approved selection and policies. Its successful verification means',
      'the delivered files and eligible unchanged rows verified; it never',
      'establishes the completeness of the original source chain.',
      ''
      ]),
      '## Verify (macOS / Linux)',
      '',
      '```',
      'bash verify.sh',
      '```',
      '',
      '## Verify (Windows)',
      '',
      '```',
      'verify.cmd',
      '```',
      '',
      'A changed `redlog-verify.py`, `verify.sh` or `verify.cmd` fails the check,',
      'but a changed verifier can print anything. If you do not trust how this',
      'bundle reached you, check it with `tools/redlog-verify.py` from the RedLog',
      'repository instead.',
      '',
      'The verifier requires Python 3.8 or later. It checks Ed25519 signatures',
      'with `cryptography` when available and uses the built-in verifier otherwise.',
      'The built-in verifier takes roughly two seconds per 1,000 signed rows on Python 3.9, and installing `cryptography` speeds up verification.',
      'The report identifies which verifier checked the signatures. Hashes alone',
      'show that the bundle is consistent with itself. Compare each printed',
      'signer public-key fingerprint with the operator out of band.',
      '',
      '| Exit | Standalone verifier | In-app bundle verifier |',
      '| --- | --- | --- |',
      '| 0 | Passed within the declared verification scope | `verified` |',
      '| 1 | Integrity or authentication failed, including malformed or missing evidence, missing signer keys, or unsigned rows when signing was in use | `failed` or `malformed`, depending on the input |',
      '| 2 | Malformed bundle metadata | `malformed` for invalid manifest JSON, seal or omissions blocks, or duplicate file entries. `sealMismatch` if the manifest file list is replaced with a non-list value in a sealed bundle |',
      '| 2 | Cannot check because of the environment, a read error, an unsupported bundle format, or usage | `malformed` for unsupported formats |',
      '| 3 | Hash chain consistent, nothing signed | `notAuthenticated` |',
      '| 4 | Attachment differs from its capture digest or is absent despite being listed or required by the export | `attachmentMismatch` |',
      '| 5 | Export seal mismatch or required seal missing, including an evidence declaration changed to an empty list | `sealMismatch` |',
      '| 6 | Everything verified, but a signing key changed without the previous key\'s endorsement; compare the new key\'s fingerprint with the operator out of band | `keyChangeUnendorsed` |',
      '',
      'A failed check (1, 4 or 5) takes precedence over malformed bundle metadata or an unavailable check (2).',
      'A signed bundle with unreadable operator keys fails authentication (1).',
      '',
      'A signing key change is a chained row signed by the new key. The report prints',
      'each change with its time and the new key\'s fingerprint, and says whether the',
      'previous key endorsed it.',
      '',
      '`--hash-only` exits 0 for a consistent unsigned bundle and lets the chain',
      'check proceed with unsigned rows or missing signer keys. Invalid signatures',
      'and other verification failures still fail.',
      '',
      'The last row of `events.jsonl` is this export\'s seal',
      '(`system.export_sealed`), signed like every other row. It commits to the',
      'rows before it and to `manifest.json` (all of it except the seal block',
      'and the events.jsonl entry), so the file list, the declared omissions',
      'and the export\'s boundary cannot be changed without failing. It cannot',
      'show that rows were not removed before the export, or that the seal',
      'itself was not cut off together with the rows before it: only the',
      'OpenTimestamps anchors, compared with a copy held elsewhere, can.',
      '`--require-seal` makes an unsealed bundle fail.',
      '',
      'The verifier reads `manifest.json`, `events.jsonl`, and `operators.json`',
      'from this directory and prints a summary: events walked, chain intact or',
      'broken at event X, signature verified counts. If `events_logged.jsonl` is',
      'present, the verifier reports its row count with a "not verified —',
      'supporting evidence" note.',
      ''
    ].join('\n')
    const readmeDest = path.join(bundleDir, 'README.md')
    fs.writeFileSync(readmeDest, readme)
    files.push({ path: 'README.md', ...sha256File(readmeDest) })
  }

  // A planned export must describe the same chain boundary the operator
  // previewed.  Using the live head here would let an event inserted between
  // preview and execution leak into manifest metadata even though events.jsonl
  // is correctly bounded by the snapshot.
  const head = snap
    ? (() => {
        const countRow = db.prepare(
          'SELECT COUNT(*) AS count FROM events WHERE rowid <= ? AND hash IS NOT NULL'
        ).get(snap.chainedMaxRowId) as { count: number }
        const row = db.prepare(
          `SELECT id, hash FROM events
           WHERE rowid <= ? AND hash IS NOT NULL
           ORDER BY created_at DESC, rowid DESC LIMIT 1`
        ).get(snap.chainedMaxRowId) as { id: string; hash: string } | undefined
        return row ? { hash: chainHeadHash(row.hash, countRow.count), headEventId: row.id, eventCount: countRow.count } : null
      })()
    : computeChainHead()
  const lastAnchor = listAnchors(1)[0] ?? null
  const primaryTokenHash = getPrimaryOperatorTokenHash()

  // A bundle is a projection when it carries less than the whole chain, or
  // anything in it was transformed.  A filtered selection is the third way
  // that happens, and the one the manifest could not say before (spec 056).
  const projection = transformedEventIds.length > 0 || chainedRowCount !== (head?.eventCount ?? 0) || loggedRowCount !== loggedDigest.count || (opts.exportPlan?.request?.subset.kind != null && opts.exportPlan.request.subset.kind !== 'all')

  // Every attachment a delivered row refers to and the bundle does not carry,
  // with the reason. Sealed with the manifest, so a recipient can tell a file
  // this export left out from one removed afterwards.
  const shipped = new Set(files.map((f) => f.path))
  const omittedAttachments = [...referencedAttachments].filter((p) => !shipped.has(p)).sort().map((p) => ({
    path: p,
    reason: omitReason.get(p)
      ?? (p.startsWith('agent-transcripts/') && !opts.includeAgentTranscripts ? 'raw-transcripts-not-requested'
        : fs.existsSync(path.join(projectDir, p)) ? 'not-exported' : 'not-on-disk')
  }))
  const exportId = approval?.exportId ?? crypto.randomUUID()
  // FR-054: what travels that the mask could not read — never called redacted.
  const unredactable = files.map((f) => f.path).filter((p) =>
    p.startsWith('screenshots/') || p.startsWith('casts/') || p.startsWith('artifacts/')
    || (p.startsWith('http-bodies/') && binaryBodyRefs.has(p.slice('http-bodies/'.length).replace(/\.body$/, '')))).sort(compareCodeUnits)
  const redactionRow = v5 && redactions.length > 0

  // The direct path's summary was worked out without the mask; the rows it
  // wrote are what it redacted.
  if (directDelivery) directDelivery = { ...directDelivery, summary: { ...directDelivery.summary, redacted: redactedRows } }
  const sealed = opts.delivery ?? directDelivery
  // What the seal records as redacted is what was written (FR-113 `result.redacted`).
  if (masking && sealed && sealed.summary.redacted !== redactedRows) throw new Error('source-unavailable')
  if (v5) {
    // Every position from the first chained row to the boundary is in
    // events.jsonl, and the stubs are the ones `deliver` withheld.
    if (chainedRowCount !== (head?.eventCount ?? 0)) throw new Error('source-unavailable')
    if (!sealed || idListSha256(stubIds) !== sealed.summary.stubIdsSha256) throw new Error('source-unavailable')
    const want = sealed.summary.tiers.chained.withheld
    if (Object.entries(stubTally).some(([k, n]) => want[k as keyof typeof want] !== n)) throw new Error('source-unavailable')
  }
  const attachmentsBlock: ManifestPayload['attachments'] = {
    excludedByOperator: [...excluded].sort(),
    casts: (opts.attachments ?? [])
      .filter((a) => a.kind === 'cast' && a.status === 'included')
      .map((a) => ({ path: a.id, targets: a.targets, attribution: a.attribution })),
    artifacts: artifactsIncluded
  }
  const attachmentScopePolicy: ManifestPayload['attachmentScopePolicy'] = {
    screenshots: { included: screenshotsIncluded, excludedOutOfScope: screenshotsExcluded, unattributed: screenshotsUnattributed },
    casts: { included: castsIncluded, scopeFiltered: false as const, reason: 'casts span multiple targets; automatic trimming unsafe' },
    httpBodies: { included: httpBodiesIncluded, excludedOutOfScope: 0 }
  }
  const signedBy = primary && primaryTokenHash ? {
    operatorId: primary.id,
    operatorName: primary.name,
    tokenHashPrefix: primaryTokenHash.slice(0, 16)
  } : null
  const lastAnchorBlock = lastAnchor ? {
    id: lastAnchor.id,
    headHash: lastAnchor.headHash,
    eventCount: lastAnchor.eventCount,
    status: lastAnchor.status,
    createdAt: lastAnchor.createdAt
  } : null
  const loggedWithheld = sealed?.summary.tiers.logged.withheld
  const manifest: ManifestPayload | ManifestV5 = v5 ? {
    evidence: {
      kind: 'complete-chain',
      // FR-114: any chained or logged row withheld makes this a filtered delivery.
      selection: stubIds.length > 0 || Object.values(loggedWithheld ?? {}).some((n) => n > 0) ? 'filtered' : 'all',
      sourceChain: head ? { hash: head.hash, eventCount: head.eventCount } : null
    },
    bundleVersion: 5,
    createdAt: new Date().toISOString(),
    hostname: os.hostname(),
    engagementId,
    signedBy,
    chainHead: head ? { hash: head.hash, eventCount: head.eventCount } : null,
    lastAnchor: lastAnchorBlock,
    withheld: { chained: stubTally, logged: { ...emptyTally(), ...loggedWithheld } },
    includedOutOfScope: sealed?.summary.includedOutOfScope ?? 0,
    redacted: { rows: redactedRows },
    unredactable,
    exportPlan: opts.exportPlan,
    tiers: {
      chained: chainedRowCount + 1 + (redactionRow ? 1 : 0) + (approvalRow ? 1 : 0),
      logged: loggedRowCount,
      loggedDigest: loggedRowCount > 0 ? { count: loggedRowCount, sha256: deliveredLoggedHash.digest('hex') } : undefined
    },
    attachments: attachmentsBlock,
    attachmentScopePolicy,
    eventSourceBreakdown: sourceBreakdown,
    ...(approval ? { rawAgentTranscripts: { approvalId: approvalRow!.id as string, files: approval.files } } : {}),
    files,
    seal: { exportId },
    omittedAttachments
  } : {
    evidence: { kind: projection ? 'projection' : 'complete-chain', transformedEventIds, sourceChain: head ? { hash: head.hash, eventCount: head.eventCount } : null },
    bundleVersion: LEGACY_BUNDLE_VERSION,
    createdAt: new Date().toISOString(),
    hostname: os.hostname(),
    engagementId,
    signedBy,
    chainHead: head ? { hash: head.hash, eventCount: head.eventCount } : null,
    lastAnchor: lastAnchorBlock,
    sanitized: { events: sanitizedRowsWritten, totalInDb: countManuallyReplacedEvents() },
    sanitizedOutOfScope: 0,
    // Planned policy counts describe the approved candidate population, not
    // every omitted source row (a filtered subset can omit unrelated rows).
    personalDropped: 0,
    doNotExportDropped,
    exportPlan: opts.exportPlan,
    attachments: attachmentsBlock,
    attachmentScopePolicy,
    eventSourceBreakdown: sourceBreakdown,
    rawAgentTranscripts,
    tiers: {
      // Planned exports describe the approved snapshot. Direct exports use
      // the live head, including the digest event emitted above. The seal,
      // the last line of events.jsonl, is counted; chainHead stops before it.
      chained: chainedRowCount + 1,
      logged: loggedRowCount,
      // §7.5: the anchored snapshot of the logged tier taken above. Surfaced
      // here so a consumer reading manifest.json sees the count + hash without
      // walking events.jsonl for the system.logged_tier_digest event.
      loggedDigest: loggedDigest.count > 0
        ? { count: loggedDigest.count, sha256: loggedDigest.sha256 }
        : undefined
    },
    files,
    seal: { exportId },
    omittedAttachments
  }

  // The seal (docs/audit-trail.md "Export seal"). It commits to the rows
  // before it — their count, the last one's hash and the bytes they occupy in
  // events.jsonl — and to the manifest without its seal block and without the
  // events.jsonl entry, the only two things written after it. It is chained
  // and signed like any row, by main: in the export worker `sealWriter` asks
  // main to insert it, and the row comes back to be appended here, because the
  // worker's read transaction cannot see it. Rows recorded between this
  // export's boundary and the seal are not in the bundle; the seal is exempt
  // from linking to the row before it, and says what it follows instead.
  //
  // A planned bundle's seal also carries FR-113's delivery record, from the
  // plan's summary. The rows written are checked against that summary first, so
  // the record never says more than what left (Spec 077 ruling 26): the writer
  // walks the plan's ids, not `deliver`, and a selection that differs from the
  // summary's refuses here, before the seal is written.
  //
  // The direct path (no plan) builds the same record from its own `deliver` walk.
  // Its destination is `api`: the only production caller of the direct path is
  // `POST /api/export/bundle` (`api-server.ts`, through `export-direct-bundle.ts`
  // when `main/index.ts` supplies it), and the server cannot tell the CLI from any
  // other caller of the route (ruling 29).
  let delivery: ReturnType<typeof deliveryRecord> | undefined
  if (sealed) {
    if (idListSha256(writtenIds) !== sealed.summary.selectedIdsSha256) throw new Error('source-unavailable')
    delivery = deliveryRecord(
      { exportId, at: new Date().toISOString(), format: 'bundle', destination: opts.delivery ? 'folder' : 'api' },
      { chainHead: sealed.chainHead, scopeVersion: sealed.scopeVersion, scopeBasis: sealed.scopeBasis, includeOutOfScope: opts.exportPlan?.request?.includeOutOfScope ?? false },
      sealed.summary
    )
  }
  // Spec 080: the operator's approval, as it is on the chain, after the
  // boundary and before the redaction row and the seal. Like them it is
  // exempt from linking to the row before it; the seal's `events` covers it.
  if (approvalRow) writeEventLine(approvalRow)
  // FR-053: the replaced values are declared on the chain, after the export
  // boundary and before the seal, by the same writer as the seal. The seal's
  // `events` commitment covers its line; its count and head stay the
  // boundary's.
  if (redactionRow) {
    writeEventLine((opts.sealWriter ?? writeExportSeal)(engagementId, {
      subtype: REDACTION_SUBTYPE,
      exportId,
      policyVersion: builtInPolicyVersion(),
      replacements: redactions,
      description: `export redacted: ${redactedRows} delivered row(s), ${redactions.length} field(s)`
    }))
  }
  const sealData = {
    subtype: SEAL_SUBTYPE,
    sealVersion: SEAL_VERSION,
    exportId,
    ...(delivery ? { delivery } : {}),
    bundleVersion: v5 ? BUNDLE_VERSION : LEGACY_BUNDLE_VERSION,
    manifestSha256: sealedManifestDigest(manifest as unknown as Record<string, unknown>),
    events: { count: chainedRowCount, bytes: eventsBytes, sha256: eventsHash.copy().digest('hex'), headHash: lastDeliveredHash },
    description: `export sealed: ${chainedRowCount} chained row(s), ${files.length} file(s), ${omittedAttachments.length} omitted attachment(s)`
  }
  const sealRow = (opts.sealWriter ?? writeExportSeal)(engagementId, sealData)
  writeEventLine(sealRow)
  fs.closeSync(fd)
  files.unshift({ path: 'events.jsonl', bytes: eventsBytes, sha256: eventsHash.digest('hex') })

  const manifestPath = path.join(bundleDir, 'manifest.json')
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2))
  fs.writeFileSync(manifestPath, manifestBytes)

  const manifestSha = crypto.createHash('sha256').update(manifestBytes).digest('hex')
  fs.writeFileSync(path.join(bundleDir, 'manifest.sha256'), manifestSha + '\n')

  if (primaryTokenHash) {
    const hmac = crypto.createHmac('sha256', primaryTokenHash).update(manifestBytes).digest('hex')
    fs.writeFileSync(
      path.join(bundleDir, 'manifest.hmac'),
      `hmac_sha256=${hmac}\ntoken_hash_prefix=${primaryTokenHash.slice(0, 16)}\nalgo=HMAC-SHA256(token_hash, manifest.json)\n`
    )
  }

  // Read back under the recipient's rules before it is handed over. A seal or
  // manifest the verifier would reject is this exporter's fault, so the export
  // fails. A broken source chain or an attachment that no longer matches its
  // capture digest is the project's state, faithfully delivered: the
  // recipient's verifier reports it, so it does not stop the export.
  const self = verifyBundleDir(bundleDir, { hashOnly: true, selfCheck: true })
  if (self.category === 'malformed' || self.category === 'sealMismatch') {
    throw new Error(`Evidence bundle failed its own verification: ${self.problems.join('; ')}`)
  }

  // Copies keep the source's mode and several files are opened without one, so
  // the bundle is restricted as a whole once it is complete.
  restrictTree(bundleDir)
  fs.renameSync(bundleDir, finalBundleDir)
  return { outDir: finalBundleDir, manifest }
}
