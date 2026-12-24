import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'

/** #179: the Timeline's measured boxes. The lane box's height and width, and
 *  the track scroller's visible width (the width zoom 1 fits; v0.11.6 V8: the
 *  track's base width follows the container). The bottom detail pane's sticky
 *  header height is reserved as a CSS variable on the split. */
export function useTrackMeasure(active: boolean, trackMounted: boolean, { containerRef, scrollRef, detailHeaderRef, detailPanelRef, bottomDetailOpen }: {
  containerRef: RefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLDivElement | null>
  detailHeaderRef: RefObject<HTMLDivElement | null>
  detailPanelRef: RefObject<HTMLDivElement | null>
  bottomDetailOpen: boolean
}): { containerH: number; containerW: number; scrollerW: number } {
  const [containerH, setContainerH] = useState(0)
  const [containerW, setContainerW] = useState(0)
  const [scrollerW, setScrollerW] = useState(0)
  // `trackMounted`: the track exists only once there are events: every early return below
  // (loading, failed, empty, all filtered) is `events.length === 0`. Observing
  // on mount alone ran while the spinner was up, found no elements, and never
  // measured anything — so the track sat at UNMEASURED_TRACK_W for good.
  useLayoutEffect(() => {
    const header = detailHeaderRef.current
    const split = detailPanelRef.current?.parentElement
    if (!active || !bottomDetailOpen || !header || !split) return

    // The sticky header can wrap. Reserve its actual height so the lanes
    // start scrolling before the inspector's controls would be clipped.
    const reserveHeader = (height: number): void => {
      split.style.setProperty('--timeline-detail-header-height', `${Math.ceil(height)}px`)
    }
    reserveHeader(header.offsetHeight)
    const observer = new ResizeObserver(([entry]) => {
      reserveHeader(entry.borderBoxSize?.[0]?.blockSize ?? header.offsetHeight)
    })
    observer.observe(header, { box: 'border-box' })
    return () => {
      observer.disconnect()
      split.style.removeProperty('--timeline-detail-header-height')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, bottomDetailOpen, trackMounted])

  useEffect(() => {
    if (!active || !trackMounted || !containerRef.current) return
    const ro = new ResizeObserver(([entry]) => {
      setContainerH(entry.contentRect.height)
      setContainerW(entry.contentRect.width)
    })
    ro.observe(containerRef.current)
    // The width zoom 1 fits is what the scroller shows, not the wrapper: the
    // lane column's vertical scrollbar sits between them. Fitting the wrapper
    // left the track a scrollbar wider than the view, so at 100% the view was
    // never "whole", follow mode read as scrolled away and the rail fell back
    // to a viewport slice (#650's e2e: a marker missing from the rail).
    const scroller = scrollRef.current
    const so = scroller ? new ResizeObserver(() => setScrollerW(scroller.clientWidth)) : null
    if (scroller && so) so.observe(scroller)
    return () => { ro.disconnect(); so?.disconnect() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, trackMounted])
  return { containerH, containerW, scrollerW }
}
