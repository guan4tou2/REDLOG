// @vitest-environment jsdom
//
// Live capture must not re-run the Activity projection. A batch only counts
// toward the "new activity" button; the page is read again when the operator
// presses it. At 80k rows one read was 1.3–1.7 s of main-process time, so a
// read per batch is what a stalled app looks like.

import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => v ? `${k} ${JSON.stringify(v)}` : k }) }))

afterEach(() => cleanup())

it('coalesces batches behind the refresh button and reads the page only when pressed', async () => {
  const batches = new Set<(events: unknown[]) => void>()
  const page = { items: [], hasMore: false, nextCursor: null, totalGroups: 0, totalMatches: 0, snapshot: {} }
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
