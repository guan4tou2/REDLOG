import { describe, it, expect, vi, beforeEach } from 'vitest'

// #275: the options RedLog's two windows are created with under the e2e window
// policy, read from the constructor without opening a window.
const created: Array<{ opts: Record<string, unknown>; calls: string[] }> = []

vi.mock('electron', () => {
  class BrowserWindow {
    calls: string[] = []
    webContents = { setWindowOpenHandler: () => {}, on: () => {}, once: () => {} }
    constructor(opts: Record<string, unknown>) { created.push({ opts, calls: this.calls }) }
    once(): void {}
    isVisible(): boolean { return false }
    isDestroyed(): boolean { return false }
    show(): void { this.calls.push('show') }
    showInactive(): void { this.calls.push('showInactive') }
    setIgnoreMouseEvents(): void {}
    setAlwaysOnTop(): void {}
    setVisibleOnAllWorkspaces(): void {}
    loadURL(): void {}
    loadFile(): void {}
  }
  return { BrowserWindow, screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) } }
})
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('../src/main/context-menu', () => ({ attachContextMenu: () => {} }))

const { createMainWindow, createOverlayWindow } = await import('../src/main/windows')
const { windowPolicy } = await import('../src/main/e2e-window-policy')

const INACTIVE = windowPolicy({ e2e: true, windows: 'inactive' }, 'darwin')
const HIDDEN = windowPolicy({ e2e: true, windows: 'hidden' }, 'darwin')

beforeEach(() => { created.length = 0 })

describe('the main window', () => {
  it('is created hidden in every mode, and keeps its usual throttling unless hidden', () => {
    createMainWindow(undefined)
    createMainWindow(undefined, INACTIVE)
    expect(created.map((c) => c.opts.show)).toEqual([false, false])
    for (const c of created) expect((c.opts.webPreferences as Record<string, unknown>).backgroundThrottling).toBeUndefined()
  })

  it('the harness default: never shown and never throttled, the sandbox untouched', () => {
    createMainWindow(undefined, HIDDEN)
    const prefs = created[0].opts.webPreferences as Record<string, unknown>
    expect(created[0].opts.show).toBe(false)
    expect(prefs.backgroundThrottling).toBe(false)
    expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false })
  })
})

describe('the HUD window', () => {
  it('outside the harness is created visible, as before', () => {
    createOverlayWindow(null, { show: true })
    expect(created[0].opts.show).toBe(true)
    expect(created[0].calls).toEqual([])
  })

  it('REDLOG_E2E_SHOW=inactive: created hidden and shown without activating the app', () => {
    createOverlayWindow(null, { show: true, policy: INACTIVE })
    expect(created[0].opts.show).toBe(false)
    expect(created[0].calls).toEqual(['showInactive'])
  })

  it('stays hidden when the HUD is off, in any mode', () => {
    createOverlayWindow(null, { show: false, policy: INACTIVE })
    expect(created[0].opts.show).toBe(false)
    expect(created[0].calls).toEqual([])
  })

  it('the harness default never puts it on the screen', () => {
    createOverlayWindow(null, { show: true, policy: HIDDEN })
    expect(created[0].opts.show).toBe(false)
    expect(created[0].calls).toEqual([])
  })
})

// Production is unchanged: with REDLOG_E2E unset (or in a packaged release
// build, which ignores it) the windows get exactly the options they had.
describe('with REDLOG_E2E unset', () => {
  it('resolves to the normal policy and the windows are created as before', async () => {
    const { resolveTestHooks } = await import('../src/main/test-hooks')
    for (const [env, packaged] of [[{}, false], [{ REDLOG_E2E_SHOW: 'inactive' }, false], [{ REDLOG_E2E: '1' }, true]] as const) {
      created.length = 0
      const policy = windowPolicy(resolveTestHooks(env, packaged, false), 'darwin')
      expect(policy).toEqual({ quiet: false, hidden: false, hideDock: false })
      createMainWindow(undefined, policy)
      createOverlayWindow(null, { show: true, policy })
      const [main, hud] = created
      expect(main.opts.show).toBe(false)
      expect('backgroundThrottling' in (main.opts.webPreferences as object)).toBe(false)
      expect(hud.opts.show).toBe(true)
      expect(hud.calls).toEqual([])
    }
  })
})
