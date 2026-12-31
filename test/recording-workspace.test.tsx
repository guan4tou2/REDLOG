// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import RecordingWorkspace from '../src/renderer/src/components/RecordingWorkspace'
import { setFeedSlot } from '../src/renderer/src/lib/shellStore'
import { loadPins, resetPins } from '../src/renderer/src/lib/pinBasket'
import { OPEN_EXPORT_EVENT } from '../src/renderer/src/lib/exportScope'

// The stand-in portals a count into the slot the workspace hands it, as
// ActivityResults does, so the row it lands in can be checked here.
vi.mock('../src/renderer/src/components/SearchPanel', async () => {
  const { createPortal } = await import('react-dom')
  return { SearchPanel: ({ controlledQuery, viewMode, active, browse, statsSlot, locateEventId, onLocateEnd, pinnedOnly, onClearPinned, onBatch, batchSlot }: any) => <div data-testid="workspace-search" data-batch-slot={batchSlot ? 'yes' : 'no'} data-active={active} data-mode={viewMode} data-browse={browse} data-locate={locateEventId} data-pinned={String(!!pinnedOnly)}><button data-testid="stand-in-clear-pinned" aria-label="clear pinned" onClick={onClearPinned} /><button data-testid="stand-in-batch" aria-label="select two" onClick={() => onBatch?.(2)} /><button data-testid="stand-in-unbatch" aria-label="select none" onClick={() => onBatch?.(0)} />{controlledQuery}<button data-testid="stand-in-close-located" aria-label="close located" onClick={onLocateEnd} />{statsSlot && active ? createPortal(<span data-testid="activity-stats">3 activities</span>, statsSlot) : null}</div> }
})
vi.mock('../src/renderer/src/components/TranscriptView', () => ({ default: ({ reading, externalQuery, active }: any) => <div data-testid={`workspace-${reading}`} data-active={active}><input aria-label={`position-${reading}`} defaultValue="" />{externalQuery}</div> }))
// The stand-in keeps the props it was last given: the source menu is built from what the picker reports.
const picker = vi.hoisted(() => ({ props: null as null | { kind: string; provider?: string; onSources?: (sources: string[]) => void } }))
vi.mock('../src/renderer/src/components/SourceSessionPicker', () => ({default: (props: any) => { picker.props = props; return null }}))
// The title row reads capture health for a failing source; null unless a test sets one.
const capture = vi.hoisted(() => ({ health: null as unknown }))
vi.mock('../src/renderer/src/lib/useCaptureHealth', () => ({ useCaptureHealthState: () => ({ health: capture.health, status: 'ok', lastOkAt: null, refresh: () => {} }) }))
// The page's source choice is the filter context's source chip (UI v2).
const source = vi.hoisted(() => ({ value: null as string | null, set: (_: string | null) => {}, agentType: null as string | null, setType: (_: string | null) => {} }))
vi.mock('../src/renderer/src/lib/FilterContext', async (real) => ({ ...(await real<object>()), useSharedFilter: () => ({ filter: { agentType: source.agentType, source: source.value }, setAgentType: (v: string | null) => source.setType(v), setSource: (v: string | null) => source.set(v), knownAgentTypes: ['shell', 'agent', 'dns'] }) }))
beforeEach(() => { (window as any).redlog = { recording: { get: async () => true, onChange: () => () => {} } } })
afterEach(() => { cleanup(); resetPins(); capture.health = null; source.value = null; source.set = () => {}; source.agentType = null; source.setType = () => {}; picker.props = null })

const view = (): HTMLElement => screen.getByTestId('feed-view')
const chooseView = (name: 'activities' | 'events' | 'io'): void => {
  fireEvent.click(view())
  fireEvent.click(screen.getByTestId(`feed-view-${name}`))
}

