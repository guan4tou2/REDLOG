// @vitest-environment jsdom
//
// The status bar, the dashboard card and the HUD show an IP status as safe
// only when it carries an address and no failed read. Each test hands every
// surface the same status; a "safe" with no address in it is the shape a
// stubbed `ip:getStatus` produced in a reference screenshot (the field named
// `publicIP`), which the bar rendered as SAFE beside an External IP of "—".

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'

import { IpStatus } from '../src/renderer/src/components/shell/IpStatus'
import { IssueMonitor } from '../src/renderer/src/components/IssueMonitor'
import IPStatusCard from '../src/renderer/src/components/IPStatusCard'
import OverlayApp from '../src/renderer/src/OverlayApp'
import { _resetCaptureHealth } from '../src/renderer/src/lib/captureHealthStore'
import { _resetIssues, raiseIssue, snapshotIssues } from '../src/renderer/src/lib/issues'

const noop = (): void => {}
let current: unknown = null
let anchorStatus: { status: 'failed'; createdAt: number } | null = null

function installBridge(): void {
  const named: Record<string, Record<string, unknown>> = {
    ip: { getStatus: async () => current, onStatus: () => noop },
    recording: { get: async () => true, onChange: () => noop },
    config: { getPrefs: async () => ({ showMarkButton: true }) },
    pivots: { getActive: async () => [], onChange: () => noop },
    events: { getCount: async () => (anchorStatus ? 1 : 0), onNewBatch: () => noop },
    chain: { length: async () => 1, anchors: async () => anchorStatus ? [anchorStatus] : [] },
    capture: { health: async () => anchorStatus ? { verdict: 'healthy' } : null },
    overlay: { isVisible: async () => false, onVisibilityChanged: () => noop, onInteractive: () => noop },
    scope: { getObservationCount: async () => 0, isConfigured: async () => false, getLastRecompute: async () => null },
    project: { active: async () => ({ createdAt: Date.now() - 60_000 }) }
  }
  const area = (name: string): unknown => new Proxy(named[name] ?? {}, {
    get: (target, fn: string) => fn in target ? target[fn] : fn.startsWith('on') ? () => noop : async () => undefined
  })
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy({}, { get: (_t, name: string) => area(name) })
}

beforeEach(() => {
  window.localStorage.clear(); window.localStorage.setItem('redlog-locale', 'en')
  _resetCaptureHealth(); _resetIssues(); installBridge()
})
afterEach(() => { cleanup(); current = null; anchorStatus = null })

const topBarWord = async (): Promise<string> => {
  render(<I18nProvider><IpStatus /><IssueMonitor /></I18nProvider>)
  await act(async () => {})
  return screen.getByTestId('titlebar-ip').firstElementChild?.textContent ?? ''
}
const cardTag = async (): Promise<string> => {
  render(<I18nProvider><IPStatusCard /></I18nProvider>)
  return (await screen.findByTestId('ip-state')).textContent ?? ''
}
const hudText = async (): Promise<string> => {
  render(<I18nProvider><OverlayApp /></I18nProvider>)
  await act(async () => {})
  return document.body.textContent ?? ''
}

describe.each([['en', en], ['zh-TW', zh]] as const)('long IP messages in %s', (lang, locale) => {
  it.each([
    ['safe', 'ip.safeIp'], ['exposed', 'ip.exposedIp'], ['unknown', 'ip.unknownIp']
  ] as const)('shares the %s status between the dashboard and HUD', async (safety, key) => {
    localStorage.setItem('redlog-locale', lang)
    current = { ipSafety: safety, externalIP: '198.51.100.7', internalIP: '10.0.0.2', lastCheck: Date.now(), error: null }
    const dashboard = await cardTag()
    await hudText()
    if (safety !== 'exposed') fireEvent.click(screen.getByTestId('hud-expand'))
    expect(dashboard).toBe(locale[key])
    expect(screen.getByTestId('hud-kv').children[1].textContent).toBe(dashboard)
  })

  it('keeps the exposed sentence within the safe sentence length', () => {
    expect(locale['ip.exposedIp'].length).toBeLessThanOrEqual(locale['ip.safeIp'].length)
  })
})

