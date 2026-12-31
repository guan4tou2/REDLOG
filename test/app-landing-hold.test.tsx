// @vitest-environment jsdom
//
// A project opens on the Feed. An empty one shows the Day-0 cards there, and
// the body waits for visibility.signals() rather than paint the list first and
// swap it. A probe that fails, or has not answered within the bound, shows the
// list, so its own loading and error states stay visible (UI v2 §11, §14).

import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, act } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import App from '../src/renderer/src/App'

const h = vi.hoisted(() => {
  const state = { feedRenders: 0 }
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
vi.mock('../src/renderer/src/components/IssueMonitor', () => ({ IssueMonitor: () => null }))
vi.mock('../src/renderer/src/components/ReplayDrawer', () => ({ ReplayPanel: () => null }))
vi.mock('../src/renderer/src/components/EventMarker', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/RecordingWorkspace', () => ({ default: () => { h.feedRenders++; return <div data-testid="feed-standin" /> } }))
vi.mock('../src/renderer/src/components/ExportMenu', () => ({ ExportMenu: () => null }))
vi.mock('../src/renderer/src/components/TargetsScopeHeader', () => ({ TargetsScopeHeader: () => null }))
vi.mock('../src/renderer/src/components/EvidenceHeader', () => ({ EvidenceHeader: () => null }))
vi.mock('../src/renderer/src/components/FilterBar', () => ({ FilterBar: () => null }))
vi.mock('../src/renderer/src/components/DashboardView', () => ({ DashboardView: () => <div data-testid="dashboard-standin" />, LaunchBrowserButton: () => null }))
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

const step = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

describe('App opens a project on the Feed', () => {
  beforeEach(() => { window.localStorage.clear(); h.feedRenders = 0 })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

  it('an empty project never renders the list before its Day-0 cards', async () => {
    // Fake timers: on the real clock a loaded runner could pass
    // LANDING_HOLD_MS (2 s) before the answer. The answer is given only once
    // the signals were asked; given before, it resolves nothing.
    vi.useFakeTimers()
    let answer: ((s: unknown) => void) | null = null
    installBridge(() => new Promise((resolve) => { answer = resolve }))
    render(<I18nProvider><App /></I18nProvider>)
    await step(0)
    expect(answer).not.toBeNull()
    expect(view()).toBe('search')
    expect(screen.getByTestId('landing-held').getAttribute('aria-busy')).toBe('true')
    await act(async () => { answer?.(EMPTY) })
    await step(0)
    expect(screen.getByTestId('day0-standin')).toBeTruthy()
    expect(screen.queryByTestId('landing-held')).toBeNull()
    expect(h.feedRenders).toBe(0)
  })

  it('a project with records opens on its list, not the overview', async () => {
    installBridge(async () => SEEN)
    await mountApp()
    await screen.findByTestId('feed-standin')
    expect(view()).toBe('search')
    expect(screen.queryByTestId('day0-standin')).toBeNull()
    expect(screen.queryByTestId('dashboard-standin')).toBeNull()
  })

  it('a signals rejection shows the list', async () => {
    installBridge(() => Promise.reject(new Error('probe failed')))
    await mountApp()
    await screen.findByTestId('feed-standin')
    expect(view()).toBe('search')
    expect(screen.queryByTestId('landing-held')).toBeNull()
  })

  it('a signals call slower than the bound shows the list; a late answer still brings an empty project its cards', async () => {
    vi.useFakeTimers()
    let answer: (s: unknown) => void = () => {}
    installBridge(() => new Promise((resolve) => { answer = resolve }))
    render(<I18nProvider><App /></I18nProvider>)
    await step(0)
    // LANDING_HOLD_MS in App.tsx.
    await step(1999)
    expect(screen.getByTestId('landing-held')).toBeTruthy()
    expect(h.feedRenders).toBe(0)
    await step(1)
    expect(screen.queryByTestId('landing-held')).toBeNull()
    expect(screen.getByTestId('feed-standin')).toBeTruthy()
    await act(async () => { answer(EMPTY) })
    await step(0)
    expect(screen.getByTestId('day0-standin')).toBeTruthy()
  })

  it('the overview stays reachable, and another project opens on the Feed again', async () => {
    installBridge(async () => SEEN)
    await mountApp()
    await act(async () => { screen.getByTestId('nav-dashboard').click() })
    expect(view()).toBe('dashboard')
    await act(async () => { screen.getByTestId('palette-close-project').click() })
    await act(async () => { screen.getByTestId('picker-open-p2').click() })
    expect(view()).toBe('search')
  })
})
