import { useEffect, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react'
import type { RedLogEvent } from '../../../core/db/events'
import { escapeBelongsAbove } from '../lib/escapeLayer'
import { STANDARD_ROW } from '../lib/timelineFilters'
import { displayTs, toLane, type LaneId, type PluginEventType } from '../lib/timelineDomain'
import type { TimelineInterval } from '../lib/timelineIntervals'
import { KEY_OWNING_CONTROLS, resolveTimelineKey } from '../lib/timelineKeys'
import type { TimelineMode } from '../lib/timelineMode'
import { nextSelection } from '../lib/timelineSelection'

/** What the Timeline's keys read and change. Read at the keypress, so the
 *  listener is bound once per activation rather than on every change. */
export interface TimelineKeyContext {
  selectedEvent: RedLogEvent | null
  detailOpen: boolean
  showHelp: boolean
  focusAnchorId: string | null
  searchInputRef: RefObject<HTMLInputElement | null>
  setShowHelp: Dispatch<SetStateAction<boolean>>
  focusStore: { setAnchor(id: string | null): void; toggle(id: string): void }
  setDetailOpen: Dispatch<SetStateAction<boolean>>
  setShowJson: Dispatch<SetStateAction<boolean>>
  setSelectedEvent: (e: RedLogEvent | null) => void
  onOpenInActivity?: (eventId: string, ts: number) => void
  timelineMode: TimelineMode
  intervalSet: { byMemberId: ReadonlyMap<string, TimelineInterval> }
  eventsMapRef: MutableRefObject<Map<string, RedLogEvent>>
  standardTrack: RedLogEvent[]
  events: RedLogEvent[]
  listHiddenLanes: ReadonlySet<LaneId>
  pluginTypes: PluginEventType[]
  visibleRows: string[]
  rowKeyOf: (lane: LaneId) => string
  restoreTrackFocus: MutableRefObject<boolean>
  scrollRef: RefObject<HTMLDivElement | null>
  toX: (ts: number) => number
  TRACK_W: number
  laneScrollRef: RefObject<HTMLDivElement | null>
  rowOf: ReadonlyMap<string, number>
  axisH: number
  laneH: number
  updateView: () => void
  pendingZoomAnchor: MutableRefObject<{ frac: number; cursorX: number } | null>
  setZoom: Dispatch<SetStateAction<number>>
  maxZoomRef: MutableRefObject<number>
  MIN_ZOOM: number
  /** Anchor for `f` when nothing is selected: the last-hovered dot. */
  hoveredEventRef: MutableRefObject<RedLogEvent | null>
}

/** #179: the Timeline's window keydown listener. One listener for every
 *  shortcut; resolveTimelineKey (pure, test/timeline-keys.test.ts) decides
 *  which action a key is, with a modal first, then focus mode, then the
 *  detail panel, so one Escape peels one layer. */
export function useTimelineKeys(active: boolean, context: TimelineKeyContext): void {
  const ctx = useRef(context)
  ctx.current = context
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent): void => {
      const {
        selectedEvent, detailOpen, showHelp, focusAnchorId, searchInputRef, setShowHelp, focusStore, setDetailOpen, setShowJson, setSelectedEvent, onOpenInActivity, timelineMode, intervalSet, eventsMapRef, standardTrack, events, listHiddenLanes, pluginTypes, visibleRows, rowKeyOf, restoreTrackFocus, scrollRef, toX, TRACK_W, laneScrollRef, rowOf, axisH, laneH, updateView, pendingZoomAnchor, setZoom, maxZoomRef, MIN_ZOOM, hoveredEventRef
      } = ctx.current
      if (e.key === 'Escape' && escapeBelongsAbove(e)) return
      const el = e.target as HTMLElement | null
      const tag = el?.tagName?.toLowerCase()
      const inField = tag === 'input' || tag === 'textarea' || !!el?.isContentEditable
      const action = resolveTimelineKey(e, {
        inField,
        ownsKeys: !!el?.matches?.(KEY_OWNING_CONTROLS),
        hasDetail: detailOpen && !!selectedEvent,
        helpOpen: showHelp,
        focusActive: focusAnchorId !== null,
        hasSelection: !!selectedEvent
      })
      if (action === 'none') return
      switch (action) {
        case 'focus-filter':
          e.preventDefault()
          searchInputRef.current?.focus()
          searchInputRef.current?.select()
          break
        case 'toggle-help':
          e.preventDefault()
          setShowHelp((s) => !s)
          break
        case 'close-help':
          e.preventDefault()
          setShowHelp(false)
          break
        case 'exit-focus':
          focusStore.setAnchor(null)
          break
        case 'close-detail':
          setDetailOpen(false)
          setShowJson(false)
          break
        case 'clear-selection':
          setSelectedEvent(null)
          break
        case 'toggle-detail':
          // Enter on a focused control belongs to that control: the dots and
          // cards open the body themselves, the bar's buttons just act.
          if (el?.closest('button, a, select, summary, [role="button"]')) return
          e.preventDefault()
          setDetailOpen((v) => !v)
          break
        case 'open-activity':
          // The bar's 在活動紀錄開啟, from the keyboard.
          if (!selectedEvent || !onOpenInActivity) return
          e.preventDefault()
          onOpenInActivity(selectedEvent.id, selectedEvent.timestamp)
          break
        case 'nav-prev':
        case 'nav-next':
        case 'nav-lane-prev':
        case 'nav-lane-next':
        case 'nav-lane-up':
        case 'nav-lane-down':
        case 'nav-state-prev':
        case 'nav-state-next':
        case 'nav-first':
        case 'nav-last': {
          e.preventDefault()
          const anchorId = timelineMode === 'standard' && selectedEvent ? intervalSet.byMemberId.get(selectedEvent.id)?.anchorId : undefined
          const current = anchorId ? eventsMapRef.current.get(anchorId) ?? selectedEvent : selectedEvent
          const next = nextSelection<string>(action, current, {
            events: timelineMode === 'standard'
              ? standardTrack.filter((ev) => { const iv = intervalSet.byMemberId.get(ev.id); return !iv || iv.anchorId === ev.id }) : events,
            hiddenLanes: listHiddenLanes,
            pluginTypes,
            laneOrder: visibleRows,
            laneOf: (ev) => timelineMode === 'standard'
              ? intervalSet.byMemberId.get(ev.id)?.trackKey ?? STANDARD_ROW
              : rowKeyOf(toLane(ev.agentType, ev.data?.subtype as string | undefined, pluginTypes)),
            tsOf: displayTs
          })
          if (next) {
            restoreTrackFocus.current = timelineMode === 'standard' && !!scrollRef.current?.contains(document.activeElement)
            setSelectedEvent(next)
            // Walking off the visible window follows the selection.
            const scroller = scrollRef.current
            if (scroller) {
              const x = toX(displayTs(next))
              if (x < scroller.scrollLeft + 8 || x > scroller.scrollLeft + scroller.clientWidth - 8) {
                scroller.scrollLeft = Math.max(0, Math.min(x - scroller.clientWidth / 2, TRACK_W - scroller.clientWidth))
              }
            }
            if (timelineMode === 'standard') {
              const outer = laneScrollRef.current
              const key = intervalSet.byMemberId.get(next.id)?.trackKey ?? STANDARD_ROW
              const row = rowOf.get(key) ?? 0
              const top = axisH + row * laneH
              if (outer && (top < outer.scrollTop || top + laneH > outer.scrollTop + outer.clientHeight)) {
                outer.scrollTop = Math.max(0, top + laneH - outer.clientHeight)
                if (top < outer.scrollTop) outer.scrollTop = top
              }
            }
            updateView()
          }
          break
        }
        case 'zoom-in':
        case 'zoom-out':
        case 'zoom-reset': {
          e.preventDefault()
          // Anchored on the selected event, not the viewport centre (§6): the
          // thing the operator is looking at is the thing that should hold
          // still. With nothing selected, fall back to the centre.
          const el = scrollRef.current
          if (el) {
            const anchorX = selectedEvent
              ? toX(displayTs(selectedEvent)) - el.scrollLeft
              : el.clientWidth / 2
            pendingZoomAnchor.current = {
              frac: (el.scrollLeft + anchorX) / TRACK_W,
              cursorX: anchorX
            }
          }
          setZoom((prev) => action === 'zoom-reset'
            ? 1
            : Math.min(maxZoomRef.current, Math.max(MIN_ZOOM, prev * (action === 'zoom-in' ? 1.4 : 1 / 1.4))))
          break
        }
        case 'toggle-focus': {
          // toggle off if `f` is pressed again on the same anchor.
          const anchor = selectedEvent ?? hoveredEventRef.current
          if (!anchor) return
          e.preventDefault()
          focusStore.toggle(anchor.id)
          break
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])
}
