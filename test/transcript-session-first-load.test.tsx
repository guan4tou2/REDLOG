// @vitest-environment jsdom
//
// An AI session's tab hands the Transcript its `source:` query. The view used
// to load first without it, wait out the 300 ms typing debounce, then clear
// the list and load again with it: for those 300 ms the tab showed every
// session's rows, and a place the reader had taken (scrolled, in
// e2e/transcript-sessions.spec.ts) was lost when the reload cleared the list.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('../src/renderer/src/lib/FilterContext', () => ({
  useSharedFilter: () => ({
    filter: { targetId: null, agentType: null, timeRange: null, inScopeOnly: false }
  }),
  toEventFilter: () => ({})
}))
vi.mock('../src/renderer/src/i18n/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))

const event = (id: string, full: string): Record<string, unknown> => ({
  id, timestamp: 1, operatorId: 'op', agentType: 'agent', targetId: null,
  data: { subtype: 'assistant_message', agent: 'claude-code', full }
})
const empty = { items: [], hasMore: false, nextCursor: null }

const MINE = Array.from({ length: 8 }, (_, i) => event(`mine-${i}`, i === 0 ? 'this session' : `this session, row ${i}`))

function installBridge(): { queryPage: ReturnType<typeof vi.fn>; runQuery: ReturnType<typeof vi.fn> } {
  // Unqueried, the page holds another session's row too.
  const queryPage = vi.fn().mockImplementation((opts: { agentType: string }) => Promise.resolve(opts.agentType === 'agent'
    ? { items: [event('other', 'another session'), ...MINE], hasMore: false, nextCursor: null }
    : empty))
  const runQuery = vi.fn().mockImplementation((req: { filter: { agentType: string } }) => Promise.resolve(req.filter.agentType === 'agent'
    ? { items: MINE, hasMore: false, nextCursor: null }
    : empty))
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: {
      queryPage, runQuery,
      toolCounterparts: vi.fn().mockResolvedValue([]),
      commandOutput: vi.fn().mockResolvedValue({ items: [], hasMore: false }),
      onNewBatch: () => () => {}
    },
    operators: { list: vi.fn().mockResolvedValue([{ id: 'op', name: 'Operator' }]) },
    clipboard: { writeText: vi.fn().mockResolvedValue(true), readText: vi.fn().mockResolvedValue('') }
  }
  return { queryPage, runQuery }
}

const agentLoads = (queryPage: ReturnType<typeof vi.fn>, runQuery: ReturnType<typeof vi.fn>): number =>
  queryPage.mock.calls.filter((c) => c[0].agentType === 'agent').length
  + runQuery.mock.calls.filter((c) => c[0].filter.agentType === 'agent').length

/** jsdom has no layout. As a browser does, give the body a 100px row per block
 *  and a 100px window, and clamp scrollTop to what the content allows, so a
 *  list cleared under the reader loses their place. */
function layOut(body: HTMLElement): void {
  const ROW = 100
  const max = (): number => Math.max(0, body.querySelectorAll('[data-block-id]').length * ROW - ROW)
  let top = 0
  Object.defineProperty(body, 'clientHeight', { configurable: true, get: () => ROW })
  Object.defineProperty(body, 'scrollHeight', { configurable: true, get: () => Math.max(ROW, body.querySelectorAll('[data-block-id]').length * ROW) })
  Object.defineProperty(body, 'scrollTop', { configurable: true, get: () => (top = Math.min(top, max())), set: (v: number) => { top = Math.max(0, Math.min(v, max())) } })
}

let restore: Array<() => void> = []
afterEach(() => { cleanup(); vi.clearAllMocks(); for (const undo of restore) undo(); restore = [] })

describe('a session tab loads its own rows from the first load', () => {
  it('never shows another session\'s rows, and loads once', async () => {
    const { queryPage, runQuery } = installBridge()
    const { default: TranscriptView } = await import('../src/renderer/src/components/TranscriptView')
    render(<TranscriptView reading="ai" externalQuery="source:tok-1" />)
    await screen.findByText('this session')
    expect(screen.queryByText('another session')).toBeNull()
    expect(queryPage).not.toHaveBeenCalled()
    expect(runQuery.mock.calls.filter((c) => c[0].filter.agentType === 'agent')).toHaveLength(1)
    expect(runQuery.mock.calls[0][0].parsed).toBeTruthy()
  })

  it('keeps the place the reader takes right after it opens: the debounce does not reload the list', async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() {
      const el = this as HTMLElement
      if (!el.dataset.blockId || !el.parentElement) return 0
      return [...el.parentElement.querySelectorAll('[data-block-id]')].indexOf(el) * 100
    } })
    restore.push(() => { if (original) Object.defineProperty(HTMLElement.prototype, 'offsetTop', original) })
    const { queryPage, runQuery } = installBridge()
    const { default: TranscriptView } = await import('../src/renderer/src/components/TranscriptView')
    render(<TranscriptView reading="ai" externalQuery="source:tok-1" />)
    await screen.findByText('this session')
    const body = screen.getByTestId('transcript-body')
    layOut(body)
    body.scrollTop = 300
    fireEvent.scroll(body)
    expect(body.scrollTop).toBe(300)
    // Past the 300 ms debounce, which used to start the second load.
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(body.scrollTop).toBe(300)
    expect(agentLoads(queryPage, runQuery)).toBe(1)
  })
})
