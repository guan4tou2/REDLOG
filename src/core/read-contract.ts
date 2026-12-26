// Shared by the renderer, main and query workers (Spec 074).
export type ReadParam = null | boolean | number | string | readonly ReadParam[] | {
  readonly [key: string]: ReadParam | undefined
}

export interface QueryKey {
  project: string
  generation: number
  view: string
  params: ReadParam
}

/** Object property order is immaterial. Array order and explicit nulls are
 * part of the question. Omit undefined object properties, as IPC callers
 * often leave unset filters on a request object. */
export function stableKey(params: ReadParam): string {
  if (typeof params === 'number' && !Number.isFinite(params)) throw new TypeError('Non-finite query parameter')
  if (params === null || typeof params !== 'object') return JSON.stringify(params)
  if (Array.isArray(params)) return '[' + Array.from(params, value => stableKey(value ?? null)).join(',') + ']'
  const record = params as Readonly<Record<string, ReadParam | undefined>>
  const fields: string[] = []
  for (const key of Object.keys(record).sort()) {
    const value = record[key]
    if (value !== undefined) fields.push(JSON.stringify(key) + ':' + stableKey(value))
  }
  return '{' + fields.join(',') + '}'
}

export interface CommitReceipt {
  seq: number
  chainedMaxRowId: number
  loggedMaxRowId: number
}

export type AsOf = CommitReceipt

export type Count = { kind: 'exact'; n: number } | { kind: 'atLeast'; n: number } | { kind: 'unknown'; reason?: string }
export type ListCompleteness = { kind: 'complete' } | { kind: 'more' } | { kind: 'capped'; limit: number }
  | { kind: 'truncated' } | { kind: 'behind'; lag: number }

type ProjectionName = 'activity' | 'intervals' | 'cause_counts' | 'body_coverage' | 'kind_totals' | 'target_totals' | 'delivery_state'
type KindFamily = 'commands' | 'traffic' | 'ai' | 'artifacts' | 'signals' | 'record'
export type Topic = `rows:${KindFamily}` | `projection:${ProjectionName}` | 'state' | 'annotations' | 'record-facts'
  | 'housekeeping' | 'config' | 'scope.rules' | 'scope.observations' | 'bookmarks' | 'notes' | 'delivery'

export interface ProjectionStatus {
  name: ProjectionName
  version: number
  lag: number
}

export type QueryLane = 'interactive' | 'heavy'

export interface ReadRequest {
  id: number
  generation: number
  kind: string
  params: ReadParam
  minSeq: number
  lane: QueryLane
  supersedes?: string
}

export type ReadFailure = 'project-changed' | 'service-restarting' | 'service-unavailable' | 'superseded' | 'busy'
  | 'bad-request' | 'failed'

export type ReadResult<T> =
  | { ok: true; value: T; asOf: AsOf; completeness: ListCompleteness }
  /** `message`: a refusal the reader is meant to see ("refresh the query"),
   *  passed through only from an allowlist; never a path or SQL. */
  | { ok: false; error: ReadFailure; message?: string }
