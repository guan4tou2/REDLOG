// Append-aware derivations for the Timeline (live ingest, 2026-11-11).
//
// Measured: with ~70 000 loaded events a live burst of 50 events/s cost the
// renderer 9 s of long tasks in 15 s, because every flush rebuilt ~25 derived
// structures over the whole array although only its tail had changed. Live rows
// almost always land after the newest loaded one, so the array a flush publishes
// is the previous one plus a tail. Each derivation here has a full `build` and
// an `extend` that folds just the tail into the previous result; `extend` may
// answer null when the tail changes something it cannot account for locally
// (a command_end that hides a start already drawn, a marker amendment, a row
// that sorts into the middle), and the caller then builds from scratch.
//
// Older history pages in the other way (#19): each page sorts before every
// loaded row, so the array a page publishes is the page followed by the
// previous one. With only `extend`, every page rebuilt all of them over every
// loaded row, ~100 times while a 198k-row project loaded. A derivation's
// `prepend` folds just the head into the previous result, and `insert` (for
// the display-ordered track, where a page's rows can land between loaded ones)
// folds rows added at any positions.
//
// The contract, and what test/timeline-incremental-equivalence.test.ts checks
// for every derivation over random in-order and out-of-order batches and over
// pages of older rows: `extend(build(prefix), all, prefix.length)`,
// `prepend(build(suffix), all, all.length - suffix.length)` and
// `insert(build(rest), all, added)` are each either null or deep-equal
// `build(all)`. A result handed to React (an array, a set a memo depends on)
// is never mutated after it is returned; a derivation whose tail touches
// nothing returns the previous object itself. Internal tables and pure lookups
// may grow in place, which is said where they do.

import type { RedLogEvent } from '../../../core/db/event-types'
import { operationPairKey } from '../../../core/operation-pair-key'
import { isCollapsibleAgentTurn, collapseCommandPairs, filterAgentTurns, unfinishedCommandIds } from './timelineEvents'
import { buildToolPairIndex, type ToolPairIndex } from './toolPairing'
import { BAND_OF, displayTs, toLane, computeBadges, type EventBadge, type LaneId, type PluginEventType } from './timelineDomain'
import { buildFoldIndex, computeObservationStanding, buildEffectsIndex, buildBadgeIndex, type ObservationStanding } from './timelineAnnotations'
import { distributeLaneEvents, distributeRowEvents, singleTrackEvents, indexDrawnForMatches, type DrawnMatchIndex } from './timelineFilters'
import { countByLane } from '../components/timeline/TimelineLanesHeader'
import { compareAmendments, foldMarker, groupAmendments, isMarkerOriginal, type MarkerFold } from './markerFold'
import { sameSourceContent } from './eventContent'
import { buildCommandIntervals, isIntervalRow, type TimelineIntervalSet } from './timelineIntervals'

type Events = readonly RedLogEvent[]

export interface Derivation<S, P extends readonly unknown[] = []> {
  build: (all: Events, ...params: P) => S
  /** `all` is the previous input followed by the rows from `from` on. */
  extend: (prev: S, all: Events, from: number, ...params: P) => S | null
  /** `all` is `count` (> 0) rows followed by the previous input. */
  prepend?: (prev: S, all: Events, count: number, ...params: P) => S | null
  /** `all` is the previous input with the rows at `added` (ascending indices
   *  into `all`) put in. Asked when there is no `prepend` too. */
  insert?: (prev: S, all: Events, added: readonly number[], ...params: P) => S | null
}

// ── Detecting growth ────────────────────────────────────────────────

/** How `next` holds `prev`: followed by rows (`from`), or with rows put in at
 *  `added`, all of them in front when `prepended`. */
export type Growth = { from: number } | { added: readonly number[]; prepended: boolean }

const growthCache = new WeakMap<Events, { prev: Events; growth: Growth | null }>()

/** How `next` is `prev` with rows added (the very same row objects, in the same
 *  order), or null when it is not. Pointer compares only, and remembered per
 *  pair, so the dozen derivations that ask about one publish pay for one walk. */
export function grownFrom(prev: Events, next: Events): Growth | null {
  if (prev === next) return { from: prev.length }
  if (next.length < prev.length) return null
  const hit = growthCache.get(next)
  if (hit && hit.prev === prev) return hit.growth
  const growth = measureGrowth(prev, next)
  growthCache.set(next, { prev, growth })
  return growth
}

