import { useMemo, type MutableRefObject } from 'react'
import type { RedLogEvent } from '../../../core/db/event-types'
import type { TimelineIntervalSet } from '../lib/timelineIntervals'
import { buildTunnelIntervals, type TunnelInterval } from '../lib/timelineTunnels'

/** #176: the tunnels the loaded command intervals opened, and each by the
 *  command interval it belongs to (for that interval's title). Recomputed when
 *  the interval set is; the rows it reads a shell from are in the buffer by
 *  then. */
export function useTunnelIntervals(set: TimelineIntervalSet, rowsById: MutableRefObject<Map<string, RedLogEvent>>): {
  tunnels: readonly TunnelInterval[]
  byInterval: ReadonlyMap<string, TunnelInterval>
} {
  return useMemo(() => {
    const tunnels = buildTunnelIntervals(set, rowsById.current)
    return { tunnels, byInterval: new Map(tunnels.map((tunnel) => [tunnel.intervalId, tunnel])) }
  }, [set, rowsById])
}