describe('recording workspace', () => {
  it('opens a requested reader without losing its query or mounted reading position', async () => {
    const { rerender } = render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} requestedReading={{ mode: 'io', at: 1 }} /></I18nProvider>)
    expect((await screen.findByTestId('feed-view')).textContent).toBe('View: Command input and output')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'saved query' } })
    fireEvent.change(await screen.findByLabelText('position-io'), { target: { value: 'saved position' } })
    rerender(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} requestedReading={{ mode: 'ai', at: 2 }} /></I18nProvider>)
    expect((await screen.findByTestId('workspace-ai')).textContent).toContain('saved query')
    rerender(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} requestedReading={{ mode: 'io', at: 3 }} /></I18nProvider>)
    expect(screen.getByLabelText('position-io')).toHaveProperty('value', 'saved position')
  })

  // One list by default: the other views are in one menu, named on the button
  // only while one of them is on screen.
  it('opens on the activity list, with the other views in the View menu', () => {
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    expect(view().textContent).toBe('View')
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(view())
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((i) => [i.textContent, i.getAttribute('aria-checked')])).toEqual([['Activity list', 'true'], ['All events', 'false'], ['Command input and output', 'false']])
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(items[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    // Escape closes it, changes nothing, and gives the focus back.
    fireEvent.keyDown(items[1], { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(view())
    chooseView('events')
    expect(view().textContent).toBe('View: All events')
    expect(screen.getByTestId('workspace-search').dataset.mode).toBe('events')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  // The Timeline is the other reading of the same material and had no way in
  // except the command palette. The entry lives beside the reading tabs, so it
  // is on screen whichever reading is open.
  it('offers a way into the timeline, and hides it when there is no destination', () => {
    const onOpenTimeline = vi.fn()
    const { unmount } = render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} onOpenTimeline={onOpenTimeline} /></I18nProvider>)
    fireEvent.click(screen.getByRole('button', { name: /Open timeline/ }))
    expect(onOpenTimeline).toHaveBeenCalledTimes(1)
    unmount()
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    expect(screen.queryByRole('button', { name: /Open timeline/ })).toBeNull()
  })

  it('adds no scope text to a search that is typed', () => {
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'sqlmap' } })
    expect(screen.queryByText(/Content search covers/)).toBeNull()
  })

  it('shares the query across reading modes and preserves a mounted reader when returning', async () => {
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    expect(screen.getByTestId('workspace-search').dataset.mode).toBe('activities')
    expect(screen.getByTestId('workspace-search').dataset.browse).toBe('true')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'sqlmap' } })
    expect(screen.getByTestId('workspace-search').textContent).toBe('sqlmap')
    chooseView('io')
    const position = await screen.findByLabelText('position-io')
    fireEvent.change(position, { target: { value: 'saved position' } })
    fireEvent.click(screen.getByRole('button', { name: 'AI' }))
    expect((await screen.findByTestId('workspace-ai')).textContent).toContain('sqlmap')
    // UI v2 §9.2: the AI chip takes the reading controls; pressing it again
    // gives them back.
    expect(screen.queryByTestId('feed-view')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'AI' }))
    chooseView('io')
    expect(screen.getByLabelText('position-io')).toHaveProperty('value', 'saved position')
    chooseView('events')
    expect(screen.getByTestId('workspace-search').dataset.mode).toBe('events')
    expect(screen.getByTestId('workspace-io').dataset.active).toBe('false')
  })
})

describe('recording workspace title row (2026-11-14)', () => {
  // The status bar says recording and the project's event count on every
  // page; the chip beside the title said the same two things again, plus a
  // caption, and did nothing when clicked.
  it('has no recording chip: the title shares one row with the search and the source', () => {
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    expect(screen.queryByTestId('activity-recording')).toBeNull()
    const row = screen.getByTestId('activity-title-row')
    for (const id of ['activity-title', 'search-input', 'activity-source']) {
      expect(row.contains(screen.getByTestId(id)), id).toBe(true)
    }
    expect(row.className).toContain('flex-wrap')
  })

  it('keeps the one thing the chip row had that nothing else on the page says: a failing source', () => {
    capture.health = { sources: [{ id: 'mitmproxy', label: 'HTTP proxy', state: 'error' }] }
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    const alert = screen.getByTestId('activity-source-alert')
    expect(alert.textContent).toContain('HTTP proxy')
    expect(screen.getByTestId('activity-title-row').contains(alert)).toBe(true)
  })
})