function measureGrowth(prev: Events, next: Events): Growth | null {
  const n = prev.length
  const k = next.length - n
  let i = 0
  while (i < n && prev[i] === next[i]) i++
  if (i === n) return { from: n }
  const indices = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, x) => from + x)
  if (i === 0) {
    let j = 0
    while (j < n && prev[j] === next[k + j]) j++
    if (j === n) return { added: indices(0, k), prepended: true }
  }
  // Anywhere: `prev` is a subsequence of `next`. Rows are distinct objects, so
  // the greedy match is the only one.
  const added = indices(0, 0)
  let j = i
  for (let x = i; x < next.length; x++) {
    if (j < n && next[x] === prev[j]) j++
    else if (added.push(x) > k) return null
  }
  return j === n ? { added, prepended: false } : null
}

/** `prev.length` when `next` is `prev` followed by zero or more rows, else -1. */
export function appendedFrom(prev: Events, next: Events): number {
  const g = grownFrom(prev, next)
  return g && 'from' in g ? g.from : -1
}

export interface DerivationCache<S, P extends readonly unknown[]> {
  input: Events
  params: P
  state: S
}

const sameParams = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

/** One step of a derivation: fold the added rows into the cached result when
 *  `all` is the cached input with rows added, under the same parameters;
 *  otherwise, or when the derivation answers null, build. */
export function stepDerivation<S, P extends readonly unknown[]>(
  d: Derivation<S, P>,
  cache: DerivationCache<S, P> | null,
  all: Events,
  ...params: P
): DerivationCache<S, P> {
  if (cache && sameParams(cache.params, params)) {
    if (cache.input === all) return cache
    const g = grownFrom(cache.input, all)
    let next: S | null = null
    if (g && 'from' in g) next = g.from === all.length ? cache.state : d.extend(cache.state, all, g.from, ...params)
    else if (g && g.prepended && d.prepend) next = d.prepend(cache.state, all, g.added.length, ...params)
    else if (g && d.insert) next = d.insert(cache.state, all, g.added, ...params)
    if (next !== null) return { input: all, params, state: next }
  }
  return { input: all, params, state: d.build(all, ...params) }
}

// ── What is drawn: command pairs folded, agent turns optionally hidden ──

interface Closed { data: Record<string, unknown>; conflict: boolean }
export interface DrawnState {
  out: RedLogEvent[]
  closed: Map<string, Closed>
  /** Pair keys of every command_start seen, drawn or not. */
  startKeys: Set<string>
}

const isShell = (e: RedLogEvent, subtype: string): boolean => e.agentType === 'shell' && e.data?.subtype === subtype

function startVisible(e: RedLogEvent, closed: ReadonlyMap<string, Closed>): boolean {
  const key = operationPairKey(e)
  const end = key ? closed.get(key) : undefined
  return !end || end.conflict || typeof e.data.command !== 'string' || end.data.command !== e.data.command
}

