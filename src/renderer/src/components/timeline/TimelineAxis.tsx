import { formatTime } from '../../lib/time'
import { axisLabel } from '../../lib/timelineDomain'
import { tickLabelAlign, type placeRulerMarkers } from '../../lib/timelineTimeMap'

/** #179: the Timeline's time axis, with the standard ruler's focus and
 *  [Latest] markers. Clipped: nothing on the axis may widen the track past
 *  the track width, or 100% scrolls. The end labels align inward
 *  (tickLabelAlign). */
export function TimelineAxis({ ticks, toX, trackW, height, standard, timeSpan, markers, focusTs, latestTs, onLatest, t }: {
  ticks: number[]
  toX: (ts: number) => number
  trackW: number
  height: number
  /** The standard ruler: one row, and the two markers. */
  standard: boolean
  timeSpan: number
  markers: ReturnType<typeof placeRulerMarkers>
  focusTs: number | null
  latestTs: number | null
  /** The [Latest] chip: back to following the newest row. */
  onLatest: () => void
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  return (
    <div className="border-b border-redlog-border/60 relative bg-redlog-bg/30 overflow-hidden" style={{ height }}>
      {ticks.map((ts, i) => {
        const align = tickLabelAlign(toX(ts), trackW)
        return (
        <span
          key={ts}
          data-testid="timeline-axis-label"
          data-align={align}
          // The end labels hang inward from their tick (tickLabelAlign)
          // and keep 4px off the pane's edge, where the axis clips.
          className={`absolute whitespace-nowrap text-xs text-redlog-text-faint font-mono tabular-nums ${
            align === 'center' ? '-translate-x-1/2' : align === 'end' ? '-translate-x-full pr-1' : 'pl-1'
          }`}
          style={{ left: toX(ts), top: standard ? 2 : 6 }}
        >
          {/* v0.11.4 (AUDIT V6): a multi-day engagement showed several
              identical "09:11" ticks with nothing to separate them. Once
              the span crosses a day, the first tick and every tick that
              lands on a new date carry the date too. */}
          {axisLabel(ts, i, ticks, timeSpan)}
        </span>
        )
      })}
      {/* The ruler's markers. The wrapper ignores the pointer so a
          pan or a double-click starting here reaches the track; only
          the [Latest] chip is a target. */}
      {standard && (
        <div className="absolute inset-0 pointer-events-none">
          {markers.focus && focusTs !== null && (
            <span
              data-testid="timeline-marker-focus"
              data-timeline-marker
              className={`absolute h-3.5 px-1 flex items-center whitespace-nowrap font-mono tabular-nums text-xs leading-none text-redlog-text border-redlog-accent ${
                markers.focus.align === 'start' ? 'border-l-2' : 'border-r-2 -translate-x-full'
              }`}
              style={{ left: markers.focus.x, top: 20 }}
            >
              {formatTime(focusTs, { seconds: true })} {t('timeline.marker.focus')}
            </span>
          )}
          {markers.latest && latestTs !== null && (
            <button
              type="button"
              data-testid="timeline-marker-latest"
              data-timeline-marker
              onClick={onLatest}
              // The chip draws 14px tall; the ::after reaches 13px up
              // (never down, where the axis clips and the dots sit),
              // for a 27 CSS px target.
              className={`absolute h-3.5 px-1 flex items-center whitespace-nowrap font-mono tabular-nums text-xs leading-none text-redlog-text-dim hover:text-redlog-text pointer-events-auto cursor-pointer border-redlog-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-redlog-text-dim after:absolute after:inset-x-0 after:bottom-0 after:-top-[13px] ${
                markers.latest.align === 'start' ? 'border-l' : 'border-r -translate-x-full'
              }`}
              style={{ left: markers.latest.x, top: 20 + markers.latest.row * 14 }}
            >
              {formatTime(latestTs, { seconds: true })} {t('timeline.marker.latest')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
