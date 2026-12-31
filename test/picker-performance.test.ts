import { describe, it, expect } from 'vitest'
// @ts-expect-error: a plain .mjs module without types, run by visual/compare.mjs
import { checkPicker, judgePicker, measureInterleaved, MEDIAN_FLOOR_MS, pairOrder, PAIRS, pool, summarize } from '../visual/picker-performance.mjs'

// The decision rule of the picker performance check (visual/compare.mjs), on
// synthetic rounds. The rounds are invented; only the shape of #349's failure
// (job 160542081978) is real: two stalled rounds of 22.5 and 23.4 ms in 20,
// median 3.5 against a base of 2.9, heap and counts unchanged.

// 20 rounds around 2.9 ms, in the order they ran.
const BASE_ROUNDS = [2.6, 3.1, 2.8, 2.9, 3.3, 2.7, 2.9, 3.0, 2.5, 3.4, 2.8, 2.9, 3.2, 2.6, 3.0, 2.9, 3.6, 2.7, 4.1, 2.8]

type Rounds = number[]
const measured = (samples: Rounds, over: Record<string, number> = {}): Record<string, unknown> => ({
  width: 800, scale: 1.4, rows: 7, elements: 600, heapBytes: 5_970_000, heapDelta: 10_000,
  ...summarize(samples), samples, ...over,
})
const base = measured(BASE_ROUNDS)
const verdict = (current: Record<string, unknown>): string => judgePicker(base, current).verdict

describe('the picker performance rule', () => {
  it('passes the same build measured again', () => {
    expect(verdict(measured(BASE_ROUNDS))).toBe('pass')
  })

  it('passes two stalled rounds in twenty, which failed the p95 rule', () => {
    const rounds = BASE_ROUNDS.map((ms) => ms + 0.6)
    rounds[6] = 22.5
    rounds[13] = 23.4
    const current = measured(rounds)
    expect(current.p95Ms).toBe(22.5)           // the old rule's statistic: over 16.7
    expect(verdict(current)).toBe('pass')
  })

  it('fails a real 3× slowdown, though it stays under the frame budget', () => {
    // 2.9 to 8.7 ms: the old rule (p95 over 16.7 AND over 1.5× base) passed it.
    const current = measured(BASE_ROUNDS.map((ms) => ms * 3))
    expect(current.p95Ms as number).toBeLessThan(16.7)
    const judged = judgePicker(base, current)
    expect(judged.verdict).toBe('fail')
    expect(judged.reasons.join()).toContain('median')
  })

  it('fails a 3× slowdown that also has stalled rounds', () => {
    const rounds = BASE_ROUNDS.map((ms) => ms * 3)
    rounds[2] = 40
    rounds[9] = 45
    expect(verdict(measured(rounds))).toBe('fail')
  })

  it('calls it a tail when three or more rounds are slow and the median is not', () => {
    const rounds = [...BASE_ROUNDS]
    rounds[3] = 24; rounds[8] = 26; rounds[15] = 30
    expect(verdict(measured(rounds))).toBe('tail')
  })

  it('fails on heap, mounted rows or elements whatever the times say', () => {
    expect(verdict(measured(BASE_ROUNDS, { heapDelta: 2 * 1024 ** 2 }))).toBe('fail')
    expect(verdict(measured(BASE_ROUNDS, { heapBytes: 5_970_000 + 2 * 1024 ** 2 }))).toBe('fail')
    expect(verdict(measured(BASE_ROUNDS, { rows: 41 }))).toBe('fail')
    expect(verdict(measured(BASE_ROUNDS, { elements: 851 }))).toBe('fail')
  })

  it('caps the tail limit at 100 ms and never sets it under 16.7 ms', () => {
    expect(judgePicker(base, base).tailLimit).toBe(16.7)
    const slowBase = measured(BASE_ROUNDS.map((ms) => ms * 30))
    expect(judgePicker(slowBase, slowBase).tailLimit).toBe(100)
  })

  it('throws on a final tail or fail, and not on a pass', () => {
    const rounds = [...BASE_ROUNDS]
    rounds[3] = 24; rounds[8] = 26; rounds[15] = 30
    const tail = measured(rounds)
    // A tail that the retry confirmed: compare.mjs leaves the second attempt's verdict.
    expect(() => checkPicker([base], [{ ...tail, judgement: judgePicker(base, tail) }])).toThrow(/regression/)
    expect(() => checkPicker([base], [measured(BASE_ROUNDS.map((ms) => ms * 3))])).toThrow(/regression/)
    expect(() => checkPicker([base], [measured(BASE_ROUNDS)])).not.toThrow()
  })

  it('reports the rounds in the order they ran, and sorted', () => {
    const s = summarize([5, 1, 3])
    expect(s.medianMs).toBe(3)
    expect(s.times).toEqual([1, 3, 5])
    expect(measured([5, 1, 3]).samples).toEqual([5, 1, 3])
  })
})

