// @vitest-environment jsdom
// The network named beside the internal IP, on the dashboard card and on the
// HUD. Both read the same link from the same status and say it with the same
// words (src/renderer/src/lib/linkLabel.ts).
//
// What this pins: the card used to show an address and nothing about where it
// came from, so a Tailscale address shown as "the" internal IP looked like any
// other; and a tunnel on the route was named after the Wi-Fi underneath it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import IPStatusCard from '../src/renderer/src/components/IPStatusCard'
import OverlayApp from '../src/renderer/src/OverlayApp'

const noop = (): void => {}
let current: unknown = null

function installBridge(): void {
  const named: Record<string, Record<string, unknown>> = {
    ip: { getStatus: async () => current, onStatus: () => noop },
    recording: { get: async () => true, onChange: () => noop },
    config: { getPrefs: async () => ({ showMarkButton: true }) },
    pivots: { getActive: async () => [], onChange: () => noop },
    overlay: { isVisible: async () => false, onVisibilityChanged: () => noop, onInteractive: () => noop }
  }
  const area = (name: string): unknown => new Proxy(named[name] ?? {}, {
    get: (target, fn: string) => fn in target ? target[fn] : fn.startsWith('on') ? () => noop : async () => undefined
  })
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy({}, { get: (_t, name: string) => area(name) })
}

const status = (link?: { type: string; name: string }): unknown =>
  ({ ipSafety: 'unknown', externalIP: '198.51.100.7', internalIP: '10.0.0.2', lastCheck: Date.now(), error: null, ...(link ? { link } : {}) })

beforeEach(() => { window.localStorage.clear(); installBridge() })
afterEach(() => { cleanup(); current = null })

/** What the card and the HUD each put beside the internal IP; `null` when there is nothing there. */
async function shown(locale: 'en' | 'zh-TW'): Promise<{ card: string | null; hud: string | null }> {
  window.localStorage.setItem('redlog-locale', locale)
  render(<I18nProvider><IPStatusCard /></I18nProvider>)
  await screen.findByTestId('ip-state')
  const card = screen.queryByTestId('ip-link')?.textContent ?? null
  cleanup()
  render(<I18nProvider><OverlayApp /></I18nProvider>)
  await act(async () => {})
  return { card, hud: screen.queryByTestId('hud-link')?.textContent ?? null }
}

describe('the network named beside the internal IP', () => {
  it.each([
    ['a Wi-Fi whose name may be shown', { type: 'wifi', name: 'Office-5G' }, 'Office-5G', 'Office-5G'],
    ['a Wi-Fi whose name is withheld', { type: 'wifi', name: '' }, 'Wi-Fi', 'Wi-Fi'],
    ['a tunnel, by its adapter', { type: 'tunnel', name: 'Tailscale' }, 'Tailscale', 'Tailscale'],
    ['a wired link, in the reader\'s language', { type: 'wired', name: '' }, 'Wired', '有線']
  ] as const)('%s', async (_name, link, en, zh) => {
    current = status(link)
    expect(await shown('en')).toEqual({ card: en, hud: en })
    cleanup()
    expect(await shown('zh-TW')).toEqual({ card: zh, hud: zh })
  })

  it.each([
    ['a link that is not known', { type: 'unknown', name: '' }],
    ['a status with no link in it', undefined]
  ] as const)('%s leaves the address alone', async (_name, link) => {
    current = status(link)
    expect(await shown('en')).toEqual({ card: null, hud: null })
  })

  it('the card keeps the address itself readable on its own', async () => {
    current = status({ type: 'tunnel', name: 'Tailscale' })
    render(<I18nProvider><IPStatusCard /></I18nProvider>)
    const link = await screen.findByTestId('ip-link')
    expect(link.parentElement?.firstChild?.textContent).toBe('10.0.0.2')
  })
})
