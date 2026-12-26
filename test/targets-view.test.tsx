// @vitest-environment jsdom
//
// UI v2 spec PR 3a: Targets is one master-detail view. Each old page id is a
// place in it; the fixed rows and the tabs move App to the id of the place
// chosen; a target opens beside the list with its summary and tabs; below
// 960px one pane shows at a time, and the way back lands on the row chosen.

import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { installTimelineBridge } from './helpers/timeline-bridge'
import { renderTargetsView } from './helpers/renderTargetsView'
import { InspectorColumn } from '../src/renderer/src/components/shell/Inspector'
import { _getShellState, claimInspector, closeInspector } from '../src/renderer/src/lib/shellStore'
import { I18nProvider } from '../src/renderer/src/i18n'
import { FilterProvider, useSharedFilter } from '../src/renderer/src/lib/FilterContext'
import { TargetsView } from '../src/renderer/src/components/targets/TargetsView'
import { targetsViewProps } from './helpers/renderTargetsView'

type Redlog = Record<string, Record<string, unknown>>
const redlog = (): Redlog => (window as unknown as { redlog: Redlog }).redlog
const ROWS = [
  { target: '10.0.0.1', eventCount: 2, firstSeen: 1, lastSeen: 2 },
  { target: 'app.example.test', eventCount: 1, firstSeen: 1, lastSeen: 3 }
]
function install(): void {
  installTimelineBridge()
  const r = redlog()
  r.events.aggregateTargets = async () => ROWS
  r.config = { get: vi.fn(async () => ({ engagement: { id: 'eng' }, scope: { targets: ['10.0.0.0/24'], excludeTargets: [] } })) }
  r.scope = { getObservationCount: async () => 3, isConfigured: async () => true, getObservations: async () => [], getLastRecompute: async () => null }
  r.targetContext = { get: async () => null, onChange: () => () => {}, set: vi.fn(async () => ({ ok: true, target: null })) }
}
const resizeTo = (width: number): void => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  act(() => { window.dispatchEvent(new Event('resize')) })
}
const view = (): HTMLElement => screen.getByTestId('targets-view')
const detail = (): HTMLElement => screen.getByTestId('targets-detail')
const master = (): HTMLElement => screen.getByTestId('targets-master')
const masterColumn = (): HTMLElement => screen.getByTestId('targets-master-column')

beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en'); install(); resizeTo(1440) })
afterEach(() => { act(() => { closeInspector() }); cleanup(); window.localStorage.clear(); vi.restoreAllMocks() })

describe('each old Targets id opens its place', () => {
  it('targets and http_history: All targets, HTTP, with the HTTP history active', async () => {
    for (const id of ['targets', 'http_history'] as const) {
      renderTargetsView(id)
      expect(view().dataset.row, id).toBe('all')
      expect(view().dataset.tab, id).toBe('http')
      expect(within(detail()).getByTestId('http-standin').dataset.active, id).toBe('true')
      expect(within(detail()).getByRole('tab', { selected: true }).textContent, id).toBe('HTTP')
      cleanup()
    }
  })

  it('scope: the out-of-scope observations row, with no tabs', async () => {
    renderTargetsView('scope')
    expect(view().dataset.row).toBe('observations')
    expect(within(detail()).queryByRole('tablist')).toBeNull()
    expect(screen.getByTestId('targets-row-observations').getAttribute('aria-current')).toBe('true')
    // Rules declared and read: the row has a count (its value is useAppCounts', tested elsewhere).
    await waitFor(() => expect(screen.getByTestId('targets-observations-count').textContent).not.toBe('—'))
  })

  it('evidence, screenshots and loot: Facts & Loot at their section', () => {
    for (const id of ['evidence', 'screenshots', 'loot'] as const) {
      renderTargetsView(id)
      expect(view().dataset.tab, id).toBe('facts')
      const header = within(detail()).getByTestId('evidence-header')
      expect(within(header).getByRole('tab', { selected: true }).getAttribute('data-view-btn'), id).toBe(id)
      cleanup()
    }
  })

  it('a hidden view tells HTTP history it is inactive', () => {
    renderTargetsView('http_history', { active: false })
    expect(screen.getByTestId('http-standin').dataset.active).toBe('false')
  })
})

