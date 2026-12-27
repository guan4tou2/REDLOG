// @vitest-environment jsdom
//
// UI v2 PR 3b: a target's HTTP and Facts & Loot read that target themselves,
// by its targetId prop. TargetsView never calls setTargetId: opening a
// target's tab changes no filter the Feed or Timeline read (3a set it, and
// gave it back on leaving). FilterContext is replaced by a fixed value whose
// setTargetId is a spy, so every write from this view or its sections is seen.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const setTargetId = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/lib/FilterContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/renderer/src/lib/FilterContext')>()
  const value = {
    filter: { targetId: null, agentType: null, timeRange: null, inScopeOnly: false, hidePersonal: true, tier: 'all' as const },
    setTargetId, setAgentType: vi.fn(), setSource: vi.fn(), setCleanupTodo: vi.fn(), setTimeRange: vi.fn(),
    setInScopeOnly: vi.fn(), setHidePersonal: vi.fn(), setTier: vi.fn(), clearAll: vi.fn(),
    activeCount: 0, knownTargets: [], knownAgentTypes: [], scopeTargets: [], scopeExcludeTargets: [],
    personalDomains: [], scopePolicyKey: '', listsStatus: 'ready' as const, scopeStatus: 'ready' as const, retryLists: vi.fn()
  }
  return { ...actual, useSharedFilter: () => value }
})

import { installTimelineBridge } from './helpers/timeline-bridge'
import { renderTargetsView } from './helpers/renderTargetsView'

type Redlog = Record<string, Record<string, unknown>>
const redlog = (): Redlog => (window as unknown as { redlog: Redlog }).redlog
const detail = (): HTMLElement => screen.getByTestId('targets-detail')
const emptyPage = { items: [], hasMore: false, nextCursor: null }

let count: ReturnType<typeof vi.fn>
let queryPage: ReturnType<typeof vi.fn>
let shotPage: ReturnType<typeof vi.fn>
beforeEach(() => {
  window.localStorage.setItem('redlog-locale', 'en')
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
  installTimelineBridge()
  const r = redlog()
  r.events.aggregateTargets = async () => [{ target: '10.0.0.1', eventCount: 2, firstSeen: 1, lastSeen: 2 }]
  r.config = { get: vi.fn(async () => ({ engagement: { id: 'eng' }, scope: { targets: ['10.0.0.0/24'], excludeTargets: [] } })) }
  r.scope = { getObservationCount: async () => 0, isConfigured: async () => true, getObservations: async () => [], getLastRecompute: async () => null }
  r.targetContext = { get: async () => null, onChange: () => () => {}, set: vi.fn(async () => ({ ok: true, target: null })) }
  count = vi.fn(async () => 0)
  queryPage = vi.fn(async () => emptyPage)
  shotPage = vi.fn(async () => ({ ...emptyPage, deletedIds: [] }))
  r.events.count = count
  r.events.queryPage = queryPage
  r.events.queryScreenshotPage = shotPage
  setTargetId.mockClear()
})
afterEach(() => { cleanup(); window.localStorage.clear() })

describe("a target's tabs read the target", () => {
  it('TargetsView never calls setTargetId when a target or its tabs are opened', async () => {
    renderTargetsView('targets')
    fireEvent.click(await screen.findByText('10.0.0.1'))
    fireEvent.click(within(detail()).getByRole('tab', { name: 'HTTP' }))
    expect(within(detail()).getByTestId('http-standin').dataset.target).toBe('10.0.0.1')

    fireEvent.click(within(detail()).getByRole('tab', { name: 'Facts & Loot' }))
    await waitFor(() => expect(count).toHaveBeenCalledWith({ filter: { agentType: 'file_transfer', targetId: '10.0.0.1' } }))
    // The Screenshots tab's count is the target's too.
    expect(count).toHaveBeenCalledWith({ filter: { agentType: 'screenshot', targetId: '10.0.0.1' } })
    expect(within(detail()).getByTestId('evidence-target-note')).toBeTruthy()
    expect(within(detail()).queryByTestId('evidence-count-casts')).toBeNull()

    fireEvent.click(detail().querySelector('#evidence-tab-screenshots') as HTMLElement)
    await waitFor(() => expect(shotPage).toHaveBeenCalledWith(expect.objectContaining({ targetId: '10.0.0.1' })))
    fireEvent.click(detail().querySelector('#evidence-tab-loot') as HTMLElement)
    await waitFor(() => expect(queryPage).toHaveBeenCalledWith(expect.objectContaining({ agentType: 'loot', targetId: '10.0.0.1' })))

    fireEvent.click(within(detail()).getByRole('tab', { name: 'Activity' }))
    fireEvent.click(screen.getByTestId('targets-row-all'))
    expect(setTargetId).not.toHaveBeenCalled()
  })

  it('on All targets the sections read the whole project', async () => {
    renderTargetsView('evidence')
    await waitFor(() => expect(count).toHaveBeenCalledWith({ filter: { agentType: 'file_transfer' } }))
    expect(screen.queryByTestId('evidence-target-note')).toBeNull()
    expect(screen.getByTestId('evidence-count-casts')).toBeTruthy()
  })

  // An explicit jump, as the target's own "Open in Activity": Activity reads
  // the target from FilterContext, so the count sets it on the way.
  it("a target's Files count opens Activity on that target", async () => {
    const { props } = renderTargetsView('targets')
    fireEvent.click(await screen.findByText('10.0.0.1'))
    fireEvent.click(within(detail()).getByRole('tab', { name: 'Facts & Loot' }))
    expect(setTargetId).not.toHaveBeenCalled()
    fireEvent.click(within(detail()).getByTestId('evidence-count-files'))
    expect(props.onOpenActivityKind).toHaveBeenCalledWith('file_transfer')
    expect(setTargetId).toHaveBeenCalledWith('10.0.0.1')
  })
})
