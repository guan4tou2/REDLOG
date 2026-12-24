import { useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import type { EventFilter, RedLogEvent } from '../../../core/db/events'
import type { RowBuffer } from '../lib/timelineRowBuffer'
import { useTimelineLive } from './useTimelineLive'
import { useTimelinePages } from './useTimelinePages'

/** The least time between two publishes of paged history (lib/timelinePacer).
 *  Chosen on the 198k project (PERF-19-TIMELINE-SCROLL §9): no more publishes
 *  while it loads than before pages were folded in. */
const PAGE_PUBLISH_GAP_MS = 500

export interface TimelineRowsContext {
  eventFilterRef: MutableRefObject<EventFilter>
  generationRef: MutableRefObject<number>
  rowBuffer: RowBuffer
  setEvents: (rows: RedLogEvent[]) => void
  setLiveError: Dispatch<SetStateAction<{ ids: RedLogEvent[] } | null>>
  setOutsideFilter: Dispatch<SetStateAction<boolean>>
  requestTotal: (gen: number) => void
  admitCount: (added: number) => void
  /** Set when a reload starts because the panel was shown again. */
  placeOnReady: MutableRefObject<boolean>
  didScrollToNow: MutableRefObject<boolean>
  selectedRef: MutableRefObject<RedLogEvent | null>
  clearSelection: () => void
}

/** #179: the Timeline's rows. Pages and the live channel both land in the one
 *  row buffer. A selection the new filter excludes is cleared and said to be
 *  excluded, never left showing as if it matched. */
export function useTimelineRows(active: boolean, filterKey: string, context: TimelineRowsContext) {
  const c = useRef(context)
  c.current = context
  const { eventFilterRef, generationRef, rowBuffer } = context
  // Spec 038 (research R1): pages come from the shared-filter page query, on
  // its keyset cursor (timestamp, rowid, tier). The old pager walked
  // `created_at` so a late row with an older wall-clock could not be skipped;
  // a keyset never skips a row past its cursor, and a row that lands inside
  // the drawn range arrives on the live channel below.
  // The first page after a reset is published at once: the panel would
  // otherwise show "no events" for the frame between the spinner and the rows.
  const publishNowRef = useRef(true)

  // A selection the new filter excludes is cleared and said to be excluded,
  // never left showing as if it matched.
  const checkSelection = (gen: number): void => {
    const { selectedRef, eventFilterRef, generationRef, setLiveError } = c.current
    const sel = selectedRef.current
    if (!sel || rowBuffer.byId.current.has(sel.id)) return
    window.redlog.events.matchIds({ ids: [sel.id], filter: eventFilterRef.current, excludeHousekeeping: true })
      .then((ids) => {
        if (gen !== generationRef.current || ids.includes(sel.id)) return
        c.current.clearSelection()
        c.current.setOutsideFilter(true)
      })
      .catch(() => { if (gen === generationRef.current) setLiveError({ ids: [] }) })
  }

  const pages = useTimelinePages(eventFilterRef, filterKey, generationRef, {
    reset: gen => {
      const { setEvents, setLiveError, setOutsideFilter, requestTotal } = c.current
      rowBuffer.reset()
      publishNowRef.current = true
      setEvents([])
      setLiveError(null)
      setOutsideFilter(false)
      requestTotal(gen)
    },
    // Later pages share the live pacer: paging a large project in (zoom 1
    // reaches the left edge on every layout) renders as often as the pacer
    // allows, not once per page.
    rows: rows => {
      const { setEvents } = c.current
      rowBuffer.add(rows)
      if (!publishNowRef.current) { publishLive.schedule(PAGE_PUBLISH_GAP_MS); return }
      publishNowRef.current = false
      setEvents(rowBuffer.rows())
    },
    ready: gen => {
      // The new scroller starts at the left edge: place it again, by the usual
      // rule, once the page has landed (not before: the old scroller is still
      // mounted while the reload starts).
      const { placeOnReady, didScrollToNow } = c.current
      if (placeOnReady.current) { placeOnReady.current = false; didScrollToNow.current = false }
      checkSelection(gen)
    },
    shown: () => { c.current.placeOnReady.current = true }
  }, active)

  // A publish renders synchronously, rows and total together, so the pacer
  // can time it and it costs one render.
  const publishLive = useTimelineLive(eventFilterRef, generationRef, rowBuffer.byId, rowBuffer.sorted, {
    publish: (rows) => c.current.setEvents(rows), count: (n) => c.current.admitCount(n), commit: (updates) => flushSync(updates),
    failed: batch => c.current.setLiveError(batch ? { ids: batch } : null),
    overflowed: pages.markStale
  }, active)
  return { ...pages, publishLive }
}
