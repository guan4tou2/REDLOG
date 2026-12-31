// @vitest-environment jsdom
//
// Three defects in page-to-page navigation, seen through App with the pages as
// stand-ins: a kept Loot page that took Escape from the page on screen, a
// toast action that acted on the page the toast was made on, and a page move
// that left an event to focus for a Timeline opened later.

import { useEffect, useState } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, act, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import App from '../src/renderer/src/App'
import { escapeBelongsAbove } from '../src/renderer/src/lib/escapeLayer'
import { setDisplayZone } from '../src/renderer/src/lib/time'

const h = vi.hoisted(() => {
  const state = {
    timelineMounts: 0,
    timelineFocus: undefined as string | undefined,
    timelineEscapes: [] as boolean[],
    shows: [] as Array<(id: string, ts: number) => void>
  }
  return { state }
})

// As the real Timeline: asks escapeBelongsAbove first, on the window, while active.
vi.mock('../src/renderer/src/components/Timeline', () => ({
  default: ({ active, focusEventId }: { active?: boolean; focusEventId?: string }) => {
    h.state.timelineFocus = focusEventId
    useEffect(() => { h.state.timelineMounts++ }, [])
    useEffect(() => {
      if (active === false) return
      const onKey = (e: KeyboardEvent): void => {
        if (e.key !== 'Escape') return
        h.state.timelineEscapes.push(!escapeBelongsAbove(e))
      }
      window.addEventListener('keydown', onKey)
      return () => window.removeEventListener('keydown', onKey)
    }, [active])
    return <div data-testid="timeline-standin" data-active={String(active)}>timeline</div>
  }
}))
// As the real page: one Escape handler on the window while its open reader is
// showing, registered only while the page is active (active defaults to true).
vi.mock('../src/renderer/src/components/LootPanel', () => ({
  LootPanel: ({ onOpenInTimeline, active = true }: { onOpenInTimeline: (id: string, ts: number) => void; active?: boolean }) => {
    const [detail, setDetail] = useState(false)
    useEffect(() => {
      if (!detail || !active) return
      const onKey = (e: KeyboardEvent): void => {
        if (e.key !== 'Escape' || escapeBelongsAbove(e)) return
        e.preventDefault()
        setDetail(false)
      }
      window.addEventListener('keydown', onKey)
      return () => window.removeEventListener('keydown', onKey)
    }, [detail, active])
    return (
      <div data-testid="loot-page">
        <button data-testid="loot-open-detail" onClick={() => setDetail(true)}>open</button>
        {detail && <div data-testid="loot-detail">detail</div>}
        <button data-testid="loot-jump" onClick={() => onOpenInTimeline('e1', 1)}>jump</button>
      </div>
    )
  }
}))
vi.mock('../src/renderer/src/lib/addArtifacts', () => ({
  addArtifactsWithFeedback: async (_t: unknown, onShow?: (id: string, ts: number) => void) => { if (onShow) h.state.shows.push(onShow) },
  addDroppedWithFeedback: async () => {}
}))
// The top bar's view tabs stand in for every page move (UI v2: there is no
// sidebar; the palette reaches the pages the tabs do not show).
vi.mock('../src/renderer/src/components/shell/ViewNav', () => ({
  ContextRow: () => null,
  ViewTabs: ({ onNavigate }: { onNavigate: (v: string) => void }) => (
    <nav>{['dashboard', 'timeline', 'loot'].map((v) =>
      <button key={v} data-testid={`nav-${v}`} onClick={() => onNavigate(v)}>{v}</button>)}</nav>
  )
}))
// A page move that is not the sidebar's: the palette (and ⌘-number) call navigate directly.
vi.mock('../src/renderer/src/components/CommandPalette', () => ({
  CommandPalette: ({ onNavigate, onOpenEvent }: { onNavigate: (v: string) => void; onOpenEvent: (id: string, ts: number) => void }) => (
    <>
      <button data-testid="palette-go-dashboard" onClick={() => onNavigate('dashboard')}>dashboard</button>
      <button data-testid="palette-go-timeline" onClick={() => onNavigate('timeline')}>timeline</button>
      <button data-testid="palette-open-event" onClick={() => onOpenEvent('e2', 2)}>event</button>
      {/* The real palette's "Add files", which hands addArtifactsWithFeedback the same
          onOpenEvent; the title-bar button it stands in for is gone (B5). */}
      <button data-testid="palette-add-file" onClick={() => { h.state.shows.push(onOpenEvent) }}>add file</button>
    </>
  )
}))
vi.mock('../src/renderer/src/components/ProjectPicker', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/IssueMonitor', () => ({ IssueMonitor: () => null }))
vi.mock('../src/renderer/src/components/ScopeBurstBar', () => ({ ScopeBurstBar: () => null }))
vi.mock('../src/renderer/src/components/ReplayDrawer', () => ({ ReplayPanel: () => null }))
vi.mock('../src/renderer/src/components/EventMarker', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/RecordingWorkspace', () => ({ default: () => null }))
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
const viewOf = (): string | null => screen.getByTestId('view-root').getAttribute('data-view')
const standin = (): HTMLElement | null => screen.queryByTestId('timeline-standin')
const click = (id: string): void => { fireEvent.click(screen.getByTestId(id)) }
const escape = (): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => { window.dispatchEvent(e) })
  return e
}