/** `filterAgentTurns(collapseCommandPairs(all), collapse)`. */
export const drawnEvents: Derivation<DrawnState, [collapseAgentTurns: boolean]> = {
  build(all, collapse) {
    // The pair table `extend` continues from, alongside the original fold.
    const closed = new Map<string, Closed>()
    const startKeys = new Set<string>()
    for (const e of all) {
      if (isShell(e, 'command_start')) { const k = operationPairKey(e); if (k) startKeys.add(k) }
      if (!isShell(e, 'command_end')) continue
      const key = operationPairKey(e)
      if (!key) continue
      const previous = closed.get(key)
      if (!previous) closed.set(key, { data: e.data, conflict: false })
      else if (!sameSourceContent(previous.data, e.data)) previous.conflict = true
    }
    return { out: filterAgentTurns(collapseCommandPairs(all as RedLogEvent[]), collapse), closed, startKeys }
  },
  extend(prev, all, from, collapse) {
    // Check first, mutate after: a refusal must leave `prev` untouched.
    const tailEnds = new Set<string>()
    for (let i = from; i < all.length; i++) {
      const e = all[i]
      if (!isShell(e, 'command_end')) continue
      const key = operationPairKey(e)
      if (!key) continue
      // A second end for a key can turn on `conflict`, and an end for a start
      // already seen can hide it: both change rows before the tail.
      if (prev.closed.has(key) || prev.startKeys.has(key) || tailEnds.has(key)) return null
      tailEnds.add(key)
    }
    for (let i = from; i < all.length; i++) {
      const e = all[i]
      if (isShell(e, 'command_end')) { const k = operationPairKey(e); if (k) prev.closed.set(k, { data: e.data, conflict: false }) }
      if (isShell(e, 'command_start')) { const k = operationPairKey(e); if (k) prev.startKeys.add(k) }
    }
    const added: RedLogEvent[] = []
    for (let i = from; i < all.length; i++) {
      const e = all[i]
      if (isShell(e, 'command_start') && !startVisible(e, prev.closed)) continue
      if (collapse && isCollapsibleAgentTurn(e)) continue
      added.push(e)
    }
    return { out: added.length ? prev.out.concat(added) : prev.out, closed: prev.closed, startKeys: prev.startKeys }
  },
  prepend(prev, all, count, collapse) {
    // The head's own ends, by the build's rule (the first end of a key wins;
    // a different second one is a conflict). An end whose key is already
    // closed would become the first and may change the conflict; one whose
    // start is loaded may hide that start: both change rows after the head.
    const headClosed = new Map<string, Closed>()
    const headStarts: string[] = []
    for (let i = 0; i < count; i++) {
      const e = all[i]
      if (isShell(e, 'command_start')) { const k = operationPairKey(e); if (k) headStarts.push(k) }
      if (!isShell(e, 'command_end')) continue
      const key = operationPairKey(e)
      if (!key) continue
      if (prev.closed.has(key) || prev.startKeys.has(key)) return null
      const previous = headClosed.get(key)
      if (!previous) headClosed.set(key, { data: e.data, conflict: false })
      else if (!sameSourceContent(previous.data, e.data)) previous.conflict = true
    }
    for (const [k, v] of headClosed) prev.closed.set(k, v)
    for (const k of headStarts) prev.startKeys.add(k)
    const added: RedLogEvent[] = []
    for (let i = 0; i < count; i++) {
      const e = all[i]
      if (isShell(e, 'command_start') && !startVisible(e, prev.closed)) continue
      if (collapse && isCollapsibleAgentTurn(e)) continue
      added.push(e)
    }
    return { out: added.length ? added.concat(prev.out) : prev.out, closed: prev.closed, startKeys: prev.startKeys }
  }
}

// ── Starts with no end anywhere in what is loaded ───────────────────

export interface UnfinishedState {
  out: Set<string>
  ended: Set<string>
  startsByKey: Map<string, string[]>
}

/** `unfinishedCommandIds(all)`. */
export const unfinishedCommands: Derivation<UnfinishedState> = {
  build(all) {
    const ended = new Set<string>()
    const startsByKey = new Map<string, string[]>()
    for (const e of all) {
      const key = isShell(e, 'command_end') || isShell(e, 'command_start') ? operationPairKey(e) : null
      if (!key) continue
      if (isShell(e, 'command_end')) { ended.add(key); continue }
      const list = startsByKey.get(key)
      if (list) list.push(e.id); else startsByKey.set(key, [e.id])
    }
    return { out: unfinishedCommandIds(all as RedLogEvent[]), ended, startsByKey }
  },
  extend(prev, all, from) {
    let out = prev.out
    const writable = (): Set<string> => (out === prev.out ? (out = new Set(prev.out)) : out)
    for (let i = from; i < all.length; i++) {
      const e = all[i]
      if (!isShell(e, 'command_end')) continue
      const key = operationPairKey(e)
      if (!key || prev.ended.has(key)) continue
      prev.ended.add(key)
      for (const id of prev.startsByKey.get(key) ?? []) if (out.has(id)) writable().delete(id)
    }
    for (let i = from; i < all.length; i++) {
      const e = all[i]
      if (!isShell(e, 'command_start')) continue
      const key = operationPairKey(e)
      if (!key) continue
      const list = prev.startsByKey.get(key)
      if (list) list.push(e.id); else prev.startsByKey.set(key, [e.id])
      if (!prev.ended.has(key)) writable().add(e.id)
    }
    return out === prev.out ? prev : { out, ended: prev.ended, startsByKey: prev.startsByKey }
  },
  prepend(prev, all, count) {
    let out = prev.out
    const writable = (): Set<string> => (out === prev.out ? (out = new Set(prev.out)) : out)
    for (let i = 0; i < count; i++) {
      const e = all[i]
      if (!isShell(e, 'command_end')) continue
      const key = operationPairKey(e)
      if (!key || prev.ended.has(key)) continue
      prev.ended.add(key)
      for (const id of prev.startsByKey.get(key) ?? []) if (out.has(id)) writable().delete(id)
    }
    const headStarts = new Map<string, string[]>()
    for (let i = 0; i < count; i++) {
      const e = all[i]
      if (!isShell(e, 'command_start')) continue
      const key = operationPairKey(e)
      if (!key) continue
      const list = headStarts.get(key)
      if (list) list.push(e.id); else headStarts.set(key, [e.id])
      if (!prev.ended.has(key)) writable().add(e.id)
    }
    for (const [key, ids] of headStarts) {
      const list = prev.startsByKey.get(key)
      prev.startsByKey.set(key, list ? ids.concat(list) : ids)
    }
    return out === prev.out ? prev : { out, ended: prev.ended, startsByKey: prev.startsByKey }
  }
}

