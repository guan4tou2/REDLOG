// @vitest-environment jsdom
//
// The Timeline stays mounted, hidden and inert, once the operator has been on
// it in a project: going to another page and coming back is the same Timeline,
// not a new one that loads its rows again. A jump INTO the Timeline from
// another page still opens a new one, and a project switch resets it. The
// pages are stand-ins; what is under test is App's mounting and the `active`
// prop it hands the Timeline.

import { useEffect } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import App from '../src/renderer/src/App'
import { setDisplayZone } from '../src/renderer/src/lib/time'

const h = vi.hoisted(() => {
  const state = { timelineMounts: 0, timelineActive: [] as Array<boolean | undefined>, lootMounts: 0, timelineFocus: undefined as string | undefined }
  return { state }
})

vi.mock('../src/renderer/src/components/Timeline', () => ({
  default: ({ active, focusEventId, onOpenInActivity }: { active?: boolean; focusEventId?: string; onOpenInActivity?: (id: string, ts: number) => void }) => {
    h.state.timelineActive.push(active)
    h.state.timelineFocus = focusEventId
    useEffect(() => { h.state.timelineMounts++ }, [])
    return <div data-testid="timeline-standin" data-active={String(active)}>timeline<button data-testid="timeline-to-activity" onClick={() => onOpenInActivity?.('e1', 1)}>activity</button></div>
  }
}))
vi.mock('../src/renderer/src/components/LootPanel', () => ({
  LootPanel: ({ onOpenInTimeline }: { onOpenInTimeline: (id: string, ts: number) => void }) => {
    useEffect(() => { h.state.lootMounts++ }, [])
    return <button data-testid="loot-jump" onClick={() => onOpenInTimeline('e1', 1)}>jump</button>
  }
}))
vi.mock('../src/renderer/src/components/RecordingWorkspace', () => ({
  default: ({ onOpenTimeline }: { onOpenTimeline: () => void }) => <button data-testid="workspace-open-timeline" onClick={onOpenTimeline}>open timeline</button>
}))
// The top bar's view tabs stand in for every page move (UI v2: there is no
// sidebar; the palette reaches the pages the tabs do not show).
vi.mock('../src/renderer/src/components/shell/ViewNav', () => ({
  ContextRow: () => null,
  ViewTabs: ({ onNavigate }: { onNavigate: (v: string) => void }) => (
    <nav>{['dashboard', 'timeline', 'loot', 'search'].map((v) =>
      <button key={v} data-testid={`nav-${v}`} onClick={() => onNavigate(v)}>{v}</button>)}</nav>
  )
}))
vi.mock('../src/renderer/src/components/CommandPalette', () => ({
  CommandPalette: ({ onClose, onProjectClosed, onOpenEvent }: { onClose: () => void; onProjectClosed: () => void; onOpenEvent: (id: string, ts: number) => void }) => (
    <>
      <button data-testid="palette-close-project" onClick={() => { onClose(); onProjectClosed() }}>close project</button>
      <button data-testid="palette-open-event" onClick={() => onOpenEvent('e1', 1)}>open event</button>
    </>
  )
}))
vi.mock('../src/renderer/src/components/ProjectPicker', () => ({
  default: ({ onProjectOpen }: { onProjectOpen: (p: { id: string; name: string }) => void }) => (
    <button data-testid="picker-open-p2" onClick={() => onProjectOpen({ id: 'p2', name: 'Other' })}>open p2</button>
  )
}))
// The scope question reads the shared counts this harness does not provide.
vi.mock('../src/renderer/src/components/ScopeBurstBar', () => ({ ScopeBurstBar: () => null }))
vi.mock('../src/renderer/src/components/IssueMonitor', () => ({ IssueMonitor: () => null }))
vi.mock('../src/renderer/src/components/ReplayDrawer', () => ({ ReplayPanel: () => null }))
vi.mock('../src/renderer/src/components/EventMarker', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/ExportMenu', () => ({ ExportMenu: () => null }))
// UI v2 PR 3a: App mounts one Targets view; the stand-in shows the page each id names.
vi.mock('../src/renderer/src/components/targets/TargetsView', async () => ({ TargetsView: (await import('./helpers/targetsViewStandIn')).TargetsViewStandIn }))
vi.mock('../src/renderer/src/components/FilterBar', () => ({ FilterBar: () => null }))
vi.mock('../src/renderer/src/components/DashboardView', () => ({ DashboardView: () => <div data-testid="dashboard-page" />, LaunchBrowserButton: () => null }))
vi.mock('../src/renderer/src/components/TerminalView', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/Settings', () => ({ default: () => null }))
vi.mock('../src/renderer/src/lib/FilterContext', () => ({ FilterProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../src/renderer/src/hooks/useVisibility', () => ({ useVisibility: () => ({ visibility: { tierChip: null }, firstRunActive: false }) }))
vi.mock('../src/renderer/src/hooks/useAppShortcuts', () => ({ useAppShortcuts: () => {} }))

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
const slot = (): HTMLElement | null => document.querySelector('[data-origin="timeline"]')
const standin = (): HTMLElement | null => screen.queryByTestId('timeline-standin')

describe('the Timeline is kept mounted after its first visit', () => {
  beforeEach(() => {
    installBridge()
    window.localStorage.setItem('redlog-locale', 'en')
    h.state.timelineMounts = 0
    h.state.timelineActive = []
    h.state.lootMounts = 0
    h.state.timelineFocus = undefined
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); setDisplayZone('local'); window.localStorage.clear() })

  it('is not mounted before the first visit', async () => {
    await mountApp()
    expect(slot()).toBeNull()
    expect(standin()).toBeNull()
    expect(h.state.timelineMounts).toBe(0)
  })

  it('is hidden, inert and told it is inactive while the operator is on another page', async () => {
    await mountApp()
    fireEvent.click(screen.getByTestId('nav-timeline'))
    expect(slot()!.hidden).toBe(false)
    expect(standin()!.getAttribute('data-active')).toBe('true')
    fireEvent.click(screen.getByTestId('nav-dashboard'))
    expect(slot()).not.toBeNull()
    expect(slot()!.hidden).toBe(true)
    expect(slot()!.hasAttribute('inert')).toBe(true)
    expect(standin()!.getAttribute('data-active')).toBe('false')
  })

  it('comes back as the same node through the sidebar, without mounting again', async () => {
    await mountApp()
    fireEvent.click(screen.getByTestId('nav-timeline'))
    const first = standin()
    expect(first).not.toBeNull()
    fireEvent.click(screen.getByTestId('nav-dashboard'))
    fireEvent.click(screen.getByTestId('nav-loot'))
    fireEvent.click(screen.getByTestId('nav-timeline'))
    expect(standin()).toBe(first)
    expect(h.state.timelineMounts).toBe(1)
    expect(slot()!.hidden).toBe(false)
    expect(slot()!.hasAttribute('inert')).toBe(false)
    expect(standin()!.getAttribute('data-active')).toBe('true')
  })

  it('opens a new Timeline when a jump from another page arrives', async () => {
    await mountApp()
    fireEvent.click(screen.getByTestId('nav-timeline'))
    const first = standin()
    fireEvent.click(screen.getByTestId('nav-loot'))
    fireEvent.click(screen.getByTestId('loot-jump'))
    expect(screen.getByTestId('view-root').getAttribute('data-view')).toBe('timeline')
    expect(standin()).not.toBe(first)
    expect(h.state.timelineMounts).toBe(2)
  })

  // A jump that names an event, made while the Timeline is on screen (the
  // palette's event hit), focuses it in the Timeline that is there.
  it('does not replace the Timeline when a jump is made from the Timeline itself', async () => {
    await mountApp()
    fireEvent.click(screen.getByTestId('nav-timeline'))
    const first = standin()
    fireEvent.click(screen.getByTestId('palette-open-event'))
    expect(standin()).toBe(first)
    expect(h.state.timelineMounts).toBe(1)
    expect(h.state.timelineFocus).toBe('e1')
  })

  // The "open Timeline" entrance on the Activity page names no event: it is a
  // way back, not an arrival, so the kept Timeline is the one shown, as it was.
  it('open Timeline from Activity comes back as the same node, with its focus untouched', async () => {
    await mountApp()
    fireEvent.click(screen.getByTestId('nav-loot'))
    fireEvent.click(screen.getByTestId('loot-jump'))
    const first = standin()
    expect(h.state.timelineFocus).toBe('e1')
    fireEvent.click(screen.getByTestId('timeline-to-activity'))
    expect(screen.getByTestId('view-root').getAttribute('data-view')).toBe('search')
    fireEvent.click(screen.getByTestId('workspace-open-timeline'))
    expect(screen.getByTestId('view-root').getAttribute('data-view')).toBe('timeline')
    expect(standin()).toBe(first)
    expect(h.state.timelineMounts).toBe(1)
    expect(h.state.timelineFocus).toBe('e1')
  })

  it('open Timeline with none mounted opens one with no focus', async () => {
    await mountApp()
    fireEvent.click(screen.getByTestId('nav-search'))
    fireEvent.click(screen.getByTestId('workspace-open-timeline'))
    expect(standin()).not.toBeNull()
    expect(h.state.timelineMounts).toBe(1)
    expect(h.state.timelineFocus).toBeUndefined()
  })

  // Settings is where the zone is chosen, and the Timeline prints its times
  // when it renders: it opens again, as it did when it was not kept.
  it('opens again when the display zone was changed while it was hidden', async () => {
    await mountApp()
    fireEvent.click(screen.getByTestId('nav-timeline'))
    const first = standin()
    fireEvent.click(screen.getByTestId('nav-dashboard'))
    act(() => setDisplayZone('utc'))
    fireEvent.click(screen.getByTestId('nav-timeline'))
    expect(standin()).not.toBe(first)
    expect(h.state.timelineMounts).toBe(2)
  })

  it('starts over in another project', async () => {
    await mountApp()
    fireEvent.click(screen.getByTestId('nav-timeline'))
    const first = standin()
    fireEvent.click(screen.getByTestId('palette-close-project'))
    fireEvent.click(await screen.findByTestId('picker-open-p2'))
    expect(slot()).toBeNull()
    fireEvent.click(await screen.findByTestId('nav-timeline'))
    expect(standin()).not.toBe(first)
    expect(h.state.timelineMounts).toBe(2)
  })
})