// #421 (run 51961319255, controls on macos-15, 390 × 1.4): base median about
// 2.55 ms, proposed 5.3 ms, rounds from 2.3 to 13.7 ms, on a change that does
// not touch the picker. The rounds below are invented to that shape.
const BASE_421 = BASE_ROUNDS.map((ms) => Number((ms * 0.88).toFixed(2)))

describe('the median rule after #421', () => {
  it('passes a proposed median 2.75 ms over a 2.55 ms base: inside the floor', () => {
    const b = measured(BASE_421)
    expect(b.medianMs).toBeCloseTo(2.55, 1)
    const rounds = BASE_421.map((ms) => Number((ms * 2.08).toFixed(2)))
    rounds[4] = 13.7
    rounds[0] = 2.3
    const current = measured(rounds)
    expect(current.medianMs as number).toBeGreaterThan(5.1)        // the old limit, 2× base
    expect((current.medianMs as number) - (b.medianMs as number)).toBeLessThan(MEDIAN_FLOOR_MS)
    expect(judgePicker(b, current).verdict).toBe('pass')
  })

  it('still fails a 3× slowdown of that row', () => {
    const b = measured(BASE_421)
    expect(judgePicker(b, measured(BASE_421.map((ms) => ms * 3))).verdict).toBe('fail')
  })

  it('fails a 2× slowdown on a row whose base median is over 3 ms', () => {
    const slow = BASE_ROUNDS.map((ms) => ms * 1.2)          // median about 3.5 ms
    const b = measured(slow)
    expect(b.medianMs as number).toBeGreaterThan(3)
    expect(judgePicker(b, measured(slow.map((ms) => ms * 2))).verdict).toBe('fail')
  })

  it('passes 1.5× on a slow row, under the ratio', () => {
    const slow = BASE_ROUNDS.map((ms) => ms * 4)            // median about 11.6 ms
    expect(judgePicker(measured(slow), measured(slow.map((ms) => ms * 1.5))).verdict).toBe('pass')
  })
})

describe('the interleaved measurement', () => {
  it('alternates which side goes first (ABBA)', () => {
    expect([0, 1, 2, 3].map(pairOrder)).toEqual([['base', 'current'], ['current', 'base'], ['base', 'current'], ['current', 'base']])
  })

  it('pools every round in the order it ran, with the largest heap', () => {
    const a = measured([1, 2], { heapBytes: 10, heapDelta: 3, rows: 7 })
    const b = measured([3, 4], { heapBytes: 30, heapDelta: 1, rows: 8 })
    const p = pool([a, b])
    expect(p.samples).toEqual([1, 2, 3, 4])
    expect(p.medianMs).toBe(2.5)
    expect([p.heapBytes, p.heapDelta, p.rows]).toEqual([30, 3, 8])
    expect(p.runs).toHaveLength(2)
  })

  // A stand-in for measurePicker: the runner's load rises through the run, so
  // whichever side is measured later is slower. `slowdown` multiplies the
  // proposed side's rounds.
  const fakeRunner = (slowdown: number) => {
    let load = 1
    const calls: string[] = []
    const measure = async (_browser: unknown, origin: string) => {
      calls.push(origin)
      load += 0.4
      const rounds = BASE_421.map((ms) => Number((ms * load * (origin === 'current' ? slowdown : 1)).toFixed(2)))
      return measured(rounds)
    }
    return { measure, calls }
  }

  it('measures both sides in turns, so a rising load does not fail an unchanged build', async () => {
    const { measure, calls } = fakeRunner(1)
    const pair = await measureInterleaved(null, { base: 'base', current: 'current' }, 390, 1.4, PAIRS, measure)
    expect(calls).toEqual(['base', 'current', 'current', 'base', 'base', 'current'])
    expect(pair.current.samples).toHaveLength(BASE_421.length * PAIRS)
    expect(judgePicker(pair.base, pair.current).verdict).toBe('pass')
  })

  it('fails an injected 3× slowdown under the same rising load', async () => {
    const { measure } = fakeRunner(3)
    const pair = await measureInterleaved(null, { base: 'base', current: 'current' }, 390, 1.4, PAIRS, measure)
    const judged = judgePicker(pair.base, pair.current)
    expect(judged.verdict).toBe('fail')
    expect(judged.reasons.join()).toContain('median')
  })
})
