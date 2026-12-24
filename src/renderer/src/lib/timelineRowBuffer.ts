import type { MutableRefObject } from 'react'
import type { RedLogEvent } from '../../../core/db/event-types'
import { mergeSortedRows } from './timelineMerge'

// #179 Phase 1: the Timeline's loaded rows, out of the component. A map by id
// and an array kept sorted by `eventCompare`, in lockstep. The array is not
// state: the panel's `events` comes from publishing `rows()`, and the array
// is the storage behind that publish. Re-sorting 100k events per flush was
// 1.7M comparisons (v0.6.95 P1-12); `add` merges instead (lib/timelineMerge).
//
// `byId` and `sorted` are ref-shaped because the page and live hooks
// (useTimelinePages, useTimelineLive) read and update them directly.

export interface RowBuffer {
  byId: MutableRefObject<Map<string, RedLogEvent>>
  sorted: MutableRefObject<RedLogEvent[]>
  /** Adds rows, or replaces the held object for an id already held. */
  add(rows: readonly RedLogEvent[]): void
  /** Forgets every row (a new filter or project). */
  reset(): void
  /** A copy of the sorted rows, to publish as the panel's state. */
  rows(): RedLogEvent[]
}

export function createRowBuffer(): RowBuffer {
  const byId: MutableRefObject<Map<string, RedLogEvent>> = { current: new Map() }
  const sorted: MutableRefObject<RedLogEvent[]> = { current: [] }
  return {
    byId,
    sorted,
    add(rows) { sorted.current = mergeSortedRows(sorted.current, byId.current, rows) },
    reset() { byId.current = new Map(); sorted.current = [] },
    rows: () => [...sorted.current]
  }
}
