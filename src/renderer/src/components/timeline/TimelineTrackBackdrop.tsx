import type { RedLogEvent } from '../../../../core/db/events'
import { formatTime } from '../../lib/time'
import { displayTs, SESSION_BAND_LABEL_COLOR } from '../../lib/timelineDomain'
import { formatGap } from '../../lib/timelineEvents'
import type { SessionBand } from '../../lib/timelineSessionBands'
import type { TimeMap } from '../../lib/timelineTimeMap'
import { NowLine } from './TimelineClock'

/** #179: what the track draws under the event markers: row stripes, tick
 *  lines, session and pause bands, compressed-gap breaks, the current-time
 *  line and the broken-chain band. None of it is a target except a pause
 *  band's title. */
export function TimelineTrackBackdrop({ rowCount, laneH, height, trackW, ticks, toX, sessionBands, gaps, gapPx, timeStart, timeEnd, running, brokenAt, t }: {
  rowCount: number
  laneH: number
  height: number
  trackW: number
  ticks: number[]
  toX: (ts: number) => number
  sessionBands: SessionBand[]
  /** The compressed stretches; empty when the axis is proportional. */
  gaps: TimeMap['gaps']
  gapPx: number
  timeStart: number
  timeEnd: number
  /** The current-time line moves only while the panel is shown. */
  running: boolean
  /** The first row after the chain broke; everything later is tinted. */
  brokenAt: RedLogEvent | null
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  return (
    <>
    {Array.from({ length: rowCount }, (_, i) => (
      <div
        key={i}
        className="absolute w-full border-b border-redlog-border/30"
        style={{
          top: i * laneH,
          height: laneH,
          backgroundColor: i % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.008)'
        }}
      />
    ))}
    {ticks.map((ts) => (
      <div
        key={ts}
        className="absolute top-0 border-l border-redlog-border/25"
        style={{ left: toX(ts), height: height }}
      />
    ))}
    {/* v0.6.91 S3: session boundary bands. Rendered before the
        current-time line and the broken-chain band so those
        stronger overlays win. A pause is drawn in the warning
        colour with a hatch (shape, not colour alone), always
        names its start and end in its `title`, and on its label
        when there is room; terminal bands are a flat tint. */}
    {sessionBands.map((b) => {
      const w = Math.max(0, b.x1 - b.x0)
      if (w <= 0) return null
      const paused = b.kind === 'paused'
      const range = !paused ? b.label : b.open
        ? t('timeline.boundaries.pausedSince', { from: formatTime(b.from, { seconds: true }) })
        : t('timeline.boundaries.pausedRange', { from: formatTime(b.from, { seconds: true }), to: formatTime(b.to, { seconds: true }) })
      const label = paused && w >= 150 ? range : b.label
      const bg = paused
        ? `repeating-linear-gradient(45deg, ${SESSION_BAND_LABEL_COLOR.paused}2e 0 6px, transparent 6px 12px)`
        : 'rgba(99, 102, 241, 0.02)'
      const border = paused ? `${SESSION_BAND_LABEL_COLOR.paused}8c` : 'rgba(99,102,241,0.30)'
      return (
        <div
          key={b.id}
          data-testid={paused ? 'timeline-paused-band' : undefined}
          title={paused ? range : undefined}
          // A pause's `title` needs the pointer; a press on it
          // still pans the track (the pan reads `closest`).
          className={`absolute top-0 ${paused ? '' : 'pointer-events-none'}`}
          style={{ left: b.x0, width: w, height: height }}
        >
          <div className="absolute inset-0" style={{ background: bg }} />
          <div className="absolute inset-y-0 left-0 border-l border-dashed" style={{ borderColor: border }} />
          <div className="absolute inset-y-0 right-0 border-l border-dashed" style={{ borderColor: border }} />
          {/* v0.11.7 (V11): stagger by row so concurrent sessions
              don't stack their labels, and drop the label entirely
              when the band is too narrow to hold it — a 60px label
              bleeding out of a 4px band is worse than none. */}
          {w >= 34 && (
            <span
              className="absolute text-xs font-mono px-1 rounded-b bg-redlog-surface/80 whitespace-nowrap"
              style={{ left: 2, top: b.row * 12, color: paused ? SESSION_BAND_LABEL_COLOR.paused : SESSION_BAND_LABEL_COLOR.session }}
            >{label}</span>
          )}
        </div>
      )
    })}
      {/* v0.11.6 (V7): compressed stretches get a visible break —
          a hatched band and a duration label. A discontinuity the
          operator can't see is worse than the wasted space it
          replaced, because every later reading of the axis would
          be silently wrong. */}
      {gaps.map((g) => (
        <div
          key={g.from}
          className="absolute top-0 border-x border-dashed border-redlog-border/50"
          style={{
            left: g.x, width: gapPx, height: height,
            background: 'repeating-linear-gradient(45deg, rgba(120,120,130,0.10) 0 4px, transparent 4px 8px)'
          }}
          title={t('timeline.gapSkipped', { d: formatGap(g.to - g.from) })}
        >
          <span className="absolute -top-0.5 left-1/2 -translate-x-1/2 text-xs text-redlog-text-dim font-mono whitespace-nowrap">
            ⋯{formatGap(g.to - g.from)}
          </span>
        </div>
      ))}
    {/* Current time line */}
    <NowLine timeStart={timeStart} timeEnd={timeEnd} toX={toX} height={height} running={running} />
    {/* v0.6.89.5 feature 5: red-tinted band behind every event
        that landed AFTER the broken-chain event. Rendered before
        the dots so it sits underneath but above the lane
        background. */}
    {brokenAt && (() => {
      const x0 = toX(displayTs(brokenAt))
      return (
        <div
          className="absolute top-0 bg-redlog-danger/5 border-l border-redlog-danger/30 pointer-events-none"
          style={{ left: x0, width: Math.max(0, trackW - x0), height }}
        />
      )
    })()}
    </>
  )
}
