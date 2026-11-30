// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivityPage } from '../src/core/activity-contract'
import type { BodySearchCoverage } from '../src/core/http-body-index'
import { ActivityResults, SearchCoverage } from '../src/renderer/src/components/ActivityResults'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'
import { useBodyIndexCatchUp, type IndexBehind } from '../src/renderer/src/lib/bodyIndexCatchUp'

const cleanCoverage: BodySearchCoverage = {
  revision: 'r', indexed: 10, missing: 0, binary: 0, limited: 0, partial: 0,
  pending: 0, failed: 0, indexedBytes: 10, sourceBytes: 10
}
const initial = { rows: 30, total: 40 }
const status = vi.fn()
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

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
    `"<p role="status" class="mb-2 text-xs text-amber-300">Pending source indexes: 2</p>"`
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
