import { describe, it, expect } from 'vitest'
import { presentWindow, windowCreateOptions, windowPolicy, NORMAL_WINDOWS, type PresentableWindow } from '../src/main/e2e-window-policy'

// #275: local e2e runs took the keyboard and put windows and a Dock icon on
// the developer's screen. These are the options the harness's windows get,
// checked without opening one.
describe('windowPolicy', () => {
  it('changes nothing outside the e2e harness, on any platform', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(windowPolicy({ e2e: false, windows: 'normal' }, platform)).toEqual(NORMAL_WINDOWS)
      // A window mode without the harness is not honoured (test-hooks.ts never
      // sets one, but the policy does not trust that either).
      expect(windowPolicy({ e2e: false, windows: 'hidden' }, platform)).toEqual(NORMAL_WINDOWS)
    }
  })

  it('by default under the harness: no window shown, no focus taken, no Dock icon on macOS', () => {
    expect(windowPolicy({ e2e: true, windows: 'hidden' }, 'darwin')).toEqual({ quiet: true, hidden: true, hideDock: true })
    expect(windowPolicy({ e2e: true, windows: 'hidden' }, 'win32')).toEqual({ quiet: true, hidden: true, hideDock: false })
  })

  it('on Linux (CI under xvfb) windows behave as for an operator', () => {
    for (const windows of ['hidden', 'inactive', 'normal'] as const) {
      expect(windowPolicy({ e2e: true, windows }, 'linux')).toEqual(NORMAL_WINDOWS)
    }
  })

  it('REDLOG_E2E_SHOW=inactive: on screen, still no focus and no Dock icon', () => {
    expect(windowPolicy({ e2e: true, windows: 'inactive' }, 'darwin')).toEqual({ quiet: true, hidden: false, hideDock: true })
  })

  it('REDLOG_E2E_SHOW=1: shown and focused as for an operator, for specs that need real focus', () => {
    expect(windowPolicy({ e2e: true, windows: 'normal' }, 'darwin')).toEqual(NORMAL_WINDOWS)
  })
})

describe('windowCreateOptions', () => {
  it('adds nothing unless hidden', () => {
    expect(windowCreateOptions(NORMAL_WINDOWS)).toEqual({})
    expect(windowCreateOptions({ quiet: true, hidden: false, hideDock: true })).toEqual({})
  })

  it('creates a hidden window that never shows and still renders at full rate', () => {
    expect(windowCreateOptions({ quiet: true, hidden: true, hideDock: false }))
      .toEqual({ show: false, webPreferences: { backgroundThrottling: false } })
  })
})

function fakeWindow(minimized = false): PresentableWindow & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    isDestroyed: () => false,
    isMinimized: () => minimized,
    restore: () => { calls.push('restore') },
    show: () => { calls.push('show') },
    showInactive: () => { calls.push('showInactive') },
    focus: () => { calls.push('focus') }
  }
}

describe('presentWindow', () => {
  it('shows and focuses as before outside the harness', () => {
    const win = fakeWindow(true)
    presentWindow(win, NORMAL_WINDOWS, { focus: true })
    expect(win.calls).toEqual(['restore', 'show', 'focus'])
    const plain = fakeWindow()
    presentWindow(plain, NORMAL_WINDOWS)
    expect(plain.calls).toEqual(['show'])
  })

  it('never focuses or activates under a quiet policy, even when asked to', () => {
    const win = fakeWindow(true)
    presentWindow(win, { quiet: true, hidden: false, hideDock: true }, { focus: true })
    expect(win.calls).toEqual(['showInactive'])
  })

  it('does nothing at all when hidden', () => {
    const win = fakeWindow()
    presentWindow(win, { quiet: true, hidden: true, hideDock: false }, { focus: true })
    expect(win.calls).toEqual([])
  })

  it('ignores a missing or destroyed window', () => {
    expect(() => presentWindow(null, NORMAL_WINDOWS)).not.toThrow()
    const gone = { ...fakeWindow(), isDestroyed: () => true }
    presentWindow(gone, NORMAL_WINDOWS, { focus: true })
    expect(gone.calls).toEqual([])
  })
})
