// AI transcripts in an export, by the operator's approval (Spec 080).
//
// The saved copy under `agent-transcripts/` is the local evidence store: kept
// as written, never masked, never part of an export by default. An operator can
// include one or more transcripts in one bundle in two steps: a preview of what
// would leave (the transcript after the export's masking policy), then an
// approval naming what is included. The approval is a chained, signed
// `system:raw_transcripts_approved` row; the bundle carries it and both
// verifiers check the files against it.
//
// The preview and the bundle writer both call `prepareRawTranscripts`, with
// the plan's snapshot, the plan's delivered ids and the same policy, so what
// the operator reads is what is written, byte for byte. The approval records
// the digest of those bytes, and the writer refuses when its own run does not
// produce the same digest.

import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { getDB } from './db/index'
import { ingestEvent } from './ingest'
import type { ExportSnapshot } from './export-plan'
import { redactForDelivery, type DeliveryRedactionPolicy } from './delivery/redact'
import { RAW_TRANSCRIPT_APPROVAL_SUBTYPE, RAW_TRANSCRIPT_APPROVAL_VERSION, type RawTranscriptApproval, type RawTranscriptFile } from './evidence-rules'

const DIR = 'agent-transcripts'
const HEX64 = /^[0-9a-f]{64}$/
/** The tailer names a sidecar `${agentKind}-${sessionId}[-${activation}].jsonl`. */
const PLAIN_NAME = /^[^/\\\0]+\.jsonl$/

/** Why a transcript cannot be included, or `available`.
 *  - `withheld-rows`: a row of its AI session is not delivered by this plan
 *    (do-not-export, out of scope, unanswered, cleared); the transcript holds
 *    that row's content, so it does not leave either.
 *  - `changed`: the saved copy no longer starts with the bytes its snapshot
 *    row recorded.
 *  - `missing`: the saved copy is gone (pruned, or never written). */
export type RawTranscriptStatus = 'available' | 'withheld-rows' | 'changed' | 'missing'

export interface RawTranscriptSession {
  /** bundle-relative, `agent-transcripts/<name>` */
  path: string
  sessionId: string | null
  agentKind: string | null
  /** The chained `agent:transcript_snapshot` row whose prefix is offered. */
  snapshotEventId: string
  sourceBytes: number
  sourceSha256: string
  status: RawTranscriptStatus
  /** Rows of this AI session the plan does not deliver. */
  withheldRows: number
}

export interface PreparedRawTranscript extends RawTranscriptSession {
  status: 'available'
  /** The bytes that leave. */
  content: Buffer
  file: RawTranscriptFile
  lines: number
  /** Lines a rule changed; the rest are the saved bytes as they are. */
  changedLines: number
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** A snapshot row RedLog's tailer wrote: no receiver stamp (written before
 *  Spec 071 stamped rows) or one that says in-process. A row posted to the API
 *  or carried by a spool file is stamped with its producer, and names a file
 *  and a digest RedLog never checked; it offers nothing. */
function writtenByTheTailer(data: Record<string, unknown>): boolean {
  if (!Object.prototype.hasOwnProperty.call(data, '_ingest')) return true
  const stamp = data._ingest
  return isObject(stamp) && stamp.producer === 'in-process'
}

function prefixDigest(file: string, bytes: number): string | null {
  let fd: number
  try { fd = fs.openSync(file, 'r') } catch { return null }
  try {
    const h = crypto.createHash('sha256'), buf = Buffer.allocUnsafe(64 * 1024)
    let got = 0
    while (got < bytes) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, bytes - got), got)
      if (n === 0) return null
      h.update(buf.subarray(0, n)); got += n
    }
    return h.digest('hex')
  } finally { fs.closeSync(fd) }
}

/** Every saved transcript the plan's snapshot can offer, one per file: the
 *  latest chained snapshot row of that file at the boundary. */
