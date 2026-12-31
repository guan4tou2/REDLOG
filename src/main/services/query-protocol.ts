import type { TargetAggregate } from '../../core/db/event-aggregates'
import type { ActivityMembersPage, ActivityMembersRequest, ActivityPage, ActivityRequest } from '../../core/activity-contract'
import type { QueryLane, ReadParam, ReadRequest, ReadResult } from '../../core/read-contract'
import type { EventQueryRequest, EventQueryResult } from '../../core/db/event-queries'
import type { SourceSessionPage, SourceSessionRequest } from '../../core/source-sessions'
import type { DerivedOp } from '../../core/derived-ops'

export const AGGREGATE_TARGETS = { kind: 'aggregateTargets', lane: 'heavy' } as const
export const BROWSER_OWN_HOSTS = { kind: 'browserOwnHosts', lane: 'heavy' } as const
// Spec 074 T031: the Activity reads, on the heavy lane, whose one worker
// connection holds the TEMP projection they build and keep up (FR-007).
export const ACTIVITY_PAGE = { kind: 'activityPage', lane: 'heavy' } as const
export const ACTIVITY_MEMBERS = { kind: 'activityMembers', lane: 'heavy' } as const
export const ACTIVITY_MATCHING_IDS = { kind: 'activityMatchingIds', lane: 'heavy' } as const
// #19 (Spec 074 T030, T031): the search (`events:runQuery`) and the source
// Session catalogue, on the heavy lane with the Activity reads. A text search
// links the rows the body index has not reached into TEMP on the connection
// that reads them, the one the Activity text search reads too.
export const EVENT_QUERY = { kind: 'eventQuery', lane: 'heavy' } as const
export const SOURCE_SESSIONS = { kind: 'sourceSessions', lane: 'heavy' } as const

/** What each request kind answers with. */
export interface QueryValues {
  aggregateTargets: TargetAggregate[]
  browserOwnHosts: Array<{ host: string; requests: number }>
  activityPage: ActivityPage
  activityMembers: ActivityMembersPage
  activityMatchingIds: string[]
  eventQuery: EventQueryResult
  sourceSessions: SourceSessionPage
}
export type QueryKind = keyof QueryValues
export type QueryResult = ReadResult<QueryValues[QueryKind]>

/** What each request kind is asked with: `null` for a kind that takes no
 *  parameters, otherwise one object. */
export interface QueryParams {
  aggregateTargets: null
  browserOwnHosts: null
  activityPage: ActivityRequest
  activityMembers: ActivityMembersRequest
  activityMatchingIds: { request: ActivityRequest; matchKey: string }
  eventQuery: EventQueryRequest
  sourceSessions: SourceSessionRequest
}

/** The refusals a read throws that the reader acts on (refresh the query,
 *  reopen it): the worker passes these through as they are, so Search and
 *  Activity say what they said when the reads ran on main. Any other throw is
 *  `failed` with no message, so no path, SQL or internal text leaves it. */
const READ_MESSAGES: ReadonlySet<string> = new Set([
  // event-queries.ts executeEventQuery
  'Unreadable search cursor',
  'Search query changed; refresh the query',
  'Search index coverage changed; refresh the query',
  // activity-queries.ts
  'Invalid Activity query',
  'Invalid Activity cursor or changed query/project',
  'Activity query requires a project',
  'Unsupported Activity Event filter',
  'Unsupported Activity filter',
  'Unsupported Activity filter value',
  'Activity cursor snapshot changed',
  'Activity search index coverage changed; refresh the query',
  'Activity cursor no longer references a page',
  'Activity exclusion requires the displayed query snapshot',
  'Activity filters or search index changed',
  'Activity source context requires the confirmed snapshot',
  'Invalid Activity source reference',
  'Invalid Activity source cursor',
  'Activity source unavailable in this query snapshot',
  // source-sessions.ts
  'Invalid source Session request',
  'Invalid source Session limit',
  'Invalid source Session query',
  'Invalid source Session cursor or project',
  'Source Session cursor no longer references a page'
])
const READ_MESSAGE_PATTERNS: readonly RegExp[] = [/^Activity page limit must be 1–\d+$/]

/** A thrown read as the failure the worker answers with. */
export function readFailure(error: unknown): { ok: false; error: 'failed'; message?: string } {
  const message = error instanceof Error ? error.message : null
  const known = message !== null && (READ_MESSAGES.has(message) || READ_MESSAGE_PATTERNS.some(pattern => pattern.test(message)))
  return known ? { ok: false, error: 'failed', message } : { ok: false, error: 'failed' }
}

/** The lane each kind runs on; a request naming another lane is refused. */
export const QUERY_LANE: Record<QueryKind, QueryLane> = {
  [AGGREGATE_TARGETS.kind]: AGGREGATE_TARGETS.lane,
  [BROWSER_OWN_HOSTS.kind]: BROWSER_OWN_HOSTS.lane,
  [ACTIVITY_PAGE.kind]: ACTIVITY_PAGE.lane,
  [ACTIVITY_MEMBERS.kind]: ACTIVITY_MEMBERS.lane,
  [ACTIVITY_MATCHING_IDS.kind]: ACTIVITY_MATCHING_IDS.lane,
  [EVENT_QUERY.kind]: EVENT_QUERY.lane,
  [SOURCE_SESSIONS.kind]: SOURCE_SESSIONS.lane
}

const TAKES_PARAMS: Record<QueryKind, boolean> = {
  aggregateTargets: false, browserOwnHosts: false, activityPage: true, activityMembers: true, activityMatchingIds: true,
  eventQuery: true, sourceSessions: true
}

/** A request the service and the worker both take: a known kind, on its lane,
 *  with the parameters its kind takes and no `minSeq` (Spec 074 T023 adds it). */
export function wellFormed(request: Pick<ReadRequest, 'kind' | 'lane' | 'params' | 'minSeq'>): request is typeof request & { kind: QueryKind } {
  if (!Object.hasOwn(QUERY_LANE, request.kind)) return false
  const kind = request.kind as QueryKind
  const params: ReadParam = request.params
  const shaped = TAKES_PARAMS[kind] ? params !== null && typeof params === 'object' && !Array.isArray(params) : params === null
  return request.lane === QUERY_LANE[kind] && request.minSeq === 0 && shaped
}

export interface QueryOpen {
  projectDir: string
  engagementId: string
  generation: number
  /** Main opened this project as an archived, read-only session (Spec 073
   *  FR-032). With the archive marker it makes the worker's open immutable;
   *  the marker alone does not. Nothing writes such a project's files, the
   *  body index included: its heavy worker only reads (T045). */
  archived: boolean
  /** C3.2(a): the bundle view's folder, when the project is a view. The
   *  worker opens the view's files from it, so a body it reads is found by
   *  SHA-256 among the verified manifest's files only (#315 B3). */
  viewDir?: string
}

export type QueryCommand =
  | { t: 'open'; context: QueryOpen; lane: QueryLane }
  | { t: 'req'; request: ReadRequest }
  /** To the heavy lane only, outside its queue (T045): applied in the order
   *  sent, acknowledged by `seq`, sent again to a restarted worker until then. */
  | { t: 'derived-op'; generation: number; seq: number; op: DerivedOp }
  | { t: 'close' }

export type QueryReply =
  | { t: 'ready'; generation: number }
  | { t: 'res'; id: number; generation: number; result: QueryResult }
  | { t: 'derived-done'; generation: number; seq: number }
  /** The index writer failed (a full disk, a corrupt file): main reports it
   *  where it reported it when it wrote the index itself. */
  | { t: 'derived-error'; generation: number; message: string }
