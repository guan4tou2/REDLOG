// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '../src/renderer/src/components/Settings'
import { I18nProvider } from '../src/renderer/src/i18n'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The Settings home: one line per page — the page's name, its current value
// when that is cheap and certain, and `›`. The row and the page it opens use
// one name (five pages had two). A value whose read failed is not shown,
// rather than shown as 0.

// Ten pages (#138 S2): the HUD is on `general`, the loot rules on `retention`.
const PAGES = ['hooks', 'browser', 'agents', 'captureControl', 'scope', 'network', 'plugins', 'retention', 'general', 'about']
const CONFIG = {
  engagement: { id: 'proj-a', name: 'A' }, operator: { id: 'op' }, overlay: {}, optionalCapture: {}, screenshot: {},
  processMonitor: {}, connectionMonitor: {}, fileWatcher: {},
  scope: { targets: ['10.0.0.1', '10.0.0.2'], excludeTargets: ['10.0.0.9'], personalDomains: [] },
  loot: { disabledRules: ['b'] }, retention: { loggedTier: { keepDays: 30 } },
  network: { whitelist: [], blacklist: [], checkInterval: 61, providers: [], confirmations: 3, ipMode: 'auto', vpnAdapters: [] },
  browser: { binary: '', proxy: '', cdpPort: 9222, isolateProfile: true, ignoreCertErrors: false, startUrl: '', extraArgs: [] },
  httpCapture: { port: 6661, listenHost: '127.0.0.1', routeTerminals: false }
}
const plugin = (id: string): Record<string, unknown> => ({
  officialAgent: false, id, name: id, version: '1.0.0', description: '', author: 'me',
  source: 'user', tier: 'declarative', status: 'active', capabilities: [], contributes: []
})
let lootRules: () => Promise<unknown>
let pluginList: () => Promise<unknown>
let hooksDetect: () => Promise<unknown>
let captureStatus: () => Promise<unknown>
const hook = (id: string, name: string, installed: boolean): Record<string, unknown> => ({ id, name, installed, available: true, builtin: true, description: '', agentType: 'shell' })

beforeEach(() => {
  localStorage.setItem('redlog-locale', 'en')
  lootRules = async () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  // `starter-pack` is listed by main but not on the Plugins page.
  pluginList = async () => [plugin('alpha'), plugin('beta'), plugin('starter-pack')]
  // mitmproxy is on the browser page, and a user plugin's hook is not a shell.
  hooksDetect = async () => [hook('shell-zsh', 'Zsh', true), hook('shell-bash', 'Bash', false), hook('mitmproxy', 'mitmproxy', true), { ...hook('x-capture', 'X', true), builtin: false }]
  captureStatus = async () => ({ state: 'running', url: 'http://127.0.0.1:6661' })
  const fallback = (): unknown => new Proxy({}, { get: (_t, prop: string) => (prop.startsWith('on') ? () => () => {} : async () => null) })
  const known: Record<string, unknown> = {
    platform: 'darwin',
    config: { get: async () => structuredClone(CONFIG), patch: async () => ({ ok: true, config: structuredClone(CONFIG) }) },
    loot: { rules: vi.fn(() => lootRules()) },
    plugins: { list: vi.fn(() => pluginList()), officialAgents: async () => [], eventTypes: async () => [] },
    hooks: { detect: vi.fn(() => hooksDetect()) },
    httpCapture: { status: vi.fn(() => captureStatus()), onVerify: () => () => {} },
    events: { onNewBatch: () => () => {} }
  }
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy(known, { get: (t, prop: string) => (prop in t ? t[prop] : fallback()) })
})
afterEach(() => { cleanup(); localStorage.clear() })

const home = async (): Promise<HTMLElement> => {
  render(<I18nProvider><Settings /></I18nProvider>)
  return screen.findByTestId('settings-home')
}
const row = (id: string): HTMLElement => document.querySelector(`[data-settings-page="${id}"]`) as HTMLElement

