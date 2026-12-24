import type { BodySearchCoverage } from './http-body-index'
import type { RedLogEvent } from './db/event-types'
import type { EventQueryRequest, ToolSessionResolution } from './db/event-queries'
import type { ActivityAction } from './kinds/types'

export type { ActivityAction } from './kinds/types'

export type ActivityKind = 'command' | 'tool' | 'http' | 'message' | 'event'
export type ActivityState = 'call-only' | 'result-only' | 'paired' | 'interrupted' | 'conflicted' | 'unknown'
export type ToolAction = 'execute' | 'file-read' | 'file-write' | 'search' | 'browse' | 'custom' | 'unknown'

export interface ActivitySnapshot {
  chainedMaxRowId: number; loggedMaxRowId: number; takenAt: number
  chainedCount: number; loggedCount: number; chainedTailId: string | null; loggedTailId: string | null
}
export interface ActivityFilter {
  actions?: ActivityAction[]; providers?: string[]; sessions?: string[]
  states?: ActivityState[]; toolActions?: ToolAction[]
}
export interface ActivityRequest extends Omit<EventQueryRequest, 'snapshot'> {
  projectId: string
  snapshot?: ActivitySnapshot
  activityFilter?: ActivityFilter
}
export type ActivityDeliveryAction = 'toggle' | 'withhold' | 'clear' | 'project' | 'machine' | 'command' | 'aiSession' | 'terminalRange'
export type ActivityDeliveryState = 'deliver' | 'ask' | 'operator-excluded' | 'out-of-scope' | 'cleared'
export interface ActivityDeliverySelection {
  state?: ActivityDeliveryState
  /** The word the reader's first line adds when the row's scope at the time
   *  differs from its scope now (Spec 077 FR-016, FR-117): 「當時範圍外」 or
   *  「當時無法確認」. Absent when they agree, and for a row recorded before the
   *  project's first scope version (ruling (B), 2026-12-25). */
  scopeThen?: 'out-of-scope-then' | 'unknown-then'
  excluded: boolean
  excludedIds: string[]
  ruleLocked: boolean
  pathRule: boolean
  command?: boolean
  aiSession?: boolean
  terminalRange?: { from: number; to: number }
}
export interface ActivityRef { id: string; key: string; projectId: string }
export interface ActivitySummary extends ActivityRef {
  kind: ActivityKind; state: ActivityState; action: ActivityAction; toolAction: ToolAction
  provider: string | null; sourceSession: string | null
  anchor: RedLogEvent; firstAt: number; lastAt: number
  /** Command Activities only, and only once a paired command_end exists. */
  result?: { exitCode: number | null }
  matchedCount: number; sourceCount: number; contextCount: number
  matchedPreview: { ids: string[]; hasMore: boolean }
  sourcePreview: { ids: string[]; hasMore: boolean }
}
export interface ActivityPage {
  items: ActivitySummary[]; hasMore: boolean; nextCursor: string | null
  totalGroups: number; totalMatches: number; snapshot: ActivitySnapshot; matchKey: string
  bodyCoverage?: BodySearchCoverage
  toolSession?: ToolSessionResolution
}
export interface ActivityMembersRequest extends Omit<ActivityRequest, 'limit' | 'cursor'> {
  ref: ActivityRef; snapshot: ActivitySnapshot; limit?: number; cursor?: string | null
  matchesFirst?: boolean
}
export interface ActivityMembersPage {
  items: Array<{ event: RedLogEvent; matched: boolean }>; hasMore: boolean; nextCursor: string | null
  sourceCount: number; matchedCount: number; snapshot: ActivitySnapshot
}
