import type { MutableRefObject } from 'react'
import type { RedLogEvent } from '../../../../core/db/events'
import type { MarkerFold } from '../../lib/markerFold'
import { formatTime } from '../../lib/time'
import {
  LANE_COLORS, dotShape, exitHintTitle, ioMark, ioTitle, shapeTitle, toLane,
  type DotShape, type EventBadge, type LaneId, type PluginEventType
} from '../../lib/timelineDomain'
import { MARK_HIT_PX, clusterBadgeSize, type TimelineCluster } from '../../lib/timelineGeometry'
import { TimelineMarker } from './TimelineMarker'

type T = (key: string, vars?: Record<string, string | number>) => string

// A cluster's words and its dimming walk every event it holds, and a cluster at
// a high zoom on a large project holds thousands. The track re-renders on
// every scroll frame while the clusters themselves stay the same objects until
// the rows, the zoom or the width change, so each answer is kept per cluster
// object and asked again only when what it reads changes (#19).
interface TypeNameEntry { labels: Record<LaneId, string>; pluginTypes: PluginEventType[]; name: string }
const typeNames = new WeakMap<TimelineCluster, TypeNameEntry>()
function clusterTypeName(c: TimelineCluster, labels: Record<LaneId, string>, pluginTypes: PluginEventType[]): string {
  const hit = typeNames.get(c)
  if (hit && hit.labels === labels && hit.pluginTypes === pluginTypes) return hit.name
  const name = [...new Set(c.events.map((e) => labels[toLane(e.agentType, e.data?.subtype as string | undefined, pluginTypes)]))].join('、')
  typeNames.set(c, { labels, pluginTypes, name })
  return name
}
// Whether any event of the cluster is in the set, per set and cluster.
const touches = new WeakMap<ReadonlySet<string>, WeakMap<TimelineCluster, boolean>>()
function clusterTouches(c: TimelineCluster, set: ReadonlySet<string>): boolean {
  let bySet = touches.get(set)
  if (!bySet) { bySet = new WeakMap(); touches.set(set, bySet) }
  const hit = bySet.get(c)
  if (hit !== undefined) return hit
  const any = c.events.some((e) => set.has(e.id))
  bySet.set(c, any)
  return any
}

/** #179: the track's marks, windowed to the viewport plus a screen either
 *  side (v0.11.1). Works out each mark's size, its dimming under the focus
 *  chain or the filter box, and the words it is read out with. */
