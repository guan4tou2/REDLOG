// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '../src/renderer/src/components/Settings'
import { _resetShellState, setProjectReadOnly } from '../src/renderer/src/lib/shellStore'
import { I18nProvider } from '../src/renderer/src/i18n'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The Settings sheet's rail (UI v2 spec §3.3f, §6.12): five numbered sections,
// each listing its groups with the group's name and, beside it, its current
// value when that is cheap and certain. The rail link and the group heading
// use one name. A value whose read failed says "Unknown", never 0 or
// "stopped" (§14).

// Ten groups (#138 S2): the HUD is in `general`, the loot rules in `retention`.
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
afterEach(() => { cleanup(); localStorage.clear(); _resetShellState() })

const sheet = async (): Promise<HTMLElement> => {
  render(<I18nProvider><Settings /></I18nProvider>)
  return screen.findByTestId('settings-rail')
}
const row = (id: string): HTMLElement => document.querySelector(`[data-settings-page="${id}"]`) as HTMLElement
const value = (id: string): string => screen.getByTestId(`settings-home-value-${id}`).textContent ?? ''
const fill = (key: string, vars: Record<string, string | number>): string =>
  Object.entries(vars).reduce((text, [k, v]) => text.replaceAll(`{{${k}}}`, String(v)), (en as Record<string, string>)[key])

describe('the Settings rail', () => {
  it('lists the five sections in order, each with its groups', async () => {
    const rail = await sheet()
    const sections = Array.from(rail.querySelectorAll('section[data-settings-section]')).map((sec) => ({
      name: sec.getAttribute('aria-label'), rows: Array.from(sec.querySelectorAll('[data-settings-page]')).map((r) => r.getAttribute('data-settings-page'))
    }))
    expect(sections).toEqual([
      { name: en['settings.section.project'], rows: ['scope', 'retention'] },
      { name: en['settings.section.network'], rows: ['network'] },
      { name: en['settings.section.capture'], rows: ['hooks', 'browser', 'captureControl'] },
      { name: en['settings.section.plugins'], rows: ['agents', 'plugins'] },
      { name: en['settings.section.machine'], rows: ['general', 'about'] }
    ])
    expect(rail.querySelectorAll('[data-settings-page]')).toHaveLength(PAGES.length)
    // B7: a marker only where a group is not all of its section's kind.
    expect(screen.getByTestId('settings-home-badge-retention').textContent).toBe(en['settings.home.badge.mixed'])
    expect(screen.getByTestId('settings-home-badge-hooks').textContent).toBe(en['settings.home.badge.local'])
    expect(screen.getByTestId('settings-home-badge-plugins').textContent).toBe(en['settings.home.badge.local'])
    for (const id of ['browser', 'agents', 'captureControl', 'scope', 'network', 'general', 'about']) {
      expect(screen.queryByTestId(`settings-home-badge-${id}`), id).toBeNull()
    }
  })

  it('names each rail link exactly as the group heading it opens', async () => {
    await sheet()
    for (const id of PAGES) {
      const key = `settings.page${id[0].toUpperCase()}${id.slice(1)}`
      expect(screen.getByTestId(`settings-home-title-${id}`).textContent, id).toBe((en as Record<string, string>)[key])
    }
    fireEvent.click(row('retention'))
    const content = screen.getByTestId('settings-content')
    expect(content.getAttribute('data-section')).toBe('project')
    const heading = await waitFor(() => {
      const el = content.querySelector('[data-settings-group="retention"] [data-group-heading]')
      if (!el) throw new Error('no heading')
      return el
    })
    expect(heading.textContent).toBe(screen.getByTestId('settings-home-title-retention').textContent)
    expect(document.activeElement).toBe(heading)
    expect(row('retention').getAttribute('aria-current')).toBe('location')
  })

  it('shows a whole section at once and moves to another from the rail', async () => {
    await sheet()
    const content = screen.getByTestId('settings-content')
    await waitFor(() => expect(content.querySelector('[data-settings-group="scope"]')).not.toBeNull())
    expect(content.querySelector('[data-settings-group="retention"]')).not.toBeNull()
    fireEvent.click(row('browser'))
    expect(content.getAttribute('data-section')).toBe('capture')
    expect(content.getAttribute('data-page')).toBe('browser')
    for (const id of ['hooks', 'browser', 'captureControl']) expect(content.querySelector(`[data-settings-group="${id}"]`), id).not.toBeNull()
    expect(content.querySelector('[data-settings-group="scope"]')).toBeNull()
  })

  // Two groups share a section. A move to one draws it afresh, as opening its
  // page did, so the AI tools installed from Plugins a moment ago are listed.
  it('draws a group afresh when it is moved to, and leaves the others', async () => {
    await sheet()
    fireEvent.click(row('plugins'))
    const content = screen.getByTestId('settings-content')
    const agents = content.querySelector('[data-settings-group="agents"]')
    const plugins = content.querySelector('[data-settings-group="plugins"]')
    expect(agents).not.toBeNull()
    fireEvent.click(row('agents'))
    expect(content.querySelector('[data-settings-group="agents"]')).not.toBe(agents)
    expect(content.querySelector('[data-settings-group="plugins"]')).toBe(plugins)
  })

  it('has no subtitle, no per-row description and no action word', async () => {
    const el = await sheet()
    expect(el.textContent).not.toMatch(/Manage RedLog|Manage|Go to scope settings|Shell hooks and PTY/)
    for (const dict of [en, zh] as Array<Record<string, string>>) {
      const left = Object.keys(dict).filter((k) => /^settings\.home\.(subtitle|manage|view|openScope|\w+\.(desc|title))$/.test(k))
      expect(left).toEqual([])
    }
  })

  it('shows the current value where it is known', async () => {
    await sheet()
    await waitFor(() => expect(value('retention')).toBe(`${fill('settings.home.value.lootRules', { n: 2 })}, ${fill('settings.home.value.days', { n: 30 })}`))
    await waitFor(() => expect(value('plugins')).toBe(fill('settings.home.value.plugins', { n: 2 })))
    expect(value('about')).toMatch(/v\d+\.\d+\.\d+/)
    expect(value('scope')).toBe(fill('settings.home.scope.status', { n: 2, m: 1 }))
  })

  // The first thing an operator opens Settings for is a source that is not
  // recording. The rail says which one before a group is opened.
  it('says on the rail whether the shell and HTTP capture are connected', async () => {
    await sheet()
    await waitFor(() => expect(value('hooks')).toBe('Zsh installed'))
    await waitFor(() => expect(value('browser')).toBe('HTTP capture running, 127.0.0.1:6661'))
    for (const id of ['hooks', 'browser']) expect(screen.getByTestId(`settings-home-value-${id}`).className).not.toContain('text-redlog-warn')
    expect(value('network')).toBe(fill('settings.home.value.ipLists', { n: 0, m: 0 }))
    // From this project's own file: nothing switched on here.
    expect(value('agents')).toBe('Off in this project')
  })

  it('marks a source that is not connected or not working, and does not mark one that is only stopped', async () => {
    hooksDetect = async () => [hook('shell-zsh', 'Zsh', false), hook('mitmproxy', 'mitmproxy', true)]
    captureStatus = async () => ({ state: 'unavailable', url: null })
    const first = render(<I18nProvider><Settings /></I18nProvider>)
    await waitFor(() => expect(value('hooks')).toBe('Not installed'))
    await waitFor(() => expect(value('browser')).toBe('mitmdump unavailable'))
    for (const id of ['hooks', 'browser']) expect(screen.getByTestId(`settings-home-value-${id}`).className).toContain('text-redlog-warn')
    first.unmount()
    captureStatus = async () => ({ state: 'stopped', url: null })
    await sheet()
    await waitFor(() => expect(value('browser')).toBe('HTTP capture stopped'))
    expect(screen.getByTestId('settings-home-value-browser').className).not.toContain('text-redlog-warn')
  })

  it('says "Unknown", rather than "not installed" or "stopped", when a read failed', async () => {
    hooksDetect = async () => { throw new Error('ipc down') }
    captureStatus = async () => ({ state: 'something-new' })
    await sheet()
    await waitFor(() => expect(value('hooks')).toBe(en['settings.home.value.unknown']))
    await waitFor(() => expect(value('browser')).toBe(en['settings.home.value.unknown']))
  })

  it('says "Unknown", not 0, when a count could not be read', async () => {
    lootRules = async () => { throw new Error('ipc down') }
    pluginList = async () => { throw new Error('ipc down') }
    await sheet()
    await waitFor(() => expect(value('plugins')).toBe(en['settings.home.value.unknown']))
    // The days kept come from the config in hand; the unread rule count is
    // left out, not drawn as 0.
    expect(value('retention')).toBe(fill('settings.home.value.days', { n: 30 }))
  })
})

