// @vitest-environment jsdom
//
// Rulings 96 and 97: the window asks main for an update check once the
// restore has answered, and again each time the project picker comes up.

import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import App from '../src/renderer/src/App'

vi.mock('../src/renderer/src/components/TargetView', () => ({ TargetView: () => null }))
vi.mock('../src/renderer/src/components/ScopeStatus', () => ({ ScopeStatus: () => null }))
vi.mock('../src/renderer/src/components/LootPanel', () => ({ LootPanel: () => null }))
vi.mock('../src/renderer/src/components/ScreenshotsView', () => ({ ScreenshotsView: () => null }))
vi.mock('../src/renderer/src/components/HttpHistoryPanel', () => ({ HttpHistoryPanel: () => null }))
vi.mock('../src/renderer/src/components/Timeline', () => ({ default: () => <div data-testid="timeline-standin" /> }))
vi.mock('../src/renderer/src/components/shell/ViewNav', () => ({ ViewTabs: () => <nav />, ContextRow: () => null }))
vi.mock('../src/renderer/src/components/CommandPalette', () => ({
  CommandPalette: ({ onProjectClosed }: { onProjectClosed: () => void }) => (
    <button data-testid="palette-close-project" onClick={onProjectClosed}>close project</button>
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
vi.mock('../src/renderer/src/components/RecordingWorkspace', () => ({ default: () => null }))
vi.mock('../src/renderer/src/components/ExportMenu', () => ({ ExportMenu: () => null }))
// UI v2 PR 3a: App mounts one Targets view; the stand-in shows the page each id names.
vi.mock('../src/renderer/src/components/targets/TargetsView', async () => ({ TargetsView: (await import('./helpers/targetsViewStandIn')).TargetsViewStandIn }))
vi.mock('../src/renderer/src/components/FilterBar', () => ({ FilterBar: () => null }))
vi.mock('../src/renderer/src/components/DashboardView', () => ({ DashboardView: () => <div data-testid="dashboard-standin" />, LaunchBrowserButton: () => null }))
vi.mock('../src/renderer/src/components/TerminalView', () => ({ default: () => <div data-testid="terminal-standin" /> }))
vi.mock('../src/renderer/src/components/Settings', () => ({ default: () => null }))
vi.mock('../src/renderer/src/lib/FilterContext', () => ({ FilterProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../src/renderer/src/hooks/useVisibility', () => ({ useVisibility: () => ({ visibility: { tierChip: null }, firstRunActive: false }) }))
vi.mock('../src/renderer/src/hooks/useAppShortcuts', () => ({ useAppShortcuts: () => {} }))

const unsub = (): void => {}
function install(active: () => Promise<{ id: string; name: string } | null>, autoCheck?: () => Promise<void>): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform: 'darwin',
    app: { takeUpdateOutcome: async () => null, onUpdateOutcomeReady: () => unsub, ...(autoCheck ? { autoCheckForUpdates: autoCheck } : {}) },
    project: { active },
    events: { getCount: async () => 0 },
    marker: { onShortcut: () => unsub },
    screenshot: { onShortcutResult: () => unsub },
    recording: { get: async () => false, onChange: () => unsub },
    terminal: { list: async () => [] }
  }
}

beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en') })
afterEach(() => { cleanup(); window.localStorage.clear() })

it('asks for the check only after the restore has answered, then the picker is up', async () => {
  const restore = Promise.withResolvers<null>()
  const check = vi.fn(async () => {})
  install(() => restore.promise, check)
  render(<I18nProvider><App /></I18nProvider>)
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  expect(check).not.toHaveBeenCalled()
  restore.resolve(null)
  await screen.findByTestId('picker-open-p2')
  await waitFor(() => expect(check).toHaveBeenCalled())
  // Launch and "the picker came up" are one moment here, so the window asks
  // twice; main answers the second ask with the check already running.
  expect(check).toHaveBeenCalledTimes(2)
})

it('renders the picker when the window has no autoCheckForUpdates method', async () => {
  install(async () => null)
  render(<I18nProvider><App /></I18nProvider>)
  expect(await screen.findByTestId('picker-open-p2')).toBeTruthy()
})

it('asks at launch, again when the picker comes up, and not when a project is opened', async () => {
  const check = vi.fn(async () => {})
  install(async () => ({ id: 'p1', name: 'First' }), check)
  render(<I18nProvider><App /></I18nProvider>)
  await screen.findByTestId('palette-close-project')
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1))

  fireEvent.click(screen.getByTestId('palette-close-project'))
  await screen.findByTestId('picker-open-p2')
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2))

  fireEvent.click(screen.getByTestId('picker-open-p2'))
  await screen.findByTestId('palette-close-project')
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  expect(check).toHaveBeenCalledTimes(2)
})
