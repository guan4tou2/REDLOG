// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivityPage, ActivitySummary } from '../src/core/activity-contract'
import type { RedLogEvent } from '../src/core/db/event-types'
import type { BodySearchCoverage } from '../src/core/http-body-index'
import { ActivityResults, SearchCoverage } from '../src/renderer/src/components/ActivityResults'
import { SearchPanel } from '../src/renderer/src/components/SearchPanel'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'
import { useBodyIndexCatchUp, type IndexBehind } from '../src/renderer/src/lib/bodyIndexCatchUp'

const cleanCoverage: BodySearchCoverage = {
  revision: 'r', indexed: 10, missing: 0, binary: 0, limited: 0, partial: 0,
  pending: 0, failed: 0, indexedBytes: 10, sourceBytes: 10
}
const initial = { rows: 30, total: 40 }
const status = vi.fn()
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const loadMore = () => screen.getByRole('button', { name: 'Load more results' })

function ExpectedProgress({ done, total }: { done: number; total: number }): JSX.Element {
  const { t } = useI18n()
  return <span data-testid="expected-progress">{t('activity.coverage.behind', { done, total })}</span>
}

function Probe({ behind, onCaughtUp }: { behind?: IndexBehind; onCaughtUp: () => void }): JSX.Element {
  const current = useBodyIndexCatchUp(behind, onCaughtUp)
  return <output>{current && `${current.rows}/${current.total}`}</output>
}

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.setItem('redlog-locale', 'en')
  status.mockReset()
  ;(window as unknown as { redlog: unknown }).redlog = { events: { bodyIndexStatus: status } }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  window.localStorage.clear()
})

it.each(['en', 'zh-TW'])('renders saved-content progress with %s interpolation even without issues', (locale) => {
  window.localStorage.setItem('redlog-locale', locale)
  render(<I18nProvider>
    <SearchCoverage coverage={cleanCoverage} behind={initial} />
    <ExpectedProgress done={10} total={40} />
  </I18nProvider>)
  const line = screen.getByRole('status')
  expect(line.textContent).toContain('10')
  expect(line.textContent).toContain('40')
  expect(line.textContent).toBe(screen.getByTestId('expected-progress').textContent)
})

it('keeps the issues line and renders nothing for clean coverage without progress', () => {
  const view = render(<I18nProvider><SearchCoverage coverage={{ ...cleanCoverage, pending: 2 }} /></I18nProvider>)
  expect(screen.getByRole('status').outerHTML).toMatchInlineSnapshot(
    `"<p role="status" class="mb-2 text-xs text-redlog-warn">Pending source indexes: 2</p>"`
  )
  view.rerender(<I18nProvider><SearchCoverage coverage={cleanCoverage} /></I18nProvider>)
  expect(view.container.firstChild).toBeNull()
})

describe('useBodyIndexCatchUp', () => {
  it('reports the latest progress each second and stops at completion with the latest callback', async () => {
    const original = vi.fn(), latest = vi.fn()
    status.mockResolvedValueOnce({ rows: 20, total: 41 }).mockResolvedValueOnce({ rows: 0, total: 41 })
    const view = render(<Probe behind={initial} onCaughtUp={original} />)
    const shown = () => screen.getByRole('status').textContent
    expect(shown()).toBe('30/40')
    await advance(999)
    expect(status).not.toHaveBeenCalled()
    view.rerender(<Probe behind={initial} onCaughtUp={latest} />)
    await advance(1)
    expect(status).toHaveBeenCalledTimes(1)
    expect(shown()).toBe('20/41')
    await advance(1000)
    expect(status).toHaveBeenCalledTimes(2)
    expect(original).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(1)
    expect(shown()).toBe('')
    await advance(3000)
    expect(status).toHaveBeenCalledTimes(2)
    expect(latest).toHaveBeenCalledTimes(1)
  })

  it('keeps the last value and continues after rejected and malformed reads', async () => {
    status.mockRejectedValueOnce(new Error('temporarily unavailable'))
      .mockResolvedValueOnce({ rows: 0 })
      .mockResolvedValueOnce({ rows: 11, total: 50 })
    const onCaughtUp = vi.fn()
    render(<Probe behind={initial} onCaughtUp={onCaughtUp} />)
    await advance(1000)
    expect(screen.getByRole('status').textContent).toBe('30/40')
    await advance(1000)
    expect(screen.getByRole('status').textContent).toBe('30/40')
    await advance(1000)
    expect(screen.getByRole('status').textContent).toBe('11/50')
    expect(status).toHaveBeenCalledTimes(3)
    expect(onCaughtUp).not.toHaveBeenCalled()
  })

  it.each(['unmounts', 'clears progress'])('ignores a pending result and stops polling when it %s', async (action) => {
    let resolve!: (value: IndexBehind) => void
    status.mockReturnValue(new Promise<IndexBehind>(done => { resolve = done }))
    const onCaughtUp = vi.fn()
    const view = render(<Probe behind={initial} onCaughtUp={onCaughtUp} />)
    await advance(3000)
    expect(status).toHaveBeenCalledTimes(1)
    if (action === 'unmounts') view.unmount()
    else {
      view.rerender(<Probe onCaughtUp={onCaughtUp} />)
      expect(screen.getByRole('status').textContent).toBe('')
    }
    await act(async () => { resolve({ rows: 0, total: 40 }) })
    await advance(2000)
    expect(status).toHaveBeenCalledTimes(1)
    expect(onCaughtUp).not.toHaveBeenCalled()
  })
})