const cases: Array<[string, unknown]> = [
  ['no address field at all (the stub shape)', { ipSafety: 'safe', publicIP: '192.0.2.10', internalIP: '192.0.2.20', lastCheck: 0 }],
  ['a null address', { ipSafety: 'safe', externalIP: null, internalIP: '10.0.0.2', lastCheck: Date.now(), error: null }],
  ['an empty address', { ipSafety: 'safe', externalIP: '', internalIP: '10.0.0.2', lastCheck: Date.now(), error: null }]
]

describe.each(cases)('safe with %s is shown as unknown', (_name, status) => {
  beforeEach(() => { current = status })
  it('on the top bar', async () => { expect(await topBarWord()).toBe('IP unknown') })
  it('on the dashboard card', async () => { expect(await cardTag()).toBe('Unknown IP') })
  it('on the HUD', async () => {
    const text = await hudText()
    expect(text).toContain('IP?')
    expect(text).not.toContain('SAFE')
  })
})

// What main now sends for "only an exposed list, address not on it": unknown,
// with an address and no error (the verdict is still presumed_safe there).
describe('an address that matched no safe list is shown as unknown', () => {
  beforeEach(() => { current = { ipSafety: 'unknown', externalIP: '198.51.100.7', internalIP: '10.0.0.2', lastCheck: Date.now(), error: null } })
  it('on the top bar', async () => { expect(await topBarWord()).toBe('IP unknown') })
  it('on the dashboard card', async () => { expect(await cardTag()).toBe('Unknown IP') })
  it('on the HUD', async () => {
    const text = await hudText()
    expect(text).toContain('IP?')
    expect(text).not.toContain('SAFE')
  })
})

describe('safe with a failed read is not shown as safe', () => {
  beforeEach(() => { current = { ipSafety: 'safe', externalIP: '198.51.100.7', internalIP: '10.0.0.2', lastCheck: Date.now(), error: 'All IP providers failed' } })
  it('on the top bar', async () => { expect(await topBarWord()).toBe('IP unknown') })
  it('on the HUD', async () => {
    const text = await hudText()
    expect(text).not.toContain('SAFE')
  })
})

describe('safe with a read address stays safe', () => {
  beforeEach(() => { current = { ipSafety: 'safe', externalIP: '198.51.100.7', internalIP: '10.0.0.2', lastCheck: Date.now(), error: null } })
  it('on the top bar', async () => { expect(await topBarWord()).toBe('IP safe') })
  it('on the dashboard card', async () => { expect(await cardTag()).toBe('Matches your safe-IP list') })
  it('on the HUD', async () => { expect(await hudText()).toContain('SAFE') })
})

describe('external IP lookups disabled by Settings', () => {
  beforeEach(() => {
    current = { offline: true, ipSafety: 'unknown', externalIP: '198.51.100.7', internalIP: '10.0.0.2', error: 'offline (air-gap)' }
  })
  it('shows the setting on the dashboard card without a retry or stale address', async () => {
    expect(await cardTag()).toBe('External IP lookup off in Settings')
    expect(screen.queryByText('offline (air-gap)')).toBeNull()
    expect(screen.queryByText('198.51.100.7')).toBeNull()
  })
  it('shows the setting on the top bar without raising a lookup issue', async () => {
    expect(await topBarWord()).toBe('Offline mode')
    expect(screen.getByTestId('titlebar-ip').classList).toContain('text-redlog-text-dim')
    expect(snapshotIssues().some(({ id }) => id === 'ip')).toBe(false)
  })
  it('clears active anchor warnings from the issue store', async () => {
    raiseIssue({ id: 'integrity', tier: 'attention', title: 'The last anchor failed', fix: 'anchor-now' })
    raiseIssue({ id: 'anchor', tier: 'attention', title: 'Manual anchor failed' })
    await topBarWord()
    expect(snapshotIssues().filter(({ id }) => id === 'anchor' || id === 'integrity')).toEqual([])
  })
  it('does not raise an anchor failure when the capture probe returns an old failure', async () => {
    anchorStatus = { status: 'failed', createdAt: Date.now() }
    await topBarWord()
    expect(snapshotIssues().find(({ id }) => id === 'integrity')).toBeUndefined()
  })
})
