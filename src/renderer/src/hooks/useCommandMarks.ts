import { useCallback, useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import type { TimelineIntervalSet } from '../lib/timelineIntervals'
import { layoutIntervalMarks, filterVisibleMarks, visibleTrackRows, INTERVAL_MIN_LINE_PX, type IntervalMark } from '../lib/timelineIntervalLayout'

/** Spec 078 Q1: the standard mode shows the event row and at most this many
 *  terminal rows; the rest are reached by scrolling vertically. */
export const MAX_VISIBLE_TERMINAL_ROWS = 3

/** #179 (Spec 078): the command intervals laid out on the terminal rows, the
 *  rows the lane scroller has on screen, and the marks within the viewport. */
export function useCommandMarks({ intervalSet, visibleRows, toX, trackW, laneH, axisH, view, selectedId, active, laneScrollRef }: {
  intervalSet: TimelineIntervalSet
  visibleRows: string[]
  toX: (ts: number) => number
  trackW: number
  laneH: number
  axisH: number
  /** The viewport, in percent of the track. */
  view: { left: number; width: number }
  selectedId: string | undefined
  active: boolean
  laneScrollRef: RefObject<HTMLDivElement | null>
}) {
  const rowOf = useMemo(() => new Map(visibleRows.map((key, i) => [key, i])), [visibleRows])
  const endsMayBeMissing = false // S4 derives this from read completeness.
  const intervalMarks = useMemo(() => layoutIntervalMarks({
    set: intervalSet, rowOf, toX, trackW: trackW, laneH,
    clusterPx: INTERVAL_MIN_LINE_PX, endsMayBeMissing
  }), [intervalSet, rowOf, toX, trackW, laneH, endsMayBeMissing])
  const [rowView, setRowView] = useState({ first: 0, last: MAX_VISIBLE_TERMINAL_ROWS })
  const readRowView = useCallback((el: HTMLDivElement) => {
    const height = el.clientHeight || Math.min(visibleRows.length, 1 + MAX_VISIBLE_TERMINAL_ROWS) * laneH + axisH
    const next = visibleTrackRows(el.scrollTop, height, axisH, laneH, visibleRows.length)
    setRowView(prev => prev.first === next.first && prev.last === next.last ? prev : next)
  }, [axisH, laneH, visibleRows.length])
  // Invariant: rowView describes the actually mounted scroller, never its
  // predecessor. Read after every layout, including spinner remounts and row changes.
  useLayoutEffect(() => { if (active && laneScrollRef.current) readRowView(laneScrollRef.current) })
  const visibleIntervalMarks = useMemo(() => filterVisibleMarks(
    intervalMarks, trackW, view.left / 100 * trackW, view.width / 100 * trackW, rowView
  ), [intervalMarks, trackW, view.left, view.width, rowView])

  const markByIntervalId = useMemo(() => {
    const byId = new Map<string, IntervalMark>()
    for (const mark of intervalMarks) for (const iv of mark.intervals) byId.set(iv.id, mark)
    return byId
  }, [intervalMarks])
  const selectedInterval = selectedId ? intervalSet.byMemberId.get(selectedId) : undefined
  const selectedMark = selectedInterval ? markByIntervalId.get(selectedInterval.id) : undefined
  const selectedIntervalMark = selectedMark && visibleIntervalMarks.includes(selectedMark) ? selectedMark : undefined
  return { rowOf, rowView, readRowView, visibleIntervalMarks, selectedIntervalMark }
}
