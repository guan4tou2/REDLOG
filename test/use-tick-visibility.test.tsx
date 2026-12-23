// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { useTick } from '../src/renderer/src/lib/useTick'

function Clock({ intervalMs = 1000, running = true }: { intervalMs?: number; running?: boolean }): JSX.Element {
  const now = useTick(intervalMs, running)
  return <span data-testid="now">{now}</span>
}

function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('useTick visibility and running guard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T00:00:00Z'))
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('pauses ticking while document is hidden and catches up immediately on return', () => {
    const { getByTestId } = render(<Clock intervalMs={1000} />)
    const t0 = Number(getByTestId('now').textContent)

    act(() => { vi.advanceTimersByTime(2000) })
    const t1 = Number(getByTestId('now').textContent)
    expect(t1 - t0).toBe(2000)

    // Hide the window: advancing time should not trigger re-renders
    act(() => { setDocumentHidden(true) })
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(Number(getByTestId('now').textContent)).toBe(t1)

    // Show the window again: catches up immediately and resumes ticking
    act(() => { setDocumentHidden(false) })
    const t2 = Number(getByTestId('now').textContent)
    expect(t2 - t1).toBe(10_000)

    act(() => { vi.advanceTimersByTime(1000) })
    expect(Number(getByTestId('now').textContent) - t2).toBe(1000)
  })

  it('does not tick while running is false and catches up when resumed', () => {
    const { getByTestId, rerender } = render(<Clock intervalMs={1000} running={false} />)
    const t0 = Number(getByTestId('now').textContent)

    act(() => { vi.advanceTimersByTime(5000) })
    expect(Number(getByTestId('now').textContent)).toBe(t0)

    rerender(<Clock intervalMs={1000} running={true} />)
    expect(Number(getByTestId('now').textContent) - t0).toBe(5000)
  })
})
