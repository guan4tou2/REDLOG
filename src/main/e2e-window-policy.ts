// How RedLog's windows appear while the e2e harness drives it (#275).
//
// The harness runs on the developer's own Mac as well as on CI, and every
// launch that put a window on the screen took the keyboard from whatever the
// developer was typing into, with a Dock icon bouncing beside it. So under the
// harness RedLog is quiet by default: no window is ever shown, the page keeps
// rendering at full rate (paintWhenInitiallyHidden is Electron's default, and
// throttling is off), there is no Dock icon on macOS, and RedLog never
// focuses a window on its own.
//
// REDLOG_E2E_SHOW (read in test-hooks.ts) changes that per launch:
// - '1': windows are shown and focused as for an operator. For a spec that
//   needs real OS focus, such as typing into a terminal.
// - 'inactive': on screen without activating the app, for a spec that needs
//   a window the compositor draws.
//
// Linux keeps the operator's behaviour. There the harness runs only under
// xvfb on CI, where a window takes no one's keyboard, and a hidden window is
// not what CI should test: in run 51894019574 a never-shown window left
// Playwright waiting for a button to be "stable" and dropped a drag on the
// timeline, and a Ctrl+, shortcut never opened Settings. Those three specs
// passed on main with shown windows.
//
// Pure: index.ts resolves the policy once from TestHooks and passes it on.

import type { TestHooks } from './test-hooks'

export interface WindowPolicy {
  /** Show without activating the app, and skip RedLog's own focus() calls. */
  quiet: boolean
  /** Never put a window on the screen on RedLog's own account. Implies quiet. */
  hidden: boolean
  /** macOS: no Dock icon, whatever the operator's Dock setting says. */
  hideDock: boolean
}

export const NORMAL_WINDOWS: Readonly<WindowPolicy> = Object.freeze({ quiet: false, hidden: false, hideDock: false })

export function windowPolicy(hooks: Pick<TestHooks, 'e2e' | 'windows'>, platform: NodeJS.Platform): WindowPolicy {
  if (!hooks.e2e || hooks.windows === 'normal' || platform === 'linux') return { ...NORMAL_WINDOWS }
  return { quiet: true, hidden: hooks.windows === 'hidden', hideDock: platform === 'darwin' }
}

/** Constructor options the policy adds to a window: a hidden one keeps
 *  rendering at full rate, since nothing will ever make it visible. */
export function windowCreateOptions(policy: WindowPolicy): { show?: false; webPreferences?: { backgroundThrottling: false } } {
  return policy.hidden ? { show: false, webPreferences: { backgroundThrottling: false } } : {}
}

export interface PresentableWindow {
  isDestroyed(): boolean
  isMinimized?(): boolean
  restore?(): void
  show(): void
  showInactive(): void
  focus(): void
}

/** Bring a window up the way the policy allows. `focus` is RedLog asking for
 *  the keyboard (a second launch, the marker shortcut). */
export function presentWindow(win: PresentableWindow | null | undefined, policy: WindowPolicy, opts: { focus?: boolean } = {}): void {
  if (!win || win.isDestroyed() || policy.hidden) return
  if (policy.quiet) { win.showInactive(); return }
  if (opts.focus && win.isMinimized?.()) win.restore?.()
  win.show()
  if (opts.focus) win.focus()
}
