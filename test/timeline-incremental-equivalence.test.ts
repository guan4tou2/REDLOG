import { describe, expect, it } from 'vitest'
import type { RedLogEvent } from '../src/core/db/event-types'
import {
  appendedFrom, grownFrom, stepDerivation, type Derivation, type DerivationCache,
  drawnEvents, unfinishedCommands, toolPairs, laneIndex, singleTrack, swimRows, trackGap, laneGap,
  timestampExtent, latestDisplay, displayStamps, collapsibleTurnCount, effectsIndex, foldIndex,
  observationStanding, badgeIndex, sessionBoundaries, drawnMatchIndex, rowsById, commandIntervals
} from '../src/renderer/src/lib/timelineIncremental'
import { mapMatchesToDrawn, type DrawnMatchIndex } from '../src/renderer/src/lib/timelineFilters'
import { binarySearchInsert, displayTs, eventCompare, LANES } from '../src/renderer/src/lib/timelineDomain'
import { mergeSortedRows } from '../src/renderer/src/lib/timelineMerge'
import { computeMaxZoom } from '../src/renderer/src/lib/timelineGeometry'
import { buildCommandIntervals } from '../src/renderer/src/lib/timelineIntervals'
import { distributeLaneEvents, singleTrackEvents } from '../src/renderer/src/lib/timelineFilters'

// The Timeline folds a live flush into its derived structures instead of
// rebuilding them (lib/timelineIncremental). The model is
// timeline-window-equivalence.test.ts: whatever path a flush takes, the result
// must be the one a from-scratch build over the same rows gives. Batches arrive
// in order (the live case, where `extend` does the work) and out of order (a
// row sorting into the middle, where it must refuse and rebuild).
//
// #19: pages of older rows arrive the other way round, in front of everything
// loaded, and the derivations fold them in with `prepend` (and, for the
// display-ordered track, `insert`). `runPages` feeds them as the row buffer
// does, including pages whose rows tie with or land between loaded ones.

const T0 = 1_700_000_000_000

function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
}

/** `pairs: 'few'` draws from 12 command and tool ids, so pairs collide across
 *  the whole run; 'local' gives every six consecutive rows their own, as a
 *  recorded session has, so a start and its end usually share a page. */
function makeRow(r: () => number, n: number, ts: number, pairs: 'few' | 'local' = 'few'): RedLogEvent {
  const pick = r()
  const base = { id: `e${n}`, timestamp: ts, engagementId: 'eng', sessionId: 's', createdAt: ts, operatorId: 'op', hostname: 'h' }
  let agentType = 'browser'
  let data: Record<string, unknown> = { subtype: 'http_flow' }
  const drawn = Math.floor(r() * 12)
  const cmd = pairs === 'few' ? drawn : Math.floor(n / 6)
  if (pick < 0.18) {
    agentType = 'shell'
    // Spec 078: two terminals and a command_boundary, from the draws already
    // made, so every other derivation sees the same sequence of rows.
    const ending = r() < 0.5 ? 'command_start' : r() < 0.95 ? 'command_end' : 'session_end'
    const sub = ending === 'session_end' && cmd % 3 === 0 ? 'command_boundary' : ending
    data = { subtype: sub, command_id: `c${cmd}`, command: r() < 0.9 ? `cmd ${cmd}` : `other ${cmd}`, shell: 'zsh', terminalId: `t${cmd % 2 + 1}`, exit_code: r() < 0.5 ? 0 : 1, durationMs: 5000 }
  } else if (pick < 0.3) {
    agentType = 'agent'
    const subs = ['tool_call', 'tool_result', 'user_message', 'assistant_message', 'transcript_snapshot']
    data = { subtype: subs[Math.floor(r() * subs.length)], agent: 'claude', session_id: 'a1', tool_use_id: `u${cmd}`, input: { n: Math.floor(r() * 3) } }
  } else if (pick < 0.36) {
    agentType = 'marker'
    data = r() < 0.4
      ? { subtype: 'amended', markerId: `e${Math.max(0, n - 1 - Math.floor(r() * 20))}`, title: `fix ${n}` }
      : { title: `m${n}`, severity: 'high', ...(r() < 0.5 ? { atTimestamp: ts - Math.floor(r() * 120_000) } : {}) }
  } else if (pick < 0.45) {
    agentType = 'system'
    const subs = ['recording_paused', 'recording_resumed', 'scope_violation', 'scope_cleared', 'anchor_failed', 'event']
    data = { subtype: subs[Math.floor(r() * subs.length)], violation_id: `e${Math.max(0, n - 3)}` }
  } else if (pick < 0.5) {
    agentType = 'scanner'
    data = { subtype: 'finding' }
  }
  if (r() < 0.15) data._causes = [`e${Math.max(0, n - 1 - Math.floor(r() * 10))}`]
  if (r() < 0.03) data._clock_anomaly = { reason: 'skew' }
  return { ...base, agentType, data } as unknown as RedLogEvent
}

