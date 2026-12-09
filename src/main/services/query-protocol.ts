import type { TargetAggregate } from '../../core/db/event-aggregates'
import type { QueryLane, ReadRequest, ReadResult } from '../../core/read-contract'

export const AGGREGATE_TARGETS = { kind: 'aggregateTargets', lane: 'heavy' } as const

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
  | { t: 'res'; id: number; generation: number; result: ReadResult<TargetAggregate[]> }