// ── A terminal's commands as intervals (Spec 078) ───────────────────

export interface IntervalState {
  set: TimelineIntervalSet
  /** The loaded rows `buildCommandIntervals` reads, in loaded order. */
  rows: RedLogEvent[]
}

/** `buildCommandIntervals(all)`, as `set`. It reads only interval rows, so it
 *  is built from those alone, which are kept: a tail or a head with none
 *  changes nothing, and one with any rebuilds from the kept rows and the new
 *  ones, as `drawnEvents` does when a pair closes, because an end can pair
 *  with a start drawn long before it. The rebuild walks the loaded command
 *  rows (about a fifth of a recorded session), not every loaded row. */
export const commandIntervals: Derivation<IntervalState> = {
  build(all) {
    const rows = all.filter(isIntervalRow)
    return { set: buildCommandIntervals(rows), rows }
  },
  extend(prev, all, from) {
    const added = all.slice(from).filter(isIntervalRow)
    if (added.length === 0) return prev
    const rows = prev.rows.concat(added)
    return { set: buildCommandIntervals(rows), rows }
  },
  prepend(prev, all, count) {
    const added = all.slice(0, count).filter(isIntervalRow)
    if (added.length === 0) return prev
    const rows = added.concat(prev.rows)
    return { set: buildCommandIntervals(rows), rows }
  }
}

// ── tool_call ↔ tool_result ─────────────────────────────────────────

/** `buildToolPairIndex(all)`. */
export const toolPairs: Derivation<ToolPairIndex<RedLogEvent>> = {
  build: (all) => buildToolPairIndex(all),
  extend(prev, all, from) {
    let next: ToolPairIndex<RedLogEvent> | null = null
    for (let i = from; i < all.length; i++) {
      const event = all[i]
      if (event.agentType !== 'agent' || !event.data) continue
      const key = operationPairKey(event)
      const subtype = event.data.subtype
      if (!key || (subtype !== 'tool_call' && subtype !== 'tool_result')) continue
      next ??= { calls: new Map(prev.calls), results: new Map(prev.results), conflicts: new Set(prev.conflicts) }
      const map = subtype === 'tool_call' ? next.calls : next.results
      const previous = map.get(key)
      if (!previous) map.set(key, event)
      else if (!sameSourceContent(previous.data, event.data)) next.conflicts.add(key)
    }
    return next ?? prev
  },
  prepend(prev, all, count) {
    // The head's rows come first, so for a key both hold the head's would be
    // the one kept and the conflict would be judged against it: rebuild.
    const head = buildToolPairIndex(all.slice(0, count))
    if (head.calls.size === 0 && head.results.size === 0) return prev
    for (const k of head.calls.keys()) if (prev.calls.has(k)) return null
    for (const k of head.results.keys()) if (prev.results.has(k)) return null
    const calls = head.calls, results = head.results, conflicts = head.conflicts
    for (const [k, v] of prev.calls) calls.set(k, v)
    for (const [k, v] of prev.results) results.set(k, v)
    for (const k of prev.conflicts) conflicts.add(k)
    return { calls, results, conflicts }
  }
}

// ── Lanes: which are populated, how many rows each, the rows themselves ──

export interface LaneIndex {
  populated: Set<LaneId>
  counts: ReadonlyMap<LaneId, number>
  lanes: Record<LaneId, RedLogEvent[]>
}

const laneOf = (e: RedLogEvent, pluginTypes: PluginEventType[]): LaneId =>
  toLane(e.agentType, e.data?.subtype as string | undefined, pluginTypes)