/** Feed batches through a sorted store as the panel does and hand each
 *  published array to `check`. */
function run(seed: number, outOfOrder: number, steps: number, check: (all: RedLogEvent[]) => void): void {
  const r = rng(seed)
  const sorted: RedLogEvent[] = []
  let n = 0
  let clock = T0
  for (let step = 0; step < steps; step++) {
    const size = 1 + Math.floor(r() * 8)
    for (let k = 0; k < size; k++) {
      clock += Math.floor(r() * 400)
      const late = r() < outOfOrder
      const ts = late ? T0 + Math.floor(r() * (clock - T0)) : clock
      binarySearchInsert(sorted, makeRow(r, n++, ts))
    }
    check([...sorted])
  }
}

type PageMode = 'older' | 'older and live' | 'overlapping'

/** History paged in as useTimelinePages and the row buffer do it: the newest
 *  rows first, then pages of older ones, each merged into the sorted store.
 *  Timestamps repeat often, so a page's last row can tie with the first loaded
 *  one, and markers point back in time, so display times cross page edges.
 *  'older and live' also appends live rows after the newest; 'overlapping'
 *  holds a tenth of the history back and slips it into later pages, where it
 *  lands in front of, between or after loaded rows. */
function runPages(seed: number, mode: PageMode, check: (all: RedLogEvent[]) => void): void {
  const r = rng(seed)
  const history: RedLogEvent[] = []
  const late: RedLogEvent[] = []
  let clock = T0
  for (let n = 0; n < 600; n++) {
    clock += Math.floor(r() * 4) * 100
    const row = makeRow(r, n, clock, 'local')
    if (mode === 'overlapping' && r() < 0.1) late.push(row); else history.push(row)
  }
  history.sort(eventCompare)
  const byId = new Map<string, RedLogEvent>()
  let sorted: RedLogEvent[] = []
  let end = history.length
  let n = 600
  const publish = (rows: RedLogEvent[]): void => { sorted = mergeSortedRows(sorted, byId, rows); check([...sorted]) }
  publish(history.slice(end - 20, end)); end -= 20
  while (end > 0 || late.length) {
    const size = Math.min(end, 1 + Math.floor(r() * 30))
    const page = history.slice(end - size, end)
    end -= size
    if (mode === 'overlapping') for (let k = Math.floor(r() * 3); k > 0 && late.length; k--) page.push(late.splice(Math.floor(r() * late.length), 1)[0])
    publish(page)
    if (mode === 'older and live' && r() < 0.4) { clock += Math.floor(r() * 4) * 100; publish([makeRow(r, n++, clock, 'local')]) }
  }
}

function counting<S, P extends readonly unknown[]>(d: Derivation<S, P>): { d: Derivation<S, P>; extended: () => number; folded: () => number } {
  let extended = 0
  let folded = 0
  const count = <A extends unknown[]>(f: ((...a: A) => S | null) | undefined): ((...a: A) => S | null) | undefined =>
    f && ((...a: A) => { const s = f(...a); if (s !== null) folded++; return s })
  return {
    d: {
      build: d.build,
      extend: (...a) => { const s = d.extend(...a); if (s !== null) extended++; return s },
      prepend: count(d.prepend), insert: count(d.insert)
    },
    extended: () => extended,
    folded: () => folded
  }
}

