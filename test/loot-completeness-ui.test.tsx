// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LootPanel } from '../src/renderer/src/components/LootPanel'

const shared = {
  filter: { targetId: null, agentType: null, timeRange: null, inScopeOnly: false }
}

vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => shared,
  toEventFilter: (filter: typeof shared.filter) => ({
    ...(filter.targetId ? { targetId: filter.targetId } : {}),
    ...(filter.agentType ? { agentType: filter.agentType } : {})
  })
}))

vi.mock('../src/renderer/src/i18n/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

const lootEvent = (id: string, preview: string, timestamp: number) => ({
  id, timestamp, operatorId: 'op', agentType: 'loot', targetId: '10.10.10.10',
  data: { source: 'nmap', matches: [{ type: 'generic_api_key', confidence: 'high', preview }] }
})

function installBridge(queryPage: ReturnType<typeof vi.fn>): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { queryPage, onNewBatch: () => () => {} }
  }
}

describe('Loot completeness UI', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    shared.filter = { targetId: null, agentType: null, timeRange: null, inScopeOnly: false }
  })
  afterEach(cleanup)

  it('shows a recent subset and loads an older page', async () => {
    const queryPage = vi.fn()
      .mockResolvedValueOnce({ items: [lootEvent('new', 'new secret', 2)], hasMore: true, nextCursor: 'older' })
      .mockResolvedValueOnce({ items: [lootEvent('old', 'old secret', 1)], hasMore: false, nextCursor: null })
    installBridge(queryPage)
    render(<LootPanel />)

    expect(await screen.findByText('new secret')).not.toBeNull()
    expect(screen.getByTestId('loot-completeness').textContent).toBe('loot.recentSubset')
    fireEvent.click(screen.getByRole('button', { name: 'loot.loadOlder' }))

    expect(await screen.findByText('old secret')).not.toBeNull()
    expect(screen.getByTestId('loot-completeness').textContent).toBe('list.allLoaded')
    expect(queryPage).toHaveBeenLastCalledWith(expect.objectContaining({ agentType: 'loot', cursor: 'older' }))
  })

  // Spec 031 stores one row per secret per target. Two private keys share their
  // header line, and one key seen on two targets differs only in the target, so
  // folding rows by type and preview hides secrets that were stored separately.
  it('shows every stored secret, even when two share a preview', async () => {
    const header = '-----BEGIN RSA PRIVATE KEY-----'
    const key = (id: string, targetId: string) => ({
      ...lootEvent(id, header, 1),
      targetId,
      data: { source: 'cat', matches: [{ type: 'private_key_header', confidence: 'high', preview: header }] }
    })
    installBridge(vi.fn().mockResolvedValue({
      items: [key('k1', '10.0.0.1'), key('k2', '10.0.0.1'), key('k3', '10.0.0.2')], hasMore: false, nextCursor: null
    }))
    render(<LootPanel />)
    await waitFor(() => expect(screen.getAllByText(header)).toHaveLength(3))
  })

  it('renders an initial rejection as a retryable failure instead of empty', async () => {
    installBridge(vi.fn().mockRejectedValue(new Error('database unavailable')))
    render(<LootPanel />)

    expect(await screen.findByTestId('loot-load-error')).not.toBeNull()
    expect(screen.queryByText('loot.empty')).toBeNull()
    expect(screen.getByRole('button', { name: 'common.retry' })).not.toBeNull()
  })

  it('retains loaded loot and the cursor after an older-page failure', async () => {
    const queryPage = vi.fn()
      .mockResolvedValueOnce({ items: [lootEvent('new', 'retained secret', 2)], hasMore: true, nextCursor: 'older' })
      .mockRejectedValueOnce(new Error('older page unavailable'))
      .mockResolvedValueOnce({ items: [lootEvent('old', 'recovered secret', 1)], hasMore: false, nextCursor: null })
    installBridge(queryPage)
    render(<LootPanel />)
    await screen.findByText('retained secret')
    fireEvent.click(screen.getByRole('button', { name: 'loot.loadOlder' }))

    expect(await screen.findByTestId('loot-load-error')).not.toBeNull()
    expect(screen.getByText('retained secret')).not.toBeNull()
    expect(screen.getByTestId('loot-completeness').textContent).toBe('loot.recentSubset')
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))

    expect(await screen.findByText('recovered secret')).not.toBeNull()
    expect(queryPage).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'older' }))
  })

  it('does not query loot when the shared source filter excludes it', async () => {
    const queryPage = vi.fn()
    installBridge(queryPage)
    shared.filter = { targetId: null, agentType: 'shell', timeRange: null, inScopeOnly: false }
    render(<LootPanel />)

    // Spec 038 FR-012: Loot lists only loot rows, so the empty list is by
    // construction and says so, rather than reading as "no loot yet".
    await waitFor(() => expect(screen.getByTestId('empty-by-construction-notice')).not.toBeNull())
    expect(screen.queryByText('loot.empty')).toBeNull()
    expect(queryPage).not.toHaveBeenCalled()
  })

  // #691: the page had a pre-redesign "Loot (N)" heading above the Stitch 03
  // section heading, under the Evidence header. One heading, carrying the count.
  // #695: an event keeps at most 500 matches and records how many it found.
  // Its row must read as part of a larger set, and the page must not call
  // itself complete while it shows one.
  it('shows a capped event as N of M and does not call the page complete', async () => {
    const capped = { ...lootEvent('cap', 'first kept', 2), data: { source: 'cat', count: 1, matches_truncated: true, matches_total: 1200,
      matches: [{ type: 'password_hash', confidence: 'high', preview: 'first kept' }] } }
    installBridge(vi.fn().mockResolvedValue({ items: [capped, lootEvent('whole', 'whole one', 1)], hasMore: false, nextCursor: null }))
    render(<LootPanel />)
    await screen.findByText('first kept')
    expect(screen.getAllByTestId('loot-items').map((el) => el.textContent)).toEqual([' · loot.itemsOfTotal', ' · loot.items'])
    expect(screen.getByTestId('loot-completeness').textContent).toBe('loot.partialEvents')
  })

  it('has one heading, with the match count beside it', async () => {
    const queryPage = vi.fn().mockResolvedValueOnce({ items: [lootEvent('a', 'one', 2), lootEvent('b', 'two', 1)], hasMore: false, nextCursor: null })
    installBridge(queryPage)
    render(<LootPanel />)
    await screen.findByText('one')
    const headings = screen.getAllByRole('heading')
    expect(headings).toHaveLength(1)
    // The section title, then the count span inside the same heading.
    expect(headings[0].textContent).toBe('loot.sectionTitle' + '2')
    expect(screen.getByTestId('loot-count').textContent).toBe('2')
  })
})