/** The populated-lane set, `countByLane` and `distributeLaneEvents`, in one walk. */
export const laneIndex: Derivation<LaneIndex, [pluginTypes: PluginEventType[]]> = {
  build(all, pluginTypes) {
    // First-seen order, as the Set the panel used to build in its own walk.
    const counts = countByLane(all, pluginTypes)
    return { populated: new Set(counts.keys()), counts, lanes: distributeLaneEvents(all, pluginTypes) }
  },
  extend(prev, all, from, pluginTypes) {
    const counts = new Map(prev.counts)
    const added = new Map<LaneId, RedLogEvent[]>()
    let populated = prev.populated
    for (let i = from; i < all.length; i++) {
      const e = all[i]
      const lane = laneOf(e, pluginTypes)
      if (!populated.has(lane)) { if (populated === prev.populated) populated = new Set(prev.populated); populated.add(lane) }
      counts.set(lane, (counts.get(lane) ?? 0) + 1)
      const list = added.get(lane)
      if (list) list.push(e); else added.set(lane, [e])
    }
    const lanes = { ...prev.lanes }
    for (const [lane, rows] of added) lanes[lane] = prev.lanes[lane].concat(rows)
    return { populated, counts, lanes }
  },
  prepend(prev, all, count, pluginTypes) {
    // First-seen order: the head's lanes, then the loaded ones it lacks.
    const counts = new Map<LaneId, number>()
    const added = new Map<LaneId, RedLogEvent[]>()
    for (let i = 0; i < count; i++) {
      const e = all[i]
      const lane = laneOf(e, pluginTypes)
      counts.set(lane, (counts.get(lane) ?? 0) + 1)
      const list = added.get(lane)
      if (list) list.push(e); else added.set(lane, [e])
    }
    for (const [lane, n] of counts) counts.set(lane, n + (prev.counts.get(lane) ?? 0))
    for (const [lane, n] of prev.counts) if (!counts.has(lane)) counts.set(lane, n)
    const order = [...counts.keys()]
    const before = [...prev.populated]
    const populated = order.length === before.length && order.every((l, i) => l === before[i]) ? prev.populated : new Set(order)
    const lanes = { ...prev.lanes }
    for (const [lane, rows] of added) lanes[lane] = rows.concat(prev.lanes[lane])
    return { populated, counts, lanes }
  }
}

// ── The standard track: every row, by display time ──────────────────

/** `singleTrackEvents(all, displayTs)`: a stable sort, so a tail whose display
 *  times are all at or after the last one simply follows it. */
export const singleTrack: Derivation<RedLogEvent[]> = {
  build: (all) => singleTrackEvents(all, displayTs),
  extend(prev, all, from) {
    const last = prev.length ? displayTs(prev[prev.length - 1]) : -Infinity
    const tail = all.slice(from)
    for (const e of tail) if (displayTs(e) < last) return null
    return prev.concat(tail.sort((a, b) => displayTs(a) - displayTs(b)))
  },
  prepend(prev, all, count) {
    // The head sorted on its own, merged into the loaded track. A tie goes to
    // the head's row, which is earlier in `all`, as the stable sort has it.
    // The walk stops at the head's last row: the rest follow it unchanged.
    const head = singleTrackEvents(all.slice(0, count), displayTs)
    const headTs = head.map(displayTs)
    const out: RedLogEvent[] = []
    let i = 0
    for (let j = 0; j < head.length;) {
      if (i < prev.length && displayTs(prev[i]) < headTs[j]) out.push(prev[i++])
      else out.push(head[j++])
    }
    return i === 0 ? out.concat(prev) : out.concat(prev.slice(i))
  }
}

/** `distributeRowEvents` for the swim lanes. */
export const swimRows: Derivation<Record<string, RedLogEvent[]>, [
  visibleRows: readonly string[], collapsedBands: ReadonlySet<string>, pluginTypes: PluginEventType[], hiddenLanes: ReadonlySet<LaneId>
]> = {
  build: (all, visibleRows, collapsedBands, pluginTypes, hiddenLanes) =>
    distributeRowEvents(all, visibleRows, collapsedBands, pluginTypes, hiddenLanes),
  extend(prev, all, from, _visibleRows, collapsedBands, pluginTypes, hiddenLanes) {
    const added = new Map<string, RedLogEvent[]>()
    for (let i = from; i < all.length; i++) {
      const key = rowKey(all[i], collapsedBands, pluginTypes, hiddenLanes)
      if (key === null || !prev[key]) continue
      const list = added.get(key)
      if (list) list.push(all[i]); else added.set(key, [all[i]])
    }
    if (added.size === 0) return prev
    const map = { ...prev }
    for (const [key, rows] of added) map[key] = prev[key].concat(rows)
    return map
  },
  prepend(prev, all, count, _visibleRows, collapsedBands, pluginTypes, hiddenLanes) {
    const added = new Map<string, RedLogEvent[]>()
    for (let i = 0; i < count; i++) {
      const key = rowKey(all[i], collapsedBands, pluginTypes, hiddenLanes)
      if (key === null || !prev[key]) continue
      const list = added.get(key)
      if (list) list.push(all[i]); else added.set(key, [all[i]])
    }
    if (added.size === 0) return prev
    const map = { ...prev }
    for (const [key, rows] of added) map[key] = rows.concat(prev[key])
    return map
  }
}