describe('navigation return paths', () => {
  beforeEach(() => {
    installBridge()
    window.localStorage.setItem('redlog-locale', 'en')
    h.state.timelineMounts = 0
    h.state.timelineFocus = undefined
    h.state.timelineEscapes = []
    h.state.shows = []
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); setDisplayZone('local'); window.localStorage.clear() })

  it('a hidden Loot page leaves Escape to the Timeline, and its detail is still open on the way back', async () => {
    await mountApp()
    click('nav-loot')
    click('loot-open-detail')
    click('loot-jump')
    expect(viewOf()).toBe('timeline')
    expect(screen.getByTestId('loot-detail')).toBeTruthy()
    const e = escape()
    expect(e.defaultPrevented).toBe(false)
    expect(h.state.timelineEscapes).toEqual([true])
    fireEvent.click(within(screen.getByTestId('timeline-return')).getByRole('button'))
    expect(viewOf()).toBe('loot')
    expect(screen.getByTestId('loot-detail')).toBeTruthy()
    expect(escape().defaultPrevented).toBe(true)
    expect(screen.queryByTestId('loot-detail')).toBeNull()
  })

  // The toast's action is the callback the page-A render handed over; it runs
  // after the operator has moved.
  it('a toast made on the Timeline, pressed on Loot, jumps from Loot into a new Timeline and back to Loot', async () => {
    await mountApp()
    click('nav-timeline')
    const first = standin()
    click('palette-add-file')
    await act(async () => {})
    expect(h.state.shows).toHaveLength(1)
    click('nav-loot')
    act(() => h.state.shows[0]('e9', 9))
    expect(viewOf()).toBe('timeline')
    expect(standin()).not.toBe(first)
    expect(h.state.timelineFocus).toBe('e9')
    fireEvent.click(within(screen.getByTestId('timeline-return')).getByRole('button'))
    expect(viewOf()).toBe('loot')
  })

  it('a toast made on Loot, pressed on the Timeline, focuses the Timeline that is there and starts no trail', async () => {
    await mountApp()
    click('nav-loot')
    click('palette-add-file')
    await act(async () => {})
    click('nav-timeline')
    const first = standin()
    expect(h.state.timelineMounts).toBe(1)
    act(() => h.state.shows[0]('e9', 9))
    expect(viewOf()).toBe('timeline')
    expect(standin()).toBe(first)
    expect(h.state.timelineMounts).toBe(1)
    expect(h.state.timelineFocus).toBe('e9')
    expect(screen.queryByTestId('timeline-return')).toBeNull()
  })

  it('a Timeline opened after a sidebar move receives no event to focus', async () => {
    await mountApp()
    click('nav-loot')
    click('loot-jump')
    expect(h.state.timelineFocus).toBe('e1')
    click('nav-dashboard')
    act(() => setDisplayZone('utc'))
    click('nav-timeline')
    expect(h.state.timelineFocus).toBeUndefined()
  })

  it('a Timeline re-created after a palette or shortcut page move receives no event to focus', async () => {
    await mountApp()
    click('nav-loot')
    click('loot-jump')
    expect(h.state.timelineFocus).toBe('e1')
    click('palette-go-dashboard')
    act(() => setDisplayZone('utc'))
    click('palette-go-timeline')
    expect(viewOf()).toBe('timeline')
    expect(h.state.timelineFocus).toBeUndefined()
  })

  // Recorded, not pinned by an older test: a page move to the Timeline while on
  // it is a move to "now", whichever control made it.
  it('a page move to the Timeline while on it drops the focus, as the sidebar always did', async () => {
    await mountApp()
    click('palette-open-event')
    expect(h.state.timelineFocus).toBe('e2')
    click('palette-go-timeline')
    expect(h.state.timelineFocus).toBeUndefined()
  })
})
