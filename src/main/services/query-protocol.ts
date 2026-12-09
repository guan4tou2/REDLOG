import type { TargetAggregate } from '../../core/db/event-aggregates'
import type { QueryLane, ReadRequest, ReadResult } from '../../core/read-contract'

export const AGGREGATE_TARGETS = { kind: 'aggregateTargets', lane: 'heavy' } as const
export const BROWSER_OWN_HOSTS = { kind: 'browserOwnHosts', lane: 'heavy' } as const

/** What each request kind answers with. */
export interface QueryValues {
  aggregateTargets: TargetAggregate[]
  browserOwnHosts: Array<{ host: string; requests: number }>
}
export type QueryKind = keyof QueryValues
export type QueryResult = ReadResult<QueryValues[QueryKind]>

/** The lane each kind runs on; a request naming another lane is refused. */
export const QUERY_LANE: Record<QueryKind, QueryLane> = {
  [AGGREGATE_TARGETS.kind]: AGGREGATE_TARGETS.lane,
  [BROWSER_OWN_HOSTS.kind]: BROWSER_OWN_HOSTS.lane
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
