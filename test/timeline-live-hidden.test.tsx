// @vitest-environment jsdom
import { useRef } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTimelineLive } from '../src/renderer/src/hooks/useTimelineLive'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

// `pause(false)` runs in an effect, after the render that made the panel active.
// A batch that arrives between the two goes to the admission queue; the rows
// held while hidden are older and must go in front of it, not replace it.
it('on return keeps a batch that arrived after the render and before the effect, older rows first', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const listeners: Array<(events: any[]) => void> = []
  const matchIds = vi.fn(async ({ ids }: any) => ids)
  ;(window as any).redlog = { events: { onNewBatch: (cb: any) => { listeners.push(cb); return () => {} }, matchIds } }
  const actions = { publish: vi.fn(), count: vi.fn(), failed: vi.fn() }
  let emitted = false
  const h = renderHook(({ active }) => {
    const out = useTimelineLive(useRef({}), useRef(1), useRef(new Map()), useRef([]), actions, active)
    // During the render that makes it active: the ref is already true, the
    // effect that takes the held rows has not run.
    if (active && !emitted) { emitted = true; listeners[0]([{ id: 'late', timestamp: 3 }]) }
    return out
  }, { initialProps: { active: false } })
  act(() => { listeners[0]([{ id: 'held-1', timestamp: 1 }]); listeners[0]([{ id: 'held-2', timestamp: 2 }]) })
  expect(matchIds).not.toHaveBeenCalled()
  h.rerender({ active: true })
  await act(async () => { vi.advanceTimersByTime(300) })
  expect(matchIds).toHaveBeenCalledOnce()
  expect(matchIds.mock.calls[0][0].ids).toEqual(['held-1', 'held-2', 'late'])
})