export function rawTranscriptSessions(projectDir: string, snapshot: ExportSnapshot, deliveredIds: ReadonlySet<string>): RawTranscriptSession[] {
  const db = getDB()
  const latest = new Map<string, { id: string; data: Record<string, unknown> }>()
  const snaps = db.prepare(`SELECT id, data FROM events WHERE rowid <= ? AND agent_type = 'agent' AND subtype = 'transcript_snapshot' ORDER BY rowid`)
    .iterate(snapshot.chainedMaxRowId) as IterableIterator<{ id: string; data: string }>
  for (const r of snaps) {
    let data: unknown
    try { data = JSON.parse(r.data) } catch { continue }
    if (!isObject(data) || !writtenByTheTailer(data) || typeof data.snapshot_path !== 'string') continue
    const name = data.snapshot_path.split(/[\\/]/).pop() ?? ''
    if (!PLAIN_NAME.test(name) || !HEX64.test(String(data.cumulative_sha256))) continue
    if (!Number.isSafeInteger(data.cumulative_bytes) || (data.cumulative_bytes as number) < 0) continue
    latest.set(name, { id: r.id, data })
  }
  if (latest.size === 0) return []
  const sessionOf = (d: Record<string, unknown>): string | null => typeof d.session_id === 'string' && d.session_id ? d.session_id : null
  // Rows of each AI session the plan leaves out, both tiers, inside the boundary.
  const wanted = new Set([...latest.values()].map((v) => sessionOf(v.data)).filter((s): s is string => s !== null))
  const withheld = new Map<string, number>()
  const count = (table: 'events' | 'events_logged', max: number): void => {
    const it = db.prepare(`SELECT id, json_extract(data, '$.session_id') AS s FROM ${table} WHERE rowid <= ? AND agent_type = 'agent'`)
      .iterate(max) as IterableIterator<{ id: string; s: unknown }>
    for (const r of it) {
      if (typeof r.s !== 'string' || !wanted.has(r.s) || deliveredIds.has(r.id)) continue
      withheld.set(r.s, (withheld.get(r.s) ?? 0) + 1)
    }
  }
  count('events', snapshot.chainedMaxRowId)
  count('events_logged', snapshot.loggedMaxRowId)
  const out: RawTranscriptSession[] = []
  for (const [name, { id, data }] of [...latest].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const sessionId = sessionOf(data)
    const sourceBytes = data.cumulative_bytes as number, sourceSha256 = data.cumulative_sha256 as string
    const withheldRows = (sessionId ? withheld.get(sessionId) ?? 0 : 0) + (deliveredIds.has(id) ? 0 : 1)
    const file = path.join(projectDir, DIR, name)
    const digest = fs.existsSync(file) ? prefixDigest(file, sourceBytes) : null
    const status: RawTranscriptStatus = !fs.existsSync(file) ? 'missing' : digest !== sourceSha256 ? 'changed' : withheldRows > 0 ? 'withheld-rows' : 'available'
    out.push({
      path: `${DIR}/${name}`, sessionId, agentKind: typeof data.agent === 'string' && data.agent ? data.agent : null,
      snapshotEventId: id, sourceBytes, sourceSha256, status, withheldRows
    })
  }
  return out
}

/** The transcript after the policy: each line that holds a value a rule
 *  replaces is written again with it replaced; every other line is kept as
 *  it is. A line that is a JSON object is masked leaf by leaf, as a row is
 *  (under one neutral key, so the row-level exemptions such as `subtype` do
 *  not apply to transcript content); any other line is masked as one string. */
export function maskTranscript(bytes: Buffer, policy: DeliveryRedactionPolicy): { content: Buffer; replacements: Record<string, number>; lines: number; changedLines: number } {
  const replacements: Record<string, number> = {}
  let changedLines = 0, lines = 0
  const out: Buffer[] = []
  let start = 0
  while (start < bytes.length) {
    const nl = bytes.indexOf(0x0a, start)
    const end = nl < 0 ? bytes.length : nl
    lines++
    const raw = bytes.subarray(start, end)
    const line = raw.toString('utf8')
    let parsed: unknown = undefined
    if (line.length > 0) { try { parsed = JSON.parse(line) } catch { /* not JSON: masked as text */ } }
    const asObject = isObject(parsed)
    const res = line.length === 0 ? null : redactForDelivery({ agentType: 'agent', data: asObject ? { transcript: parsed } : { transcript: line } }, policy)
    if (!res || res.replacements.length === 0) out.push(raw)
    else {
      changedLines++
      for (const h of res.hits) replacements[h.rule] = (replacements[h.rule] ?? 0) + h.count
      out.push(Buffer.from(asObject ? JSON.stringify(res.data.transcript) : String(res.data.transcript), 'utf8'))
    }
    if (nl >= 0) out.push(bytes.subarray(nl, nl + 1))
    start = end + 1
  }
  // Lines nothing replaced keep their bytes exactly, invalid UTF-8 included.
  return { content: changedLines === 0 ? bytes : Buffer.concat(out), replacements, lines, changedLines }
}

