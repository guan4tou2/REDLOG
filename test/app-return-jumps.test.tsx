// @vitest-environment jsdom
//
// A link made from inside a page — Targets' "Open in Activity", a page's link to
// a Settings page, the palette's settings hit, a status-bar link — gives the way
// back, as the jumps to the Timeline always did: the bar names the page left, back
// returns to the same page (kept origin, scroll restored), and the key does the
// same. The sidebar, the palette's page moves and ⌘-number still end the trail.
// Settings is a sheet over the page (UI v2 spec §3.3f): a link to it opens the
// sheet, moves no view and leaves the trail as it was.
// Pages are stand-ins: what is under test is App's routing, trail and kept page.

import { useEffect, useState } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, within, act } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import App from '../src/renderer/src/App'
import { isTargetsView } from '../src/renderer/src/lib/targetsRoute'
import { requestJump, settingsTarget } from '../src/renderer/src/lib/navigation'
import { trailTo } from '../src/renderer/src/lib/returnTrail'

const h = vi.hoisted(() => {
  const mounts: Record<string, number> = {}
  const scroll = { top: 0 }
  const seen: { settingsPage?: string } = {}
  type Jump = (a: unknown, b: unknown) => void
  const page = (name: string) => function StandIn(props: { onOpenInTimeline?: Jump; onOpenActivity?: () => void; onOpenSettings?: (c?: string) => void; active?: boolean }): JSX.Element {
    const [open, setOpen] = useState(false)
    useEffect(() => { mounts[name] = (mounts[name] ?? 0) + 1 }, [])
    return (
      <div data-testid={`${name}-page`} data-active={String(props.active)}>
        <input data-testid={`${name}-input`} aria-label={name} />
        <button data-testid={`${name}-row`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>row</button>
        <div data-testid={`${name}-scroller`} ref={(el) => {
          if (!el || (el as unknown as { __s?: boolean }).__s) return
          ;(el as unknown as { __s: boolean }).__s = true
          Object.defineProperty(el, 'scrollTop', { get: () => scroll.top, set: (v: number) => { scroll.top = v }, configurable: true })
          Object.defineProperty(el, 'scrollHeight', { get: () => 2000, configurable: true })
        }} />
        {props.onOpenInTimeline && <button data-testid={`${name}-jump`} onClick={() => props.onOpenInTimeline?.('e1', 1)}>jump</button>}
        {props.onOpenActivity && <button data-testid={`${name}-activity`} onClick={() => props.onOpenActivity?.()}>activity</button>}
        {props.onOpenSettings && <button data-testid={`${name}-settings`} onClick={() => props.onOpenSettings?.()}>settings</button>}
      </div>
    )
  }
  return { mounts, scroll, seen, page }
})

vi.mock('../src/renderer/src/components/TargetView', () => ({ TargetView: h.page('targets') }))
vi.mock('../src/renderer/src/components/ScopeStatus', () => ({ ScopeStatus: h.page('scope') }))
vi.mock('../src/renderer/src/components/LootPanel', () => ({ LootPanel: h.page('loot') }))
vi.mock('../src/renderer/src/components/ScreenshotsView', () => ({ ScreenshotsView: h.page('screenshots') }))
vi.mock('../src/renderer/src/components/HttpHistoryPanel', () => ({ HttpHistoryPanel: h.page('http_history') }))
vi.mock('../src/renderer/src/components/Timeline', () => ({
  default: ({ onOpenInActivity }: { onOpenInActivity: (id: string, ts: number) => void }) =>
    <div data-testid="timeline-standin"><button data-testid="timeline-to-activity" onClick={() => onOpenInActivity('ev-left', 7)}>activity</button></div>
}))
vi.mock('../src/renderer/src/components/RecordingWorkspace', () => ({
  default: ({ onOpenInTimeline }: { onOpenInTimeline: (id: string, ts: number) => void }) =>
    <div data-testid="workspace-standin"><button data-testid="activity-to-timeline" onClick={() => onOpenInTimeline('ev-other', 9)}>timeline</button></div>
}))
vi.mock('../src/renderer/src/components/Settings', () => ({
  default: ({ request }: { request: { page: string } | null }) => { h.seen.settingsPage = request?.page; return <div data-testid="settings-standin" data-page={request?.page ?? ''} /> }
}))
// The top bar's view tabs stand in for every page move (UI v2: there is no
// sidebar; the palette reaches the pages the tabs do not show).
vi.mock('../src/renderer/src/components/shell/ViewNav', () => ({
  ContextRow: () => null,
  ViewTabs: ({ onNavigate }: { onNavigate: (v: string) => void }) => (
    <nav>{['dashboard', 'timeline', 'targets', 'scope', 'loot', 'search', 'settings'].map((v) =>
      <button key={v} data-testid={`nav-${v}`} onClick={() => onNavigate(v)}>{v}</button>)}</nav>
  )
}))
vi.mock('../src/renderer/src/components/CommandPalette', () => ({
  CommandPalette: ({ onNavigate, onJump }: { onNavigate: (v: string) => void; onJump: (t: string) => void }) => (
    <>
      <button data-testid="palette-go-scope" onClick={() => onNavigate('scope')}>scope</button>
      <button data-testid="palette-setting" onClick={() => onJump(settingsTarget('hooks'))}>setting</button>
    </>
  )
}))
vi.mock('../src/renderer/src/components/ProjectPicker', () => ({ default: () => null }))
// The scope question reads the shared counts this harness does not provide.
vi.mock('../src/renderer/src/components/ScopeBurstBar', () => ({ ScopeBurstBar: () => null }))
vi.mock('../src/renderer/src/components/StatusBar', () => ({
  default: () => (
    <>
      <button data-testid="status-jump" onClick={() => requestJump(settingsTarget('scope'))}>jump</button>
      <button data-testid="status-plain" onClick={() => window.dispatchEvent(new CustomEvent('redlog:navigate', { detail: 'scope' }))}>plain</button>
    </>
  )
}))
vi.mock('../src/renderer/src/components/ReplayDrawer', () => ({ ReplayPanel: () => null }))
vi.mock('../src/renderer/src/components/EventMarker', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/ExportMenu', () => ({ ExportMenu: () => null }))
// UI v2 PR 3a: App mounts one Targets view; the stand-in shows the page each id names.
vi.mock('../src/renderer/src/components/targets/TargetsView', async () => ({ TargetsView: (await import('./helpers/targetsViewStandIn')).TargetsViewStandIn }))
vi.mock('../src/renderer/src/components/FilterBar', () => ({ FilterBar: () => null }))
vi.mock('../src/renderer/src/components/DashboardView', () => ({ DashboardView: h.page('dashboard'), LaunchBrowserButton: () => null }))
vi.mock('../src/renderer/src/components/TerminalView', () => ({ default: () => null }))
vi.mock('../src/renderer/src/lib/FilterContext', () => ({ FilterProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../src/renderer/src/hooks/useVisibility', () => ({ useVisibility: () => ({ visibility: { tierChip: null }, firstRunActive: false }) }))

const unsub = (): void => {}
function installBridge(): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform: 'linux',
    app: { takeUpdateOutcome: async () => null, onUpdateOutcomeReady: () => unsub },
    project: { active: async () => ({ id: 'p1', name: 'Proj' }) },
    events: { getCount: async () => 0 },
    marker: { onShortcut: () => unsub },
    screenshot: { onShortcutResult: () => unsub },
    recording: { get: async () => true, onChange: () => unsub },
    terminal: { list: async () => [] }
  }
}

async function mountApp(): Promise<void> {
  render(<I18nProvider><App /></I18nProvider>)
  await screen.findByTestId('view-root')
}
const viewOf = (): string | null => screen.getByTestId('view-root').getAttribute('data-view')
// UI v2 PR 3a: the six old Targets pages are one origin, the Targets view's.
const slot = (id: string): HTMLElement | null => document.querySelector(`[data-origin="${isTargetsView(id) ? 'targets' : id}"]`)
const click = (id: string): void => { fireEvent.click(screen.getByTestId(id)) }
const backLabel = (bar: string): string | undefined => within(screen.getByTestId(bar)).getAllByRole('button')[0]?.textContent ?? undefined
const steps = (bar: string): string[] => [...screen.getByTestId(bar).querySelectorAll('[data-step]')].map((el) => el.getAttribute('data-step') ?? '')
const noBar = (): void => {
  for (const id of ['activity-return', 'timeline-return', 'settings-return', 'targets-return', 'scope-return']) expect(screen.queryByTestId(id), id).toBeNull()
}

describe('a link inside a page keeps the way back', () => {
  beforeEach(() => {
    installBridge()
    window.localStorage.setItem('redlog-locale', 'en')
    for (const k of Object.keys(h.mounts)) delete h.mounts[k]
    h.scroll.top = 0
    h.seen.settingsPage = undefined
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear() })

  it('Targets → Activity: the bar names Targets, and back returns to the same Targets page with its scroll', async () => {
    await mountApp()
    click('nav-targets')
    const input = (await screen.findByTestId('targets-input')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '10.0.0' } })
    h.scroll.top = 320
    click('targets-activity')
    expect(viewOf()).toBe('search')
    expect(backLabel('activity-return')).toBe('← Back to Targets')
    expect(slot('targets')!.hidden).toBe(true)
    h.scroll.top = 0 // what display:none does to a scroller in Chromium
    fireEvent.click(within(screen.getByTestId('activity-return')).getByRole('button'))
    expect(viewOf()).toBe('targets')
    expect(screen.getByTestId('targets-input')).toBe(input)
    expect(input.value).toBe('10.0.0')
    expect(h.mounts.targets).toBe(1)
    expect(h.scroll.top).toBe(320)
    noBar()
  })

  it('the back key does the same from Activity', async () => {
    await mountApp()
    click('nav-targets')
    const input = await screen.findByTestId('targets-input')
    click('targets-activity')
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
    expect(viewOf()).toBe('targets')
    expect(screen.getByTestId('targets-input')).toBe(input)
    noBar()
  })

  it('a link from Scope to a Settings group opens the sheet over Scope; closing it leaves the same Scope page', async () => {
    await mountApp()
    click('nav-scope')
    const input = await screen.findByTestId('scope-input')
    click('scope-settings')
    expect((await screen.findByTestId('settings-standin')).getAttribute('data-page')).toBe('scope')
    expect(viewOf()).toBe('scope')
    expect(screen.getByTestId('settings-sheet').getAttribute('role')).toBe('dialog')
    noBar()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByTestId('settings-sheet')).toBeNull()
    expect(viewOf()).toBe('scope')
    expect(screen.getByTestId('scope-input')).toBe(input)
  })

  it('the rules strip\'s Scope settings link opens the sheet over the Targets place on screen and moves no view', async () => {
    await mountApp()
    for (const place of ['targets', 'loot']) {
      click(`nav-${place}`)
      const input = await screen.findByTestId(`${place}-input`)
      click('targets-scope-settings')
      expect((await screen.findByTestId('settings-standin')).getAttribute('data-page')).toBe('scope')
      expect(viewOf()).toBe(place)
      expect(screen.getByTestId(`${place}-input`)).toBe(input)
      noBar()
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
      expect(screen.queryByTestId('settings-sheet')).toBeNull()
      expect(viewOf()).toBe(place)
    }
  })

  it('the palette\'s settings hit from Targets opens the sheet and keeps Targets; its plain page move still moves', async () => {
    await mountApp()
    click('nav-targets')
    const input = await screen.findByTestId('targets-input')
    click('palette-setting')
    await screen.findByTestId('settings-standin')
    expect(h.seen.settingsPage).toBe('hooks')
    expect(viewOf()).toBe('targets')
    expect(screen.getByTestId('targets-input')).toBe(input)
    noBar()
  })

  it('a status-bar link and the top bar\'s Settings control open the sheet; neither moves the view or shows a bar', async () => {
    await mountApp()
    click('nav-targets')
    await screen.findByTestId('targets-input')
    click('status-jump')
    await screen.findByTestId('settings-standin')
    expect(h.seen.settingsPage).toBe('scope')
    expect(viewOf()).toBe('targets')
    noBar()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    click('status-plain')
    expect(viewOf()).toBe('scope')
    noBar()
    click('nav-settings')
    await screen.findByTestId('settings-standin')
    expect(viewOf()).toBe('scope')
    noBar()
  })

  it('any page move ends the trail and drops the kept page', async () => {
    await mountApp()
    click('nav-targets')
    click('targets-activity')
    click('nav-dashboard')
    expect(slot('targets')).toBeNull()
    noBar()
  })

  it('Targets → Activity → Timeline starts a new trail at Activity (as every jump from Activity does); nothing grows past three', async () => {
    await mountApp()
    click('nav-targets')
    click('targets-activity')
    click('activity-to-timeline')
    expect(viewOf()).toBe('timeline')
    expect(backLabel('timeline-return')).toBe('← Back to Activity')
    expect(slot('targets')).toBeNull()
    fireEvent.click(within(screen.getByTestId('timeline-return')).getByRole('button'))
    expect(viewOf()).toBe('search')
    noBar()
  })

  it('Targets → Timeline → Activity, then a Settings link: the sheet opens and the trail of three is kept', async () => {
    await mountApp()
    click('nav-targets')
    click('targets-jump')
    click('timeline-to-activity')
    expect(steps('activity-return')).toEqual(['targets', 'timeline', 'search'])
    act(() => requestJump(settingsTarget('hooks')))
    await screen.findByTestId('settings-standin')
    expect(viewOf()).toBe('search')
    expect(steps('activity-return')).toEqual(['targets', 'timeline', 'search'])
  })
})

describe('trailTo', () => {
  it('continues the trail in force, never repeats a page, never passes three, and a jump to the page on screen is no step', () => {
    expect(trailTo([], 'targets', 'search')).toEqual(['targets', 'search'])
    expect(trailTo(['loot', 'timeline'], 'timeline', 'settings')).toEqual(['loot', 'timeline', 'settings'])
    expect(trailTo(['loot', 'timeline', 'search'], 'search', 'settings')).toEqual(['search', 'settings'])
    expect(trailTo(['search', 'settings'], 'settings', 'search')).toEqual(['settings', 'search'])
    expect(trailTo(['loot', 'settings'], 'settings', 'settings')).toEqual(['loot', 'settings'])
    expect(trailTo(['loot', 'timeline'], 'terminal', 'settings')).toEqual(['terminal', 'settings'])
  })
})
