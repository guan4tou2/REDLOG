// @vitest-environment jsdom
//
// #298 (read states). The panel must never say "fully indexed"
// on the strength of a query that did not answer. Initial pending=0 plus a
// swallowed rejection made a failed status read look like a complete index,
// and an empty output search look authoritative.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SearchPanel } from '../src/renderer/src/components/SearchPanel'

// What the filter bar holds: a test sets a condition here, and clearing is a spy.
const bar = vi.hoisted(() => ({ filter: { targetId: null as string | null, agentType: null as string | null, timeRange: null as { since: number; before: number } | null, inScopeOnly: false }, clearAll: (() => {}) as () => void }))
vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => ({ filter: bar.filter, clearAll: () => bar.clearAll() }),
  toEventFilter: (f: typeof bar.filter) => ({
    ...(f.targetId ? { targetId: f.targetId } : {}),
    ...(f.agentType ? { agentType: f.agentType } : {}),
    ...(f.timeRange ? { since: f.timeRange.since, before: f.timeRange.before } : {})
  })
}))

vi.mock('../src/renderer/src/i18n', () => ({
  useI18n: () => ({
    t: (key: string, vars?: Record<string, string | number>) =>
      vars?.query ? `${key}:${vars.query}` : key
  })
}))

const emptyPage = { items: [], hasMore: false, nextCursor: null }

type Fn = ReturnType<typeof vi.fn>

function installBridge(opts: { castIndexStatus: Fn; distinctAgentTypes?: Fn }): { runQuery: Fn } {
  const runQuery = vi.fn().mockResolvedValue(emptyPage)
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: {
      runQuery,
      searchCasts: vi.fn().mockResolvedValue([]),
      castIndexStatus: opts.castIndexStatus,
      distinctAgentTypes: opts.distinctAgentTypes ?? vi.fn().mockResolvedValue([]),
      getById: vi.fn().mockResolvedValue([])
    },
    marker: { amendments: vi.fn().mockResolvedValue([]) }
  }
  return { runQuery }
}

async function searchForNothing(runQuery: Fn): Promise<void> {
  fireEvent.change(screen.getByTestId('search-input'), { target: { value: 'needle' } })
  await waitFor(() => expect(runQuery).toHaveBeenCalled(), { timeout: 1500 })
  await screen.findByText('search.noResults:needle')
}

it('draws activities and events with the same row, rule, and text styles', async () => {
  const event = { id: 'command', agentType: 'shell', timestamp: 1000, targetId: '10.10.10.5',
    data: { subtype: 'command_end', command: 'echo ready', exit_code: 0 } }
  const item = { id: event.id, anchor: event, kind: 'command', firstAt: event.timestamp, result: { exitCode: 0 } }
  installBridge({ castIndexStatus: vi.fn().mockResolvedValue({ total: 0, indexed: 0, pending: 0 }) })
  Object.assign(window.redlog, {
    config: { get: async () => ({ engagement: { id: 'p' } }) }
  })
  Object.assign(window.redlog.events, {
    activityPage: async () => ({ ...emptyPage, items: [item], totalGroups: 1 }),
    queryPage: async () => ({ ...emptyPage, items: [event] }),
    onNewBatch: () => () => {}
  })

  const onOpenInTimeline = vi.fn()
  const view = (viewMode: 'activities' | 'events') =>
    <SearchPanel browse controlledQuery="" viewMode={viewMode} onOpenInTimeline={onOpenInTimeline} />
  const { rerender, unmount } = render(view('activities'))
  try {
    const activity = await screen.findByTestId('activity-row')
    rerender(view('events'))
    const raw = await screen.findByRole('option')
    const commonBox = (row: HTMLElement): string[] =>
      row.className.split(' ').filter((token) => !token.includes('grid-cols-') && !token.startsWith('disabled:'))

    expect(commonBox(raw)).toEqual(commonBox(activity))
    expect(raw.parentElement?.className).toBe(activity.parentElement?.className)
    expect(raw.parentElement?.parentElement?.className).toBe(activity.parentElement?.parentElement?.className)
    expect(raw.querySelector('[title*="echo ready"]')?.className)
      .toBe(within(activity).getByText(/echo ready/).className)
  } finally {
    unmount()
  }
})