/** Steps where the cached result differs from a build over the same rows. */
function mismatches<S, P extends readonly unknown[]>(
  d: Derivation<S, P>, params: (all: RedLogEvent[]) => P, project: (s: S) => unknown,
  input: (all: RedLogEvent[]) => RedLogEvent[], feed: (check: (all: RedLogEvent[]) => void) => void
): number {
  let cache: DerivationCache<S, P> | null = null
  let bad = 0
  feed((all) => {
    const rows = input(all)
    const p = params(rows)
    cache = stepDerivation(d, cache, rows, ...p)
    try { expect(project(cache.state)).toEqual(project(d.build(rows, ...p))) } catch { bad++ }
  })
  return bad
}

/** Walk a derivation through the batches and compare every step with a build. */
function equivalent<S, P extends readonly unknown[]>(
  name: string, d: Derivation<S, P>, params: (all: RedLogEvent[]) => P,
  project: (s: S) => unknown = (s) => s, input: (all: RedLogEvent[]) => RedLogEvent[] = (all) => all
): void {
  describe(name, () => {
    for (const [label, outOfOrder] of [['in order', 0], ['some out of order', 0.1], ['mostly out of order', 0.7]] as const) {
      it(`matches a from-scratch build (${label})`, () => {
        for (const seed of [1, 7, 42]) {
          const { d: probe, extended } = counting(d)
          let cache: DerivationCache<S, P> | null = null
          run(seed, outOfOrder, 120, (all) => {
            const rows = input(all)
            // The parameters are the same objects from step to step, as the
            // panel's state and memos are.
            const p = params(rows)
            cache = stepDerivation(probe, cache, rows, ...p)
            expect(project(cache.state)).toEqual(project(d.build(rows, ...p)))
          })
          if (outOfOrder === 0) expect(extended(), `${name} took the incremental path`).toBeGreaterThan(0)
        }
      })
    }
    for (const mode of ['older', 'older and live', 'overlapping'] as const) {
      it(`matches a from-scratch build (pages: ${mode})`, () => {
        for (const seed of [1, 7, 42]) {
          const { d: probe, folded } = counting(d)
          let cache: DerivationCache<S, P> | null = null
          let steps = 0
          runPages(seed, mode, (all) => {
            const rows = input(all)
            const p = params(rows)
            cache = stepDerivation(probe, cache, rows, ...p)
            expect(project(cache.state), `step ${steps++}`).toEqual(project(d.build(rows, ...p)))
          })
          if (mode === 'older' && (d.prepend || d.insert)) expect(folded(), `${name} folded a page in`).toBeGreaterThan(0)
        }
      })
    }
  })
}

// The drawn rows, the way the panel derives them from the loaded ones.
const drawnOf = (collapse: boolean) => (all: RedLogEvent[]): RedLogEvent[] => drawnEvents.build(all, collapse).out
const noPlugins: [] = []
const pluginTypes = [{ agentType: 'burp', label: 'Burp', lane: 'scanner', pluginId: 'p' }]
const collapsed = new Set(['traffic', 'signals'])
const hidden = new Set(['dns'] as const)
const rows = ['commands', 'shell', 'agent', 'traffic', 'artifacts', 'signals']
const noBadgeSets = new Set<string>()

const pagedIn = (check: (all: RedLogEvent[]) => void): void => { for (const seed of [1, 7, 42]) for (const mode of ['older', 'older and live', 'overlapping'] as const) runPages(seed, mode, check) }