it('refreshes the Activity page once the index catches up', async () => {
  const page: ActivityPage = {
    items: [], hasMore: false, nextCursor: null, totalGroups: 0, totalMatches: 0,
    snapshot: { chainedMaxRowId: 0, loggedMaxRowId: 0, takenAt: 0, chainedCount: 0, loggedCount: 0, chainedTailId: null, loggedTailId: null }
  }
  const activityPage = vi.fn().mockResolvedValueOnce({ ...page, bodyCoverage: { ...cleanCoverage, behind: initial } })
    .mockResolvedValueOnce({ ...page, bodyCoverage: cleanCoverage })
  status.mockResolvedValue({ rows: 0, total: 40 })
  ;(window as unknown as { redlog: unknown }).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { activityPage, onNewBatch: () => () => {}, bodyIndexStatus: status }
  }
  await act(async () => {
    render(<I18nProvider>
      <ActivityResults request={{ parsed: { text: '', conditions: [], tokens: [] }, filter: {} }} />
      <ExpectedProgress done={10} total={40} />
    </I18nProvider>)
  })
  expect(activityPage).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('status').textContent).toBe(screen.getByTestId('expected-progress').textContent)
  await advance(1000)
  expect(activityPage).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('status')).toBeNull()
})

const eventRows = (prefix: string, offset: number, count: number): RedLogEvent[] =>
  Array.from({ length: count }, (_, i) => {
    const id = `${prefix}-${offset + i}`
    return {
      id, timestamp: 1000, engagementId: 'p', sessionId: 's', operatorId: 'op',
      agentType: 'shell', hostname: 'host', sourceIP: null, targetId: null,
      data: { subtype: 'command_end', command: id }, createdAt: 1000, tier: 'logged'
    }
  })

function activityPage(prefix: string, offset: number, nextCursor: string | null, catchingUp = false): ActivityPage {
  const items = eventRows(prefix, offset, 50).map((anchor, index): ActivitySummary => ({
    id: String(offset + index), key: String(offset + index), projectId: 'p',
    kind: 'command', state: 'paired', action: 'command', toolAction: 'execute',
    provider: null, sourceSession: null, anchor, firstAt: anchor.timestamp, lastAt: anchor.timestamp,
    matchedCount: 1, sourceCount: 1, contextCount: 0,
    matchedPreview: { ids: [anchor.id], hasMore: false }, sourcePreview: { ids: [anchor.id], hasMore: false }
  }))
  return {
    items, hasMore: nextCursor !== null, nextCursor, totalGroups: 150, totalMatches: 150,
    snapshot: { chainedMaxRowId: 0, loggedMaxRowId: 0, takenAt: 0, chainedCount: 0, loggedCount: 0, chainedTailId: null, loggedTailId: null },
    bodyCoverage: catchingUp ? { ...cleanCoverage, behind: initial } : cleanCoverage
  }
}

const activities = () => screen.getAllByTestId('activity-row')
const options = () => screen.queryAllByRole('option')

async function renderTwoActivityPages(readPage: ReturnType<typeof vi.fn>): Promise<() => void> {
  let notify = (): void => {}
  status.mockResolvedValue({ rows: 0, total: 40 })
  Object.assign(window.redlog, {
    config: { get: async () => ({ engagement: { id: 'p' } }) },
    events: {
      activityPage: readPage, bodyIndexStatus: status,
      onNewBatch: (callback: () => void) => { notify = callback; return () => {} },
      activityMembers: async () => ({ items: [], hasMore: false })
    }
  })
  await act(async () => {
    render(<I18nProvider><ActivityResults request={{ parsed: { text: '', conditions: [], tokens: [] }, filter: {} }} /></I18nProvider>)
  })
  expect(activities()).toHaveLength(50)
  await click(loadMore())
  expect(activities()).toHaveLength(100)
  return notify
}

function initialActivityReads() {
  return vi.fn()
    .mockResolvedValueOnce(activityPage('old', 0, 'old-2', true))
    .mockResolvedValueOnce(activityPage('old', 50, 'old-3', true))
}

