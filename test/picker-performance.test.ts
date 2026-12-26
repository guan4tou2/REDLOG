import { describe, it, expect } from 'vitest'
// @ts-expect-error: a plain .mjs module without types, run by visual/compare.mjs
import { checkPicker, judgePicker, summarize } from '../visual/picker-performance.mjs'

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