describe('the Settings home', () => {
  it('keeps a search jump separate from the normal reading position', async () => {
    await home()
    const pane = screen.getByTestId('settings-content')
    fireEvent.click(row('general'))
    pane.scrollTop = 46
    fireEvent.click(screen.getByTestId('settings-back'))
    const search = screen.getByRole('textbox', { name: en['settings.searchSettings'] })
    fireEvent.change(search, { target: { value: 'font size' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(pane.scrollTop).toBe(0)
    pane.scrollTop = 243
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.click(row('general'))
    expect(pane.scrollTop).toBe(46)
  })

  it('expands a startup search result and gives the disclosure keyboard focus', async () => {
    await home()
    const search = screen.getByRole('textbox', { name: en['settings.searchSettings'] })
    fireEvent.change(search, { target: { value: en['settings.startupGroup'] } })
    fireEvent.click(screen.getByText(en['settings.startupGroup']).closest('button')!)
    const summary = screen.getByText(en['settings.startupGroup'])
    expect(summary.closest('details')?.open).toBe(true)
    expect(document.activeElement).toBe(summary)
  })

  it('restores the detail scroll position within this settings visit', async () => {
    await home()
    fireEvent.click(row('general'))
    const pane = screen.getByTestId('settings-content')
    pane.scrollTop = 80
    fireEvent.click(screen.getByTestId('settings-back'))
    fireEvent.click(row('general'))
    expect(pane.scrollTop).toBe(80)
  })

  it('moves between search and results, returns to the same match and respects composition', async () => {
    await home()
    const search = screen.getByRole('textbox', { name: en['settings.searchSettings'] })
    fireEvent.change(search, { target: { value: 'font size' } })
    const row = screen.getByText(en['settings.uiScale']).closest('button')!
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(screen.queryByTestId('settings-back')).toBeNull()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(row)
    fireEvent.keyDown(row, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(search)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(document.activeElement?.textContent).toBe(en['settings.uiScale'])
    fireEvent.click(screen.getByTestId('settings-back'))
    const result = screen.getByText(en['settings.uiScale']).closest('button')!
    expect(document.activeElement).toBe(result)
    expect(screen.getByDisplayValue('font size')).toBeTruthy()
    fireEvent.keyDown(result, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByDisplayValue(''))
    expect(screen.queryByTestId('settings-search-results')).toBeNull()
  })

  it('names each row exactly as the page it opens names itself', async () => {
    // The page heading is `pageLabel.get(tab)`; the row must read the same
    // map, not a home-only key of its own.
    const src = readFileSync(join(__dirname, '../src/renderer/src/components/Settings.tsx'), 'utf8')
    expect(src).toMatch(/<h2[^>]*>\{pageLabel\.get\(tab\)\}<\/h2>/)
    await home()
    for (const id of PAGES) {
      const key = `settings.page${id[0].toUpperCase()}${id.slice(1)}`
      expect(screen.getByTestId(`settings-home-title-${id}`).textContent, id).toBe((en as Record<string, string>)[key])
    }
    // Opening one shows that same string as its heading.
    const title = screen.getByTestId('settings-home-title-retention').textContent
    fireEvent.click(row('retention'))
    expect((await screen.findByRole('heading', { level: 2 })).textContent).toBe(title)
  })

  it('has no subtitle, no per-row description and no action word', async () => {
    const el = await home()
    expect(el.textContent).not.toMatch(/Manage RedLog|Manage|Go to scope settings|Shell hooks and PTY/)
    for (const dict of [en, zh] as Array<Record<string, string>>) {
      const left = Object.keys(dict).filter((k) => /^settings\.home\.(subtitle|manage|view|openScope|\w+\.(desc|title))$/.test(k))
      expect(left).toEqual([])
    }
  })

  it('shows the current value where it is known', async () => {
    await home()
    // The merged page says both of its counts: the loot rules on, the days kept.
    await waitFor(() => expect(screen.getByTestId('settings-home-value-retention').textContent).toBe('2 on · 30 days'))
    await waitFor(() => expect(row('plugins').textContent).toContain('2 installed'))
    expect(row('about').textContent).toMatch(/v\d+\.\d+\.\d+/)
    expect(row('scope').textContent).toContain('2 targets · 1 excluded')
    for (const id of PAGES) expect(row(id).textContent?.trim().endsWith('›'), id).toBe(true)
  })

  // The first thing an operator opens Settings for is a source that is not
  // recording. The row says which one before a page is opened.
  it('says on the row whether the shell and HTTP capture are connected', async () => {
    await home()
    await waitFor(() => expect(screen.getByTestId('settings-home-value-hooks').textContent).toBe('Zsh installed'))
    await waitFor(() => expect(screen.getByTestId('settings-home-value-browser').textContent).toBe('HTTP capture running · 127.0.0.1:6661'))
    for (const id of ['hooks', 'browser']) expect(screen.getByTestId(`settings-home-value-${id}`).className).not.toContain('text-redlog-warn')
    expect(screen.getByTestId('settings-home-value-network').textContent).toBe('0 safe · 0 exposed IPs')
    // From this project's own file: nothing switched on here.
    expect(screen.getByTestId('settings-home-value-agents').textContent).toBe('Off in this project')
  })

  it('marks a source that is not connected or not working, and does not mark one that is only stopped', async () => {
    hooksDetect = async () => [hook('shell-zsh', 'Zsh', false), hook('mitmproxy', 'mitmproxy', true)]
    captureStatus = async () => ({ state: 'unavailable', url: null })
    const first = render(<I18nProvider><Settings /></I18nProvider>)
    await waitFor(() => expect(screen.getByTestId('settings-home-value-hooks').textContent).toBe('Not installed'))
    await waitFor(() => expect(screen.getByTestId('settings-home-value-browser').textContent).toBe('mitmdump unavailable'))
    for (const id of ['hooks', 'browser']) expect(screen.getByTestId(`settings-home-value-${id}`).className).toContain('text-redlog-warn')
    first.unmount()
    captureStatus = async () => ({ state: 'stopped', url: null })
    await home()
    await waitFor(() => expect(screen.getByTestId('settings-home-value-browser').textContent).toBe('HTTP capture stopped'))
    expect(screen.getByTestId('settings-home-value-browser').className).not.toContain('text-redlog-warn')
  })

  it('shows no state, rather than "not installed" or "stopped", when the read failed', async () => {
    hooksDetect = async () => { throw new Error('ipc down') }
    captureStatus = async () => ({ state: 'something-new' })
    await home()
    await waitFor(() => expect((window.redlog.hooks.detect as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByTestId('settings-home-value-hooks')).toBeNull()
    expect(screen.queryByTestId('settings-home-value-browser')).toBeNull()
  })

  // Retention settings share a page with cleanup and delivery rules that can
  // apply to the machine as well as the current project.
  it('groups the rows by what they belong to, with the version last', async () => {
    const root = await home()
    const groups = Array.from(root.querySelectorAll('nav section')).map((sec) => ({
      name: sec.getAttribute('aria-label'), rows: Array.from(sec.querySelectorAll('[data-settings-page]')).map((r) => r.getAttribute('data-settings-page'))
    }))
    expect(groups).toEqual([
      { name: en['settings.home.group.capture'], rows: ['hooks', 'browser', 'agents', 'captureControl'] },
      { name: en['settings.home.group.project'], rows: ['scope', 'network', 'retention'] },
      { name: 'This machine', rows: ['general', 'plugins', 'about'] }
    ])
    expect(root.querySelectorAll('[data-settings-page]')).toHaveLength(10)
    // B7: a badge only where a row crosses its block's line.
    expect(row('retention').textContent).toContain(en['settings.home.badge.mixed'])
    expect(row('hooks').textContent).toContain(en['settings.home.badge.local'])
    for (const id of ['browser', 'agents', 'captureControl', 'scope', 'network']) {
      expect(row(id).textContent, id).not.toMatch(/Current project|Enabled per project/)
    }
  })

  it('shows nothing, not 0, when a count could not be read', async () => {
    lootRules = async () => { throw new Error('ipc down') }
    pluginList = async () => { throw new Error('ipc down') }
    await home()
    await waitFor(() => expect((window.redlog.plugins.list as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 20))
    // The days kept come from the config in hand; the unread rule count is
    // left out, not drawn as 0.
    expect(screen.getByTestId('settings-home-value-retention').textContent).toBe('30 days')
    expect(row('plugins').textContent).not.toMatch(/\d/)
  })
})