equivalent('drawn rows (collapse off)', drawnEvents, () => [false] as [boolean], (s) => s.out)
equivalent('drawn rows (collapse on)', drawnEvents, () => [true] as [boolean], (s) => s.out)
equivalent('unfinished commands', unfinishedCommands, () => [] as [], (s) => s.out)
equivalent('tool pairs', toolPairs, () => [] as [])
equivalent('lane index', laneIndex, () => [noPlugins] as [typeof noPlugins], (s) => ({ ...s, counts: [...s.counts] , populated: [...s.populated] }), drawnOf(false))
equivalent('lane index with plugin lanes', laneIndex, () => [pluginTypes] as [typeof pluginTypes], (s) => ({ ...s, counts: [...s.counts], populated: [...s.populated] }), drawnOf(true))
equivalent('standard track', singleTrack, () => [] as [], (s) => s, drawnOf(false))
equivalent('swim-lane rows', swimRows, () => [rows, collapsed, noPlugins, hidden] as never, (s) => s, drawnOf(false))
equivalent('standard track gap', trackGap, () => [] as [], (s) => s.min, (all) => singleTrack.build(drawnOf(false)(all)))
equivalent('lane gap', laneGap, () => [noPlugins] as [typeof noPlugins], (s) => s.min, drawnOf(false))
equivalent('timestamp extent', timestampExtent, () => [] as [])
equivalent('latest display time', latestDisplay, () => [] as [], (s) => s, drawnOf(false))
equivalent('display stamps', displayStamps, () => [] as [], (s) => s, drawnOf(false))
equivalent('collapsible turn count', collapsibleTurnCount, () => [] as [])
equivalent('effects index', effectsIndex, () => [] as [], (s) => [...s], drawnOf(false))
equivalent('fold index', foldIndex, () => [] as [], (s) => [...s.folds], drawnOf(false))
equivalent('observation standing', observationStanding, () => [] as [], (s) => ({ cleared: [...s.cleared], superseded: [...s.superseded] }), drawnOf(false))
equivalent('badge index', badgeIndex, () => [null, noBadgeSets, noBadgeSets] as [null, Set<string>, Set<string>], (s) => [...s], drawnOf(false))
equivalent('session boundaries', sessionBoundaries, () => [] as [], (s) => s, drawnOf(false))
// Spec 078 SC-002: from the loaded rows, as the panel reads them.
equivalent('command intervals', commandIntervals, () => [] as [], (s) => s.set)
describe('command intervals from the interval rows alone', () => {
  it('are the intervals built from every loaded row', () => {
    const same = (all: RedLogEvent[]): void => { expect(commandIntervals.build(all).set).toEqual(buildCommandIntervals(all)) }
    for (const seed of [1, 7, 42]) run(seed, 0.1, 120, same)
    pagedIn(same)
  })
})

equivalent('drawn-row match index', drawnMatchIndex, () => [] as [], (s) => ({ ids: [...s.index.ids], ends: [...s.index.endByCommand], rows: [...s.index.rowBySession] }), drawnOf(false))
equivalent('rows by id', rowsById, () => [] as [], (s) => [...s.byId])

describe('the `/` box mapped through the kept lookups', () => {
  it('lights the same rows and counts the same hidden ones as the walk over every row', () => {
    for (const collapse of [false, true]) {
      let drawnCache: DerivationCache<{ index: DrawnMatchIndex }, []> | null = null
      let loadedCache: DerivationCache<{ byId: Map<string, RedLogEvent> }, []> | null = null
      const r = rng(11)
      run(5, 0.1, 120, (all) => {
        const drawn = drawnOf(collapse)(all)
        drawnCache = stepDerivation(drawnMatchIndex, drawnCache, drawn)
        loadedCache = stepDerivation(rowsById, loadedCache, all)
        const matched = new Set(all.filter(() => r() < 0.3).map((e) => e.id))
        const plain = mapMatchesToDrawn(matched, all, drawn)
        const kept = mapMatchesToDrawn(matched, all, drawn, { drawn: drawnCache.state.index, loadedById: loadedCache.state.byId })
        expect([...kept.lit].sort()).toEqual([...plain.lit].sort())
        expect(kept.hiddenByCollapse).toBe(plain.hiddenByCollapse)
      })
    }
  })
})