// UI v2: the source chips name groups of agent types (core/event-source.ts).
// Browser is everything the proxy and the browser record, `scanner` with its
// connection rows included; Other is what no chip names.
describe('recording workspace source chips (UI v2)', () => {
  const kinds = (): HTMLElement[] => Array.from(screen.getByTestId('activity-source').querySelectorAll('button'))
  it('offers All and the five sources as single-select buttons, All pressed when nothing is chosen', () => {
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    expect(screen.getByTestId('activity-source').getAttribute('role')).toBe('group')
    expect(kinds().map((b) => b.textContent)).toEqual(['All', 'Commands', 'Browser', 'AI', 'Markers', 'Other'])
    expect(kinds().map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false'])
  })

  it('sets the one source the filter holds; pressing the active one or All clears it', () => {
    const set = vi.fn()
    source.set = set
    const { unmount } = render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }))
    expect(set).toHaveBeenLastCalledWith('command')
    fireEvent.click(screen.getByRole('button', { name: 'Other' }))
    expect(set).toHaveBeenLastCalledWith('other')
    unmount()
    source.value = 'marker'
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    expect(screen.getByRole('button', { name: 'Markers' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Markers' }))
    expect(set).toHaveBeenLastCalledWith(null)
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(set).toHaveBeenLastCalledWith(null)
  })
})

// The Evidence page's counts ask for a source: Activity opens on it, the old
// search text would hide the very rows asked for, so it is emptied.
describe('recording workspace reading controls in the context row (UI v2 §9.2)', () => {
  it('portals the View menu into the shell\'s slot, and the AI chip swaps it for the AI controls', async () => {
    const { setFeedSlot, _resetShellState } = await import('../src/renderer/src/lib/shellStore')
    const slot = document.createElement('div')
    document.body.appendChild(slot)
    setFeedSlot(slot)
    try {
      render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
      expect(within(slot).getByTestId('feed-view').textContent).toBe('View')
      expect(within(slot).queryByRole('tablist')).toBeNull()
      // The count shares the title's row: no row of its own for one number.
      expect(screen.queryByTestId('activity-tab-row')).toBeNull()
      expect(screen.getByTestId('activity-title-row').contains(screen.getByTestId('activity-stats'))).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: 'AI' }))
      expect(within(slot).queryByTestId('feed-view')).toBeNull()
      expect(within(slot).getByRole('combobox', { name: 'AI source' })).toBeTruthy()
      // Any other chip leaves the AI reading, back to the list reading.
      fireEvent.click(screen.getByRole('button', { name: 'All' }))
      expect(within(slot).getByTestId('feed-view').dataset.viewMode).toBe('activities')
    } finally { setFeedSlot(null); slot.remove(); _resetShellState() }
  })
})

describe('recording workspace requested source', () => {
  const box = (): HTMLInputElement => screen.getByRole('searchbox') as HTMLInputElement
  const mount = () => {
    // The mocked filter holds no state: let it keep what was set, as the real one does.
    source.set = (v) => { source.value = v }
    source.setType = (v) => { source.agentType = v }
    const ui = (extra: Record<string, unknown>) => <I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} {...extra} /></I18nProvider>
    const view = render(ui({}))
    return { show: (extra: Record<string, unknown>) => view.rerender(ui(extra)) }
  }

  it('chooses that type, clears the source chip, in the activities reading, with an empty query', () => {
    const { show } = mount()
    source.value = 'command'
    const setType = vi.fn((v: string | null) => { source.agentType = v })
    const setSource = vi.fn((v: string | null) => { source.value = v })
    source.setType = setType
    source.set = setSource
    chooseView('io')
    fireEvent.change(box(), { target: { value: 'sqlmap' } })
    show({ requestedKind: { agentType: 'file_transfer', at: 1 } })
    expect(setType).toHaveBeenCalledWith('file_transfer')
    // A chip left on would intersect with the type asked for and hide it.
    expect(setSource).toHaveBeenCalledWith(null)
    expect(view().dataset.viewMode).toBe('activities')
    expect(screen.getByTestId('workspace-search').dataset.mode).toBe('activities')
    expect(box().value).toBe('')
  })

  it('moves the choice for a new request and does nothing more for the same one', () => {
    const { show } = mount()
    show({ requestedKind: { agentType: 'file_transfer', at: 1 } })
    expect(source.agentType).toBe('file_transfer')
    show({ requestedKind: { agentType: 'marker', at: 2 } })
    expect(source.agentType).toBe('marker')
    // Same `at`: a typed query and a chosen reading are the operator's again.
    fireEvent.change(box(), { target: { value: 'later' } })
    chooseView('events')
    const set = vi.fn()
    source.setType = set
    show({ requestedKind: { agentType: 'marker', at: 2 } })
    expect(set).not.toHaveBeenCalled()
    expect(box().value).toBe('later')
    expect(screen.getByTestId('workspace-search').dataset.mode).toBe('events')
  })
})

