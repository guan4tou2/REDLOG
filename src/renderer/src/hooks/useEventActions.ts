import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { RedLogEvent } from '../../../core/db/events'
import type { EventFilter } from '../../../core/db/event-queries'
import { toast } from '../components/Toast'
import type { AmendableValues } from '../lib/markerFold'
import type { RowBuffer } from '../lib/timelineRowBuffer'

// A switch rather than a code→key lookup table, so every key appears inside a
// literal t() call: test/i18n-keys.test.ts can only see those, and a table of
// key STRINGS would leave all four unchecked — which is exactly how a key that
// renders as `marker.amendErr.notFound` to the operator gets shipped.
function amendErrorWhy(code: string, t: (k: string) => string): string | undefined {
  switch (code) {
    case 'not-found': return t('marker.amendErr.notFound')
    case 'not-a-marker': return t('marker.amendErr.notAMarker')
    case 'invalid-changes': return t('marker.amendErr.invalidChanges')
    case 'no-active-project': return t('marker.amendErr.noActiveProject')
    default: return undefined
  }
}

/** #179: what the Timeline's detail pane asks of the record: amend a marker,
 *  open the row a correction names, and set an event's do-not-export flag. */
export function useEventActions({
  t, eventsMapRef, eventFilterRef, activeNow, selectedRef, rowBuffer, setEvents, scrollToEvent,
  setOutsideFilter, setDeliveryRevision, setExclusionStatus, open
}: {
  t: (key: string, vars?: Record<string, string | number>) => string
  eventsMapRef: MutableRefObject<Map<string, RedLogEvent>>
  eventFilterRef: MutableRefObject<EventFilter>
  /** False once the panel is hidden: a late reply then changes nothing. */
  activeNow: MutableRefObject<boolean>
  selectedRef: MutableRefObject<RedLogEvent | null>
  rowBuffer: RowBuffer
  setEvents: (rows: RedLogEvent[]) => void
  scrollToEvent: (evt: RedLogEvent) => void
  setOutsideFilter: (outside: boolean) => void
  setDeliveryRevision: Dispatch<SetStateAction<number>>
  setExclusionStatus: (status: { excluded: boolean; ruleLocked: boolean; automatic?: boolean }) => void
  /** Select an event and open its body. */
  open: (evt: RedLogEvent) => void
}) {
  // Write a correction. No confirm dialog and no undo toast: the spec makes
  // this first-level with no undo, because an undo that quietly removed the
  // amendment would be an edit wearing another name. Amend again instead.
  const handleAmend = useCallback(async (markerId: string, changes: Partial<AmendableValues>) => {
    const res = await window.redlog.marker.amend(markerId, changes)
    if (res?.ok) {
      toast(t('marker.amendSaved'), 'success')
      return
    }
    // §9: what happened, why, one action — never the raw error as the headline.
    const why = amendErrorWhy(res?.error ?? 'invalid-changes', t)
    toast(t('marker.amendFailed'), {
      type: 'error',
      why,
      detail: res && 'detail' in res ? res.detail : undefined,
      action: { label: t('marker.amendRetry'), onClick: () => void handleAmend(markerId, changes) }
    })
  }, [t])

  // A marker is almost always older than the correction that names it, and the
  // panel pages newest-first 200 rows at a time — so the row this amendment
  // revises is usually not loaded. Fetch it by id rather than telling the
  // operator the chain is broken.
  const resolveReferencedEvent = useCallback(async (eventId: string) => {
    const known = eventsMapRef.current.get(eventId)
    if (known) { open(known); scrollToEvent(known); return }
    try {
      const [fetched] = (await window.redlog.events.getById([eventId])) ?? []
      // Hidden meanwhile: the page now shown owns the selected event.
      if (!fetched || !activeNow.current) return
      // A referenced row the shared filter excludes (an amended marker older
      // than the time range, say) opens in the detail panel but is never
      // drawn: the track holds admitted rows only (spec 038 FR-004).
      const admitted = await window.redlog.events.matchIds({
        ids: [fetched.id], filter: eventFilterRef.current, excludeHousekeeping: true
      })
      if (!activeNow.current) return
      open(fetched)
      if (!admitted.includes(fetched.id)) { setOutsideFilter(true); return }
      rowBuffer.add([fetched])
      setEvents(rowBuffer.rows())
      requestAnimationFrame(() => scrollToEvent(fetched))
    } catch (err) {
      toast(t('timeline.referenceFailed'), {
        type: 'error',
        detail: err instanceof Error ? err.message : String(err),
        action: { label: t('common.retry'), onClick: () => { void resolveReferencedEvent(eventId) } }
      })
    }
  }, [eventsMapRef, eventFilterRef, activeNow, rowBuffer, setEvents, setOutsideFilter, open, scrollToEvent, t])

  // The do-not-export switch moves only on the written value; null is a refusal.
  const toggleDoNotExport = useCallback((id: string, excluded: boolean): void => {
    const failed = (detail?: string): void => { toast(t('timeline.doNotExportFailed'), { type: 'error', detail }) }
    window.redlog.delivery.setExcluded(id, excluded)
      .then((v) => {
        if (v === null) { failed(); return }
        setDeliveryRevision(revision => revision + 1)
        return window.redlog.delivery.exclusionStatus(id).then(status => {
          if (selectedRef.current?.id === id) setExclusionStatus(status)
        })
      })
      .catch((err: unknown) => failed(err instanceof Error ? err.message : String(err)))
  }, [selectedRef, setDeliveryRevision, setExclusionStatus, t])

  return { handleAmend, resolveReferencedEvent, toggleDoNotExport }
}