function rowKey(e: RedLogEvent, collapsedBands: ReadonlySet<string>, pluginTypes: PluginEventType[], hiddenLanes: ReadonlySet<LaneId>): string | null {
  const lane = laneOf(e, pluginTypes)
  if (hiddenLanes.has(lane)) return null
  return collapsedBands.has(BAND_OF[lane]) ? BAND_OF[lane] : lane
}

// ── The zoom ceiling's input: the tightest gap ─────────────────────

export interface GapState { last: number; min: number }

/** The smallest positive gap between consecutive display times of an ordered
 *  track (the standard track). `Infinity` with none.
 *
 *  `insert` relies on the order: a row put in between two loaded ones a ≤ b
 *  replaces their gap b − a with gaps whose positive parts are each at most
 *  b − a, and at least one of them is positive when b − a is. So the smallest
 *  gap is the smaller of the previous one and the gaps beside each new row. */
export const trackGap: Derivation<GapState> = {
  build(all) {
    let last = NaN
    let min = Infinity
    for (const e of all) {
      const ts = displayTs(e)
      const d = ts - last
      if (d > 0 && d < min) min = d
      last = ts
    }
    return { last, min }
  },
  extend(prev, all, from) {
    let { last, min } = prev
    for (let i = from; i < all.length; i++) {
      const ts = displayTs(all[i])
      const d = ts - last
      if (d > 0 && d < min) min = d
      last = ts
    }
    return min === prev.min && last === prev.last ? prev : { last, min }
  },
  insert(prev, all, added) {
    let min = prev.min
    for (const i of added) {
      const ts = displayTs(all[i])
      if (i > 0) { const d = ts - displayTs(all[i - 1]); if (d > 0 && d < min) min = d }
      if (i + 1 < all.length) { const d = displayTs(all[i + 1]) - ts; if (d > 0 && d < min) min = d }
    }
    const last = displayTs(all[all.length - 1])
    return min === prev.min && last === prev.last ? prev : { last, min }
  }
}

export interface LaneGapState { first: Map<LaneId, number>; last: Map<LaneId, number>; min: number }

/** The same per lane, each lane in loaded order (the swim lanes). */
export const laneGap: Derivation<LaneGapState, [pluginTypes: PluginEventType[]]> = {
  build(all, pluginTypes) {
    return laneGap.extend({ first: new Map(), last: new Map(), min: Infinity }, all, 0, pluginTypes) as LaneGapState
  },
  extend(prev, all, from, pluginTypes) {
    const first = new Map(prev.first)
    const last = new Map(prev.last)
    let min = prev.min
    for (let i = from; i < all.length; i++) {
      const e = all[i]
      const lane = laneOf(e, pluginTypes)
      const ts = displayTs(e)
      const before = last.get(lane)
      if (before !== undefined) { const d = ts - before; if (d > 0 && d < min) min = d }
      else first.set(lane, ts)
      last.set(lane, ts)
    }
    return { first, last, min }
  },
  prepend(prev, all, count, pluginTypes) {
    // The head's own gaps, then where each lane's head meets its loaded rows.
    const head = laneGap.build(all.slice(0, count), pluginTypes)
    let min = Math.min(prev.min, head.min)
    for (const [lane, ts] of head.last) {
      const after = prev.first.get(lane)
      if (after !== undefined) { const d = after - ts; if (d > 0 && d < min) min = d }
    }
    const first = new Map(prev.first)
    for (const [lane, ts] of head.first) first.set(lane, ts)
    const last = head.last
    for (const [lane, ts] of prev.last) last.set(lane, ts)
    return { first, last, min }
  }
}

// ── Extremes ────────────────────────────────────────────────────────

export interface Extent { lo: number; hi: number; n: number }

/** Min and max `timestamp`. */
export const timestampExtent: Derivation<Extent> = {
  build: (all) => timestampExtent.extend({ lo: Infinity, hi: -Infinity, n: 0 }, all, 0) as Extent,
  extend(prev, all, from) {
    let { lo, hi } = prev
    for (let i = from; i < all.length; i++) { const t = all[i].timestamp; if (t < lo) lo = t; if (t > hi) hi = t }
    return { lo, hi, n: prev.n + all.length - from }
  },
  prepend(prev, all, count) {
    let { lo, hi } = prev
    for (let i = 0; i < count; i++) { const t = all[i].timestamp; if (t < lo) lo = t; if (t > hi) hi = t }
    return { lo, hi, n: prev.n + count }
  }
}

