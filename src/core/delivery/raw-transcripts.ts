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
import { getDB } from '../db/index'
import { ingestEvent } from '../ingest'
import type { ExportSnapshot } from '../export-plan'
import { redactForDelivery, type DeliveryRedactionPolicy } from './redact'
import type { WithheldCounts } from './deliver'
import { RAW_TRANSCRIPT_APPROVAL_SUBTYPE, RAW_TRANSCRIPT_APPROVAL_VERSION, type RawTranscriptApproval, type RawTranscriptFile } from '../evidence-rules'

const DIR = 'agent-transcripts'
const HEX64 = /^[0-9a-f]{64}$/
/** The tailer names a sidecar `${agentKind}-${sessionId}[-${activation}].jsonl`. */
const PLAIN_NAME = /^[^/\\\0]+\.jsonl$/

/** Why a transcript cannot be included, or `available`.
 *  - `withheld-rows`: the plan's delivery withholds a row (do-not-export, out
 *    of scope, unanswered, cleared), of any kind and either tier. A transcript holds whatever its agent saw and
 *    ran, including shell commands and HTTP exchanges that are rows of their
 *    own with no tie to the AI session, so no transcript can be shown not to
 *    hold a withheld row's content; none leaves (as the v4 copy refused).
 *  - `changed`: the saved copy no longer starts with the bytes its snapshot
 *    row recorded.
 *  - `missing`: the saved copy is gone (pruned, or never written), or is not
 *    a regular file.
 *  - `not-text`: the prefix is not UTF-8. The preview shows text; bytes it
 *    cannot show as they would leave are not offered. */
export type RawTranscriptStatus = 'available' | 'withheld-rows' | 'changed' | 'missing' | 'not-text'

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
  /** Rows the plan's delivery withholds, all kinds, both tiers. */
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

/** The prefix's digest, and whether it is UTF-8 text. */
function prefixDigest(file: string, bytes: number): { sha256: string; text: boolean } | null {
  let fd: number
  try { fd = fs.openSync(file, 'r') } catch { return null }
  try {
    const h = crypto.createHash('sha256'), buf = Buffer.allocUnsafe(64 * 1024)
    const utf8 = new TextDecoder('utf-8', { fatal: true })
    let got = 0, text = true
    while (got < bytes) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, bytes - got), got)
      if (n === 0) return null
      h.update(buf.subarray(0, n)); got += n
      if (text) { try { utf8.decode(buf.subarray(0, n), { stream: got < bytes }) } catch { text = false } }
    }
    return { sha256: h.digest('hex'), text }
  } finally { fs.closeSync(fd) }
}

/** What the plan's delivery left out, as `deliver()` counted it
 *  (`DeliverySummary.withheld`), both tiers, every kind. Any of it closes
 *  every transcript. (A v5 delivery does not drop personal-domain rows; the
 *  scope decides them, and they are counted here like any other.) */
export interface TranscriptGate {
  withheld: WithheldCounts
}

function gateWithheld(gate: TranscriptGate): number {
  const w = gate.withheld
  return w.operatorExcluded + w.outOfScope + w.unanswered + w.cleared
}

/** Every saved transcript the plan's snapshot can offer, one per file: the
 *  latest chained snapshot row of that file at the boundary. */
export function rawTranscriptSessions(projectDir: string, snapshot: ExportSnapshot, gate: TranscriptGate): RawTranscriptSession[] {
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
  const withheldRows = gateWithheld(gate)
  const closed = withheldRows > 0
  const out: RawTranscriptSession[] = []
  for (const [name, { id, data }] of [...latest].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const sessionId = typeof data.session_id === 'string' && data.session_id ? data.session_id : null
    const sourceBytes = data.cumulative_bytes as number, sourceSha256 = data.cumulative_sha256 as string
    const file = path.join(projectDir, DIR, name)
    const exists = isPlainFile(file)
    const digest = exists ? prefixDigest(file, sourceBytes) : null
    const status: RawTranscriptStatus = !exists ? 'missing' : digest?.sha256 !== sourceSha256 ? 'changed' : !digest.text ? 'not-text' : closed ? 'withheld-rows' : 'available'
    out.push({
      path: `${DIR}/${name}`, sessionId, agentKind: typeof data.agent === 'string' && data.agent ? data.agent : null,
      snapshotEventId: id, sourceBytes, sourceSha256, status, withheldRows
    })
  }
  return out
}

/** A regular file, not a link: a link in the project folder could point the
 *  export at a file the tailer never wrote. */
function isPlainFile(file: string): boolean {
  try { return fs.lstatSync(file).isFile() } catch { return false }
}

/** Every key of a parsed value, depth first, in the order `rebuild` reads them. */
function collectKeys(v: unknown, out: string[]): void {
  if (Array.isArray(v)) { for (const x of v) collectKeys(x, out); return }
  if (!isObject(v)) return
  for (const k of Object.keys(v)) { out.push(k); collectKeys(v[k], out) }
}

/** `v` with each key replaced by the next of `keys`. A key that masking made
 *  equal to an earlier one of the same object gets ` #2`, ` #3`, so no value
 *  is dropped. Own data properties only, so `__proto__` stays a key. */
