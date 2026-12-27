import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { coalesceLiveBatches, liveBatchHub } from '../src/preload/live-batch'

// docs/ARCHITECTURE.md §4: the renderer takes a high-rate stream in 250–500 ms
// batches. Main sends one `events:new-batch` per event-loop turn, and a
// scanner that posts each request on its own makes that one batch per event.

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A source that sends one batch of `size` events every `everyMs`, the way
 *  main's per-turn flush does under a scanner, and the hub on top of it. */
function stream(everyMs: number, count: number, size = 1) {
  let emit: ((items: number[]) => void) | null = null
  const hub = liveBatchHub<number>(onBatch => { emit = onBatch; return () => { emit = null } })
  const delivered: Array<{ at: number; items: number[] }> = []
  const start = Date.now()
  const stop = hub.subscribe(items => delivered.push({ at: Date.now() - start, items }))
  let next = 0
  for (let i = 0; i < count; i++) {
    vi.advanceTimersByTime(i === 0 ? 0 : everyMs)
    emit!(Array.from({ length: size }, () => next++))
  }
  vi.advanceTimersByTime(1000)
  return { delivered, sent: next, stop, emitted: () => emit }
}

it('merges 2000 single-event batches a second into 5 deliveries, in order, none lost', () => {
  // Before: each IPC batch reached every subscriber, 2000 deliveries.
  const { delivered, sent } = stream(0.5, 2000)
  const all = delivered.flatMap(d => d.items)
  expect(all).toEqual(Array.from({ length: sent }, (_, i) => i))
  expect(delivered.length).toBeLessThanOrEqual(6)
  console.log(`live-batch: ${sent} events in ${sent} IPC batches over 1 s -> ${delivered.length} deliveries`)
})

it('sends a lone batch at once and holds a following one at most one window', () => {
  const { delivered } = stream(100, 3)
  // t=0 at once; t=100 and t=200 wait for the window that opened at 0, then
  // the next one: never longer than 250 ms after they arrived.
  expect(delivered.map(d => d.items)).toEqual([[0], [1, 2]])
  expect(delivered[0].at).toBe(0)
  expect(delivered[1].at).toBe(250)
})

it('sends batches 250 ms or more apart as they come', () => {
  const { delivered } = stream(300, 4)
  expect(delivered.map(d => [d.at, d.items])).toEqual([[0, [0]], [300, [1]], [600, [2]], [900, [3]]])
})

it('gives a subscriber only what arrived after it subscribed, and keeps going when one throws', () => {
  const reported: unknown[] = []
  const report = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(run => { try { run() } catch (error) { reported.push(error) } })
  let emit: (items: string[]) => void = () => {}
  const hub = liveBatchHub<string>(onBatch => { emit = onBatch; return () => {} })
  const first: string[][] = [], late: string[][] = []
  hub.subscribe(items => { first.push(items); throw new Error('view failed') })
  emit(['a'])
  emit(['b'])
  hub.subscribe(items => late.push(items))
  emit(['c'])
  vi.advanceTimersByTime(250)
  report.mockRestore()
  expect(first).toEqual([['a'], ['b', 'c']])
  expect(late).toEqual([['c']])
  expect(reported.map(error => (error as Error).message)).toEqual(['view failed', 'view failed'])
})

it('listens while anyone subscribes and drops what is held when the last one leaves', () => {
  const deliver = vi.fn()
  const listen = vi.fn((onBatch: (items: number[]) => void) => { held = onBatch; return unlisten })
  const unlisten = vi.fn()
  let held: ((items: number[]) => void) | null = null
  const hub = liveBatchHub<number>(listen)
  const a = hub.subscribe(deliver), b = hub.subscribe(deliver)
  expect(listen).toHaveBeenCalledTimes(1)
  held!([1])
  held!([2])
  a()
  b()
  expect(unlisten).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1000)
  expect(deliver.mock.calls).toEqual([[[1]], [[1]]])
  hub.subscribe(deliver)
  expect(listen).toHaveBeenCalledTimes(2)
})

it('ignores an empty batch and lets a cancelled sink start over', () => {
  const deliver = vi.fn()
  const sink = coalesceLiveBatches<number>(deliver)
  sink.push([])
  expect(deliver).not.toHaveBeenCalled()
  sink.push([1])
  sink.push([2])
  sink.cancel()
  sink.push([3])
  expect(deliver.mock.calls).toEqual([[[1]], [[3]]])
})
