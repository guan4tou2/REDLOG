import { useEffect, useRef, type MutableRefObject } from 'react'
import type { RedLogEvent } from '../../../core/db/events'
import { readSelectedEventId, writeSelectedEventId } from '../lib/selectedEvent'

/** #179: the Timeline's remembered selection. The selected id is written as it
 *  changes; on the first load (with no explicit focus) and on return from
 *  another page that may have changed it, the remembered event is reopened, or
 *  handed to the load-back as `restoreFocusId` when it is not loaded. */
export function useRememberedSelection({
  selectedEvent, loading, events, focusEventId, focusTs, active, eventsMapRef, selectedRef, reopen: reopenNow, setRestoreFocusId
}: {
  selectedEvent: RedLogEvent | null
  loading: boolean
  events: RedLogEvent[]
  focusEventId?: string
  focusTs?: number
  active: boolean
  eventsMapRef: MutableRefObject<Map<string, RedLogEvent>>
  selectedRef: MutableRefObject<RedLogEvent | null>
  /** Select the event and open its detail. */
  reopen: (evt: RedLogEvent) => void
  setRestoreFocusId: (id: string | undefined) => void
}): void {
  const reopen = useRef(reopenNow)
  reopen.current = reopenNow
  // Mode, hidden lanes and bands are per-project and saved by the view store;
  // zoom is global. This hook only remembers the selection.
  const initialFocusRestoreRef = useRef(false)
  useEffect(() => {
    try {
      if (selectedEvent?.id) writeSelectedEventId(selectedEvent.id)
      // Nothing is selected on mount, so clearing then erased the id the
      // restore was about to read: clear only once the restore has run.
      else if (initialFocusRestoreRef.current) writeSelectedEventId(null)
    } catch { /* ignore */ }
  }, [selectedEvent])
  // On first successful load, if no explicit prop-driven focus is in play,
  // restore the previously-selected event by id. Bail after one attempt so we
  // don't fight the operator's later clicks.
  useEffect(() => {
    if (initialFocusRestoreRef.current) return
    if (loading || events.length === 0) return
    initialFocusRestoreRef.current = true
    if (focusEventId || focusTs || selectedEvent) return
    try {
      const id = readSelectedEventId()
      if (!id) return
      const evt = eventsMapRef.current.get(id)
      if (evt) reopen.current(evt); else setRestoreFocusId(id)
    } catch { /* ignore */ }
  }, [loading, events, focusEventId, focusTs, selectedEvent, eventsMapRef, setRestoreFocusId])
  // Back from another page, which may have changed the selected event: the
  // Activity Reader writes the same id (Spec 069 FR-006). An explicit focus
  // still wins, as it does on mount.
  const wasActiveRef = useRef(active)
  useEffect(() => {
    const returning = active && !wasActiveRef.current
    wasActiveRef.current = active
    if (!returning || focusEventId || focusTs) return
    const id = readSelectedEventId()
    if (!id || id === selectedRef.current?.id) return
    const evt = eventsMapRef.current.get(id)
    if (evt) reopen.current(evt); else setRestoreFocusId(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])
}
