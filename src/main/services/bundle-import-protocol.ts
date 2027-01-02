// C3.2(a) PR B1: the messages between main and the bundle import worker.

import type { ImportProgress } from '../../core/bundle-import/import'
import { REFUSAL_REASONS, type ImportStage, type RefusalReason } from '../../core/bundle-import/refusal'

export interface BundleImportJob {
  /** The new view's id, chosen by main; `created` and `done` must name it. */
  viewId: string
  /** The folder or `.redlog` file the operator picked. */
  source: string
  viewsRoot: string
  projectsRoot: string
  /** Test seams (as integrity-worker's holdMs); main never sets them. Hold
   *  for `ms` when a stage starts, or end the thread there with no cleanup,
   *  as a crash would. */
  _holdAt?: { stage: ImportProgress; ms: number }
  _crashAt?: ImportProgress
}

export type BundleImportReply =
  /** The view folder exists: from here a stop must delete it. */
  | { t: 'created'; id: string }
  | { t: 'progress'; stage: ImportProgress }
  | { t: 'done'; id: string; category: string; rows: number; inexact: number }
  | { t: 'refused'; stage: ImportStage; reason: RefusalReason; detail: string }
  /** Anything that is not a refusal. No message: it could name a path. */
  | { t: 'failed' }

const STAGES = new Set(['staging', 'verifying', 'recheck'])
const IMPORT_STAGES = new Set(['stage', 'verify', 'build', 'recheck'])
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const REASONS = new Set<string>(REFUSAL_REASONS)
/** The verdicts a view opens with: the only ones `done` may carry. */
const OPEN_CATEGORIES = new Set(['verified', 'notAuthenticated', 'keyChangeUnendorsed'])
/** The largest reply: a refusal quoting 200 sanitized problem lines. */
export const MAX_REPLY_BYTES = 256 * 1024

const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const only = (m: Record<string, unknown>, keys: string[]): boolean => Object.keys(m).every((k) => keys.includes(k)) && keys.every((k) => k in m)

/** A message from the import process, if it is exactly one of the replies
 *  above; null for anything else (which main treats as a failed import). */
export function parseImportReply(m: unknown): BundleImportReply | null {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null
  let size: number
  try { size = Buffer.byteLength(JSON.stringify(m)) } catch { return null }
  if (size > MAX_REPLY_BYTES) return null
  const r = m as Record<string, unknown>
  switch (r.t) {
    case 'created': return only(r, ['t', 'id']) && typeof r.id === 'string' && ID.test(r.id) ? { t: 'created', id: r.id } : null
    case 'progress': return only(r, ['t', 'stage']) && typeof r.stage === 'string' && STAGES.has(r.stage) ? { t: 'progress', stage: r.stage as ImportProgress } : null
    case 'done':
      return only(r, ['t', 'id', 'category', 'rows', 'inexact']) && typeof r.id === 'string' && ID.test(r.id) && typeof r.category === 'string' && OPEN_CATEGORIES.has(r.category) && count(r.rows) && count(r.inexact)
        ? { t: 'done', id: r.id, category: r.category, rows: r.rows, inexact: r.inexact } : null
    case 'refused':
      return only(r, ['t', 'stage', 'reason', 'detail']) && typeof r.stage === 'string' && IMPORT_STAGES.has(r.stage) && typeof r.reason === 'string' && REASONS.has(r.reason) && typeof r.detail === 'string'
        ? { t: 'refused', stage: r.stage as ImportStage, reason: r.reason as RefusalReason, detail: r.detail } : null
    case 'failed': return only(r, ['t']) ? { t: 'failed' } : null
    default: return null
  }
}

/** What the import process inherits: nothing of main's environment but what
 *  the OS needs to run a process and find a temporary folder. No tokens,
 *  keys or app settings. */
export function importProcessEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'TMPDIR', 'TEMP', 'TMP']) if (typeof env[k] === 'string') out[k] = env[k]!
  return out
}