/** Max display time; `-Infinity` with no rows. */
export const latestDisplay: Derivation<number> = {
  build: (all) => latestDisplay.extend(-Infinity, all, 0) as number,
  extend(prev, all, from) {
    let max = prev
    for (let i = from; i < all.length; i++) { const d = displayTs(all[i]); if (d > max) max = d }
    return max
  },
  prepend(prev, all, count) {
    let max = prev
    for (let i = 0; i < count; i++) { const d = displayTs(all[i]); if (d > max) max = d }
    return max
  }
}

/** `displayTs` of every row, in loaded order. */
export const displayStamps: Derivation<number[]> = {
  build: (all) => all.map(displayTs),
  extend: (prev, all, from) => prev.concat(all.slice(from).map(displayTs)),
  // The standard track this reads is in display order, so a page's rows can
  // land between loaded ones: the loaded stamps are copied, not recomputed.
  insert(prev, all, added) {
    const out = new Array<number>(all.length)
    let a = 0
    let j = 0
    for (let i = 0; i < all.length; i++) {
      if (a < added.length && added[a] === i) { out[i] = displayTs(all[i]); a++ } else out[i] = prev[j++]
    }
    return out
  }
}

/** Rows the agent-turn collapse hides. */
export const collapsibleTurnCount: Derivation<number> = {
  build: (all) => collapsibleTurnCount.extend(0, all, 0) as number,
  extend(prev, all, from) {
    let n = prev
    for (let i = from; i < all.length; i++) if (isCollapsibleAgentTurn(all[i])) n++
    return n
  },
  prepend(prev, all, count) {
    let n = prev
    for (let i = 0; i < count; i++) if (isCollapsibleAgentTurn(all[i])) n++
    return n
  }
}

// ── Annotations ─────────────────────────────────────────────────────

/** `buildEffectsIndex(all)`. */
export const effectsIndex: Derivation<Map<string, string[]>> = {
  build: (all) => buildEffectsIndex(all),
  extend(prev, all, from) {
    let m: Map<string, string[]> | null = null
    // Lists still shared with `prev`; each is copied before its first push.
    const shared = new Set<string>()
    for (let i = from; i < all.length; i++) {
      const e = all[i]
      const causes = (e.data as { _causes?: unknown } | undefined)?._causes
      if (!Array.isArray(causes)) continue
      for (const c of causes) {
        if (typeof c !== 'string') continue
        if (!m) { m = new Map(prev); for (const k of prev.keys()) shared.add(k) }
        const arr = m.get(c)
        if (!arr) m.set(c, [e.id])
        else if (shared.has(c)) { shared.delete(c); m.set(c, [...arr, e.id]) }
        else arr.push(e.id)
      }
    }
    return m ?? prev
  },
  prepend(prev, all, count) {
    // A cause's effects in loaded order, and the causes in first-seen order:
    // the head's first. A list taken from `prev` is shared, never pushed to
    // (`extend` copies every list it finds in its `prev`).
    const head = buildEffectsIndex(all.slice(0, count))
    if (head.size === 0) return prev
    for (const [c, ids] of head) { const after = prev.get(c); if (after) head.set(c, ids.concat(after)) }
    for (const [c, ids] of prev) if (!head.has(c)) head.set(c, ids)
    return head
  }
}

const hasAgent = (all: Events, from: number, agentType: string, to = all.length): boolean => {
  for (let i = from; i < to; i++) if (all[i].agentType === agentType) return true
  return false
}

export interface FoldState {
  folds: Map<string, MarkerFold>
  /** Every loaded amendment by the marker it names, each list in chain order. */
  amendments: Map<string, RedLogEvent[]>
  /** Every loaded original marker by id. */
  originals: Map<string, RedLogEvent>
}

/** `buildFoldIndex(all)`, as `folds`: only marker rows take part, so a tail or
 *  head without one changes nothing. */
