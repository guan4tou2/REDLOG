import { useCallback, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react'
import type { RedLogEvent } from '../../../core/db/events'
import { displayTs } from '../lib/timelineDomain'
import { CLUSTER_PX } from './useTrackClusters'

/** #179: moving the track to a time, an event or a cluster's burst. */
export function useTrackJumps(scrollRef: RefObject<HTMLDivElement | null>, context: {
  toX: (ts: number) => number
  trackW: number
  timeSpan: number
  zoom: number
  maxZoom: number
  baseTrackW: number
  /** The time to centre once a zoom has laid out. */
  pendingCenterTs: MutableRefObject<number | null>
  setZoom: Dispatch<SetStateAction<number>>
}) {
  const ctx = useRef(context)
  ctx.current = context
  const { toX, trackW } = context
  // Helper: scroll the track so the given event is centred in the viewport.
  // Used by the cause/effect chips (feature 1) and any other jump-to-event
  // interaction; it uses `displayTs` so a marker with an override timestamp
  // still lands under its rendered position instead of its wall-clock one.
  const scrollToTs = useCallback((ts: number) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollLeft = Math.max(0, Math.min(toX(ts) - el.clientWidth / 2, trackW - el.clientWidth))
  }, [scrollRef, toX, trackW])

  const scrollToEvent = useCallback((evt: RedLogEvent) => {
    scrollToTs(displayTs(evt))
  }, [scrollToTs])

  // A cluster item (TimelineClusterPopover): zoom on the cluster's time span rather
  // than a hardcoded 8x, so a 500-event burst in 1s and a 5-event burst in
  // 30min both split into distinct dots. Aim for CLUSTER_PX * count pixels
  // across the cluster's span at the new zoom.
  const zoomOntoCluster = useCallback((evt: RedLogEvent, evs: readonly RedLogEvent[]): void => {
    const { timeSpan, zoom, maxZoom, baseTrackW, pendingCenterTs, setZoom } = ctx.current
    const spanMs = Math.max(1, evs[evs.length - 1].timestamp - evs[0].timestamp)
    const spanRatio = spanMs / Math.max(1, timeSpan)
    const neededTrackW = (evs.length + 1) * CLUSTER_PX / Math.max(spanRatio, 0.001)
    const targetZoom = Math.max(zoom, Math.min(maxZoom, neededTrackW / baseTrackW))
    if (Math.abs(targetZoom - zoom) > 0.01) {
      pendingCenterTs.current = evt.timestamp
      setZoom(targetZoom)
    } else {
      scrollToEvent(evt)
    }
  }, [scrollToEvent])

  return { scrollToTs, scrollToEvent, zoomOntoCluster }
}