describe('choosing a place moves App to its id', () => {
  it('the fixed rows, the detail tabs and the Facts & Loot sections', () => {
    const { props } = renderTargetsView('http_history')
    fireEvent.click(screen.getByTestId('targets-row-observations'))
    expect(props.onNavigate).toHaveBeenLastCalledWith('scope')
    fireEvent.click(screen.getByTestId('targets-row-all'))
    expect(props.onNavigate).toHaveBeenLastCalledWith('targets')
    fireEvent.click(within(detail()).getByRole('tab', { name: 'Facts & Loot' }))
    expect(props.onNavigate).toHaveBeenLastCalledWith('evidence')
  })

  it('a section switch under All targets names the section', () => {
    const { props } = renderTargetsView('evidence')
    fireEvent.click(within(screen.getByTestId('evidence-header')).getByRole('tab', { name: /Screens/ }))
    expect(props.onNavigate).toHaveBeenLastCalledWith('screenshots')
  })
})

describe('a target opens beside the list', () => {
  it('shows its summary and the three tabs, and moves App to targets', async () => {
    const { props, rerender } = renderTargetsView('http_history')
    fireEvent.click(await screen.findByText('10.0.0.1'))
    expect(props.onNavigate).toHaveBeenLastCalledWith('targets')
    rerender({ view: 'targets' })
    expect(view().dataset.row).toBe('target')
    expect(view().dataset.tab).toBe('activity')
    const summary = await within(detail()).findByTestId('target-summary')
    expect(within(summary).getByRole('heading', { level: 2 }).textContent).toBe('10.0.0.1')
    expect(within(summary).getByTestId('target-actions')).toBeTruthy()
    expect(within(detail()).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Activity', 'HTTP', 'Facts & Loot'])
    expect(within(detail()).getByTestId('target-activity')).toBeTruthy()
    // The target's row says it is the one open, and nothing opens under it.
    const row = master().querySelector('[data-target-row="10.0.0.1"]') as HTMLElement
    expect(row.getAttribute('aria-current')).toBe('true')
    expect(within(master()).queryByTestId('target-actions')).toBeNull()
  })

  it('its tabs stay in the view: App is not moved', async () => {
    const { props } = renderTargetsView('targets')
    fireEvent.click(await screen.findByText('10.0.0.1'))
    const calls = (props.onNavigate as ReturnType<typeof vi.fn>).mock.calls.length
    fireEvent.click(within(detail()).getByRole('tab', { name: 'HTTP' }))
    expect(view().dataset.tab).toBe('http')
    expect(within(detail()).getByTestId('http-standin')).toBeTruthy()
    expect((props.onNavigate as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)
  })

  it('a second click keeps it open; All targets closes it', async () => {
    renderTargetsView('targets')
    fireEvent.click(await screen.findByText('10.0.0.1'))
    fireEvent.click(master().querySelector('[data-target-row="10.0.0.1"]') as HTMLElement)
    expect(view().dataset.row).toBe('target')
    fireEvent.click(screen.getByTestId('targets-row-all'))
    expect(view().dataset.row).toBe('all')
  })

  it('a new arrival by another id closes it', async () => {
    const { rerender } = renderTargetsView('targets')
    fireEvent.click(await screen.findByText('10.0.0.1'))
    rerender({ view: 'loot' })
    expect(view().dataset.row).toBe('all')
    expect(view().dataset.tab).toBe('facts')
  })
})

describe('below 960px, one pane at a time', () => {
  it('a fresh arrival shows the list; a deep link shows what it names', () => {
    resizeTo(800)
    renderTargetsView('targets')
    expect(view().dataset.pane).toBe('list')
    expect(masterColumn().hidden).toBe(false)
    expect(detail().hidden).toBe(true)
    cleanup()
    renderTargetsView('scope')
    expect(view().dataset.pane).toBe('detail')
    expect(masterColumn().hidden).toBe(true)
    expect(screen.getByTestId('targets-back')).toBeTruthy()
  })

  it('choosing a target shows its detail; back returns to the list with that row focused', async () => {
    resizeTo(800)
    renderTargetsView('targets')
    fireEvent.click(await screen.findByText('10.0.0.1'))
    expect(view().dataset.pane).toBe('detail')
    expect(masterColumn().hidden).toBe(true)
    expect(within(detail()).getByTestId('target-summary')).toBeTruthy()
    fireEvent.click(screen.getByTestId('targets-back'))
    expect(view().dataset.pane).toBe('list')
    expect(document.activeElement).toBe(master().querySelector('[data-target-row="10.0.0.1"]'))
  })

  // On the Escape stack (spec §12.3), at step 6: a focused field gives up
  // focus first (step 4), then the detail goes back.
  it('Escape on the detail goes back, after a focused field gives up focus', () => {
    resizeTo(800)
    renderTargetsView('scope')
    const field = document.createElement('input')
    detail().lastElementChild?.appendChild(field)
    field.focus()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(view().dataset.pane).toBe('detail')
    expect(document.activeElement).not.toBe(field)
    field.remove()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(view().dataset.pane).toBe('list')
    expect(document.activeElement).toBe(screen.getByTestId('targets-row-observations'))
    expect(detail().hidden).toBe(true)
  })

  it('with the Inspector open, Escape closes the Inspector first, then returns to the list', () => {
    resizeTo(800)
    renderTargetsView('scope')
    render(<I18nProvider><InspectorColumn /></I18nProvider>)
    const onClose = vi.fn()
    act(() => { claimInspector({ owner: 'test', label: 'event', onClose }) })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    expect(_getShellState().inspector).toBeNull()
    expect(view().dataset.pane).toBe('detail')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(view().dataset.pane).toBe('list')
  })

  it('also when the Inspector was open before the narrow detail was', async () => {
    renderTargetsView('targets')
    render(<I18nProvider><InspectorColumn /></I18nProvider>)
    const onClose = vi.fn()
    act(() => { claimInspector({ owner: 'test', label: 'event', onClose }) })
    resizeTo(800)
    fireEvent.click(await screen.findByText('10.0.0.1'))
    expect(view().dataset.pane).toBe('detail')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    expect(view().dataset.pane).toBe('detail')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(view().dataset.pane).toBe('list')
  })

  it('a hidden view puts nothing on the stack', () => {
    resizeTo(800)
    renderTargetsView('scope', { active: false })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(view().dataset.pane).toBe('detail')
  })

  it('wide, both panes show and there is no way back to draw', () => {
    renderTargetsView('scope')
    expect(view().dataset.pane).toBe('both')
    expect(masterColumn().hidden).toBe(false)
    expect(detail().hidden).toBe(false)
    expect(screen.queryByTestId('targets-back')).toBeNull()
  })
})

describe('the scope rules strip heads the list, not the view', () => {
  it('wide, the strip is in the left column above the list, and nothing of it is in the detail', () => {
    renderTargetsView('http_history')
    const strip = screen.getByTestId('targets-rules-strip')
    expect(masterColumn().contains(strip)).toBe(true)
    expect(masterColumn().firstElementChild).toBe(strip)
    expect(detail().contains(strip)).toBe(false)
  })

  it('narrow, the HTTP detail gets the height: the strip goes with the list, and back shares the tabs row', () => {
    resizeTo(800)
    renderTargetsView('http_history')
    expect(view().dataset.pane).toBe('detail')
    expect(masterColumn().hidden).toBe(true)
    expect(masterColumn().contains(screen.getByTestId('targets-rules-strip'))).toBe(true)
    const back = screen.getByTestId('targets-back')
    expect(back.parentElement?.querySelector('[role="tablist"]')).not.toBeNull()
  })

  it('narrow, an out-of-scope target keeps Add to scope in its detail (spec §10.1)', async () => {
    resizeTo(800)
    renderTargetsView('targets')
    fireEvent.click(await screen.findByText('app.example.test'))
    expect(masterColumn().hidden).toBe(true)
    expect(await within(detail()).findByTestId('target-add-to-scope')).toBeTruthy()
  })
})

// UI v2 PR 3b: a target's HTTP and Facts & Loot read that target themselves.
// Opening one of its tabs changes no filter the Feed or Timeline reads (3a set
// the shared target chip, and gave it back on leaving).
describe("a target's tabs read the target, not the shared filter", () => {
  function SharedTarget(): JSX.Element {
    const { filter } = useSharedFilter()
    return <output data-testid="shared-target">{filter.targetId ?? ''}</output>
  }
  function renderWithFilter(): void {
    const props = targetsViewProps('targets')
    render(<I18nProvider><FilterProvider><SharedTarget /><TargetsView {...props} /></FilterProvider></I18nProvider>)
  }

  it('opening HTTP and Facts & Loot leaves the shared target unset', async () => {
    const queryPage = vi.fn(async () => ({ items: [], hasMore: false, nextCursor: null }))
    redlog().events.queryPage = queryPage
    const shotPage = vi.fn(async () => ({ items: [], hasMore: false, nextCursor: null, deletedIds: [] }))
    redlog().events.queryScreenshotPage = shotPage
    const count = vi.fn(async () => 0)
    redlog().events.count = count
    renderWithFilter()
    fireEvent.click(await screen.findByText('10.0.0.1'))
    fireEvent.click(within(detail()).getByRole('tab', { name: 'HTTP' }))
    expect(within(detail()).getByTestId('http-standin').dataset.target).toBe('10.0.0.1')
    expect(screen.getByTestId('shared-target').textContent).toBe('')

    fireEvent.click(within(detail()).getByRole('tab', { name: 'Facts & Loot' }))
    await waitFor(() => expect(count).toHaveBeenCalledWith({ filter: { agentType: 'file_transfer', targetId: '10.0.0.1' } }))
    expect(within(detail()).getByTestId('evidence-target-note')).toBeTruthy()

    // The Screenshots tab's count is the target's too.
    expect(count).toHaveBeenCalledWith({ filter: { agentType: 'screenshot', targetId: '10.0.0.1' } })
    fireEvent.click(detail().querySelector('#evidence-tab-screenshots') as HTMLElement)
    await waitFor(() => expect(shotPage).toHaveBeenCalledWith(expect.objectContaining({ targetId: '10.0.0.1' })))
    fireEvent.click(detail().querySelector('#evidence-tab-loot') as HTMLElement)
    await waitFor(() => expect(queryPage).toHaveBeenCalledWith(expect.objectContaining({ agentType: 'loot', targetId: '10.0.0.1' })))
    expect(screen.getByTestId('shared-target').textContent).toBe('')

    fireEvent.click(within(detail()).getByRole('tab', { name: 'Activity' }))
    fireEvent.click(screen.getByTestId('targets-row-all'))
    expect(screen.getByTestId('shared-target').textContent).toBe('')
  })

  it("a target's Files count opens Activity on that target", async () => {
    redlog().events.count = vi.fn(async () => 0)
    const props = targetsViewProps('targets')
    render(<I18nProvider><FilterProvider><SharedTarget /><TargetsView {...props} /></FilterProvider></I18nProvider>)
    fireEvent.click(await screen.findByText('10.0.0.1'))
    fireEvent.click(within(detail()).getByRole('tab', { name: 'Facts & Loot' }))
    expect(screen.getByTestId('shared-target').textContent).toBe('')
    fireEvent.click(within(detail()).getByTestId('evidence-count-files'))
    expect(props.onOpenActivityKind).toHaveBeenCalledWith('file_transfer')
    expect(screen.getByTestId('shared-target').textContent).toBe('10.0.0.1')
  })

  it('on All targets the sections read the whole project', async () => {
    const count = vi.fn(async () => 0)
    redlog().events.count = count
    const props = targetsViewProps('evidence')
    render(<I18nProvider><FilterProvider><TargetsView {...props} /></FilterProvider></I18nProvider>)
    await waitFor(() => expect(count).toHaveBeenCalledWith({ filter: { agentType: 'file_transfer' } }))
    expect(screen.queryByTestId('evidence-target-note')).toBeNull()
    expect(screen.getByTestId('evidence-count-casts')).toBeTruthy()
  })
})
