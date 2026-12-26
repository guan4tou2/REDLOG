import type { TargetAggregate } from '../../core/db/event-aggregates'
import type { ActivityMembersPage, ActivityMembersRequest, ActivityPage, ActivityRequest } from '../../core/activity-contract'
import type { QueryLane, ReadParam, ReadRequest, ReadResult } from '../../core/read-contract'
import type { EventQueryRequest, EventQueryResult } from '../../core/db/event-queries'
import type { SourceSessionPage, SourceSessionRequest } from '../../core/source-sessions'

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
}

export type QueryCommand =
  | { t: 'open'; context: QueryOpen; lane: QueryLane }
  | { t: 'req'; request: ReadRequest }
  | { t: 'close' }

export type QueryReply =
  | { t: 'ready'; generation: number }
  | { t: 'res'; id: number; generation: number; result: QueryResult }