describe('the zoom ceiling from a kept gap', () => {
  it('equals the ceiling computed from the lane timestamps', () => {
    run(3, 0.2, 150, (all) => {
      const events = drawnOf(false)(all)
      const span = events.length > 1 ? events[events.length - 1].timestamp - events[0].timestamp + 120_000 : 0
      for (const baseTrackW of [400, 1300, 3000]) {
        const common = { timeSpan: span, clusterPx: 14, maxTrackW: 400_000, baseTrackW }
        const lanes = distributeLaneEvents(events, noPlugins)
        expect(computeMaxZoom({ ...common, tightestGap: trackGap.build(singleTrack.build(events)).min }))
          .toBe(computeMaxZoom({ ...common, laneTimestamps: [singleTrackEvents(events, displayTs).map(displayTs)] }))
        expect(computeMaxZoom({ ...common, tightestGap: laneGap.build(events, noPlugins).min }))
          .toBe(computeMaxZoom({ ...common, laneTimestamps: LANES.map((l) => lanes[l].map(displayTs)) }))
      }
    })
  })
})

describe('the page harness', () => {
  // Each of these folds a page in wrongly in one way. The comparison above has
  // to see every one, or a passing run says nothing about `prepend`.
  const track = (all: RedLogEvent[]): RedLogEvent[] => drawnOf(false)(all)
  it('pages in rows that tie with or cross loaded ones', () => {
    let ties = 0, crossings = 0, between = 0
    let prev: RedLogEvent[] = []
    pagedIn((all) => {
      const g = grownFrom(prev, all)
      if (g && 'added' in g && g.prepended && prev.length) {
        const head = all[g.added.length - 1]
        if (head.timestamp === prev[0].timestamp) ties++
        if (Math.max(...all.slice(0, g.added.length).map(displayTs)) > Math.min(...prev.map(displayTs))) crossings++
      }
      if (g && 'added' in g && !g.prepended) between++
      prev = all
    })
    expect(ties).toBeGreaterThan(0)
    expect(crossings).toBeGreaterThan(0)
    expect(between).toBeGreaterThan(0)
  })
  it('catches a track that puts a page in front instead of merging it', () => {
    const broken: Derivation<RedLogEvent[]> = { ...singleTrack, prepend: (prev, all, count) => singleTrack.build(all.slice(0, count)).concat(prev) }
    expect(mismatches(broken, () => [], (s) => s, track, pagedIn)).toBeGreaterThan(0)
  })
  it('catches a track that breaks a tie the wrong way', () => {
    const broken: Derivation<RedLogEvent[]> = { ...singleTrack, prepend: (prev, all, count) => {
      const head = singleTrack.build(all.slice(0, count))
      return [...prev, ...head].sort((a, b) => displayTs(a) - displayTs(b))
    } }
    expect(mismatches(broken, () => [], (s) => s, track, pagedIn)).toBeGreaterThan(0)
  })
  it('catches drawn rows that keep a start whose end is in the page', () => {
    const broken: Derivation<ReturnType<typeof drawnEvents.build>, [boolean]> = { ...drawnEvents, prepend: (prev, all, count) =>
      ({ ...prev, out: all.slice(0, count).concat(prev.out) }) }
    expect(mismatches(broken, () => [false], (s) => s.out, (all) => all, pagedIn)).toBeGreaterThan(0)
  })
  it('catches lanes counted in the old first-seen order', () => {
    const broken: typeof laneIndex = { ...laneIndex, prepend: (prev, all, count, p) => {
      const s = laneIndex.prepend!(prev, all, count, p)
      return s && { ...s, counts: new Map([...prev.counts.keys()].map((l) => [l, s.counts.get(l)!])), populated: prev.populated }
    } }
    const project = (s: ReturnType<typeof laneIndex.build>) => ({ ...s, counts: [...s.counts], populated: [...s.populated] })
    expect(mismatches(broken, () => [noPlugins], project, drawnOf(false), pagedIn)).toBeGreaterThan(0)
  })
  it('catches a gap that ignores the rows beside a new one', () => {
    const broken: typeof trackGap = { ...trackGap, insert: (prev, all) => ({ last: displayTs(all[all.length - 1]), min: prev.min }) }
    expect(mismatches(broken, () => [], (s) => s.min, (all) => singleTrack.build(drawnOf(false)(all)), pagedIn)).toBeGreaterThan(0)
  })
})

