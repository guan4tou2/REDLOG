import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import type { RedLogEvent } from '../../../core/db/events'
import type { TimelineInterval } from '../lib/timelineIntervals'

/** #179: what the Timeline does when it is opened on something. A handed-over
 *  event (from Search, Loot or Targets, or a remembered selection) is opened;
 *  the track is centred on it, on a handed-over time, or else on the present. */
export function useFocusArrival({
  active, loading, focusEventId, focusTs, wantedFocusId, standard, timelineMode, intervalSet, rawEvents, events,
  toX, trackW, scrollRef, didScrollToNow, open: openNow
}: {
  active: boolean
  loading: boolean
  focusEventId?: string
  focusTs?: number
  /** The handed-over event, else the remembered one waiting to be found. */
  wantedFocusId: string | undefined
  standard: boolean
  /** A new mode draws a fresh lane track, which needs placing again. */
  timelineMode: string
  intervalSet: { byMemberId: ReadonlyMap<string, TimelineInterval> }
  rawEvents: RedLogEvent[]
  events: RedLogEvent[]
  toX: (ts: number) => number
  trackW: number
  scrollRef: RefObject<HTMLDivElement | null>
  /** Shared with the pager, which asks for a placement once a page is ready. */
  didScrollToNow: MutableRefObject<boolean>
  /** Select the event and open its detail. */
  open: (evt: RedLogEvent) => void
}): void {
  const open = useRef(openNow)
  open.current = openNow
  // On open, jump the viewport to the present so the newest activity is in view
  // rather than the oldest. Runs once, after the first events have loaded and the
  // track has a real width. Manual pan/zoom afterwards is left untouched.
  // Reset the "already scrolled" flag whenever the caller changes what we
  // should scroll to. Prior behaviour set the ref once at first-open and
  // never cleared it — so a second click on a Loot item (after coming back
  // to Timeline) would silently short-circuit (audit finding P0 #7).
  // The lane track is a fresh element each time the swim lanes are shown, so
  // it starts unscrolled and needs placing again.
  // Not while hidden: a sidebar move clears the focus on its way out, and the
  // panel must not take that for a new arrival and centre on "now" on return.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (active) didScrollToNow.current = false }, [focusEventId, focusTs, timelineMode])

  // Jumping from Search, Loot or Targets hands over an event to open. Opening
  // it is not a property of the lane track: the standard mode draws none, so
  // this must not wait for one to exist.
  const focusSelectedRef = useRef<string | null>(null)
  useEffect(() => {
    if (loading || !wantedFocusId || focusSelectedRef.current === wantedFocusId) return
    const focused = (standard && intervalSet.byMemberId.has(wantedFocusId) ? rawEvents : events).find((e) => e.id === wantedFocusId)
    if (!focused) return
    focusSelectedRef.current = wantedFocusId
    open.current(focused)
  }, [loading, wantedFocusId, rawEvents, events, standard, intervalSet])

  useEffect(() => {
    if (!active || loading || didScrollToNow.current) return
    const el = scrollRef.current
    if (!el || el.clientWidth === 0) return
    // Centre a focused event; otherwise land on the present, latest activity in view.
    const focused = focusEventId ? (standard && intervalSet.byMemberId.has(focusEventId) ? rawEvents : events).find((e) => e.id === focusEventId) : null
    if (focused) {
      el.scrollLeft = Math.max(0, Math.min(toX(focused.timestamp) - el.clientWidth / 2, trackW - el.clientWidth))
    } else if (focusTs) {
      // no matching event (e.g. jumped from a mark) — centre on its time
      el.scrollLeft = Math.max(0, Math.min(toX(focusTs) - el.clientWidth / 2, trackW - el.clientWidth))
    } else {
      el.scrollLeft = Math.max(0, Math.min(toX(Date.now()) - el.clientWidth + 80, trackW - el.clientWidth))
    }
    didScrollToNow.current = true
  }, [active, loading, toX, trackW, focusEventId, focusTs, rawEvents, events, standard, intervalSet, scrollRef, didScrollToNow])
}
