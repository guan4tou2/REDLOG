import { memo } from 'react'
import { OPEN_STUB_PX, TRACK_LINE_Y } from '../../lib/timelineIntervalLayout'
import { tunnelDepths, type TunnelInterval } from '../../lib/timelineTunnels'

/** Below the command line, inside the lane: two heights for overlapping tunnels. */
const BAND_Y = [TRACK_LINE_Y + 7, TRACK_LINE_Y + 11]
const BAND_H = 2

/** #176: each tunnel as a thin bar under the command that opened it, on that
 *  terminal's row: solid to the command's end when the shell recorded it,
 *  a short dashed stub when the end is not recorded. Not a target: the
 *  command's own mark above it is, and its title names the tunnel. */
export const TimelineTunnelBands = memo(function TimelineTunnelBands({ tunnels, rowOf, rows, laneH, trackW, toX, viewLeft, viewWidth }: {
  tunnels: readonly TunnelInterval[]
  /** visibleRows key to row index; a track not in it is not drawn. */
  rowOf: ReadonlyMap<string, number>
  rows: { first: number; last: number }
  laneH: number
  trackW: number
  toX: (ts: number) => number
  /** The viewport in track px. */
  viewLeft: number
  viewWidth: number
}): JSX.Element | null {
  const placed = tunnels.flatMap((tunnel) => {
    const row = rowOf.get(tunnel.trackKey)
    if (row === undefined || tunnel.startTs === null) return []
    const x0 = Math.max(0, Math.min(trackW, toX(tunnel.startTs)))
    const open = tunnel.end !== 'returned' || tunnel.endTs === null
    const x1 = open ? Math.min(trackW, x0 + OPEN_STUB_PX) : Math.max(x0 + 2, Math.min(trackW, toX(tunnel.endTs!)))
    return [{ tunnel, row, x0, x1, open, trackKey: tunnel.trackKey }]
  })
  if (placed.length === 0) return null
  const depths = tunnelDepths(placed)
  const left = viewLeft - viewWidth, right = viewLeft + 2 * viewWidth
  return (
    <div data-testid="timeline-tunnel-bands" className="contents">
      {placed.map((p, i) => {
        if (p.row < rows.first - 1 || p.row > rows.last + 1 || p.x1 < left || p.x0 > right) return null
        return (
          <span key={p.tunnel.id} data-testid="timeline-tunnel-band" data-tunnel-end={p.tunnel.end}
            className={`absolute pointer-events-none border-t-2 border-redlog-text-faint ${p.open ? 'border-dashed' : ''}`}
            style={{ left: p.x0, width: p.x1 - p.x0, top: p.row * laneH + BAND_Y[depths[i]], height: BAND_H }} />
        )
      })}
    </div>
  )
})
