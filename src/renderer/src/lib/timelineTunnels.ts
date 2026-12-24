// #176: the tunnels a terminal's commands opened, as intervals on that
// terminal's row. Read from the command intervals the Timeline already pairs
// (timelineIntervals.ts) and the command line each one records; nothing is
// stored and no row is added.
//
// The interval is the command's own: it starts when the command started and
// ends when the shell got its prompt back. That is the tunnel's end only when
// the tool ran in the foreground. A tool told to keep running in the
// background (`ssh -f`, `sshuttle -D`, a POSIX `&`) returns at once and keeps
// the tunnel up after it, so its end is not recorded and none is drawn.

import type { RedLogEvent } from '../../../core/db/event-types'
import { kindTagOf } from '../../../core/kinds/tag'
import { tunnelsInCommand, type TunnelFact } from '../../../core/tunnel-command'
import type { TimelineInterval, TimelineIntervalSet } from './timelineIntervals'

/** `returned`: the command's end row says when the shell got its prompt back.
 *  `background`: the tool kept running after that, so no end is known.
 *  `none`: no end row is loaded for the command. */
export type TunnelEnd = 'returned' | 'background' | 'none'

export interface TunnelInterval {
  /** `tunnel:<interval id>`. */
  id: string
  intervalId: string
  trackKey: string
  /** The row selecting this interval selects: the command's. */
  anchorId: string
  /** The command's start, or its end less its reported duration. */
  startTs: number | null
  /** Only when `end` is `returned`. */
  endTs: number | null
  end: TunnelEnd
  exitCode: number | null
  facts: readonly TunnelFact[]
}

/** When a command ran and when its tunnel's end is known, from its facts and
 *  what its rows say. Shared by the Timeline (an interval) and the Inspector
 *  (one row). */
function timesOf(facts: readonly TunnelFact[], start: number | null, end: number | null, durationSec: number | null):
  Pick<TunnelInterval, 'startTs' | 'endTs' | 'end'> {
  const startTs = start ?? (end !== null && durationSec !== null && durationSec >= 0 ? end - durationSec * 1000 : null)
  if (facts.some((f) => f.background)) return { startTs, endTs: null, end: 'background' }
  return end === null ? { startTs, endTs: null, end: 'none' } : { startTs, endTs: end, end: 'returned' }
}

const shellOf = (iv: TimelineInterval, rowsById: ReadonlyMap<string, RedLogEvent>): unknown =>
  (iv.endId ? rowsById.get(iv.endId)?.data?.shell : undefined) ?? (iv.startId ? rowsById.get(iv.startId)?.data?.shell : undefined)

export function buildTunnelIntervals(set: TimelineIntervalSet, rowsById: ReadonlyMap<string, RedLogEvent>): TunnelInterval[] {
  const out: TunnelInterval[] = []
  for (const iv of set.intervals) {
    const facts = tunnelsInCommand(iv.command, shellOf(iv, rowsById))
    if (facts.length === 0) continue
    // A superseded command's end is the terminal's, not the command's.
    const end = iv.endBasis === 'observed' && !iv.reversed ? iv.endTs : null
    out.push({
      id: `tunnel:${iv.id}`, intervalId: iv.id, trackKey: iv.trackKey, anchorId: iv.anchorId,
      ...timesOf(facts, iv.startTs, end, iv.reportedDurationSec),
      exitCode: iv.exitCode, facts
    })
  }
  return out
}

/** One shell row's tunnels, for the Inspector: a `command_end` knows when the
 *  command returned, a `command_start` only when it began. */
export function tunnelOfRow(row: RedLogEvent): Omit<TunnelInterval, 'id' | 'intervalId' | 'trackKey'> | null {
  const kind = kindTagOf(row.agentType, row.data ?? {})
  if (kind !== 'shell:command_end' && kind !== 'shell:command_start') return null
  const facts = tunnelsInCommand(row.data.command, row.data.shell)
  if (facts.length === 0) return null
  const isEnd = kind === 'shell:command_end'
  const duration = typeof row.data.duration_sec === 'number' && Number.isFinite(row.data.duration_sec) ? row.data.duration_sec : null
  const exit = row.data.exit_code
  return {
    anchorId: row.id,
    ...timesOf(facts, isEnd ? null : row.timestamp, isEnd ? row.timestamp : null, duration),
    exitCode: isEnd && typeof exit === 'number' ? exit : null,
    facts
  }
}

/** Overlapping tunnels on one row take turns between two heights, earliest
 *  first; a third overlapping one shares the second. */
export function tunnelDepths(tunnels: readonly { trackKey: string; x0: number; x1: number }[]): number[] {
  const order = tunnels.map((_, i) => i).sort((a, b) => tunnels[a].x0 - tunnels[b].x0 || a - b)
  const depth: number[] = new Array(tunnels.length).fill(0)
  const openUntil = new Map<string, number[]>()
  for (const i of order) {
    const { trackKey, x0, x1 } = tunnels[i]
    const ends = openUntil.get(trackKey) ?? [-Infinity, -Infinity]
    const d = ends[0] <= x0 ? 0 : 1
    depth[i] = d
    ends[d] = Math.max(ends[d], x1)
    openUntil.set(trackKey, ends)
  }
  return depth
}
