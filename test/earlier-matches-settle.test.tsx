// @vitest-environment jsdom
//
// #23: at zoom 1 the Timeline pages its whole history in, a few pages a
// second. Every page moved the page cursor, and with text in the filter box
// each move asked the main process for a count and a nearest match that the
// next page made stale: 33 of each in twenty seconds of a live recording
// (docs/records/2026-12-24/WINDOWS-NATIVE-CHECKS.md §10). The count now waits
// for the cursor to stay put. A new query is still answered at once.

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEarlierMatches } from '../src/renderer/src/hooks/useEarlierMatches'

type Props = { key: string | null; cursor: string | null; hasMore: boolean; loading?: boolean }
const parsedFor = (key: string | null) => (key ? { conditions: [], text: key, tokens: [] } : null) as never

let count: ReturnType<typeof vi.fn>
let runQuery: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  count = vi.fn(async (req: { cursor: string }) => Number(req.cursor.slice(1)))
  runQuery = vi.fn(async (req: { cursor: string }) => ({ items: [{ id: `near-${req.cursor}` }] }))
  ;(window as unknown as { redlog: unknown }).redlog = { events: { count, runQuery } }
})
afterEach(() => { vi.useRealTimers() })

const settle = (ms = 0): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const mount = (initial: Props) => renderHook(
  (p: Props) => useEarlierMatches(parsedFor(p.key), p.key, p.hasMore, p.cursor, p.loading ?? false, { current: {} }),
  { initialProps: initial }
)
const cursors = (): string[] => count.mock.calls.map(([req]) => (req as { cursor: string }).cursor)

describe('useEarlierMatches', () => {
  it('answers a new query at once', async () => {
    const hook = mount({ key: 'q', cursor: 'c7', hasMore: true })
    expect(cursors()).toEqual(['c7'])
    await settle()
    expect(hook.result.current.earlier).toEqual({ state: 'ok', count: 7, nearestId: 'near-c7' })
    hook.rerender({ key: 'q2', cursor: 'c7', hasMore: true })
    expect(cursors()).toEqual(['c7', 'c7'])
  })

  it('waits for the page cursor to stay put, and then counts from where it stopped', async () => {
    const hook = mount({ key: 'q', cursor: 'c9', hasMore: true })
    await settle()
    for (const cursor of ['c8', 'c7', 'c6']) {
      hook.rerender({ key: 'q', cursor, hasMore: true })
      await settle(200)
      // The old count is not shown against the new cursor.
      expect(hook.result.current.earlier).toEqual({ state: 'pending' })
    }
    expect(cursors()).toEqual(['c9'])
    await settle(500)
    expect(cursors()).toEqual(['c9', 'c6'])
    expect(runQuery).toHaveBeenCalledTimes(2)
    expect(hook.result.current.earlier).toEqual({ state: 'ok', count: 6, nearestId: 'near-c6' })
  })

  it('does not count while a page is on its way, however long that takes', async () => {
    const hook = mount({ key: 'q', cursor: 'c9', hasMore: true })
    await settle()
    // Each page: the cursor moves, then the next page is asked for and takes
    // longer than the settle time to arrive.
    for (const cursor of ['c8', 'c7']) {
      hook.rerender({ key: 'q', cursor, hasMore: true })
      hook.rerender({ key: 'q', cursor, hasMore: true, loading: true })
      await settle(2000)
      expect(hook.result.current.earlier).toEqual({ state: 'pending' })
    }
    expect(cursors()).toEqual(['c9'])
    hook.rerender({ key: 'q', cursor: 'c6', hasMore: true })
    await settle(500)
    expect(cursors()).toEqual(['c9', 'c6'])
    // A query typed while a page is on its way is answered at once.
    hook.rerender({ key: 'q2', cursor: 'c6', hasMore: true, loading: true })
    expect(cursors()).toEqual(['c9', 'c6', 'c6'])
  })

  it('asks nothing once every row is loaded, and a retry asks at once', async () => {
    const hook = mount({ key: 'q', cursor: 'c5', hasMore: true })
    await settle()
    hook.rerender({ key: 'q', cursor: 'c4', hasMore: true })
    hook.rerender({ key: 'q', cursor: null, hasMore: false })
    await settle(1000)
    expect(cursors()).toEqual(['c5'])
    expect(hook.result.current.earlier).toEqual({ state: 'none' })

    hook.rerender({ key: 'q', cursor: 'c3', hasMore: true })
    expect(cursors()).toEqual(['c5', 'c3'])
    await settle()
    act(() => { hook.result.current.retryEarlier() })
    expect(cursors()).toEqual(['c5', 'c3', 'c3'])
  })
})
