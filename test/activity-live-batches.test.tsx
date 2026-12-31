// @vitest-environment jsdom
//
// Live capture must not re-run the Activity projection of a long list. A batch
// only counts toward the "new activity" button; the page is read again when the
// operator presses it. A list that still fits one page follows by itself. At 80k rows one read was 1.3–1.7 s of main-process time, so a
// read per batch is what a stalled app looks like.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => v ? `${k} ${JSON.stringify(v)}` : k }) }))

afterEach(() => cleanup())

it('coalesces batches behind the refresh button and reads the page only when pressed', async () => {
  const batches = new Set<(events: unknown[]) => void>()
  const page = { items: [], hasMore: true, nextCursor: 'c', totalGroups: 90, totalMatches: 900, snapshot: {} }
  const activityPage = vi.fn().mockResolvedValue(page)
  ;(window as unknown as { redlog: unknown }).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { activityPage, activityMembers: vi.fn(), onNewBatch: (cb: (events: unknown[]) => void) => { batches.add(cb); return () => { batches.delete(cb) } } }
  }
  const request = { parsed: { text: '', conditions: [], tokens: [] }, filter: {}, excludeHousekeeping: true }
  const { rerender } = render(<ActivityResults request={request as never} />)
  await vi.waitFor(() => expect(activityPage).toHaveBeenCalledTimes(1))
  for (let i = 0; i < 40; i++) {
    await act(async () => { for (const cb of batches) cb([{}, {}]) })
    // A parent re-rendering on the same batch (its counts changed) hands an
    // equal request; that is not a new query either.
    rerender(<ActivityResults request={{ ...request, filter: {} } as never} />)
  }
  expect(activityPage).toHaveBeenCalledTimes(1)
  expect((await screen.findByTestId('activity-new-events')).textContent).toBe('activity.refresh')
  fireEvent.click(screen.getByTestId('activity-new-events'))
  await vi.waitFor(() => expect(activityPage).toHaveBeenCalledTimes(2))
})

const emptyPage = { items: [], hasMore: false, nextCursor: null, totalGroups: 0, totalMatches: 0 }
const request = { parsed: { text: '', conditions: [], tokens: [] }, filter: {}, excludeHousekeeping: true } as never

it.each(['project identity', 'first page', 'next page'])('shows a recoverable Activity error when reading the %s fails', async (stage) => {
  const get = vi.fn().mockResolvedValue({ engagement: { id: 'p' } })
  const activityPage = vi.fn().mockResolvedValue(emptyPage)
  const failure = new Error('database unavailable')
  if (stage === 'project identity') get.mockRejectedValueOnce(failure)
  if (stage === 'first page') activityPage.mockRejectedValueOnce(failure)
  if (stage === 'next page') {
    activityPage
      .mockResolvedValueOnce({ ...emptyPage, hasMore: true, nextCursor: 'cursor' })
      .mockRejectedValueOnce(failure)
  }
  ;(window as unknown as { redlog: unknown }).redlog = {
    config: { get },
    events: { activityPage, onNewBatch: () => () => {} }
  }

  render(<ActivityResults request={request} />)
  if (stage === 'next page') fireEvent.click(await screen.findByRole('button', { name: 'search.loadMore' }))

  const alert = await screen.findByRole('alert')
  expect(alert.getAttribute('title')).toContain(failure.message)
  expect(alert.textContent).not.toContain(failure.message)
  expect(within(alert).getByText('search.failedTitle')).not.toBeNull()
  expect(within(alert).getByText('search.failedBody')).not.toBeNull()
  expect(within(alert).getAllByRole('button')).toHaveLength(1)
  expect(screen.queryByRole('button', { name: 'search.loadMore' })).toBeNull()

  fireEvent.click(within(alert).getByRole('button', { name: 'common.retry' }))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  await screen.findByTestId('activity-list')
  if (stage === 'project identity') expect(get).toHaveBeenCalledTimes(2)
  if (stage === 'first page') expect(activityPage).toHaveBeenCalledTimes(2)
  if (stage === 'next page') {
    expect(activityPage).toHaveBeenCalledTimes(3)
    // From the top, not the page that failed: its cursor may be why it failed.
    expect(activityPage.mock.calls[1][0]).toHaveProperty('cursor', 'cursor')
    expect(activityPage.mock.calls[2][0]).not.toHaveProperty('cursor')
  }
})

