import { useEffect, useMemo } from 'react'
import type { RedLogEvent } from '../../../core/db/events'
import type { MarkEventAnchor } from '../lib/markAnchor'
import { displayTs } from '../lib/timelineDomain'
import { latestDisplay } from '../lib/timelineIncremental'
import { placeRulerMarkers } from '../lib/timelineTimeMap'
import { useTimelineDerived } from './useTimelineDerived'

/** #179: the ruler's two markers, and the selected event handed to the mark row. */
export function useRulerMarkers({ events, selectedEvent, titleOf, onSelectEvent, timeStart, timeEnd, toX, trackW }: {
  events: RedLogEvent[]
  selectedEvent: RedLogEvent | null
  titleOf: (e: RedLogEvent) => string
  onSelectEvent?: (anchor: MarkEventAnchor | null) => void
  timeStart: number
  timeEnd: number
  toX: (ts: number) => number
  trackW: number
}) {
  // The ruler's two markers. [Focus] is the selected event's instant, [Latest]
  // the newest loaded one; both are track x positions from the same `toX` the
  // dots use, so zoom and pan move them with the dots. A selection outside the
  // loaded domain gets no marker rather than one pinned to an edge.
  const latestShown = useTimelineDerived(latestDisplay, events)
  const rulerLatestTs = Number.isFinite(latestShown) ? latestShown : null
  const rulerFocusTs = selectedEvent ? displayTs(selectedEvent) : null
  // The mark row cites the selected event and is placed at its time.
  const selectedMarkId = selectedEvent?.id
  const selectedMarkTitle = selectedEvent ? titleOf(selectedEvent) : ''
  useEffect(() => {
    onSelectEvent?.(selectedMarkId && rulerFocusTs !== null ? { id: selectedMarkId, ts: rulerFocusTs, title: selectedMarkTitle } : null)
  }, [onSelectEvent, selectedMarkId, rulerFocusTs, selectedMarkTitle])
  useEffect(() => () => onSelectEvent?.(null), [onSelectEvent])
  const rulerMarkers = useMemo(() => placeRulerMarkers({
    focusX: rulerFocusTs !== null && rulerFocusTs >= timeStart && rulerFocusTs <= timeEnd ? toX(rulerFocusTs) : null,
    latestX: rulerLatestTs !== null ? toX(rulerLatestTs) : null,
    trackW: trackW
  }), [rulerFocusTs, rulerLatestTs, timeStart, timeEnd, toX, trackW])
  return { rulerMarkers, rulerFocusTs, rulerLatestTs }
}