function rebuild(v: unknown, keys: readonly string[], at: { i: number }): unknown {
  if (Array.isArray(v)) return v.map((x) => rebuild(x, keys, at))
  if (!isObject(v)) return v
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(v)) {
    let name = keys[at.i++] ?? k
    for (let n = 2; Object.prototype.hasOwnProperty.call(out, name); n++) name = `${keys[at.i - 1] ?? k} #${n}`
    Object.defineProperty(out, name, { value: rebuild(v[k], keys, at), enumerable: true, writable: true, configurable: true })
  }
  return out
}

/** The transcript after the policy. A line that parses as JSON (an object, an
 *  array or a primitive) is masked on its parsed value, keys included, and
 *  always written again from that value: escapes are read before any rule,
 *  and a duplicate key is not kept (JSON.parse keeps the last). The value is
 *  masked under one neutral key, so the row-level exemptions such as
 *  `subtype` do not apply to transcript content. A line that is not JSON is
 *  masked as one string. Throws `raw-transcripts-not-text` for bytes that are
 *  not UTF-8: the preview could not show them as they would leave. */
export function maskTranscript(bytes: Buffer, policy: DeliveryRedactionPolicy): { content: Buffer; replacements: Record<string, number>; lines: number; changedLines: number } {
  const replacements: Record<string, number> = {}
  let changedLines = 0, lines = 0
  const out: string[] = []
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new Error('raw-transcripts-not-text') }
  const all = text.split('\n')
  const last = all.length - 1
  all.forEach((line, i) => {
    if (i === last && line === '') return
    lines++
    if (line === '') { out.push(line); return }
    let parsed: unknown, json = true
    try { parsed = JSON.parse(line) } catch { json = false }
    let changed = false
    const count = (hits: ReadonlyArray<{ rule: string; count: number }>): void => {
      for (const h of hits) { replacements[h.rule] = (replacements[h.rule] ?? 0) + h.count; changed = true }
    }
    if (!json) {
      const res = redactForDelivery({ agentType: 'agent', data: { transcript: line } }, policy)
      count(res.hits)
      out.push(String(res.data.transcript))
    } else {
      const values = redactForDelivery({ agentType: 'agent', data: { transcript: parsed } }, policy)
      count(values.hits)
      const keys: string[] = []
      collectKeys(values.data.transcript, keys)
      let masked = values.data.transcript
      if (keys.length > 0) {
        const named = redactForDelivery({ agentType: 'agent', data: { transcript: keys } }, policy)
        count(named.hits)
        if (named.hits.length > 0) masked = rebuild(masked, named.data.transcript as string[], { i: 0 })
      }
      out.push(JSON.stringify(masked))
    }
    if (changed) changedLines++
  })
  const joined = out.join('\n') + (text.endsWith('\n') ? '\n' : '')
  return { content: Buffer.from(joined, 'utf8'), replacements, lines, changedLines }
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
    if (!isPlainFile(file)) throw new Error('raw-transcripts-changed')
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
  delivery: { withheld: WithheldCounts }
}

/** The gate of a plan: what its delivery withheld. */
export function planGate(plan: Pick<ApprovablePlan, 'delivery'>): TranscriptGate {
  return { withheld: plan.delivery.withheld }
}

/** Step 2: record the operator's approval of exactly `approved` (each path
 *  with the digest the preview showed) as a chained row, for one export:
 *  its `exportId` is minted here and becomes the seal's. Throws
 *  `raw-transcripts-changed` when the transcripts now give other bytes than
 *  the ones the operator read. Only the operator's IPC handler calls this
 *  (`main/ipc/data-export.ts`); no API route, plugin or spool can write the row
 *  (external-event-policy.ts refuses every `system` row but the heartbeat). */
/** The prepared files of `approved`, each with the digest the operator saw,
 *  or why not: `raw-transcripts-withheld` while the plan withholds a row,
 *  `raw-transcripts-not-text`, else `raw-transcripts-changed` for a file that
 *  is gone or gives other bytes. */
export function prepareApproved(projectDir: string, plan: ApprovablePlan, policy: DeliveryRedactionPolicy,
  approved: ReadonlyArray<{ path: string; sha256: string }>): PreparedRawTranscript[] {
  if (approved.length === 0) throw new Error('invalid-request')
  const wanted = new Map(approved.map((a) => [a.path, a.sha256]))
  if (wanted.size !== approved.length) throw new Error('invalid-request')
  const sessions = rawTranscriptSessions(projectDir, plan.snapshot, planGate(plan))
  const status = new Map(sessions.map((s) => [s.path, s.status]))
  for (const p of wanted.keys()) {
    if (status.get(p) === 'withheld-rows') throw new Error('raw-transcripts-withheld')
    if (status.get(p) === 'not-text') throw new Error('raw-transcripts-not-text')
  }
  const prepared = prepareRawTranscripts(projectDir, sessions, policy, new Set(wanted.keys()))
  if (prepared.length !== wanted.size || prepared.some((p) => wanted.get(p.path) !== p.file.sha256)) throw new Error('raw-transcripts-changed')
  return prepared
}

export function writeRawTranscriptApproval(input: {
  projectDir: string
  plan: ApprovablePlan
  policy: DeliveryRedactionPolicy
  approved: ReadonlyArray<{ path: string; sha256: string }>
  who: { engagementId: string; operatorId: string }
}): { eventId: string; approval: RawTranscriptApproval } {
  const prepared = prepareApproved(input.projectDir, input.plan, input.policy, input.approved)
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