// The Feed is where a project opens: the first command must show up there
// without a press.
describe('a list that fits one page', () => {
  const item = (id: string) => ({
    id, kind: 'command', state: 'paired', toolAction: 'unknown', provider: null, firstAt: 1000,
    anchor: { id, agentType: 'shell', timestamp: 1000, data: { subtype: 'command_end', command: `echo ${id}` } },
    matchedCount: 1, sourceCount: 1, contextCount: 0,
    matchedPreview: { ids: [id], hasMore: false }, sourcePreview: { ids: [id], hasMore: false }
  })
  const answer = (ids: string[], over = {}) => ({ items: ids.map(item), hasMore: false, nextCursor: null, totalGroups: ids.length, totalMatches: ids.length, snapshot: {}, ...over })
  let arrive: () => void
  const activityPage = vi.fn()
  const open = async (props: Record<string, unknown> = {}): Promise<void> => {
    ;(window as unknown as { redlog: unknown }).redlog = {
      config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
      events: {
        activityPage, query: vi.fn().mockResolvedValue([]),
        activityMembers: vi.fn().mockResolvedValue({ items: [], hasMore: false, nextCursor: null, sourceCount: 0, matchedCount: 0, snapshot: {} }),
        onNewBatch: (cb: (events: unknown[]) => void) => { arrive = () => cb([{}]); return () => {} }
      },
      content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
    }
    render(<ActivityResults request={request} {...props} />)
    // The project is read first, then the page: a render between the two.
    await pass(50); await pass(50)
    expect(activityPage).toHaveBeenCalledTimes(1)
  }
  const pass = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

  beforeEach(() => { vi.useFakeTimers(); activityPage.mockReset() })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('shows the first command by itself, at most one read a second, with no link', async () => {
    activityPage.mockResolvedValue(answer([]))
    await open()
    activityPage.mockResolvedValue(answer(['first']))
    for (let i = 0; i < 20; i++) act(() => arrive())
    expect(screen.queryByTestId('activity-new-events')).toBeNull()
    await pass(900)
    expect(activityPage).toHaveBeenCalledTimes(1)
    await pass(200)
    expect(activityPage).toHaveBeenCalledTimes(2)
    expect(screen.getAllByTestId('activity-row')).toHaveLength(1)
    await pass(5000)
    expect(activityPage, 'no batch, no read').toHaveBeenCalledTimes(2)
  })

  it('reads once more for a batch that arrives during a read', async () => {
    activityPage.mockResolvedValue(answer([]))
    await open()
    let land: (v: unknown) => void = () => {}
    activityPage.mockReturnValueOnce(new Promise(resolve => { land = resolve }))
    act(() => arrive())
    await pass(1000)
    expect(activityPage).toHaveBeenCalledTimes(2)
    act(() => arrive())
    await pass(3000)
    expect(activityPage, 'never two reads at a time').toHaveBeenCalledTimes(2)
    await act(async () => { land(answer(['a'])) })
    await pass(1000)
    expect(activityPage).toHaveBeenCalledTimes(3)
  })

  it('waits behind the link while a row is open, then catches up when it is closed', async () => {
    activityPage.mockResolvedValue(answer(['a']))
    await open()
    fireEvent.click(screen.getByTestId('activity-row'))
    act(() => arrive())
    await pass(3000)
    expect(activityPage).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('activity-new-events')).toBeTruthy()
    fireEvent.click(screen.getByTestId('activity-row'))
    await pass(1100)
    expect(activityPage).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['off screen', { active: false }, {}],
    ['under a query', { request: { ...(request as object), parsed: { text: 'curl', conditions: [], tokens: [] } } }, {}],
    ['narrowed by a filter', { request: { ...(request as object), filter: { targetId: 'h' } } }, {}],
    ['over many events', {}, { totalMatches: 501 }]
  ])('does not read by itself %s', async (_name, props, over) => {
    activityPage.mockResolvedValue(answer(['a'], over))
    await open(props)
    act(() => arrive())
    await pass(5000)
    expect(activityPage).toHaveBeenCalledTimes(1)
  })
})
