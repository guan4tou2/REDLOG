import { useCallback, useMemo, useRef } from 'react'
import type { RedLogEvent } from '../../../core/db/events'
import { BANDS, BAND_OF, type BandId, type LaneId, type PluginEventType } from '../lib/timelineDomain'
import { STANDARD_ROW } from '../lib/timelineFilters'
import { laneIndex } from '../lib/timelineIncremental'
import type { TimelineMode } from '../lib/timelineMode'
import { useTimelineDerived } from './useTimelineDerived'

const MIN_LANE_H = 36
// A dot is 9px. A lane taller than this is empty space either side of it, and
// on a half-screen window the old `available / rows` division handed every
// band 168px to draw nine pixels in — 159px of nothing per row, four rows
// deep, while the list under it showed six lines.
const MAX_LANE_H = 44

/** #179: the Timeline's rows. Which lanes have events, the row each lane is
 *  keyed on, the rows drawn in band order, and their clamped height. */
export function useLaneRows({ events, pluginTypes, timelineMode, collapsedBands, trackOrder, containerH }: {
  events: RedLogEvent[]
  pluginTypes: PluginEventType[]
  timelineMode: TimelineMode
  collapsedBands: ReadonlySet<BandId>
  /** The standard ruler's terminal rows, in order. */
  trackOrder: string[]
  /** The measured lane box. */
  containerH: number
}) {
  // A lane with no events is dead vertical space — most engagements only ever
  // touch three or four of them. Keep the filter chip so the operator can see
  // the lane exists, but don't give it a row until something lands in it.
  // v0.6.95 P1-12: keyed on pluginTypes too — a plugin-registered event lane
  // has to appear without waiting for an unrelated change.
  const lanesOf = useTimelineDerived(laneIndex, events, pluginTypes)
  const populatedLanes = lanesOf.populated

  // Rows per lane among what is loaded, for the lane headers and the panel
  // title. Not a project total: `hasMore` says older pages are unfetched.
  const laneCounts = lanesOf.counts

  // The lane an event's row is keyed on: its band's id when that band is
  // collapsed, otherwise the lane itself.
  const rowKeyOf = useCallback(
    (lane: LaneId): string => (timelineMode === 'standard' ? STANDARD_ROW : collapsedBands.has(BAND_OF[lane]) ? BAND_OF[lane] : lane),
    [collapsedBands, timelineMode]
  )

  // The rows actually rendered, in band order. A band with any populated lane
  // always contributes its own row, then — when expanded — its populated
  // lanes beneath it. Empty bands contribute nothing, exactly as empty lanes
  // did.
  //
  // The band row is unconditional because it is the grouping the operator
  // navigates by: expanding used to REPLACE "Commands" with its lanes, so the
  // category vanished at the moment it gained children.
  //
  // A hidden lane keeps its row, struck through and empty. Dropping the row
  // meant the only control that could restore the lane was the one that had
  // just removed itself from the screen, which needed a second "+N" control
  // elsewhere to undo it — two numbers deep in a 92px column, neither legible.
  // Hiding is for the lane's dots, which are the noise; the row is the label
  // that says it is off, and clicking it again is the way back.
  //
  // The same rows keep the same array. `populatedLanes` is a new set whenever
  // a page of older rows changes which lane it saw first, and every row
  // structure keyed on this array (useTimelineDerived(swimRows)) would
  // otherwise rebuild over every loaded row for a list that did not change.
  const visibleRowsRef = useRef<string[]>([])
  const visibleRows = useMemo(() => {
    const rows: string[] = []
    // Standard mode: one track for everything (Spec 069 FR-008), then one
    // row per terminal that has a command interval (Spec 078 FR-011). With no
    // interval there are no terminal rows and nothing else changes (FR-016).
    if (timelineMode === 'standard') { if (populatedLanes.size > 0) rows.push(STANDARD_ROW, ...trackOrder) }
    else {
      for (const band of BANDS) {
        const popLanes = band.lanes.filter((l) => populatedLanes.has(l))
        if (popLanes.length === 0) continue
        rows.push(band.id)
        if (!collapsedBands.has(band.id)) rows.push(...popLanes)
      }
    }
    const prev = visibleRowsRef.current
    if (prev.length === rows.length && prev.every((r, i) => r === rows[i])) return prev
    visibleRowsRef.current = rows
    return rows
  }, [populatedLanes, collapsedBands, timelineMode, trackOrder])

  // Lane height is clamped, not divided.
  //
  // Dividing the container by the row count meant the lanes took whatever
  // space existed whether they could use it or not: measured at 960x1032, the
  // four collapsed bands got 168px each to draw a 9px dot in, so two thirds of
  // the Timeline was lane padding and the list showed six rows. Clamped, the
  // same window gives the lanes 172px total and the list twenty-four rows —
  // and nothing is lost, because nothing was being drawn in the difference.
  //
  // The floor still wins over the ceiling when rows are expanded past what
  // fits: the container scrolls, which is what it did before.
  const laneH = useMemo(() => {
    // Standard mode is one row: it takes the tallest lane and the rest of the
    // panel goes to the card rail. Not derived from `containerH`, because in
    // this mode the measured wrapper is sized to its content (below).
    if (timelineMode === 'standard') return MAX_LANE_H
    if (visibleRows.length === 0) return MIN_LANE_H
    const axisH = 28
    const available = containerH - axisH
    const shareOut = Math.floor(available / visibleRows.length)
    return Math.min(MAX_LANE_H, Math.max(MIN_LANE_H, shareOut))
  }, [containerH, visibleRows.length, timelineMode])
  return { populatedLanes, laneCounts, rowKeyOf, visibleRows, laneH }
}
