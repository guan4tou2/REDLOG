// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings, { type SettingsPage } from '../src/renderer/src/components/Settings'
import { I18nProvider } from '../src/renderer/src/i18n'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'

// The save bar speaks only when there is something to say: a write in flight,
// a write that landed, a write that failed. A permanent "changes save
// automatically" line sat on every page, including the ones whose values do
// not go through this form at all. The status bar has its own row so wrapped
// recovery actions never cover the last field.

const text = en as Record<string, string>
type Op = { path: string[]; value?: unknown }
let release: ((ok: boolean) => void) | null = null

const config = (): Record<string, unknown> => ({
  engagement: { id: 'p-bar', activeTarget: null },
  operator: { id: 'op', name: 'Op' },
  network: { whitelist: [], blacklist: [], checkInterval: 61, providers: [], confirmations: 3, ipMode: 'auto', vpnAdapters: [] },
  scope: { warnOnViolation: true, targets: [], excludeTargets: [], personalDomains: [], scopeFile: '' },
  screenshot: { quality: 85 }, processMonitor: {}, connectionMonitor: {}, fileWatcher: {}, optionalCapture: {},
  loot: { disabledRules: [] }, retention: { loggedTier: { keepDays: 7 } }
})

beforeEach(() => {
  release = null
  localStorage.setItem('redlog-locale', 'en')
  let disk = config()
  const known: Record<string, unknown> = {
    platform: 'linux',
    config: {
      get: async () => structuredClone(disk),
      patch: (p: { ops: Op[] }) => new Promise((resolve) => {
        release = (ok) => {
          release = null
          if (!ok) { resolve({ ok: false, reason: 'io' }); return }
          for (const op of p.ops) {
            let cur = disk as Record<string, unknown>
            for (const k of op.path.slice(0, -1)) cur = (cur[k] ??= {}) as Record<string, unknown>
            cur[op.path[op.path.length - 1]] = op.value
          }
          disk = structuredClone(disk)
          resolve({ ok: true, config: structuredClone(disk), revision: 'r' })
        }
      })
    },
    project: { active: async () => ({ id: 'p-bar', name: 'A' }), close: async () => true },
    hooks: { detect: async () => [] },
    plugins: { list: async () => [], eventTypes: async () => [], officialAgents: async () => [] },
    loot: { rules: async () => [] }
  }
  const fallback = (): unknown => new Proxy({}, { get: (_t, prop: string) => (prop.startsWith('on') ? () => () => {} : async () => null) })
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy(known, { get: (t, prop: string) => (prop in t ? t[prop] : fallback()) })
})
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear() })

const mount = (page: SettingsPage | null): void => {
  render(<I18nProvider><Settings {...(page ? { request: { page } } : {})} /></I18nProvider>)
}
const advance = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const finish = async (ok: boolean): Promise<void> => { await act(async () => { release!(ok) }) }
const editNumber = (field: HTMLElement, value: string): void => {
  fireEvent.change(field, { target: { value } })
  fireEvent.blur(field)
}

