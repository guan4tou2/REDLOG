import type { MutableRefObject } from 'react'
import type { RedLogEvent } from '../../../../core/db/events'
import { COUNT_BADGE, IO_MARK_COLOR, LANE_COLORS, ioMark, type DotShape } from '../../lib/timelineDomain'
import type { TimelineCluster } from '../../lib/timelineGeometry'
import { DeliveryExcludedIcon } from '../DeliveryExcludedIcon'

/** #179: one mark on the track: a single event's dot, or a counted cluster.
 *  A real button (v0.11.6 AUDIT V9), with a roving tab stop, so the track is
 *  reachable by keyboard. Its size, dimming and words are worked out by the
 *  Timeline, which knows the selection, the filter and the focus chain. */
export function TimelineMarker({ c, single, selected, tabStop, dimmed, label, title, hit, dot, marks, indent, inChain, chainRingColor, excluded, badge, hoveredRef, didPan, onOpenCluster, onPick, onOpen }: {
  c: TimelineCluster
  single: boolean
  selected: boolean
  tabStop: boolean
  /** Outside the focus chain or the query box's matches: faded and inert. */
  dimmed: boolean
  /** The accessible name. */
  label: string
  title: string
  /** The square hit area's height; its width is the cluster's `hitW`. */
  hit: number
  /** The visible dot's (or count badge's) height. */
  dot: number
  marks: { shape: DotShape; scale: number }
  indent: number
  inChain: boolean
  chainRingColor: string
  excluded: boolean
  /** The first badge's icon, on a single dot. */
  badge?: string
  hoveredRef: MutableRefObject<RedLogEvent | null>
  /** A press that panned the track is not a click. */
  didPan: MutableRefObject<boolean>
  onOpenCluster: () => void
  onPick: (evt: RedLogEvent, detail: number) => void
  onOpen: (evt: RedLogEvent, how: 'dblclick' | 'key') => void
}): JSX.Element {
  const evt = c.events[0]
  return (
      <button
        type="button"
        data-timeline-event
        tabIndex={tabStop ? 0 : -1}
        aria-label={label}
        aria-disabled={dimmed || undefined}
        aria-pressed={selected || undefined}
        className="absolute cursor-pointer flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 rounded"
        style={{
          left: c.x - c.hitW / 2 + indent,
          top: c.y - hit / 2,
          width: c.hitW,
          height: hit,
          // A dot may sit over a badge's padding (never its
          // number) and is drawn above it, shape intact.
          zIndex: selected ? 10 : single ? 3 : 2,
          opacity: dimmed ? 0.15 : 1,
          // v0.11.4 (AUDIT V10): a filtered-out dot was still
          // clickable — it only lost opacity, keeping its full
          // hit box. Clicking "nothing" and getting a detail
          // panel for an event the filter had just excluded read
          // as the filter being broken.
          pointerEvents: dimmed ? 'none' : undefined,
          transition: 'opacity 120ms ease'
        }}
        title={title}
        onMouseEnter={() => { if (single) hoveredRef.current = evt }}
        onMouseLeave={() => { if (single && hoveredRef.current === evt) hoveredRef.current = null }}
        onClick={(e) => {
          // The tail of a pan, not a click on this dot. A
          // keyboard Enter/Space activation never pans, so it
          // never hits this.
          if (didPan.current) return
          if (!single) { onOpenCluster(); return }
          onPick(evt, e.detail)
        }}
        onDoubleClick={() => { if (single && !didPan.current) onOpen(evt, 'dblclick') }}
        onKeyDown={(e) => {
          // Enter opens (or closes) the body on this dot; the
          // native click it would also fire is not wanted.
          if (e.key !== 'Enter' || !single || e.metaKey || e.ctrlKey || e.altKey) return
          e.preventDefault()
          e.stopPropagation()
          onOpen(evt, 'key')
        }}
      >
        <div
          data-timeline-mark
          className={dimmed ? 'shrink-0 flex items-center justify-center' : 'shrink-0 flex items-center justify-center transition-transform hover:scale-125'}
          style={{
            width: c.w, height: dot,
            // diamond = a square turned 45°; ring = hollow.
            borderRadius: !single ? 5 : marks.shape === 'diamond' ? 2 : '50%',
            backgroundColor: marks.shape === 'ring' ? 'transparent' : single ? LANE_COLORS[c.lane] : COUNT_BADGE.fill,
            border: marks.shape === 'ring'
              ? `2.5px solid ${LANE_COLORS[c.lane]}`
              : single ? undefined : '1px solid rgba(0,0,0,0.45)',
            // §6: 2px brand-red outer ring, dot at 1.3×. The ring
            // used to take the lane's colour, which since the
            // lanes went neutral would have made a keyboard move
            // almost invisible — the one thing it must not be.
            transform: selected
              ? `${marks.shape === 'diamond' ? 'rotate(45deg) ' : ''}scale(1.3)`
              : marks.shape === 'diamond' ? 'rotate(45deg)' : undefined,
            boxShadow: selected
              ? `0 0 0 2px #121214, 0 0 0 4px #d75f63, 0 0 12px #d75f6360`
              : inChain
                ? `0 0 0 1.5px ${chainRingColor}, 0 0 8px ${chainRingColor}80`
                : `0 0 6px ${LANE_COLORS[c.lane]}40`
          }}
        >
          {!single && <span data-testid="timeline-count" style={{ fontSize: COUNT_BADGE.fontPx, fontWeight: 800, color: COUNT_BADGE.text, lineHeight: 1, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{c.events.length}</span>}
        </div>
        {/* v0.9.6 (T3): I/O texture on single shell command_end
            dots. A 3px notch = output exists on disk; amber =
            nothing was captured (distinct from "printed
            nothing", which gets no notch at all). Clusters are
            skipped — the popup lists members individually. */}
        {single && (() => {
          const m = ioMark(evt)
          if (!m.io && !m.fail) return null
          return (
            <>
              {m.fail && (
                <span
                  style={{
                    position: 'absolute', width: dot + 5, height: dot + 5,
                    borderRadius: '50%', border: '1.5px solid var(--color-redlog-warn)',
                    pointerEvents: 'none'
                  }}
                />
              )}
              {m.io && (
                <span
                  style={{
                    position: 'absolute',
                    left: c.hitW / 2 + dot / 2 - 3, top: hit / 2 + dot / 2 - 3,
                    width: 3, height: 3, borderRadius: '50%',
                    background: IO_MARK_COLOR[m.io],
                    pointerEvents: 'none'
                  }}
                />
              )}
            </>
          )
        })()}
        {excluded && <span className="absolute -bottom-1 -right-1 pointer-events-none">
          <DeliveryExcludedIcon testId="timeline-delivery-excluded" />
        </span>}
        {/* Feature 3: single-badge bubble at top-right. Only the
            first badge shows here to keep the dot readable; the
            rest surface in the tooltip and in the detail panel. */}
        {badge && (
          <span
            className="absolute -top-0.5 -right-0.5 rounded-full bg-redlog-bg/95 border border-redlog-warn/60 text-xs leading-none flex items-center justify-center pointer-events-none"
            style={{ width: 12, height: 12 }}
          >
            {badge}
          </span>
        )}
      </button>
  )
}