it('keeps both Activity pages and the open row and Reader until the replacement is complete', async () => {
  const first = Promise.withResolvers<ActivityPage>()
  const second = Promise.withResolvers<ActivityPage>()
  const readPage = initialActivityReads().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    .mockResolvedValueOnce(activityPage('fresh', 100, null))
  await renderTwoActivityPages(readPage)
  await click(activities()[70])
  await click(screen.getByTestId('activity-read'))
  const reader = screen.getByTestId('activity-reader')
  const expectOldRows = (): void => {
    expect(activities()).toHaveLength(100)
    expect(activities()[70].textContent).toContain('old-70')
    expect(activities()[70].getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId('activity-reader')).toBe(reader)
    expect(screen.queryByText('Loading...')).toBeNull()
  }

  expectOldRows()
  await advance(1000)
  expect(readPage).toHaveBeenNthCalledWith(3, expect.objectContaining({ limit: 50 }))
  expect(readPage.mock.calls[2][0].cursor).toBeUndefined()
  expectOldRows()
  await act(async () => { first.resolve(activityPage('fresh', 0, 'fresh-2')) })
  expect(readPage).toHaveBeenNthCalledWith(4, expect.objectContaining({ limit: 50, cursor: 'fresh-2' }))
  expectOldRows()
  await act(async () => { second.resolve(activityPage('fresh', 50, 'fresh-3')) })
  expect(activities()).toHaveLength(100)
  expect(activities()[70].textContent).toContain('fresh-70')
  expect(activities()[70].getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByTestId('activity-reader')).toBe(reader)
  expect(screen.getByTestId('reader-headline').textContent).toContain('fresh-70')
  // The list is hidden while it is read, not unmounted: the rows above are the same elements.
  expect(activities()[70].closest('[hidden]')).not.toBeNull()
  // Load more belongs to the list, which the Reader replaces: back to it first.
  await act(async () => { fireEvent.keyDown(reader, { key: 'Escape' }) })
  expect(screen.queryByTestId('activity-reader')).toBeNull()
  expect(activities()[70].closest('[hidden]')).toBeNull()
  await click(loadMore())
  expect(readPage).toHaveBeenNthCalledWith(5, expect.objectContaining({ limit: 50, cursor: 'fresh-3' }))
  expect(activities()).toHaveLength(150)
})

it('returns to page one when the operator manually refreshes a list restored by catch-up', async () => {
  const readPage = initialActivityReads()
    .mockResolvedValueOnce(activityPage('fresh', 0, 'fresh-2'))
    .mockResolvedValueOnce(activityPage('fresh', 50, 'fresh-3'))
    .mockResolvedValueOnce(activityPage('manual', 0, 'manual-2'))
  const notify = await renderTwoActivityPages(readPage)

  await advance(1000)
  expect(activities()).toHaveLength(100)
  await act(async () => { notify() })
  await click(screen.getByTestId('activity-new-events'))
  expect(readPage).toHaveBeenCalledTimes(5)
  expect(readPage.mock.calls[4][0].cursor).toBeUndefined()
  expect(activities()).toHaveLength(50)
  expect(activities()[0].textContent).toContain('manual-0')
})

it('keeps the first Activity replacement page and its load-more cursor when the second page fails', async () => {
  const second = Promise.withResolvers<ActivityPage>()
  const readPage = initialActivityReads().mockResolvedValueOnce(activityPage('fresh', 0, 'fresh-2'))
    .mockReturnValueOnce(second.promise).mockResolvedValueOnce(activityPage('fresh', 50, 'fresh-3'))
  await renderTwoActivityPages(readPage)

  await advance(1000)
  expect(readPage).toHaveBeenNthCalledWith(4, expect.objectContaining({ limit: 50, cursor: 'fresh-2' }))
  expect(activities()).toHaveLength(100)
  await act(async () => { second.reject(new Error('later page unavailable')) })
  expect(activities()).toHaveLength(50)
  expect(activities()[0].textContent).toContain('fresh-0')
  expect(screen.queryByRole('alert')).toBeNull()
  await click(loadMore())
  expect(readPage).toHaveBeenNthCalledWith(5, expect.objectContaining({ limit: 50, cursor: 'fresh-2' }))
  expect(activities()).toHaveLength(100)
})

function eventPage(prefix: string, offset: number, nextCursor: string | null, catchingUp = false) {
  return {
    items: eventRows(prefix, offset, 100), hasMore: nextCursor !== null, nextCursor,
    bodyCoverage: catchingUp ? { ...cleanCoverage, behind: initial } : cleanCoverage
  }
}

async function submit(value: string): Promise<void> {
  fireEvent.change(screen.getByTestId('search-input'), { target: { value } })
  await advance(300)
}