describe('recording workspace density (2026-11-14)', () => {
  // 2026-11-18: the zone is the status bar's, once for every page and reading.
  it('does not state the time zone in the page header', () => {
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} onOpenTimeline={vi.fn()} /></I18nProvider>)
    expect(screen.queryByText(/Time zone/)).toBeNull()
    expect(screen.queryByText(/\(UTC[+-]/)).toBeNull()
    expect(screen.queryByTestId('activity-zone')).toBeNull()
  })

  it('puts the activity count in the tab row beside the way to the Timeline', () => {
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} onOpenTimeline={vi.fn()} /></I18nProvider>)
    const row = screen.getByTestId('activity-tab-row')
    const stats = screen.getByTestId('activity-stats')
    expect(row.contains(stats)).toBe(true)
    // Right side, before 開啟時間軸.
    const open = screen.getByTestId('workspace-open-timeline')
    expect(stats.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Only while the activity reading is the one shown.
    chooseView('io')
    expect(screen.queryByTestId('activity-stats')).toBeNull()
  })
})

// Arriving from a Timeline event puts `event:<id>` in the box so the page reads
// the activity that holds it. It is borrowed: the operator's own query comes
// back when they leave the located record, and is never overwritten for good.
describe('recording workspace arrival from a Timeline event', () => {
  const arrival = (at: number, id = 'E1') => ({ text: `event:${id}`, at, eventId: id })
  const box = (): HTMLInputElement => screen.getByRole('searchbox') as HTMLInputElement
  const located = (): string | undefined => screen.getByTestId('workspace-search').dataset.locate
  const mount = (props: Record<string, unknown> = {}) => {
    const ui = (extra: Record<string, unknown>) => <I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} {...props} {...extra} /></I18nProvider>
    const view = render(ui({}))
    return { ...view, show: (extra: Record<string, unknown>) => view.rerender(ui(extra)) }
  }

  it('asks the list to open the located record, and shows the query that finds it', () => {
    const { show } = mount()
    show({ externalQuery: arrival(1) })
    expect(box().value).toBe('event:E1')
    expect(located()).toBe('E1')
  })

  it('gives the operator\'s own query back when the located record is closed', () => {
    const { show } = mount()
    fireEvent.change(box(), { target: { value: 'sqlmap' } })
    show({ externalQuery: arrival(1) })
    expect(box().value).toBe('event:E1')
    fireEvent.click(screen.getByTestId('stand-in-close-located'))
    expect(box().value).toBe('sqlmap')
    expect(located()).toBeUndefined()
  })

  it('gives it back when the operator leaves the page, so the way back finds what they had', () => {
    const { show } = mount()
    fireEvent.change(box(), { target: { value: 'sqlmap' } })
    show({ externalQuery: arrival(1), active: true })
    show({ externalQuery: arrival(1), active: false })
    expect(box().value).toBe('sqlmap')
    expect(located()).toBeUndefined()
  })

  it('keeps the first query across a second arrival that did not leave in between', () => {
    const { show } = mount()
    fireEvent.change(box(), { target: { value: 'sqlmap' } })
    show({ externalQuery: arrival(1) })
    show({ externalQuery: arrival(2, 'E2') })
    expect(located()).toBe('E2')
    fireEvent.click(screen.getByTestId('stand-in-close-located'))
    expect(box().value).toBe('sqlmap')
  })

  it('lets go once the operator types: their text is theirs, nothing is restored over it', () => {
    const { show } = mount()
    fireEvent.change(box(), { target: { value: 'sqlmap' } })
    show({ externalQuery: arrival(1) })
    fireEvent.change(box(), { target: { value: 'event:E1 nmap' } })
    expect(located()).toBeUndefined()
    show({ externalQuery: arrival(1), active: false })
    expect(box().value).toBe('event:E1 nmap')
  })

  it('restores an empty box as empty', () => {
    const { show } = mount()
    show({ externalQuery: arrival(1) })
    fireEvent.click(screen.getByTestId('stand-in-close-located'))
    expect(box().value).toBe('')
  })
})

