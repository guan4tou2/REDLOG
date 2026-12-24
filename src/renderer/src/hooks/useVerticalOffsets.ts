import { useCallback, useLayoutEffect, useRef, type RefObject, type UIEvent } from 'react'

/** #179: the vertical offsets of the panel's scrollers other than the track. */
export function useVerticalOffsets(active: boolean, scrollRef: RefObject<HTMLDivElement | null>): (e: UIEvent) => void {
  // The vertical offsets of the lane stack and the card rail. A hidden box
  // reads 0 and drops what is written, so they are taken from scroll events
  // while it is on screen and written back on return (same place as the
  // horizontal restore; the track's own scroller is that one's).
  const verticalOffsets = useRef(new Map<HTMLElement, number>())
  const verticalWasActive = useRef(active)
  useLayoutEffect(() => {
    const returning = active && !verticalWasActive.current
    verticalWasActive.current = active
    if (!returning) return
    for (const [el, top] of verticalOffsets.current) {
      if (el.isConnected) el.scrollTop = top
      else verticalOffsets.current.delete(el)
    }
  }, [active])
  return useCallback((e: UIEvent) => {
    const el = e.target as HTMLElement
    if (active && el !== scrollRef.current && el.scrollTop > 0) verticalOffsets.current.set(el, el.scrollTop)
    else if (active && el !== scrollRef.current) verticalOffsets.current.delete(el)
  }, [active, scrollRef])
}