describe('the Settings search', () => {
  it('opens a result in its section and focuses the match', async () => {
    await sheet()
    const search = screen.getByRole('searchbox', { name: en['settings.searchSettings'] })
    fireEvent.change(search, { target: { value: 'font size' } })
    const result = screen.getByText(en['settings.uiScale']).closest('button')!
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(screen.getByTestId('settings-search-results')).toBeTruthy()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(result)
    fireEvent.keyDown(result, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(search)
    fireEvent.keyDown(search, { key: 'Enter' })
    const content = screen.getByTestId('settings-content')
    expect(content.getAttribute('data-section')).toBe('machine')
    expect(screen.queryByTestId('settings-search-results')).toBeNull()
    await waitFor(() => expect(document.activeElement?.textContent).toBe(en['settings.uiScale']))
  })

  it('expands a startup search result and gives the disclosure keyboard focus', async () => {
    await sheet()
    const search = screen.getByRole('searchbox', { name: en['settings.searchSettings'] })
    fireEvent.change(search, { target: { value: en['settings.startupGroup'] } })
    fireEvent.click(screen.getByText(en['settings.startupGroup']).closest('button')!)
    await waitFor(() => {
      const summary = screen.getByText(en['settings.startupGroup'])
      expect(summary.closest('details')?.open).toBe(true)
      expect(document.activeElement).toBe(summary)
    })
  })

  it('leaves Escape to the sheet: a typed query does not swallow it', async () => {
    await sheet()
    const search = screen.getByRole('searchbox', { name: en['settings.searchSettings'] })
    fireEvent.change(search, { target: { value: 'font size' } })
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    search.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(false)
  })
})

describe('a read-only project', () => {
  it('keeps sections 1 to 4 in place, disabled, with the reason; section 5 stays usable', async () => {
    setProjectReadOnly(true)
    await sheet()
    const content = screen.getByTestId('settings-content')
    await waitFor(() => expect(content.querySelector('fieldset')).not.toBeNull())
    for (const id of ['scope', 'network', 'hooks', 'agents']) {
      fireEvent.click(row(id))
      expect(content.querySelector('fieldset')!.disabled, id).toBe(true)
      expect(screen.getByTestId('settings-read-only').textContent).toBe(en['settings.readOnlySection'])
    }
    fireEvent.click(row('general'))
    expect(content.querySelector('fieldset')!.disabled).toBe(false)
    expect(screen.queryByTestId('settings-read-only')).toBeNull()
  })
})