export const foldIndex: Derivation<FoldState> = {
  build(all) {
    const originals = new Map<string, RedLogEvent>()
    for (const e of all) if (isMarkerOriginal(e)) originals.set(e.id, e)
    return { folds: buildFoldIndex(all), amendments: groupAmendments(all), originals }
  },
  extend: (prev, all, from) => (hasAgent(all, from, 'marker') ? null : prev),
  prepend(prev, all, count) {
    if (!hasAgent(all, 0, 'marker', count)) return prev
    const head = all.slice(0, count)
    const headAmendments = groupAmendments(head)
    // An amendment in the head for a marker loaded without a fold gives it
    // one, at its place among the loaded markers' folds: rebuild.
    for (const id of headAmendments.keys()) if (prev.originals.has(id) && !prev.folds.has(id)) return null
    // The build groups in loaded order and sorts stably: the head's list
    // first, then the loaded one, sorted again, is the same list.
    for (const [id, list] of headAmendments) {
      const after = prev.amendments.get(id)
      prev.amendments.set(id, after ? list.concat(after).sort(compareAmendments) : list)
    }
    const folds = new Map<string, MarkerFold>()
    for (const e of head) {
      if (!isMarkerOriginal(e)) continue
      prev.originals.set(e.id, e)
      const mine = prev.amendments.get(e.id)
      if (mine) folds.set(e.id, foldMarker(e, mine))
    }
    if (folds.size === 0 && headAmendments.size === 0) return prev
    for (const [id, fold] of prev.folds) {
      folds.set(id, headAmendments.has(id) ? foldMarker(prev.originals.get(id)!, prev.amendments.get(id)!) : fold)
    }
    return { ...prev, folds }
  }
}

/** `computeObservationStanding(all)`: only system rows take part. */
export const observationStanding: Derivation<ObservationStanding> = {
  build: (all) => computeObservationStanding(all),
  extend: (prev, all, from) => (hasAgent(all, from, 'system') ? null : prev),
  prepend: (prev, all, count) => (hasAgent(all, 0, 'system', count) ? null : prev)
}

/** `buildBadgeIndex(all, brokenAtId, cleared, superseded)`. */
export const badgeIndex: Derivation<Map<string, EventBadge[]>, [
  brokenAtId: string | null, cleared: ReadonlySet<string>, superseded: ReadonlySet<string>
]> = {
  build: (all, brokenAtId, cleared, superseded) => buildBadgeIndex(all, brokenAtId, cleared, superseded),
  extend(prev, all, from, brokenAtId, cleared, superseded) {
    let m: Map<string, EventBadge[]> | null = null
    for (let i = from; i < all.length; i++) {
      const b = computeBadges(all[i], brokenAtId, cleared, superseded)
      if (!b.length) continue
      m ??= new Map(prev)
      m.set(all[i].id, b)
    }
    return m ?? prev
  },
  prepend(prev, all, count, brokenAtId, cleared, superseded) {
    const head = buildBadgeIndex(all.slice(0, count), brokenAtId, cleared, superseded)
    if (head.size === 0) return prev
    for (const [id, b] of prev) head.set(id, b)
    return head
  }
}

// ── Lookups the `/` box's dimming reads ──────────────────────────────
//
// These two grow in place: they are lookup tables read during the render that
// asked for them, never handed to a memo or a child as a dependency, so a new
// wrapper object per step is enough and copying 70 000 entries is not.

/** The drawn rows' ids, command ends and first agent row per session. */
export const drawnMatchIndex: Derivation<{ index: DrawnMatchIndex }> = {
  build: (all) => ({ index: indexDrawnForMatches(all) }),
  extend: (prev, all, from) => ({ index: indexDrawnForMatches(all, from, prev.index) })
}

/** Loaded rows by id. */
export const rowsById: Derivation<{ byId: Map<string, RedLogEvent> }> = {
  build: (all) => rowsById.extend({ byId: new Map() }, all, 0) as { byId: Map<string, RedLogEvent> },
  extend(prev, all, from) {
    for (let i = from; i < all.length; i++) prev.byId.set(all[i].id, all[i])
    return { byId: prev.byId }
  }
}

/** The rows the session bands are drawn from: terminal ends and recording
 *  pauses. `buildSessionBands` looks at nothing else, in loaded order. */
export const sessionBoundaries: Derivation<RedLogEvent[]> = {
  build: (all) => all.filter(isBoundary),
  extend(prev, all, from) {
    const added = all.slice(from).filter(isBoundary)
    return added.length ? prev.concat(added) : prev
  },
  prepend(prev, all, count) {
    const added = all.slice(0, count).filter(isBoundary)
    return added.length ? added.concat(prev) : prev
  }
}

function isBoundary(e: RedLogEvent): boolean {
  if (e.agentType === 'shell') return e.data?.subtype === 'session_end'
  if (e.agentType !== 'system') return false
  const sub = e.data?.subtype
  return sub === 'recording_paused' || sub === 'recording_resumed'
}