export function TimelineMarkers({
  clusters, selectedId, standard, tabStopKey, foldById, badgesById, focusChain, filterMatches, focusAnchor,
  pluginTypes, laneLabels, excludedIds, titleOf, amendSuffix, hoveredRef, didPan, onOpenCluster, onPick, onOpen, t
}: {
  clusters: TimelineCluster[]
  selectedId: string | null
  standard: boolean
  /** The standard ruler's roving tab stop (dots and command intervals share it). */
  tabStopKey: string | undefined
  foldById: ReadonlyMap<string, MarkerFold>
  badgesById: ReadonlyMap<string, EventBadge[]>
  focusChain: ReadonlySet<string> | null
  /** The filter box's matches; null while it dims nothing. */
  filterMatches: ReadonlySet<string> | null
  focusAnchor: RedLogEvent | null
  pluginTypes: PluginEventType[]
  laneLabels: Record<LaneId, string>
  excludedIds: ReadonlySet<string>
  titleOf: (e: RedLogEvent) => string
  amendSuffix: (e: RedLogEvent) => string
  hoveredRef: MutableRefObject<RedLogEvent | null>
  didPan: MutableRefObject<boolean>
  onOpenCluster: (c: TimelineCluster) => void
  onPick: (evt: RedLogEvent, detail: number) => void
  onOpen: (evt: RedLogEvent, how: 'dblclick' | 'key') => void
  t: T
}): JSX.Element {
  return (
    <>
      {clusters.map((c) => {
      const single = c.events.length === 1
      const evt = c.events[0]
      const sel = single && selectedId === evt.id
      // v0.11.4: severity / scope raise the base size and change
      // the shape. Clusters keep their own sizing — the popup
      // lists members individually, so per-event emphasis there
      // would fight the count glyph.
      const marks = single ? dotShape(evt, foldById.get(evt.id)?.effective.severity) : { shape: 'circle' as DotShape, scale: 1 }
      // The mark's size comes from the clustering (c.w), which
      // merged whatever a count badge would have covered. A badge
      // is as tall as it always was and widens for digits.
      const dot = single ? c.w : clusterBadgeSize(c.events.length)
      // 27, not 24: the dot is a button, and 24 CSS px renders at
      // 21.6 device px under `body { zoom: 0.9 }`. The visual dot
      // keeps its own size (`dot`); this is only the transparent
      // hit area around it, so a small dot is still easy to click.
      // Beside a count badge its width (c.hitW) stops halfway to
      // the neighbour, so the two share the space between them.
      // Two lone dots may still overlap: the later (or the
      // selected, z 10) wins, as before.
      const hit = Math.max(MARK_HIT_PX, dot + 8)
      // v0.6.89.5: filter dimming. Focus-chain and filter query
      // are mutually exclusive (enforced by the effects above), so
      // at most one branch fires. A cluster is "active" (not
      // dimmed) if ANY event in it is in the active set.
      let dimmed = false
      if (focusChain) {
        dimmed = !clusterTouches(c, focusChain)
      } else if (filterMatches) {
        // The shared filter never reaches here: rows it excludes
        // are not loaded. Only the filter box dims.
        dimmed = !clusterTouches(c, filterMatches)
      }
      // FR-018: a dimmed dot says so to assistive technology too,
      // not only by its opacity.
      const notMatching = dimmed && !!filterMatches && !focusChain
      // In-chain event also gets a slim ring in the anchor's lane
      // colour so operators can see the chain trail at a glance.
      const anchorEvt = focusAnchor
      const inChain = focusChain && clusterTouches(c, focusChain)
      const chainRingColor = anchorEvt
        ? LANE_COLORS[toLane(anchorEvt.agentType, anchorEvt.data?.subtype as string | undefined, pluginTypes)]
        : LANE_COLORS[c.lane]
      // Badge overlay — only for single-event clusters (multi-dot
      // clusters are already crowded; the operator can click into
      // them and see badges in the popover row).
      const badges = single ? badgesById.get(evt.id) : undefined
      const badgeTitle = badges && badges.length
        ? '\n' + badges.map((b) => `${b.icon} ${b.reasonKey ? t(b.reasonKey) : b.reason ?? ''}`).join('\n')
        : ''
      // v0.7.7 U2: nudge subagent (Task-tool) events right by a
      // few pixels so a burst of parallel subagent turns visibly
      // hangs off its parent main-thread turn rather than
      // clobbering it. Only applies to single-event dots
      // (clusters already visually distinct via count label).
      const indent = c.dx
      // v0.11.6 (AUDIT V9): a real button, not a div.
      //
      // These were plain divs with a click handler — no role, no
      // label, unreachable by keyboard and invisible to a screen
      // reader. The ↑/↓ walk only engaged after a mouse click had
      // already selected something, so a keyboard-only operator
      // could not reach the track at all.
      //
      // Roving tabindex: only the selected dot (or the first one,
      // when nothing is selected) is a tab stop, so Tab moves past
      // the track in one press rather than through every visible
      // node, and ↑/↓ walks from there — the same model the
      // existing keyboard handler already implements.
      const isTabStop = standard ? c.key === tabStopKey
        : single && (sel || (!selectedId && c === clusters[0]))
      // Every dot is the same grey and its shape is severity, so
      // its type is said in words: on hover (title) and to the
      // keyboard (accessible name). A cluster names each type it
      // holds.
      const typeName = clusterTypeName(c, laneLabels, pluginTypes)
      return (
        <TimelineMarker
          key={c.key} c={c} single={single} selected={sel} tabStop={isTabStop} dimmed={dimmed}
          label={`${single
            ? `${formatTime(evt.timestamp, { seconds: true })} ${typeName} · ${titleOf(evt)}${shapeTitle(evt, t, foldById.get(evt.id)?.effective.severity)}${amendSuffix(evt)}`
            : `${t('timeline.events', { count: c.events.length })} · ${typeName}`}${single && excludedIds.has(evt.id) ? ` · ${t('timeline.doNotExportActive')}` : ''}${notMatching ? ` · ${t('timeline.notMatching')}` : ''}`}
          title={single
            ? `${formatTime(evt.timestamp, { seconds: true })} — ${typeName} · ${titleOf(evt)}${badgeTitle}${shapeTitle(evt, t, foldById.get(evt.id)?.effective.severity)}${amendSuffix(evt)}${ioTitle(ioMark(evt), t)}${exitHintTitle(evt, t)}`
            : `${c.events.length} ${t('timeline.title')} · ${formatTime(c.events[0].timestamp, { seconds: true })} · ${typeName}`}
          hit={hit} dot={dot} marks={marks} indent={indent} inChain={!!inChain} chainRingColor={chainRingColor}
          excluded={single && excludedIds.has(evt.id)} badge={single ? badges?.[0]?.icon : undefined}
          hoveredRef={hoveredRef} didPan={didPan}
          onOpenCluster={() => onOpenCluster(c)}
          onPick={onPick} onOpen={onOpen}
        />
      )
    })}
    </>
  )
}