describe('the settings save bar', () => {
  it('is absent while nothing is being saved, on the home list and on a page', async () => {
    mount(null)
    await screen.findByTestId('settings-home')
    expect(screen.queryByTestId('settings-save-bar')).toBeNull()
    fireEvent.click(document.querySelector('[data-settings-page="network"]') as HTMLElement)
    await screen.findByLabelText(text['settings.checkInterval'])
    expect(screen.queryByTestId('settings-save-bar')).toBeNull()
  })

  it('shows saving and retry in a row outside the scrolling pane', async () => {
    mount('network')
    const input = await screen.findByLabelText(text['settings.checkInterval']) as HTMLInputElement
    fireEvent.change(input, { target: { value: '45' } })
    fireEvent.blur(input)
    const bar = await screen.findByTestId('settings-save-bar', {}, { timeout: 3000 })
    expect(screen.getByTestId('settings-save-saving')).toBeTruthy()
    expect(bar.className).toMatch(/\bshrink-0\b/)
    expect(bar.previousElementSibling).toBe(screen.getByTestId('settings-content'))
    await waitFor(() => expect(release).not.toBeNull())
    release!(false)
    await screen.findByTestId('settings-save-failed')
    fireEvent.click(screen.getByRole('button', { name: text['settings.save.retry'] }))
    release!(true)
    await screen.findByTestId('settings-save-saved')
  })

  it('goes away again after a save lands', async () => {
    mount('network')
    const input = await screen.findByLabelText(text['settings.checkInterval']) as HTMLInputElement
    fireEvent.change(input, { target: { value: '45' } })
    fireEvent.blur(input)
    await screen.findByTestId('settings-save-bar', {}, { timeout: 3000 })
    await waitFor(() => expect(release).not.toBeNull())
    release!(true)
    await screen.findByTestId('settings-save-saved')
    await waitFor(() => expect(screen.queryByTestId('settings-save-bar')).toBeNull(), { timeout: 3000 })
  })

  it('keeps the last confirmed retention value and a newer failure until retry succeeds', async () => {
    mount('retention')
    const field = (): HTMLElement => screen.getByLabelText(text['settings.retentionLoggedTier'])
    await screen.findByLabelText(text['settings.retentionLoggedTier'])
    vi.useFakeTimers()
    const back = (): void => { fireEvent.click(screen.getByTestId('settings-back')) }
    // The row also counts the loot rules that are on; the days kept are last.
    const summary = (): string | undefined => screen.getByTestId('settings-home-value-retention').textContent?.split(' · ').pop()

    editNumber(field(), '14')
    back()
    expect(screen.getByTestId('settings-save-saving')).toBeTruthy()
    expect(summary()).toBe('7 days')
    await advance(350)
    await finish(true)
    expect(screen.getByTestId('settings-save-saved')).toBeTruthy()
    expect(summary()).toBe('14 days')

    fireEvent.click(document.querySelector('[data-settings-page="retention"]')!)
    editNumber(field(), '30')
    back()
    expect(screen.getByTestId('settings-save-saving')).toBeTruthy()
    expect(summary()).toBe('14 days')
    await advance(350)
    await finish(false)
    await advance(1600)
    expect(screen.getByTestId('settings-save-failed')).toBeTruthy()
    expect(summary()).toBe('14 days')

    fireEvent.click(screen.getByRole('button', { name: text['settings.save.retry'] }))
    expect(screen.getByTestId('settings-save-saving')).toBeTruthy()
    expect(summary()).toBe('14 days')
    await finish(true)
    expect(screen.getByTestId('settings-save-saved')).toBeTruthy()
    expect(summary()).toBe('30 days')
  })

  it('clears pending when a refused write leaves the restored value in place', async () => {
    mount('network')
    const field = await screen.findByLabelText(text['settings.checkInterval'])
    vi.useFakeTimers()

    editNumber(field, '45')
    await advance(350)
    editNumber(field, '61')
    await finish(false)
    await advance(350)

    expect(screen.queryByTestId('settings-save-bar')).toBeNull()
    expect(release).toBeNull()
  })

  it('focuses a matched setting and restores the focused result and scroll position on Back', async () => {
    mount(null)
    const search = await screen.findByLabelText(text['settings.searchSettings']) as HTMLInputElement
    const pane = screen.getByTestId('settings-content')
    fireEvent.change(search, { target: { value: 'keep days' } })
    const result = (): HTMLButtonElement => screen.getByText(text['settings.retentionLoggedTier']).closest('button')!
    const hit = result()
    hit.focus()
    pane.scrollTop = 120
    fireEvent.click(hit)
    expect(document.activeElement).toBe(screen.getByLabelText(text['settings.retentionLoggedTier']))
    const back = screen.getByTestId('settings-back')
    back.focus()
    fireEvent.click(back)
    expect(document.activeElement).toBe(result())
    expect(pane.scrollTop).toBe(120)
    expect((screen.getByLabelText(text['settings.searchSettings']) as HTMLInputElement).value).toBe('keep days')
  })

  it('focuses search when returning from a directly opened page', async () => {
    mount('retention')
    fireEvent.click(await screen.findByTestId('settings-back'))
    expect(document.activeElement).toBe(screen.getByLabelText(text['settings.searchSettings']))
  })

  it('renders search hits beyond the previous list limit', async () => {
    localStorage.setItem('redlog-locale', 'zh-TW')
    mount(null)
    const dict = zh as Record<string, string>
    fireEvent.change(await screen.findByLabelText(dict['settings.searchSettings']), { target: { value: '的' } })
    expect(screen.getByTestId('settings-search-results').querySelectorAll('button').length).toBeGreaterThan(30)
  })

  it('no longer ships the always-on line', () => {
    expect((en as Record<string, string>)['settings.autoSaveHint']).toBeUndefined()
    expect((zh as Record<string, string>)['settings.autoSaveHint']).toBeUndefined()
  })
})
