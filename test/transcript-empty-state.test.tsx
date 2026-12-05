// @vitest-environment jsdom
//
// The Transcript's empty page says which of two things is true: nothing has
// been recorded, or the conditions on the page hide what was. It used to say
// "or", which left the operator to work out which.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import TranscriptView from '../src/renderer/src/components/TranscriptView'

const shared = vi.hoisted(() => ({
  filter: { targetId: null as string | null, agentType: null as string | null, timeRange: null, inScopeOnly: false },
  clearAll: vi.fn()
}))

vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => ({ filter: shared.filter, clearAll: shared.clearAll }),
  toEventFilter: (f: typeof shared.filter) => ({ ...(f.targetId ? { targetId: f.targetId } : {}), ...(f.inScopeOnly ? { inScopeOnly: true } : {}) })
}))
vi.mock('../src/renderer/src/i18n/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../src/renderer/src/components/EventContentReader', () => ({ EventContentReader: () => <div>saved-reader</div> }))
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))

const emptyPage = { items: [], hasMore: false, nextCursor: null }
function installBridge(): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { queryPage: vi.fn().mockResolvedValue(emptyPage), runQuery: vi.fn().mockResolvedValue(emptyPage), onNewBatch: () => () => {} },
    operators: { list: vi.fn().mockResolvedValue([]) },
    clipboard: { writeText: vi.fn(), readText: vi.fn().mockResolvedValue('') }
  }
}

describe('Transcript empty state', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    shared.filter = { targetId: null, agentType: null, timeRange: null, inScopeOnly: false }
    installBridge()
  })
  afterEach(cleanup)

  it('says nothing is recorded, with no clear control, when no condition narrows the page', async () => {
    render(<TranscriptView />)
    expect(await screen.findByText('transcript.empty')).toBeTruthy()
    expect(screen.queryByText('search.noEventsFiltered')).toBeNull()
    expect(screen.queryByText('filter.clearAll')).toBeNull()
  })

  it('says nothing matches, and offers to clear the shared conditions, when they narrow the page', async () => {
    shared.filter = { ...shared.filter, targetId: 't1' }
    render(<TranscriptView />)
    expect(await screen.findByText('search.noEventsFiltered')).toBeTruthy()
    expect(screen.queryByText('transcript.empty')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'filter.clearAll' }))
    expect(shared.clearAll).toHaveBeenCalledTimes(1)
  })

  it('treats a kind chip that hides every row as a narrowing condition and clears it', async () => {
    render(<TranscriptView />)
    await screen.findByText('transcript.empty')
    fireEvent.click(screen.getAllByRole('button', { name: /^transcript\.kind\./ })[0])
    expect(await screen.findByText('search.noEventsFiltered')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'filter.clearAll' }))
    await waitFor(() => expect(screen.getByText('transcript.empty')).toBeTruthy())
  })
})
