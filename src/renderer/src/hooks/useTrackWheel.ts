import { useEffect, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react'

/** #179: the track's wheel. Ctrl/⌘+wheel (and a trackpad pinch) zooms about
 *  the pointer; a plain wheel scrolls the lanes while they overflow, and
 *  otherwise pans. Bound once per track width; the rest is read through a ref. */
export function useTrackWheel(
  scrollRef: RefObject<HTMLDivElement | null>,
  laneScrollRef: RefObject<HTMLDivElement | null>,
  context: {
    trackW: number
    maxZoomRef: MutableRefObject<number>
    minZoom: number
    /** Where the zoom is anchored, restored after the wider track lays out. */
    pendingZoomAnchor: MutableRefObject<{ frac: number; cursorX: number } | null>
    setZoom: Dispatch<SetStateAction<number>>
    closeCluster: () => void
  }
): void {
  const ctx = useRef(context)
  ctx.current = context
  const { trackW } = context
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        ctx.current.closeCluster()
        const cursorX = e.clientX - el.getBoundingClientRect().left
        ctx.current.pendingZoomAnchor.current = { frac: (el.scrollLeft + cursorX) / ctx.current.trackW, cursorX }
        // Proportional zoom: a trackpad pinch (macOS sends it as ctrl+wheel) fires
        // many small events — a fixed step per event slammed straight to the limit
        // and felt like nothing happened. Scaling by deltaY makes pinch smooth and
        // still gives a mouse wheel a reasonable step.
        ctx.current.setZoom((prev) => Math.min(ctx.current.maxZoomRef.current, Math.max(ctx.current.minZoom, prev * Math.exp(-e.deltaY * 0.002))))
      } else if (e.deltaY !== 0) {
        // v0.9.4 P0-2: while the lane stack overflows its container, deltaY
        // has to drive the vertical axis or the newly-scrollable lanes are
        // unreachable by wheel; shift+wheel keeps the horizontal scroll that
        // deltaY does otherwise (dragging and the minimap also still pan).
        // With no vertical overflow — the common case — behaviour is
        // unchanged.
        // The overflow is on the lane scroller, not the measured wrapper
        // around it (Spec 078 E-1): asking the wrapper, which is never capped,
        // meant the wheel always panned and capped rows were out of its reach.
        const outer = laneScrollRef.current
        if (outer && !e.shiftKey && outer.scrollHeight > outer.clientHeight + 1) return
        e.preventDefault()
        el.scrollLeft += e.deltaY
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [scrollRef, laneScrollRef, trackW])
}
