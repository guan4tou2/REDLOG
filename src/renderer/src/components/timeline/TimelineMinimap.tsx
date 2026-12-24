import { useCallback, useMemo, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react'
import { useI18n } from '../../i18n'
import { formatDateTime, formatTime } from '../../lib/time'
import { computeBins, densestRun } from '../../lib/timelineTimeMap'
import { binRange, densityAreaPath, dragMinimapWindow, peakBin, type MinimapWindow, type WindowGrip } from '../../lib/minimapWindow'

/** #179: the density minimap under the Timeline toolbar, with its two
 * gestures (drag across the strip to zoom, drag the 重點視窗 to pan or
 * resize). It owns the gesture state; the track's zoom, scroll and view stay
 * with the Timeline and arrive as props. */
export interface TimelineMinimapProps {
  trackStamps: readonly number[]
  timeStart: number
  timeEnd: number
  hasMore: boolean
  projectEnds: { first: number; last: number } | null
  view: { left: number; width: number }
  trackW: number
  baseTrackW: number
  zoom: number
  minZoom: number
  maxZoomRef: RefObject<number>
  scrollRef: RefObject<HTMLDivElement | null>
  fromX: (px: number) => number
  updateView: () => void
  pendingView: MutableRefObject<{ t0: number } | { frac: number } | null>
  setZoom: Dispatch<SetStateAction<number>>
  /** Runs when either gesture starts (the Timeline closes its cluster popover). */
  onGesture: () => void
}

export function TimelineMinimap({
  trackStamps, timeStart, timeEnd, hasMore, projectEnds, view, trackW, baseTrackW, zoom, minZoom,
  maxZoomRef, scrollRef, fromX, updateView, pendingView, setZoom, onGesture
}: TimelineMinimapProps): JSX.Element {
  const { t } = useI18n()
  const [drag, setDrag] = useState<{ x0: number; x1: number; w: number } | null>(null)
  // Where to put the view once a zoom from the minimap has re-rendered: a time
  // for a drag-to-zoom across the strip, a track fraction for a resized 重點視窗.
  // A 重點視窗 resize in progress. The zoom lands on release; until then this is
  // the outline the operator is dragging.
  const [winDrag, setWinDrag] = useState<MinimapWindow | null>(null)
  // Density minimap: event counts over the full range, binned into fixed cells.
  const bins = useMemo(() => computeBins(trackStamps, timeStart, timeEnd), [trackStamps, timeStart, timeEnd])
  const dense = useMemo(() => densestRun(bins, timeStart, timeEnd), [bins, timeStart, timeEnd])
  const denseBins = useMemo(
    () => (dense ? binRange(dense.start, dense.end, timeStart, timeEnd, bins.N) : null),
    [dense, timeStart, timeEnd, bins.N]
  )
  const densestLabel = dense
    ? t(hasMore ? 'timeline.densestLoaded' : 'timeline.densest', {
      // HH:MM, as the prototype; a stretch inside one minute would read
      // "15:46 ~ 15:46", so it gets seconds instead.
      ...(formatTime(dense.start) === formatTime(dense.end)
        ? { from: formatTime(dense.start, { seconds: true }), to: formatTime(dense.end, { seconds: true }) }
        : { from: formatTime(dense.start), to: formatTime(dense.end) })
    })
    : ''

  // Drag across the minimap to zoom the main view to that window; click to jump.
  const onMinimapDown = useCallback((e: React.MouseEvent) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const w = rect.width
    const clamp = (v: number): number => Math.max(0, Math.min(v, w))
    const startX = clamp(e.clientX - rect.left)
    onGesture()
    const onMove = (me: MouseEvent): void => setDrag({ x0: startX, x1: clamp(me.clientX - rect.left), w })
    const onUp = (ue: MouseEvent): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      setDrag(null)
      const el = scrollRef.current
      if (!el) return
      const endX = clamp(ue.clientX - rect.left)
      const span = (timeEnd - timeStart) || 1
      if (Math.abs(endX - startX) > 4) {
        const f0 = Math.min(startX, endX) / w
        const frac = Math.max(0.01, Math.abs(endX - startX) / w)
        pendingView.current = { t0: timeStart + f0 * span }
        setZoom(Math.max(minZoom, Math.min(maxZoomRef.current, el.clientWidth / (baseTrackW * frac))))
      } else {
        const t = fromX((startX / w) * trackW)
        el.scrollLeft = Math.max(0, Math.min(((t - timeStart) / span) * trackW - el.clientWidth / 2, trackW - el.clientWidth))
        updateView()
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    setDrag({ x0: startX, x1: startX, w })
  }, [timeStart, timeEnd, trackW, baseTrackW, minZoom, maxZoomRef, scrollRef, fromX, updateView, pendingView, setZoom, onGesture])

  // 重點視窗: the viewport frame on the minimap is a handle, not just a readout.
  // Dragging its body pans the track live; dragging a grip resizes it, and the
  // zoom that fits the new width lands on release (re-zooming on every mouse
  // move would re-layout the whole track per frame). It works in track
  // fractions, the same units the frame is drawn in.
  const onWindowDown = useCallback((grip: WindowGrip, e: React.MouseEvent) => {
    if (e.button !== 0) return
    // The strip under the window drags-to-zoom; this gesture is the window's.
    e.stopPropagation()
    e.preventDefault()
    const strip = (e.currentTarget as HTMLElement).closest('[data-testid="timeline-minimap"]') as HTMLElement | null
    const el = scrollRef.current
    if (!strip || !el || trackW <= 0) return
    const w = strip.getBoundingClientRect().width || 1
    const startX = e.clientX
    const start: MinimapWindow = { left: view.left / 100, width: Math.min(1, view.width / 100) }
    // The narrowest window the zoom limit can show.
    const minWidth = Math.min(1, el.clientWidth / (baseTrackW * maxZoomRef.current))
    onGesture()
    let last = start
    const onMove = (me: MouseEvent): void => {
      last = dragMinimapWindow(start, grip, (me.clientX - startX) / w, minWidth)
      if (grip === 'move') {
        el.scrollLeft = last.left * trackW
        updateView()
      } else {
        setWinDrag(last)
      }
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (grip === 'move') return
      setWinDrag(null)
      if (Math.abs(last.width - start.width) < 1e-4 && Math.abs(last.left - start.left) < 1e-4) return
      const next = Math.max(minZoom, Math.min(maxZoomRef.current, el.clientWidth / (baseTrackW * Math.max(last.width, 1e-4))))
      if (Math.abs(next - zoom) < 1e-6) {
        // Same zoom (already at a limit): nothing re-renders to place the view.
        el.scrollLeft = last.left * trackW
        updateView()
        return
      }
      pendingView.current = { frac: last.left }
      setZoom(next)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [trackW, view.left, view.width, baseTrackW, zoom, minZoom, maxZoomRef, scrollRef, updateView, pendingView, setZoom, onGesture])

  // Density minimap. Drag to zoom to a window, click to jump; the bright
  // frame marks the current viewport.
  // It is an overview of what is LOADED, not of the engagement — the bins
  // are built from the paged set, and the pager fetches backwards from
  // the newest row. So while `hasMore` is true, the emptiness at the left
  // edge is the page boundary, not silence in the record. This strip's
  // one irreplaceable job is showing gaps, and it was drawing a gap that
  // was really an unread page: the operator could not tell "nothing
  // happened here" from "not fetched yet", on the one surface that
  // exists to answer exactly that. It now says which it is: a labelled
  // 未載入 segment before the strip (dashed, in the warning colour; its
  // width is not to scale, because how much is unread is not known
  // here), and the project's first and last times under both ends. The
  // caption row that used to sit above the strip repeated the ruler's
  // span and was removed (2026-11-14).
  return (
    <div className="shrink-0 border-b border-redlog-border/80 bg-redlog-bg/40 px-1 pt-0.5">
      <div className="flex gap-1">
      {hasMore && (
        <span
          data-testid="minimap-unloaded"
          className="h-8 shrink-0 flex items-center px-1.5 rounded border border-dashed border-redlog-warn/60 text-xs text-redlog-warn whitespace-nowrap"
        >{t('timeline.minimap.unloaded')}</span>
      )}
      <div
        data-testid="timeline-minimap"
        className="relative flex-1 min-w-0 h-8 cursor-crosshair select-none overflow-hidden"
        onMouseDown={onMinimapDown}
        title={t('timeline.minimapHint')}
      >
        <svg
          className="absolute inset-x-0 bottom-0 h-7 w-full pointer-events-none"
          viewBox="0 0 800 28"
          preserveAspectRatio="none"
          aria-hidden
        >
          <path data-testid="minimap-area" className="text-redlog-cyan/30" fill="currentColor" d={densityAreaPath(bins.counts, bins.max, 800, 28)} />
          {denseBins && (
            <>
              <path data-testid="minimap-dense-area" className="text-redlog-cyan/70" fill="currentColor" d={densityAreaPath(bins.counts, bins.max, 800, 28, denseBins)} />
              <line
                className="text-redlog-danger"
                stroke="currentColor"
                strokeDasharray="2,2"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
                x1={((peakBin(bins.counts, denseBins) + 0.5) / bins.N) * 800}
                x2={((peakBin(bins.counts, denseBins) + 0.5) / bins.N) * 800}
                y1="0"
                y2="28"
              />
            </>
          )}
        </svg>
        {/* The densest stretch is named on the highlight itself, not in a
            caption row: hover reads it, and assistive technology gets it as
            the highlight's name. Drawn under the window, and a press on it
            still reaches the strip's drag-to-zoom. */}
        {dense && denseBins && (
          <div
            data-testid="minimap-densest"
            role="img"
            aria-label={densestLabel}
            title={densestLabel}
            className="absolute inset-y-0"
            style={{ left: `${(denseBins[0] / bins.N) * 100}%`, width: `${((denseBins[1] - denseBins[0] + 1) / bins.N) * 100}%` }}
          />
        )}
        {/* 重點視窗 — the viewport. Body pans, grips resize (onWindowDown). */}
        <div
          data-testid="minimap-window"
          className="absolute inset-y-0 flex items-center justify-between rounded border border-redlog-cyan/60 bg-redlog-elevated/50 cursor-move"
          style={{ left: `${view.left}%`, width: `${Math.max(1, view.width)}%` }}
          onMouseDown={(e) => onWindowDown('move', e)}
          role="group"
          aria-label={t('timeline.minimap.window')}
          title={t('timeline.minimap.windowHint')}
        >
          {/* The grips draw 8px wide; the ::after takes the grab past 27
              CSS px. A wide frame reaches inward 19px, which is all that is
              left at the strip's edge (the outside is clipped there, and
              the whole-span view sits on both edges); a narrow frame reaches
              only outward, so its body can still be grabbed to pan. */}
          <span
            data-testid="minimap-window-start"
            className={`relative h-full w-2 shrink-0 flex items-center justify-center cursor-ew-resize after:absolute after:inset-y-0 ${view.width >= 25 ? 'after:-left-[10px] after:-right-[19px]' : 'after:right-0 after:-left-[19px]'}`}
            onMouseDown={(e) => onWindowDown('start', e)}
          ><span className="w-1 h-4 rounded-full bg-redlog-cyan" /></span>
          <span
            data-testid="minimap-window-end"
            className={`relative h-full w-2 shrink-0 flex items-center justify-center cursor-ew-resize after:absolute after:inset-y-0 ${view.width >= 25 ? 'after:-left-[19px] after:-right-[10px]' : 'after:left-0 after:-right-[19px]'}`}
            onMouseDown={(e) => onWindowDown('end', e)}
          ><span className="w-1 h-4 rounded-full bg-redlog-cyan" /></span>
        </div>
        {winDrag && (
          <div
            data-testid="minimap-window-preview"
            className="absolute inset-y-0 border border-dashed border-redlog-text/60 bg-white/10 pointer-events-none"
            style={{ left: `${winDrag.left * 100}%`, width: `${winDrag.width * 100}%` }}
          />
        )}
        {drag && (
          <div
            className="absolute inset-y-0 bg-white/15 border border-white/50 pointer-events-none"
            style={{ left: `${(Math.min(drag.x0, drag.x1) / drag.w) * 100}%`, width: `${(Math.abs(drag.x1 - drag.x0) / drag.w) * 100}%` }}
          />
        )}
      </div>
      </div>
      {projectEnds && (
        <div data-testid="minimap-ends" className="flex justify-between gap-2 px-0.5 text-xs font-mono tabular-nums text-redlog-text-faint">
          <span>{formatDateTime(projectEnds.first, { seconds: false })}</span>
          <span>{formatDateTime(projectEnds.last, { seconds: false })}</span>
        </div>
      )}
    </div>
  )
}
