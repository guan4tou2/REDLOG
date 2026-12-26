import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { showWhenReady, SHOW_FALLBACK_MS } from '../src/main/window-show'

// The main window is created hidden and shown on `ready-to-show`. Found in the
// 2026-10-28 Windows acceptance: on that host (Intel Iris Xe, GPU compositing)
// a never-shown window never painted, so the event never came and every launch
// not restored maximized stayed hidden — `maximize()` was showing it, not the
// event. `--disable-gpu` brought it back. The window no longer waits on a paint
// that may not happen.

class FakeWindow extends EventEmitter {
  visible = false
  destroyed = false
  shows = 0
  inactiveShows = 0
  webContents = new EventEmitter()
  isVisible(): boolean { return this.visible }
  isDestroyed(): boolean { return this.destroyed }
  show(): void { this.shows++; this.visible = true }
  showInactive(): void { this.inactiveShows++; this.visible = true }
}

describe('the main window shows once it has loaded', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('shows on ready-to-show, and only once', () => {
    const win = new FakeWindow()
    showWhenReady(win)
    win.emit('ready-to-show')
    win.webContents.emit('did-finish-load')
    vi.advanceTimersByTime(SHOW_FALLBACK_MS * 2)
    expect(win.shows).toBe(1)
  })

  it('shows after the page has loaded when no paint ever comes', () => {
    const win = new FakeWindow()
    showWhenReady(win)
    win.webContents.emit('did-finish-load')
    vi.advanceTimersByTime(SHOW_FALLBACK_MS - 1)
    expect(win.shows).toBe(0)
    vi.advanceTimersByTime(1)
    expect(win.shows).toBe(1)
  })

  it('does not wait on a timer before the page has loaded', () => {
    const win = new FakeWindow()
    showWhenReady(win)
    vi.advanceTimersByTime(SHOW_FALLBACK_MS * 10)
    expect(win.shows).toBe(0)
  })

  it('leaves a window that was closed in the meantime alone', () => {
    const win = new FakeWindow()
    showWhenReady(win)
    win.webContents.emit('did-finish-load')
    win.destroyed = true
    vi.advanceTimersByTime(SHOW_FALLBACK_MS)
    expect(win.shows).toBe(0)
  })
})

// #275: under the e2e harness the window must not take the keyboard from the
// person whose Mac runs the suite, and by default it must not appear at all.
describe('the main window under the e2e window policy', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('comes up without activating the app when quiet', () => {
    const win = new FakeWindow()
    showWhenReady(win, { quiet: true, hidden: false })
    win.emit('ready-to-show')
    win.webContents.emit('did-finish-load')
    vi.advanceTimersByTime(SHOW_FALLBACK_MS * 2)
    expect(win.shows).toBe(0)
    expect(win.inactiveShows).toBe(1)
  })

  it('never comes up when hidden, by either route', () => {
    const win = new FakeWindow()
    showWhenReady(win, { quiet: true, hidden: true })
    win.emit('ready-to-show')
    win.webContents.emit('did-finish-load')
    vi.advanceTimersByTime(SHOW_FALLBACK_MS * 2)
    expect(win.shows + win.inactiveShows).toBe(0)
  })
})