// Ruling 59 (2026-12-10): the menu named Claude Code and Codex in this file's
// subject, so a third source could be read only under "all". It now lists the
// sources the Session catalogue reports for this project.
describe('recording workspace AI source menu (2026-12-10)', () => {
  const options = (): string[] => Array.from(screen.getByRole('combobox', { name: 'AI source' }).querySelectorAll('option')).map((o) => `${o.value}=${o.textContent}`)
  const openAi = (): void => {
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'AI' }))
  }

  it('offers the sources the catalogue reports, a third one by its id, and none of its own', () => {
    openAi()
    expect(options()).toEqual(['=All AI sources'])
    act(() => picker.props!.onSources!(['claude-code', 'codex', 'opencode']))
    expect(options()).toEqual(['=All AI sources', 'claude-code=Claude Code', 'codex=Codex', 'opencode=opencode'])
    act(() => picker.props!.onSources!(['opencode']))
    expect(options()).toEqual(['=All AI sources', 'opencode=opencode'])
  })

  it('hands the chosen source to the picker and keeps it listed when a later answer leaves it out', () => {
    openAi()
    act(() => picker.props!.onSources!(['claude-code', 'opencode']))
    fireEvent.change(screen.getByRole('combobox', { name: 'AI source' }), { target: { value: 'opencode' } })
    expect(picker.props!.provider).toBe('opencode')
    act(() => picker.props!.onSources!(['claude-code']))
    expect(options()).toEqual(['=All AI sources', 'claude-code=Claude Code', 'opencode=opencode'])
    expect(screen.getByRole('combobox', { name: 'AI source' })).toHaveProperty('value', 'opencode')
  })

  it('takes no sources from the command reading: its picker lists shells', () => {
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    chooseView('io')
    expect(picker.props!.kind).toBe('shell')
    expect(picker.props!.onSources).toBeUndefined()
  })
})

