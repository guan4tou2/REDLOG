// @vitest-environment jsdom
//
// The landing is decided before the dashboard paints. An empty project used to
// render its dashboard until visibility.signals() answered, then jump to the
// Feed's Day-0 cards, and e2e/project-startup.spec.ts raced that frame. A probe
// that fails, or has not answered within the bound, lands on the dashboard, so
// its own loading and error states stay visible (UI v2 §11, §14).

import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, act } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import App from '../src/renderer/src/App'

const h = vi.hoisted(() => {
  const state = { dashboardRenders: 0 }
  const page = (name: string) => function StandIn(): JSX.Element {
    const [n] = useState(0)
    return <div data-testid={`${name}-page`} data-n={n} />
  }
  return Object.assign(state, { page })
})

vi.mock('../src/renderer/src/components/TargetView', () => ({ TargetView: h.page('targets') }))
vi.mock('../src/renderer/src/components/ScopeStatus', () => ({ ScopeStatus: h.page('scope') }))
vi.mock('../src/renderer/src/components/LootPanel', () => ({ LootPanel: h.page('loot') }))
vi.mock('../src/renderer/src/components/ScreenshotsView', () => ({ ScreenshotsView: h.page('screenshots') }))
vi.mock('../src/renderer/src/components/HttpHistoryPanel', () => ({ HttpHistoryPanel: h.page('http_history') }))
vi.mock('../src/renderer/src/components/Timeline', () => ({ default: () => <div data-testid="timeline-standin" /> }))
// The top bar's view tabs stand in for every page move (UI v2: there is no
// sidebar; the palette reaches the pages the tabs do not show).
vi.mock('../src/renderer/src/components/shell/ViewNav', () => ({
  ContextRow: () => null,
  ViewTabs: ({ onNavigate }: { onNavigate: (v: string) => void }) => (
    <nav>{['dashboard', 'timeline', 'targets', 'scope', 'loot', 'screenshots', 'http_history'].map((v) =>
      <button key={v} data-testid={`nav-${v}`} onClick={() => onNavigate(v)}>{v}</button>)}</nav>
  )
}))
vi.mock('../src/renderer/src/components/CommandPalette', () => ({
  CommandPalette: ({ onOpenEvent, onProjectClosed }: { onOpenEvent: (id: string, ts: number) => void; onProjectClosed: () => void }) => (
    <div>
      <button data-testid="palette-open-event" onClick={() => onOpenEvent('e1', 1)}>open event</button>
      <button data-testid="palette-close-project" onClick={onProjectClosed}>close project</button>
    </div>
  )
}))
vi.mock('../src/renderer/src/components/ProjectPicker', () => ({
  default: ({ onProjectOpen }: { onProjectOpen: (p: { id: string; name: string }) => void }) =>
    <button data-testid="picker-open-p2" onClick={() => onProjectOpen({ id: 'p2', name: 'Other' })}>open</button>
}))
// The scope question reads the shared counts this harness does not provide.
vi.mock('../src/renderer/src/components/ScopeBurstBar', () => ({ ScopeBurstBar: () => null }))
vi.mock('../src/renderer/src/components/StatusBar', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/ReplayDrawer', () => ({ ReplayPanel: () => null }))
vi.mock('../src/renderer/src/components/EventMarker', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/RecordingWorkspace', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/ExportMenu', () => ({ ExportMenu: () => null }))
vi.mock('../src/renderer/src/components/TargetsScopeHeader', () => ({ TargetsScopeHeader: () => null }))
vi.mock('../src/renderer/src/components/EvidenceHeader', () => ({ EvidenceHeader: () => null }))
vi.mock('../src/renderer/src/components/FilterBar', () => ({ FilterBar: () => null }))
vi.mock('../src/renderer/src/components/DashboardView', () => ({ DashboardView: () => { h.dashboardRenders++; return <div data-testid="dashboard-standin" /> }, LaunchBrowserButton: () => null }))
vi.mock('../src/renderer/src/components/TerminalView', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/Settings', () => ({ default: () => null }))
vi.mock('../src/renderer/src/lib/FilterContext', () => ({ FilterProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../src/renderer/src/components/Day0Feed', () => ({ Day0Feed: () => <div data-testid="day0-standin" /> }))
vi.mock('../src/renderer/src/hooks/useAppShortcuts', () => ({ useAppShortcuts: () => {} }))

const unsub = (): void => {}
function installBridge(signals: () => Promise<unknown>): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform: 'darwin',
    app: { takeUpdateOutcome: async () => null, onUpdateOutcomeReady: () => unsub },
    project: { active: async () => ({ id: 'p1', name: 'Proj' }) },
    events: { getCount: async () => 0, onNewBatch: () => unsub },
    visibility: { signals },
    marker: { onShortcut: () => unsub },
    screenshot: { onShortcutResult: () => unsub },
    recording: { get: async () => true, onChange: () => unsub },
    terminal: { list: async () => [] }
  }
}

const EMPTY = { evidenceSeen: false, loggedEver: false }
const SEEN = { evidenceSeen: true, loggedEver: true }
const view = (): string | null => screen.getByTestId('view-root').getAttribute('data-view')

async function mountApp(): Promise<void> {
  render(<I18nProvider><App /></I18nProvider>)
  await screen.findByTestId('view-root')
}

describe('App decides the landing before the dashboard paints', () => {
  beforeEach(() => { window.localStorage.clear(); h.dashboardRenders = 0 })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

  it('an empty project never renders the dashboard before the signals resolve', async () => {
    // Fake timers, as the bound's own test below: on the real clock a loaded
    // runner could pass LANDING_HOLD_MS (2 s) before the answer, and the app
    // would rightly land on the dashboard. The answer is given only once the
    // signals were asked; given before, it resolves nothing.
    vi.useFakeTimers()
    const step = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
    let answer: ((s: unknown) => void) | null = null
    installBridge(() => new Promise((resolve) => { answer = resolve }))
    render(<I18nProvider><App /></I18nProvider>)
    await step(0)
    expect(answer).not.toBeNull()
    expect(view()).toBe('dashboard')
    expect(screen.getByTestId('landing-held').getAttribute('aria-busy')).toBe('true')
    expect(h.dashboardRenders).toBe(0)
    await act(async () => { answer?.(EMPTY) })
    await step(0)
    expect(screen.getByTestId('day0-standin')).toBeTruthy()
    expect(view()).toBe('search')
    expect(h.dashboardRenders).toBe(0)
  })

  it('a signals rejection lands on the dashboard', async () => {
    installBridge(() => Promise.reject(new Error('probe failed')))
    await mountApp()
    await screen.findByTestId('dashboard-standin')
    expect(view()).toBe('dashboard')
    expect(screen.queryByTestId('landing-held')).toBeNull()
  })

  it('a signals call slower than the bound lands on the dashboard, and stays there when it answers', async () => {
    // Fake timers only, no real clock: each step advances the fake clock and
    // flushes the promises and effects it releases.
    vi.useFakeTimers()
    const step = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
    let answer: (s: unknown) => void = () => {}
    installBridge(() => new Promise((resolve) => { answer = resolve }))
    render(<I18nProvider><App /></I18nProvider>)
    await step(0)
    expect(view()).toBe('dashboard')
    expect(screen.getByTestId('landing-held')).toBeTruthy()
    // LANDING_HOLD_MS in App.tsx.
    await step(1999)
    expect(screen.getByTestId('landing-held')).toBeTruthy()
    expect(h.dashboardRenders).toBe(0)
    await step(1)
    expect(screen.queryByTestId('landing-held')).toBeNull()
    expect(screen.getByTestId('dashboard-standin')).toBeTruthy()
    // The late answer does not move the operator off the page they now see.
    await act(async () => { answer(EMPTY) })
    await step(0)
    expect(view()).toBe('dashboard')
    expect(screen.getByTestId('dashboard-standin')).toBeTruthy()
    expect(screen.queryByTestId('day0-standin')).toBeNull()
  })

  it('a project with evidence lands on the dashboard', async () => {
    installBridge(async () => SEEN)
    await mountApp()
    await screen.findByTestId('dashboard-standin')
    expect(view()).toBe('dashboard')
    expect(screen.queryByTestId('day0-standin')).toBeNull()
  })
})