describe('a gap that exists only where a page meets the loaded rows', () => {
  // The paged runs above find their smallest gap inside a page almost every
  // time, so the seam gets its own case.
  const at = (id: string, timestamp: number): RedLogEvent =>
    ({ id, timestamp, agentType: 'browser', data: { subtype: 'http_flow' } }) as unknown as RedLogEvent
  const loaded = [at('b', 1000), at('c', 2000), at('d', 3000)]
  const paged = [at('a', 990), ...loaded]
  it('is the smallest gap of the track and of the lane', () => {
    const track = stepDerivation(trackGap, stepDerivation(trackGap, null, loaded), paged).state
    const lane = stepDerivation(laneGap, stepDerivation(laneGap, null, loaded, noPlugins), paged, noPlugins).state
    expect([track.min, lane.min]).toEqual([10, 10])
    expect([track.min, lane.min]).toEqual([trackGap.build(paged).min, laneGap.build(paged, noPlugins).min])
  })
  it('is missed by a lane gap that skips the seam', () => {
    const broken: typeof laneGap = { ...laneGap, prepend: (prev, all, count, p) => {
      const head = laneGap.build(all.slice(0, count), p)
      return { first: head.first, last: prev.last, min: Math.min(prev.min, head.min) }
    } }
    expect(stepDerivation(broken, stepDerivation(broken, null, loaded, noPlugins), paged, noPlugins).state.min).toBe(1000)
  })
})

describe('grownFrom', () => {
  const rowsOf = (...ids: string[]) => ids.map((id) => ({ id }) as unknown as RedLogEvent)
  it('tells an append, a prepend and rows put in between apart', () => {
    const [a, b, c, d] = rowsOf('a', 'b', 'c', 'd')
    expect(grownFrom([a, b], [a, b, c])).toEqual({ from: 2 })
    expect(grownFrom([b, c], [a, d, b, c])).toEqual({ added: [0, 1], prepended: true })
    expect(grownFrom([a, c], [a, b, c, d])).toEqual({ added: [1, 3], prepended: false })
    expect(grownFrom([b, c], [a, b, d, c])).toEqual({ added: [0, 2], prepended: false })
  })
  it('refuses anything that is not the same rows with rows added', () => {
    const [a, b, c] = rowsOf('a', 'b', 'c')
    expect(grownFrom([a, b], [b, a, c])).toBeNull()
    expect(grownFrom([a, b], [a])).toBeNull()
    expect(grownFrom([a, b], [a, ...rowsOf('b'), c])).toBeNull()
    expect(grownFrom([a, b, c], [c, a, b, c].slice(1, 3))).toBeNull()
  })
})

describe('appendedFrom', () => {
  it('recognises only an append of the very same rows', () => {
    const a = [{ id: 'a' }, { id: 'b' }] as unknown as RedLogEvent[]
    expect(appendedFrom(a, a)).toBe(2)
    expect(appendedFrom(a, [...a, { id: 'c' } as unknown as RedLogEvent])).toBe(2)
    expect(appendedFrom(a, [a[0]])).toBe(-1)
    expect(appendedFrom(a, [{ id: 'a' } as unknown as RedLogEvent, a[1], a[1]])).toBe(-1)
    expect(appendedFrom(a, [a[1], a[0], a[0]])).toBe(-1)
  })

  it('rebuilds when a parameter changes', () => {
    const rowsA = [{ id: 'a', agentType: 'agent', timestamp: 1, data: { subtype: 'tool_call' } }] as unknown as RedLogEvent[]
    const on = stepDerivation(drawnEvents, null, rowsA, true)
    const off = stepDerivation(drawnEvents, on, rowsA, false)
    expect(on.state.out).toEqual([])
    expect(off.state.out).toEqual(rowsA)
  })
})