describe('cast index status is an explicit state', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(cleanup)

  it('a failed status query says the search may be incomplete, never "fully indexed"', async () => {
    const castIndexStatus = vi.fn().mockRejectedValue(new Error('casts db locked'))
    const { runQuery } = installBridge({ castIndexStatus })
    render(<SearchPanel />)
    await searchForNothing(runQuery)

    const banner = await screen.findByTestId('search-index-status')
    expect(banner.getAttribute('data-kind')).toBe('failed')
    expect(within(banner).getByText('castSearch.statusFailed')).not.toBeNull()
    // Results stay readable beneath it.
    expect(screen.getByText('search.noResults:needle')).not.toBeNull()
    expect(screen.queryByText('castSearch.stillIndexing')).toBeNull()
  })

  it('retry asks again and clears the notice once the index answers ready', async () => {
    const castIndexStatus = vi.fn()
      .mockRejectedValueOnce(new Error('casts db locked'))
      .mockResolvedValue({ total: 2, indexed: 2, pending: 0 })
    const { runQuery } = installBridge({ castIndexStatus })
    render(<SearchPanel />)
    await searchForNothing(runQuery)

    const banner = await screen.findByTestId('search-index-status')
    fireEvent.click(within(banner).getByRole('button', { name: 'common.retry' }))

    await waitFor(() => expect(screen.queryByTestId('search-index-status')).toBeNull())
    expect(castIndexStatus).toHaveBeenCalledTimes(2)
  })

  it('a status query that has not answered is unknown, not ready', async () => {
    const castIndexStatus = vi.fn(() => new Promise(() => {}))
    const { runQuery } = installBridge({ castIndexStatus })
    render(<SearchPanel />)
    await searchForNothing(runQuery)

    const banner = await screen.findByTestId('search-index-status')
    expect(banner.getAttribute('data-kind')).toBe('unknown')
    expect(within(banner).getByText('castSearch.statusUnknown')).not.toBeNull()
  })

  it('a malformed status answer is a failure, not zero pending', async () => {
    const castIndexStatus = vi.fn().mockResolvedValue(null)
    const { runQuery } = installBridge({ castIndexStatus })
    render(<SearchPanel />)
    await searchForNothing(runQuery)

    expect((await screen.findByTestId('search-index-status')).getAttribute('data-kind')).toBe('failed')
  })

  it('a fully indexed project shows no index notice', async () => {
    const castIndexStatus = vi.fn().mockResolvedValue({ total: 3, indexed: 3, pending: 0 })
    const { runQuery } = installBridge({ castIndexStatus })
    render(<SearchPanel />)
    await searchForNothing(runQuery)

    await waitFor(() => expect(castIndexStatus).toHaveBeenCalled())
    expect(screen.queryByTestId('search-index-status')).toBeNull()
  })

  it('a pending index keeps the existing still-indexing notice', async () => {
    const castIndexStatus = vi.fn().mockResolvedValue({ total: 3, indexed: 1, pending: 2 })
    const { runQuery } = installBridge({ castIndexStatus })
    render(<SearchPanel />)
    await searchForNothing(runQuery)

    await waitFor(() => expect(screen.getAllByText('castSearch.stillIndexing').length).toBeGreaterThan(0))
    expect(screen.queryByTestId('search-index-status')).toBeNull()
  })
})

