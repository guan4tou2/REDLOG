import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { RedLogEvent } from '../../../core/db/events'
import type { MarkerFold } from '../lib/markerFold'
import { dotShape, subagentIndentPx, type PluginEventType } from '../lib/timelineDomain'
import { SINGLE_DOT_PX, buildClusters, computeMaxZoom } from '../lib/timelineGeometry'
import { laneGap, trackGap } from '../lib/timelineIncremental'
import { useTimelineDerived } from './useTimelineDerived'

/** Collapse events that fall within ~14px of each other on the same lane into a
 *  single clickable marker (with a count) so dense bursts stay legible. Zooming
 *  in widens the track, so clusters naturally split apart into individual dots. */
export const CLUSTER_PX = 14

/** #179: the track's marks clustered for the current geometry, and the zoom
 *  ceiling the densest burst needs. */
export function useTrackClusters({
  standard, standardTrack, events, pluginTypes, timeSpan, baseTrackW, maxTrackW, foldById, visibleRows, rowEvents, toX, laneH
}: {
  standard: boolean
  /** Every drawn row in display order. */
  standardTrack: RedLogEvent[]
  events: RedLogEvent[]
  pluginTypes: PluginEventType[]
  timeSpan: number
  baseTrackW: number
  /** The widest track a zoom may ask for. */
  maxTrackW: number
  foldById: ReadonlyMap<string, MarkerFold>
  visibleRows: string[]
  rowEvents: Record<string, RedLogEvent[]>
  toX: (ts: number) => number
  laneH: number
}) {

  // v0.11.6 (AUDIT V13): the zoom ceiling follows event density.
  //
  // It was a flat 6. A burst of thousands of events inside one second — a
  // scanner run, an agent tool loop — collapses into a single cluster, and no
  // amount of zooming could pull it apart: the popup lists 50 and the rest
  // were unreachable through the UI entirely. The events were in the chain and
  // in the export, just not viewable.
  //
  // The ceiling now comes from the tightest gap between two events in the same
  // lane: enough zoom to put CLUSTER_PX between them. Sparse projects keep a
  // ceiling near 6 (nothing to gain); a dense burst raises it as far as that
  // burst needs. Virtualisation (v0.11.1) means a wider track costs no extra
  // DOM, which is what makes this affordable.
  // The gap is kept per flush (lib/timelineIncremental): between consecutive
  // display times on the one standard track, or within each lane, in order.
  const standardGap = useTimelineDerived(trackGap, standardTrack).min
  const swimGap = useTimelineDerived(laneGap, events, pluginTypes).min
  const maxZoom = useMemo(() => computeMaxZoom({
    // One track in standard mode, so the tightest gap is between ANY two events.
    tightestGap: standard ? standardGap : swimGap,
    timeSpan,
    clusterPx: CLUSTER_PX,
    maxTrackW,
    baseTrackW
  }), [standardGap, swimGap, timeSpan, standard, baseTrackW])
  // The wheel handler is bound once and reads this through a ref rather than
  // re-binding on every density change.
  const maxZoomRef = useRef(maxZoom)
  useEffect(() => { maxZoomRef.current = maxZoom }, [maxZoom])
  // A lone event's dot as the track draws it, so clustering knows when a count
  // badge would cover it (severity enlarges a dot, a subagent turn indents it).
  const singleMark = useCallback((e: RedLogEvent) => ({
    w: Math.round(SINGLE_DOT_PX * dotShape(e, foldById.get(e.id)?.effective.severity).scale),
    dx: subagentIndentPx(e)
  }), [foldById])
  const clusters = useMemo(
    () => buildClusters(visibleRows, rowEvents, toX, laneH, CLUSTER_PX, pluginTypes, singleMark),
    [visibleRows, rowEvents, toX, laneH, pluginTypes, singleMark]
  )
  return { clusters, maxZoom, maxZoomRef }
}
