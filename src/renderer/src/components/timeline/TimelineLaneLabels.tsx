import { ChevronDown, ChevronRight } from 'lucide-react'
import { BANDS, LANE_COLORS, type BandId, type LaneId } from '../../lib/timelineDomain'
import { laneCountText } from './TimelineLanesHeader'

/** #179: the swim lanes' label column. One button per band (collapse and
 *  expand it) and per lane under an expanded band (hide it; alt-click solos
 *  it). The Timeline's view store owns the state the buttons change. */
export function TimelineLaneLabels({ rows, width, laneH, labels, counts, partial, populated, collapsedBands, hiddenLanes, onToggleBand, onToggleLane, onSoloLane, t }: {
  /** The rendered rows, in order: band ids and lane ids. */
  rows: readonly string[]
  width: number
  laneH: number
  labels: Record<LaneId, string>
  /** Rows per lane among what is loaded. */
  counts: ReadonlyMap<LaneId, number>
  /** Older pages are unfetched, so the counts are of what is loaded. */
  partial: boolean
  populated: ReadonlySet<LaneId>
  collapsedBands: ReadonlySet<BandId>
  hiddenLanes: ReadonlySet<LaneId>
  onToggleBand: (band: BandId) => void
  onToggleLane: (lane: LaneId) => void
  onSoloLane: (lane: LaneId, populated: ReadonlySet<LaneId>) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  return (
    <div className="shrink-0 border-r border-redlog-border/60 bg-redlog-bg/50" style={{ width }}>
      <div className="h-7 border-b border-redlog-border/60" />
      {rows.map((rowKey) => {
        const band = BANDS.find((b) => b.id === rowKey)
        if (band) {
          // The band row, rendered whether or not the band is expanded.
          // Collapsed, the track draws its lanes' dots here and the count
          // says how many lanes are folded into them; expanded, the lanes
          // are listed below and counting them again is noise.
          const expanded = !collapsedBands.has(band.id)
          const popCount = band.lanes.filter((l) => populated.has(l)).length
          return (
            <button
              key={rowKey}
              data-testid={`timeline-band-${rowKey}`}
              onClick={() => onToggleBand(band.id)}
              className="w-full flex items-center gap-1.5 px-2 border-b border-redlog-border/30 font-mono text-xs text-left hover:bg-white/[0.04] focus-visible:outline-none focus-visible:bg-white/[0.04]"
              style={{ height: laneH }}
              title={t(expanded ? 'timeline.band.collapseHint' : 'timeline.band.expandHint', { band: t(`timeline.band.${band.id}`) })}
              aria-expanded={expanded}
            >
              {expanded ? <ChevronDown size={16} strokeWidth={1.5} aria-hidden className="text-redlog-text-faint shrink-0" /> : <ChevronRight size={16} strokeWidth={1.5} aria-hidden className="text-redlog-text-faint shrink-0" />}
              <span title={t(`timeline.band.${band.id}`)} className="text-redlog-text truncate">{t(`timeline.band.${band.id}`)}</span>
              {!expanded && <span className="text-redlog-text-faint tabular-nums ml-auto shrink-0">{popCount}</span>}
            </button>
          )
        }
        const id = rowKey as LaneId
        // A lane row, indented under the band heading above it. The whole
        // row is the lane's hide/solo control, carrying the gestures the
        // header chips used to. Hidden reads as struck through, the way
        // the chips did, and clicking it again brings the dots back.
        const hidden = hiddenLanes.has(id)
        return (
          <button
            key={rowKey}
            data-testid={`timeline-lane-${rowKey}`}
            onClick={(e) => { if (e.altKey) onSoloLane(id, populated); else onToggleLane(id) }}
            title={t('timeline.laneChipHint', { lane: labels[id] })}
            aria-pressed={!hidden}
            className={`w-full flex items-center gap-1.5 pl-6 pr-2 border-b border-redlog-border/30 font-mono text-xs text-left hover:bg-white/[0.04] focus-visible:outline-none focus-visible:bg-white/[0.04] ${
              hidden ? 'opacity-40 line-through' : ''
            }`}
            style={{ height: laneH }}
          >
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: LANE_COLORS[id] }} />
            <span title={labels[id]} className="text-redlog-text-dim truncate">{labels[id]}</span>
            <span className="ml-auto shrink-0 pl-1 text-redlog-text-faint tabular-nums">{laneCountText(counts.get(id) ?? 0, partial, t)}</span>
          </button>
        )
      })}
    </div>
  )
}