// #360: in a short window the Feed's header is one line. The title goes to
// assistive technology only (the Feed tab names the page); everything else
// shares one row that scrolls sideways, so the list keeps the height.
describe('the Feed header in a short window (#360)', () => {
  const sizeTo = (width: number, height: number): void => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height })
    act(() => { window.dispatchEvent(new Event('resize')) })
  }
  const wrapping = (root: Element): string[] => [...root.querySelectorAll<HTMLElement>('*')]
    .filter((el) => /(^|\s)flex-wrap(\s|$)/.test(el.className?.toString() ?? ''))
    .map((el) => el.getAttribute('data-testid') ?? el.getAttribute('role') ?? el.tagName)
  afterEach(() => sizeTo(1024, 768))

  it('is one line at 800 x 500 and 200%', () => {
    sizeTo(400, 250)
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} onOpenTimeline={vi.fn()} /></I18nProvider>)
    const title = screen.getByTestId('activity-title-row')
    expect(title.getAttribute('data-one-line')).toBe('true')
    expect(screen.getByTestId('activity-title').classList.contains('sr-only')).toBe(true)
    // One row for the whole header: the chips, the reading controls, the count
    // and the way to the Timeline share one sideways scroll box.
    const scroll = screen.getByTestId('activity-header-scroll')
    expect(scroll.classList.contains('rl-row-scroll')).toBe(true)
    for (const id of ['activity-source', 'feed-reading', 'activity-stats-slot', 'workspace-open-timeline']) expect(scroll.contains(screen.getByTestId(id)), id).toBe(true)
    expect(screen.queryByTestId('activity-tab-row')).toBeNull()
    expect(wrapping(title)).toEqual([])
    expect(title.classList.contains('flex-wrap')).toBe(false)
    // Still named, still reachable.
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy()
    expect(screen.getByTestId('search-input')).toBeTruthy()
  })

  it('joins the context row when the shell has one, so the list keeps the height', () => {
    sizeTo(400, 250)
    const slot = document.createElement('div')
    document.body.appendChild(slot)
    act(() => { setFeedSlot(slot) })
    try {
      render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} onOpenTimeline={vi.fn()} /></I18nProvider>)
      for (const id of ['search-input', 'activity-source', 'feed-reading', 'activity-stats-slot', 'workspace-open-timeline']) expect(slot.contains(screen.getByTestId(id)), id).toBe(true)
      // No header row of its own: only the title, for assistive technology.
      expect(screen.queryByTestId('activity-header-scroll')).toBeNull()
      expect(screen.queryByTestId('activity-tab-row')).toBeNull()
      expect(screen.getByRole('heading', { level: 1 }).classList.contains('sr-only')).toBe(true)
    } finally {
      act(() => { setFeedSlot(null) })
      slot.remove()
    }
  })

  it('wraps and shows the title as before at 1440 x 900', () => {
    sizeTo(1440, 900)
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    expect(screen.getByTestId('activity-title-row').getAttribute('data-one-line')).toBeNull()
    expect(screen.getByTestId('activity-title').classList.contains('sr-only')).toBe(false)
    expect(screen.getByTestId('activity-tab-row').classList.contains('flex-wrap')).toBe(true)
    expect(screen.queryByTestId('activity-header-scroll')).toBeNull()
  })

  // UI v2 §9.3: the evidence basket sits in the Feed's own controls, beside
  // the readings, and its count is the Feed's own filter.
  describe('the evidence basket', () => {
    const withPins = async (ids: string[]): Promise<void> => {
      ;(window as any).redlog.events = { pins: async () => ({ ok: true, ids, readOnly: false }) }
      await act(async () => { await loadPins('p') })
    }

    it('shows "Pinned N", filters the list to the basket and back, and export opens the dialog on the pins', async () => {
      await withPins(['a', 'b', 'c'])
      render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
      const count = within(screen.getByTestId('pin-basket')).getByTestId('pinned-count')
      expect(count.textContent).toBe('Pinned 3')
      expect(count.getAttribute('aria-pressed')).toBe('false')
      expect(screen.getByTestId('workspace-search').dataset.pinned).toBe('false')
      fireEvent.click(count)
      expect(count.getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByTestId('workspace-search').dataset.pinned).toBe('true')
      // "Clear all" on an empty filtered list turns it off too.
      fireEvent.click(screen.getByTestId('stand-in-clear-pinned'))
      expect(screen.getByTestId('workspace-search').dataset.pinned).toBe('false')
      const opened = vi.fn()
      window.addEventListener(OPEN_EXPORT_EVENT, opened)
      fireEvent.click(screen.getByTestId('export-pinned'))
      window.removeEventListener(OPEN_EXPORT_EVENT, opened)
      expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ source: 'pinned' })
    })

    it('is not drawn with nothing pinned, and stays while its filter is on', async () => {
      await withPins(['a'])
      render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
      fireEvent.click(screen.getByTestId('pinned-count'))
      // The last pin went while the filter is on: the way to turn it off stays.
      await withPins([])
      fireEvent.click(screen.getByTestId('pinned-count'))
      expect(screen.queryByTestId('pin-basket')).toBeNull()
    })

    it('is not offered in the AI reading, which does not read the basket', async () => {
      await withPins(['a'])
      render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
      expect(screen.getByTestId('pin-basket')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'AI' }))
      expect(screen.queryByTestId('pin-basket')).toBeNull()
    })
  })

  // UI v2 §3.3a: with two or more rows selected the context row is the batch
  // bar; the readings and the basket give it the row and come back after.
  it('gives the context row to the batch bar while rows are selected, and takes it back', async () => {
    ;(window as any).redlog.events = { pins: async () => ({ ok: true, ids: ['a'], readOnly: false }) }
    await act(async () => { await loadPins('p') })
    render(<I18nProvider><RecordingWorkspace onOpenInTimeline={vi.fn()} /></I18nProvider>)
    expect(screen.getByTestId('workspace-search').dataset.batchSlot).toBe('yes')
    expect(view()).toBeTruthy()
    expect(screen.getByTestId('pin-basket')).toBeTruthy()
    fireEvent.click(screen.getByTestId('stand-in-batch'))
    expect(screen.queryByTestId('feed-view')).toBeNull()
    expect(screen.queryByTestId('pin-basket')).toBeNull()
    expect(screen.getByTestId('feed-batch-slot')).toBeTruthy()
    fireEvent.click(screen.getByTestId('stand-in-unbatch'))
    expect(view()).toBeTruthy()
    expect(screen.getByTestId('pin-basket')).toBeTruthy()
  })
})