describe('the raw-events reading has no type chips', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => { cleanup(); bar.filter.agentType = null })

  const okStatus = (): Fn => vi.fn().mockResolvedValue({ total: 0, indexed: 0, pending: 0 })
  const shell = { id: 'e1', agentType: 'shell', timestamp: 1000, targetId: '10.10.10.5', data: { subtype: 'command_end', command: 'echo ready', exit_code: 0 } }
  const agent = { id: 'e2', agentType: 'agent', timestamp: 2000, targetId: null, data: { subtype: 'user_prompt', prompt: 'hi' } }

  it('renders the results without a chip row or a facets read', async () => {
    const distinctAgentTypes = vi.fn().mockResolvedValue(['shell', 'agent'])
    const { runQuery } = installBridge({ castIndexStatus: okStatus(), distinctAgentTypes })
    runQuery.mockResolvedValue({ items: [shell, agent], hasMore: false, nextCursor: null })
    render(<SearchPanel />)
    fireEvent.change(screen.getByTestId('search-input'), { target: { value: 'needle' } })
    expect(await screen.findAllByRole('option')).toHaveLength(2)

    expect(screen.queryByRole('button', { name: /timeline\.shell/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /timeline\.agent/ })).toBeNull()
    expect(screen.queryByTestId('search-types-failed')).toBeNull()
    expect(distinctAgentTypes).not.toHaveBeenCalled()
  })

  it('still narrows by the type the filter bar holds', async () => {
    bar.filter.agentType = 'shell'
    const { runQuery } = installBridge({ castIndexStatus: okStatus() })
    runQuery.mockResolvedValue({ items: [shell], hasMore: false, nextCursor: null })
    render(<SearchPanel />)
    fireEvent.change(screen.getByTestId('search-input'), { target: { value: 'needle' } })
    await waitFor(() => expect(runQuery).toHaveBeenCalled(), { timeout: 1500 })
    expect(runQuery.mock.calls[0]?.[0]?.filter).toMatchObject({ agentType: 'shell' })
  })
})

describe('an empty event search says when the filter bar emptied it', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => { cleanup(); bar.filter.timeRange = null; bar.filter.targetId = null })

  const okStatus = (): Fn => vi.fn().mockResolvedValue({ total: 0, indexed: 0, pending: 0 })

  it('names the conditions and clears them, instead of blaming the query', async () => {
    bar.filter.timeRange = { since: 1, before: 2 }
    const clearAll = vi.fn(); bar.clearAll = clearAll
    const { runQuery } = installBridge({ castIndexStatus: okStatus() })
    render(<SearchPanel />)
    fireEvent.change(screen.getByTestId('search-input'), { target: { value: 'needle' } })
    await waitFor(() => expect(runQuery).toHaveBeenCalled(), { timeout: 1500 })
    expect(await screen.findByText('search.noEventsFiltered')).not.toBeNull()
    expect(screen.queryByText('search.noResults:needle')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'filter.clearAll' }))
    expect(clearAll).toHaveBeenCalledTimes(1)
  })

  it('keeps blaming the query when no condition is set', async () => {
    const { runQuery } = installBridge({ castIndexStatus: okStatus() })
    render(<SearchPanel />)
    await searchForNothing(runQuery)
    expect(screen.queryByText('search.noEventsFiltered')).toBeNull()
    expect(screen.queryByRole('button', { name: 'filter.clearAll' })).toBeNull()
  })
})

// Back on the Activity page from the Timeline: the page stays mounted but
// hidden, and Chromium drops the offset of a hidden scroller. The list is the
// one `useKeepScroll` is attached to; this is the wiring, since jsdom cannot
// scroll and the hook's own behaviour is in keep-scroll.test.tsx.
describe('the results list keeps its scroll offset while the page is hidden', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('puts the offset back when the page is active again', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
    installBridge({ castIndexStatus: vi.fn().mockResolvedValue({ total: 0, indexed: 0, pending: 0 }) })
    const { rerender } = render(<SearchPanel active browse viewMode="activities" controlledQuery="" />)
    const list = screen.getByTestId('search-results')
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 3000 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 400 })
    list.scrollTop = 900; fireEvent.scroll(list)
    rerender(<SearchPanel active={false} browse viewMode="activities" controlledQuery="" />)
    list.scrollTop = 0 // what display:none does to it
    rerender(<SearchPanel active browse viewMode="activities" controlledQuery="" />)
    await waitFor(() => expect(list.scrollTop).toBe(900))
  })
})
