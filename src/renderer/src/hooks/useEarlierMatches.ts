import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { EventFilter } from '../../../core/db/events'
import type { EarlierMatches } from '../components/timeline/TimelineQueryStrip'
import { unlessProjectChanged } from '../../../core/ipc-outcome'

type ParsedQuery = Parameters<Window['redlog']['events']['count']>[0]['parsed']

/** How long the page cursor has to stay put, with no page on its way, before
 *  the matches past it are counted again. At zoom 1 the whole track is on
 *  screen and history pages in until it runs out; every page moved the cursor
 *  and asked for a count and a nearest match that the next page made stale
 *  before they were read. While a page is being read the cursor is about to
 *  move, however long the read takes. A new query, or a retry, still asks at
 *  once. */
const CURSOR_SETTLE_MS = 500

/** Spec 038 US3: how many matches of the filter box lie past the drawn range,
 *  counted from the page cursor with the same predicates, and the nearest of
 *  them to load back to. Nothing is asked while every row is loaded. */
export function useEarlierMatches(
  parsedQuery: ParsedQuery | null,
  queryKey: string | null,
  hasMore: boolean,
  pageCursor: string | null,
  /** A page of history is being read. */
  loading: boolean,
  eventFilterRef: MutableRefObject<EventFilter>
): { earlier: EarlierMatches; retryEarlier: () => void } {
  const [earlier, setEarlier] = useState<EarlierMatches>({ state: 'none' })
  const [earlierRetry, setEarlierRetry] = useState(0)
  // What the last ask was for: the same query and retry with another cursor
  // means only the cursor moved.
  const asked = useRef<string | null>(null)
  useEffect(() => {
    if (!parsedQuery || !hasMore || !pageCursor) { asked.current = null; setEarlier({ state: 'none' }); return }
    let stale = false
    setEarlier({ state: 'pending' })
    const ask = (): void => {
      const req = { parsed: parsedQuery, filter: eventFilterRef.current, cursor: pageCursor, excludeHousekeeping: true }
      Promise.all([window.redlog.events.count(req), window.redlog.events.runQuery({ ...req, limit: 1 }).then(unlessProjectChanged)])
        .then(([count, nearest]) => {
          if (!stale) setEarlier({ state: 'ok', count, nearestId: nearest.items[0]?.id ?? null })
        })
        .catch(() => { if (!stale) setEarlier({ state: 'failed' }) })
    }
    const subject = `${queryKey}\u0000${earlierRetry}`
    const cursorOnly = asked.current === subject
    asked.current = subject
    if (cursorOnly && loading) return () => { stale = true }
    const timer = cursorOnly ? setTimeout(ask, CURSOR_SETTLE_MS) : null
    if (!timer) ask()
    return () => { stale = true; if (timer) clearTimeout(timer) }
    // The parsed query is read for the key it was parsed from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey, hasMore, pageCursor, loading, earlierRetry])
  const retryEarlier = useCallback(() => setEarlierRetry((n) => n + 1), [])
  return { earlier, retryEarlier }
}
