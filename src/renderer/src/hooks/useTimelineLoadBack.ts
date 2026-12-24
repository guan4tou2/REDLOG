import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { EventFilter, RedLogEvent } from '../../../core/db/events'
import type { LoadBack } from '../components/timeline/TimelineQueryStrip'

type Page = { items: RedLogEvent[]; hasMore: boolean; nextCursor: string | null }

export interface LoadBackContext {
  eventsMapRef: MutableRefObject<Map<string, RedLogEvent>>
  generationRef: MutableRefObject<number>
  eventFilterRef: MutableRefObject<EventFilter>
  pageCursorRef: MutableRefObject<string | null>
  acceptPage: (page: Page, gen: number, from: string | null) => boolean
  /** The live pacer; its flush draws what the pages admitted. */
  publishLive: { flush(): void }
  setOutsideFilter: Dispatch<SetStateAction<boolean>>
  scrollToEvent: (evt: RedLogEvent) => void
  /** Select the event that was reached and open its detail. */
  select: (evt: RedLogEvent) => void
}

/** Spec 038 (research R6): reach an admitted event older than the drawn
 *  range by paging back to it, 1,000 rows a request, keeping the one
 *  contiguous range the axis and minimap assume. It checks admission first,
 *  so an event the filter excludes is said to be excluded instead of paged
 *  for; it shows how far it has come, and Esc stops it, keeping what loaded.
 *  Leaving the page stops it too. */
export function useTimelineLoadBack(active: boolean, context: LoadBackContext): {
  loadBack: LoadBack
  setLoadBack: Dispatch<SetStateAction<LoadBack>>
  /** `quiet`: a remembered selection may be stale (filtered out, deleted);
   *  that is not worth a banner the operator never asked for. */
  loadBackTo: (eventId: string, quiet?: boolean) => Promise<void>
} {
  const ctx = useRef(context)
  ctx.current = context
  const { eventsMapRef, generationRef, eventFilterRef, pageCursorRef, acceptPage, scrollToEvent } = context
  const [loadBack, setLoadBack] = useState<LoadBack>(null)
  const loadBackCancelRef = useRef(false)
  const loadBackTo = useCallback(async (eventId: string, quiet = false): Promise<void> => {
    const select = (evt: RedLogEvent): void => {
      ctx.current.select(evt)
      requestAnimationFrame(() => scrollToEvent(evt))
    }
    const known = eventsMapRef.current.get(eventId)
    if (known) { select(known); return }
    const gen = generationRef.current
    const filter = eventFilterRef.current
    loadBackCancelRef.current = false
    setLoadBack({ state: 'loading', loaded: 0 })
    let loaded = 0
    // The pages go to the pacer. However this ends — found, stopped, failed —
    // what loaded is drawn now: the selection is placed on the drawn range,
    // and a stop or a failure says it kept what it loaded.
    const drawLoaded = (): void => { if (loaded > 0 && gen === generationRef.current) ctx.current.publishLive.flush() }
    try {
      const admitted = await window.redlog.events.matchIds({ ids: [eventId], filter, excludeHousekeeping: true })
      if (!admitted.includes(eventId)) { setLoadBack(null); if (!quiet) ctx.current.setOutsideFilter(true); return }
      while (!eventsMapRef.current.has(eventId) && pageCursorRef.current) {
        if (loadBackCancelRef.current) { drawLoaded(); return }
        const from = pageCursorRef.current
        const page = await window.redlog.events.queryPage({ ...filter, excludeHousekeeping: true, limit: 1000, cursor: from })
        if (loadBackCancelRef.current) { drawLoaded(); return }
        if (gen !== generationRef.current) { setLoadBack(null); return }
        // Another page landed first; ask again from where the range now ends.
        if (!acceptPage(page, gen, from)) continue
        loaded += page.items.length
        setLoadBack({ state: 'loading', loaded })
        if (!page.hasMore) break
      }
      setLoadBack(null)
      drawLoaded()
      const evt = eventsMapRef.current.get(eventId)
      if (evt) select(evt)
    } catch {
      drawLoaded()
      if (!loadBackCancelRef.current && gen === generationRef.current) setLoadBack(quiet ? null : { state: 'failed', eventId })
    }
  }, [scrollToEvent, acceptPage, eventsMapRef, generationRef, eventFilterRef, pageCursorRef])


  useEffect(() => {
    if (loadBack?.state !== 'loading') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      loadBackCancelRef.current = true
      setLoadBack({ state: 'cancelled' })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [loadBack?.state])
  // Going to another page stops a load-back the way Escape does: its pages
  // would land under a hidden panel and its last step selects an event, which
  // is the one thing the page now shown may be choosing itself.
  useEffect(() => {
    if (active || loadBack?.state !== 'loading') return
    loadBackCancelRef.current = true
    setLoadBack({ state: 'cancelled' })
  }, [active, loadBack?.state])
  return { loadBack, setLoadBack, loadBackTo }
}
