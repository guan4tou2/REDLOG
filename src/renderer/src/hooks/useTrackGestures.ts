import { useMemo, useRef, type Dispatch, type MouseEvent, type MutableRefObject, type RefObject, type SetStateAction } from 'react'
import { formatTime } from '../lib/time'

type T = (key: string, vars?: Record<string, string | number>) => string

export interface TrackGestureContext {
  timeSpan: number
  fromX: (x: number) => number
  trackW: number
  maxZoomRef: MutableRefObject<number>
  minZoom: number
  pendingZoomAnchor: MutableRefObject<{ frac: number; cursorX: number } | null>
  setZoom: Dispatch<SetStateAction<number>>
  onDropMarker?: (ts: number) => void
  /** An archived project (UI v2 §10.2): the item stays, disabled, and the
   *  menu says why. */
  readOnly?: boolean
  t: T
}

/** #179: what a double-click and a right-click on empty track do. Read from a
 *  ref at the gesture, so the handlers keep one identity. */
export function useTrackGestures(scrollRef: RefObject<HTMLDivElement | null>, context: TrackGestureContext): {
  onDoubleClick: (e: MouseEvent<HTMLDivElement>) => void
  onContextMenu: (e: MouseEvent<HTMLDivElement>) => void
} {
  const ctx = useRef(context)
  ctx.current = context
  return useMemo(() => ({
    onDoubleClick: (e: MouseEvent<HTMLDivElement>): void => {
      const c = ctx.current
      // §6: double-clicking empty track frames the five minutes either
      // side of that instant — the question "what happened around
      // here" asked with the bluntest possible gesture.
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-timeline-popup]')) return
      if (target?.closest('[data-timeline-event]')) return
      if (target?.closest('[data-timeline-marker]')) return
      const el = scrollRef.current
      if (!el || c.timeSpan <= 0) return
      const rect = el.getBoundingClientRect()
      const cursorX = e.clientX - rect.left
      const targetSpan = 10 * 60_000
      const next = Math.min(c.maxZoomRef.current, Math.max(c.minZoom, (c.timeSpan / targetSpan)))
      c.pendingZoomAnchor.current = { frac: (el.scrollLeft + cursorX) / c.trackW, cursorX }
      c.setZoom(next)
    },
    onContextMenu: (e: MouseEvent<HTMLDivElement>): void => {
      const c = ctx.current
      // v0.6.87 C1 dropped a marker on the bare right-click. Two
      // problems, both from §10. The renderer's `preventDefault` does
      // not reach the main process's own `context-menu` event, so a
      // right-click over selected text both dropped a marker and
      // opened the copy menu — and that marker was already hashed into
      // the chain by the time the menu appeared. And a chained event
      // is not something a stray right-click should be able to write.
      // It is a menu item now: right-click offers it, a click takes it.
      const onDropMarker = c.onDropMarker
      if (!onDropMarker) return
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-timeline-popup]')) return
      if (target?.closest('[data-timeline-event]')) return
      if (target?.closest('[data-timeline-marker]')) return
      e.preventDefault()
      const el = scrollRef.current
      if (!el || c.timeSpan <= 0) return
      const rect = el.getBoundingClientRect()
      const trackX = (e.clientX - rect.left) + el.scrollLeft
      const ts = Math.round(c.fromX(trackX))
      void window.redlog.ui.contextMenu([
        { id: 'drop-marker', label: c.t('timeline.dropMarkerHere', { time: formatTime(ts, { seconds: true }) }), enabled: !c.readOnly },
        ...(c.readOnly ? [{ label: c.t('shell.readOnlyBlocked'), enabled: false }] : [])
      ]).then((picked) => {
        if (picked === 'drop-marker' && !ctx.current.readOnly) onDropMarker(ts)
      })
    }
  }), [scrollRef])
}
