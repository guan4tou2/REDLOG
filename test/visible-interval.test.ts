// @vitest-environment jsdom
//
// #153 item 5. RedLog spends most of an engagement hidden behind the
// operator's own tools. A timer that only redraws a counter or re-reads a
// status for a card did that every second, or every few, for a window nobody
// was looking at. `visibleInterval` takes the timer down while the window is
// hidden; the second half of this file is the list of timers that may still
// use `setInterval`, and why.
//
// This file drives `document.hidden` by hand. It cannot be an e2e spec:
// Playwright turns Chromium's focus emulation on for every page it attaches
// to, and such a page reports itself visible whatever its window does — hide
// or minimise the window under Playwright and `document.hidden` stays false.
// A bare Electron 45 window on Windows does report `hidden` for both, and the
// app does when it is started with a debugging port and asked over plain
// `Runtime.evaluate` (measured 2026-12-23; the PR for #153 item 5 has the
// figures).

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { visibleInterval } from '../src/renderer/src/lib/visibleInterval'

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('visibleInterval', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  })
  afterEach(() => { vi.useRealTimers() })

  it('ticks on its interval while the window is shown', () => {
    const tick = vi.fn()
    const stop = visibleInterval(tick, 1000)
    vi.advanceTimersByTime(3000)
    expect(tick).toHaveBeenCalledTimes(3)
    stop()
  })

  it('does not tick while the window is hidden, however long that is', () => {
    const tick = vi.fn()
    const stop = visibleInterval(tick, 1000)
    vi.advanceTimersByTime(1000)
    setHidden(true)
    vi.advanceTimersByTime(3_600_000)
    expect(tick).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount(), 'the timer is taken down, not left running and ignored').toBe(0)
    stop()
  })

  it('ticks once at once when the window comes back, then on its interval again', () => {
    const tick = vi.fn()
    const stop = visibleInterval(tick, 1000)
    setHidden(true)
    vi.advanceTimersByTime(60_000)
    setHidden(false)
    expect(tick).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2000)
    expect(tick).toHaveBeenCalledTimes(3)
    stop()
  })

  it('started in a hidden window, waits for the window and then ticks', () => {
    setHidden(true)
    const tick = vi.fn()
    const stop = visibleInterval(tick, 1000)
    vi.advanceTimersByTime(5000)
    expect(tick).not.toHaveBeenCalled()
    setHidden(false)
    expect(tick).toHaveBeenCalledTimes(1)
    stop()
  })

  it('a second "shown" with no "hidden" between them starts no second timer', () => {
    const tick = vi.fn()
    const stop = visibleInterval(tick, 1000)
    setHidden(false)
    setHidden(false)
    vi.advanceTimersByTime(1000)
    expect(tick).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)
    stop()
  })

  it('stopped, it never ticks again: not on the interval, not on a return to view', () => {
    const tick = vi.fn()
    const stop = visibleInterval(tick, 1000)
    stop()
    vi.advanceTimersByTime(5000)
    setHidden(true)
    setHidden(false)
    expect(tick).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('may stop itself from inside its own tick', () => {
    let stop: () => void = () => {}
    const tick = vi.fn(() => stop())
    stop = visibleInterval(tick, 1000)
    vi.advanceTimersByTime(5000)
    expect(tick).toHaveBeenCalledTimes(1)
  })
})

// The renderer's timers, by file. A new `setInterval` in the renderer fails
// this until it is either moved onto `visibleInterval` / `useTick` or added
// here with the reason it must run in a hidden window.
const MAY_USE_SET_INTERVAL: Record<string, string> = {
  'lib/visibleInterval.ts': 'the helper itself',
  'lib/useTick.ts': 'takes its own timer down while the window is hidden (test/use-tick-visibility.test.tsx)',
  'OverlayApp.tsx': 'the HUD is its own window; both timers check document.hidden themselves (#37)',
  // Not decided, so not changed: its reads feed the issue list as well as the
  // cards, it is shared by several readers and it has its own stall and re-run
  // handling. Whether it may stop in a hidden window is still open on #153.
  'lib/captureHealthStore.ts': 'left as it was; see the note above'
}

describe('timers in the renderer', () => {
  it('only the listed files call setInterval', () => {
    const root = path.resolve(__dirname, '../src/renderer/src')
    const found: string[] = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.tsx?$/.test(entry.name) && /\bsetInterval\(/.test(fs.readFileSync(full, 'utf8'))) {
          found.push(path.relative(root, full).split(path.sep).join('/'))
        }
      }
    }
    walk(root)
    expect(found.sort()).toEqual(Object.keys(MAY_USE_SET_INTERVAL).sort())
  })
})