async function renderTwoEventPages(runQuery: ReturnType<typeof vi.fn>) {
  const searchCasts = vi.fn().mockResolvedValue([])
  status.mockResolvedValue({ rows: 0, total: 40 })
  Object.assign(window.redlog.events, {
    runQuery, searchCasts, getById: vi.fn().mockResolvedValue([]),
    castIndexStatus: vi.fn().mockResolvedValue({ total: 0, indexed: 0, pending: 0 }),
    distinctAgentTypes: vi.fn().mockResolvedValue([])
  })
  await act(async () => { render(<I18nProvider><SearchPanel viewMode="events" /></I18nProvider>) })
  await submit('needle')
  expect(options()).toHaveLength(100)
  await click(loadMore())
  expect(options()).toHaveLength(200)
  return searchCasts
}

function initialEventReads() {
  return vi.fn()
    .mockResolvedValueOnce(eventPage('old', 0, 'old-2', true))
    .mockResolvedValueOnce(eventPage('old', 100, 'old-3', true))
}

it('keeps the raw events visible during catch-up and restores their depth without querying casts again', async () => {
  const first = Promise.withResolvers<ReturnType<typeof eventPage>>()
  const second = Promise.withResolvers<ReturnType<typeof eventPage>>()
  const stale = Promise.withResolvers<ReturnType<typeof eventPage>>()
  const runQuery = initialEventReads().mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    .mockResolvedValueOnce(eventPage('fresh', 200, null))
  const searchCasts = await renderTwoEventPages(runQuery)
  const expectOldRows = (): void => {
    expect(options()).toHaveLength(200)
    expect(options()[170].textContent).toContain('old-170')
    expect(screen.getByTestId('search-results').getAttribute('aria-busy')).toBe('false')
  }

  await click(loadMore())
  expect(runQuery).toHaveBeenNthCalledWith(3, expect.objectContaining({ cursor: 'old-3' }))
  expectOldRows()
  await advance(1000)
  expect(runQuery.mock.calls[3][0].cursor).toBeUndefined()
  expectOldRows()
  await act(async () => { first.resolve(eventPage('fresh', 0, 'fresh-2')) })
  expect(runQuery).toHaveBeenNthCalledWith(5, expect.objectContaining({ limit: 100, cursor: 'fresh-2' }))
  expectOldRows()
  await act(async () => { stale.resolve(eventPage('stale', 200, null)) })
  expectOldRows()
  await act(async () => { second.resolve(eventPage('fresh', 100, 'fresh-3')) })
  expect(options()).toHaveLength(200)
  expect(options()[170].textContent).toContain('fresh-170')
  expect(searchCasts).toHaveBeenCalledTimes(1)
  await click(loadMore())
  expect(runQuery).toHaveBeenNthCalledWith(6, expect.objectContaining({ limit: 100, cursor: 'fresh-3' }))
  expect(options()).toHaveLength(300)
})

it('lets a newly submitted search win over a pending raw-events catch-up read', async () => {
  const pending = Promise.withResolvers<ReturnType<typeof eventPage>>()
  const runQuery = initialEventReads().mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(eventPage('different', 0, null))
  await renderTwoEventPages(runQuery)
  await advance(1000)
  const rowsWhilePending = options().length

  await submit('different')
  expect(runQuery).toHaveBeenNthCalledWith(4, expect.objectContaining({ parsed: expect.objectContaining({ text: 'different' }) }))
  expect(options()).toHaveLength(100)
  expect(options()[0].textContent).toContain('different-0')
  await act(async () => { pending.resolve(eventPage('superseded', 0, 'obsolete-2')) })
  expect(runQuery).toHaveBeenCalledTimes(4)
  expect(options()).toHaveLength(100)
  expect(options()[0].textContent).toContain('different-0')
  expect(rowsWhilePending).toBe(200)
})

it('counts rows after folding, and a re-read left with no row to keep is a failed read, not "no results"', async () => {
  const first = eventPage('amendment', 0, 'fresh-2')
  first.items = first.items.map(event => ({
    ...event, agentType: 'marker', data: { subtype: 'amended', markerId: 'unavailable' }
  }))
  const second = Promise.withResolvers<ReturnType<typeof eventPage>>()
  const runQuery = initialEventReads().mockResolvedValueOnce(first).mockReturnValueOnce(second.promise)
    .mockResolvedValueOnce(eventPage('fresh', 100, null))
  await renderTwoEventPages(runQuery)

  await advance(1000)
  expect(runQuery).toHaveBeenNthCalledWith(4, expect.objectContaining({ limit: 100, cursor: 'fresh-2' }))
  expect(options()).toHaveLength(200)
  await act(async () => { second.reject(new Error('later page unavailable')) })
  expect(options()).toHaveLength(0)
  // The first page folded away to nothing and the next one failed: saying
  // "no results" would be false, so the page says the read failed.
  expect(screen.getByTestId('search-error')).toBeTruthy()
  expect(screen.queryByText(/No results|No events match/i)).toBeNull()
})
