import type { RefObject } from 'react'
import type { RedLogEvent } from '../../../../core/db/events'
import { DeliveryExcludedIcon } from '../DeliveryExcludedIcon'
import { formatTime } from '../../lib/time'
import { LANE_COLORS, toLane, type PluginEventType } from '../../lib/timelineDomain'

// Popover width + cap: cluster popovers used to render EVERY event in a burst
// (audit P2: a 3000-event mitmproxy scan filled the list with 3000 <button>s).
// Cap at 50 with a "+N more" footer; the operator can zoom in to see them.
const POPUP_W = 240
const POPUP_MAX_H = 210
const MAX_ITEMS = 50

/** #179: the cluster contents popover. Drawn on the track column, not in the
 *  lanes: the track's scrollers clip vertically, and the standard track is one
 *  44px row, so a list drawn inside it showed its header and nothing under
 *  it. Positioned from the lanes' on-screen box, so it follows a horizontal
 *  scroll (which re-renders through `updateView`). */
export function TimelineClusterPopover({ cluster, columnRef, lanesRef, capHeight, pluginTypes, excludedIds, titleOf, onClose, onPick, t }: {
  cluster: { x: number; y: number; events: RedLogEvent[] }
  columnRef: RefObject<HTMLDivElement | null>
  lanesRef: RefObject<HTMLDivElement | null>
  /** The detail pane sits under the column: keep the list inside it. */
  capHeight: boolean
  pluginTypes: PluginEventType[]
  excludedIds: ReadonlySet<string>
  titleOf: (e: RedLogEvent) => string
  onClose: () => void
  onPick: (evt: RedLogEvent, cluster: readonly RedLogEvent[]) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  const capped = cluster.events.slice(0, MAX_ITEMS)
  const overflow = cluster.events.length - capped.length
  // The lanes' offset inside the column, in CSS px. Both rects are in the
  // same (zoomed) space; `k` takes their difference back to CSS px under
  // `body { zoom }`, and is 1 where layout is not measured.
  const col = columnRef.current
  const lanes = lanesRef.current
  let ox = 0
  let oy = 0
  if (col && lanes) {
    const cr = col.getBoundingClientRect()
    const lr = lanes.getBoundingClientRect()
    const k = cr.width > 0 ? col.offsetWidth / cr.width : 1
    ox = (lr.left - cr.left) * k
    oy = (lr.top - cr.top) * k
  }
  const colW = col?.clientWidth ?? 0
  const colH = col?.clientHeight ?? 0
  const px = ox + cluster.x
  const py = oy + cluster.y
  const left = Math.max(4, Math.min(px + 10, colW - POPUP_W - 4))
  const top = py + 12 + POPUP_MAX_H > colH && py - POPUP_MAX_H - 4 >= 0
    ? py - POPUP_MAX_H - 4
    : py + 12
  const popupMaxHeight = capHeight ? Math.min(POPUP_MAX_H, Math.max(0, colH - top)) : undefined
  return (
    <div className="absolute z-30" data-timeline-popup style={{ left, top, width: POPUP_W }}>
      <div className="rounded border border-redlog-border bg-redlog-surface/95 shadow-xl max-h-[210px] overflow-y-auto" style={{ maxHeight: popupMaxHeight }}>
        <div className="flex items-center justify-between px-2 py-1 border-b border-redlog-border sticky top-0 bg-redlog-surface/95">
          <span className="text-xs text-redlog-text-dim font-mono">{cluster.events.length} {t('timeline.title')}</span>
          <button type="button" aria-label={t('common.close')} className="min-w-7 min-h-7 -my-1 -mr-1 flex items-center justify-center text-redlog-text-dim hover:text-redlog-text text-xs leading-none" onClick={onClose}>×</button>
        </div>
        {capped.map((evt) => (
          <button
            key={evt.id}
            className="w-full min-h-7 text-left px-2 py-1 hover:bg-white/5 flex items-center gap-2"
            onClick={() => onPick(evt, cluster.events)}
          >
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: LANE_COLORS[toLane(evt.agentType, evt.data?.subtype as string | undefined, pluginTypes)] }} />
            <span className="text-redlog-text-faint font-mono text-xs tabular-nums shrink-0">{formatTime(evt.timestamp, { seconds: true })}</span>
            {excludedIds.has(evt.id) && <DeliveryExcludedIcon testId="timeline-delivery-excluded" />}
            <span title={titleOf(evt)} className="text-redlog-text text-xs truncate">{titleOf(evt)}</span>
          </button>
        ))}
        {overflow > 0 && (
          <div className="px-2 py-1 text-xs text-redlog-text-dim border-t border-redlog-border sticky bottom-0 bg-redlog-surface/95">
            {t('timeline.clusterMoreItems', { count: overflow })}
          </div>
        )}
      </div>
    </div>
  )
}