/** The transcripts of `sessions` that can be included, masked: what the
 *  preview shows and what the bundle writer writes. `only` limits the work to
 *  the paths named. */
export function prepareRawTranscripts(projectDir: string, sessions: readonly RawTranscriptSession[], policy: DeliveryRedactionPolicy,
  only?: ReadonlySet<string>): PreparedRawTranscript[] {
  const out: PreparedRawTranscript[] = []
  for (const s of sessions) {
    if (s.status !== 'available' || (only && !only.has(s.path))) continue
    const file = path.join(projectDir, s.path)
    const fd = fs.openSync(file, 'r')
    let raw: Buffer
    try {
      raw = Buffer.alloc(s.sourceBytes)
      let got = 0
      while (got < s.sourceBytes) {
        const n = fs.readSync(fd, raw, got, s.sourceBytes - got, got)
        if (n === 0) throw new Error('raw-transcripts-changed')
        got += n
      }
    } finally { fs.closeSync(fd) }
    if (crypto.createHash('sha256').update(raw).digest('hex') !== s.sourceSha256) throw new Error('raw-transcripts-changed')
    const m = maskTranscript(raw, policy)
    out.push({
      ...s, status: 'available', content: m.content, lines: m.lines, changedLines: m.changedLines,
      file: {
        path: s.path, sessionId: s.sessionId, agentKind: s.agentKind,
        bytes: m.content.length, sha256: crypto.createHash('sha256').update(m.content).digest('hex'),
        sourceBytes: s.sourceBytes, sourceSha256: s.sourceSha256, replacements: m.replacements
      }
    })
  }
  return out
}

/** The plan an approval is for: its id and fingerprint, which the bundle's
 *  manifest repeats, and what the preview was worked out from. */
export interface ApprovablePlan {
  id: string
  fingerprint: string
  snapshot: ExportSnapshot
  selectedEventIds: readonly string[]
}

/** Step 2: record the operator's approval of exactly `approved` (each path
 *  with the digest the preview showed) as a chained row, for one export:
 *  its `exportId` is minted here and becomes the seal's. Throws
 *  `raw-transcripts-changed` when the transcripts now give other bytes than
 *  the ones the operator read. Only the operator's IPC handler calls this
 *  (`main/ipc/data-export.ts`); no API route, plugin or spool can write the row
 *  (external-event-policy.ts refuses every `system` row but the heartbeat). */
export function writeRawTranscriptApproval(input: {
  projectDir: string
  plan: ApprovablePlan
  policy: DeliveryRedactionPolicy
  approved: ReadonlyArray<{ path: string; sha256: string }>
  who: { engagementId: string; operatorId: string }
}): { eventId: string; approval: RawTranscriptApproval } {
  if (input.approved.length === 0) throw new Error('invalid-request')
  const wanted = new Map(input.approved.map((a) => [a.path, a.sha256]))
  if (wanted.size !== input.approved.length) throw new Error('invalid-request')
  const sessions = rawTranscriptSessions(input.projectDir, input.plan.snapshot, new Set(input.plan.selectedEventIds))
  const prepared = prepareRawTranscripts(input.projectDir, sessions, input.policy, new Set(wanted.keys()))
  if (prepared.length !== wanted.size || prepared.some((p) => wanted.get(p.path) !== p.file.sha256)) throw new Error('raw-transcripts-changed')
  const approval: RawTranscriptApproval = {
    exportId: crypto.randomUUID(), planId: input.plan.id, planFingerprint: input.plan.fingerprint,
    policyVersion: input.policy.policyVersion, files: prepared.map((p) => p.file)
  }
  const ev = ingestEvent('system', {
    subtype: RAW_TRANSCRIPT_APPROVAL_SUBTYPE,
    approvalVersion: RAW_TRANSCRIPT_APPROVAL_VERSION,
    ...approval,
    description: `raw AI transcripts approved for export ${approval.exportId}: ${approval.files.length} file(s)`
  }, input.who)
  if (!ev) throw new Error('Approval could not be recorded')
  return { eventId: ev.id, approval }
}
