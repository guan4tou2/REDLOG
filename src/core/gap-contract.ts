import { isClockAnomaly, isInProcessStamp } from './signer-keys'
import { kindTagOf } from './kinds/tag'

// #4, docs/domain/SPEC-capture-source-lifecycle.md "Not recording is recorded".
//
// Owner decision 2026-12-25: capture gaps are always exported, never
// scope-classified and never withheld by do-not-export marks; every export
// counts them, so a recipient always sees "not recording here".
//
// That pass is only safe for a row that cannot carry target data, so it is
// given to one exact shape and nothing else, the way the signing-key change is
// (signer-keys.ts keyChangeShapeProblem): a row of RedLog's own (`system`,
// written in-process) that says `gap_contract: 1`, has only the keys below and
// a value of the one form each allows. A row with any other key, or a reason
// or source not listed here, is not one; it is judged like any other row.
// Both verifiers refuse a row that claims the contract and fails the shape
// (bundle-verify.ts, tools/redlog-verify.py `_gap_shape_problem`, the same rule).

export const GAP_CONTRACT = 1
export const GAP_SUBTYPES = ['capture_gap', 'capture_source_down', 'capture_source_up'] as const
/** The kinds the contract covers: RedLog's own (`system`) rows of those subtypes. */
const GAP_KINDS: readonly string[] = GAP_SUBTYPES.map((subtype) => `system:${subtype}`)

/** Who wrote the gap. Closed. `app` is the live project itself. */
export const GAP_SOURCES = ['api', 'app', 'file-watcher', 'hook-spool', 'managed-http-proxy'] as const

/** Why. Closed: Spec 071 FR-050's loss reasons, the spool's quarantine reasons,
 *  the HTTP proxy's, a source's own `failed` / `unavailable`, and `bundle-view`:
 *  the live project's own row while a bundle view is open. */
export const GAP_REASONS = [
  'bundle-view', 'credential-revoked', 'delivery-interrupted', 'delivery-unconfirmed', 'encode-failed', 'ended-unclean', 'failed',
  'gap-unsaved', 'handoff-full', 'handoff-write-failed', 'incomplete-write', 'key-conflict', 'kind-not-allowed',
  'legacy-bad', 'malformed', 'nested-too-deep', 'no-project', 'pause-end-unknown', 'paused', 'project-switched',
  'proxy-stopped', 'queue-full', 'sequence-gap', 'source-disabled', 'terminal-not-recording', 'too-large',
  'unauthenticated', 'unavailable', 'unknown-project', 'unreadable'
] as const

const COUNT_KEYS = ['bytes', 'content_not_kept', 'down_since', 'gap_ended_at', 'gap_started_at', 'max_nesting',
  'part', 'parts', 'quarantined', 'skipped_units', 'watch_paths'] as const
/** An errno-style code, never a message: a message can name a path. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,31}$/
/** A spool file's own name (timestamp, process, sequence), never a path. */
const SPOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/
const MAX_FILES = 100

const KEYS = new Set<string>(['subtype', 'gap_contract', 'source', 'reason', 'gap_reason', 'intentional', 'capture_delivery',
  'door', 'by_owner', 'files', 'why', 'error', '_ingest', '_clock_anomaly', ...COUNT_KEYS])

function isCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function has(data: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(data, key)
}

/** Why `data` is not exactly a content-free gap, or null. Asked only of a row
 *  that claims the contract; the receiver's keys are checked as the key change
 *  checks them. */
export function gapShapeProblem(data: Record<string, unknown>): string | null {
  // Sorted, so both verifiers name the same field whatever the key order.
  const extra = Object.keys(data).filter((key) => !KEYS.has(key)).sort()
  if (extra.length > 0) return `capture gap carries a field it does not define: ${extra[0]}`
  if (data.gap_contract !== GAP_CONTRACT) return 'capture gap contract is not one this verifier knows'
  if (!(GAP_SUBTYPES as readonly unknown[]).includes(data.subtype)) return 'capture gap kind is not one this verifier knows'
  if (!(GAP_SOURCES as readonly unknown[]).includes(data.source)) return 'capture gap source is not one this verifier knows'
  if (!(GAP_REASONS as readonly unknown[]).includes(data.reason)) return 'capture gap reason is not one this verifier knows'
  if (has(data, 'gap_reason') && !(GAP_REASONS as readonly unknown[]).includes(data.gap_reason)) return 'capture gap inner reason is not one this verifier knows'
  for (const key of COUNT_KEYS) if (has(data, key) && !isCount(data[key])) return `capture gap ${key} is not a count`
  if (has(data, 'intentional') && typeof data.intentional !== 'boolean') return 'capture gap intentional is not a boolean'
  if (has(data, 'capture_delivery') && data.capture_delivery !== 'unknown') return 'capture gap delivery is not unknown'
  if (has(data, 'door') && data.door !== 'legacy-api') return 'capture gap door is not one this verifier knows'
  if (has(data, 'why') && data.why !== 'recovered' && data.why !== 'stopped') return 'capture gap end is not one this verifier knows'
  if (has(data, 'error') && (typeof data.error !== 'string' || !ERROR_CODE.test(data.error))) return 'capture gap error is not a code'
  if (has(data, 'by_owner')) {
    const owners = data.by_owner
    if (owners === null || typeof owners !== 'object' || Array.isArray(owners)
      || Object.keys(owners).sort().join(',') !== 'this,unknown'
      || !isCount((owners as Record<string, unknown>).this) || !isCount((owners as Record<string, unknown>).unknown)) {
      return 'capture gap owners are not two counts'
    }
  }
  if (has(data, 'files')) {
    const files = data.files
    if (!Array.isArray(files) || files.length > MAX_FILES || !files.every((f) => typeof f === 'string' && SPOOL_NAME.test(f))) {
      return 'capture gap files are not spool file names'
    }
  }
  if (has(data, '_ingest') && !isInProcessStamp(data._ingest)) return 'capture gap receiver stamp is not the one the app writes'
  if (has(data, '_clock_anomaly') && !isClockAnomaly(data._clock_anomaly)) return 'capture gap clock note is not the one the app writes'
  return null
}

/** The row claims the contract: RedLog's own gap kind with `gap_contract` set. */
export function claimsGapContract(agentType: unknown, data: unknown): data is Record<string, unknown> {
  return typeof agentType === 'string' && data !== null && typeof data === 'object' && !Array.isArray(data)
    && has(data as Record<string, unknown>, 'gap_contract')
    && GAP_KINDS.includes(kindTagOf(agentType, data as Record<string, unknown>))
}

/** A row the exemption covers: it claims the contract and has exactly its shape. */
export function isContentFreeGap(agentType: unknown, data: unknown): boolean {
  return claimsGapContract(agentType, data) && gapShapeProblem(data) === null
}

/** An errno-style code for `e`, or `UNKNOWN`; never the message. */
export function gapErrorCode(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code
  return typeof code === 'string' && ERROR_CODE.test(code) ? code : 'UNKNOWN'
}
