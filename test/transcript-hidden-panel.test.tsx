// @vitest-environment jsdom
//
// A Transcript in a panel that is not shown (its session tab or reading is not
// the current one: `hidden`, so `display: none`, and `active` false) has no
// layout. Its body reads scrollTop 0 and every row offsetTop 0. Its scroll
// layout effect used to run there all the same when its rows changed: in
// newest-first order it then decided the reader was at the live end, and the
// first change after the panel was shown again scrolled them to the top.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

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

type Row = Record<string, unknown>
type Page = { items: Row[]; hasMore: boolean; nextCursor: string | null }
const row = (id: string, ts: number): Row => ({
  id, timestamp: ts, operatorId: 'op', agentType: 'agent', targetId: null,
  data: { subtype: 'assistant_message', agent: 'codex', full: `message ${id}` }
})
const empty: Page = { items: [], hasMore: false, nextCursor: null }

const ROW = 100
const isHidden = (el: Element): boolean => el.closest('[hidden]') !== null
let restore: Array<() => void> = []
beforeEach(() => {
  try { localStorage.removeItem('redlog.transcript.order') } catch { /* newest first */ }
  const define = (name: 'offsetTop' | 'offsetHeight', get: (el: HTMLElement) => number): void => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get() { return get(this as HTMLElement) } })
    restore.push(() => { if (original) Object.defineProperty(HTMLElement.prototype, name, original) })
  }
  // As in a browser: a row in a display:none subtree has no box.
  define('offsetHeight', (el) => (el.dataset.blockId && !isHidden(el) ? ROW : 0))
  define('offsetTop', (el) => {
    if (!el.dataset.blockId || !el.parentElement || isHidden(el)) return 0
    return [...el.parentElement.querySelectorAll('[data-block-id]')].indexOf(el) * ROW
  })
})
afterEach(() => { cleanup(); vi.clearAllMocks(); for (const undo of restore) undo(); restore = [] })

/** The body's scroll offset as a browser keeps it: read 0 while display:none,
 *  writes ignored there, and the offset it had back once it is shown. */
function scrollLikeABrowser(body: HTMLElement): void {
  let top = 0
  Object.defineProperty(body, 'clientHeight', { configurable: true, get: () => (isHidden(body) ? 0 : ROW) })
  Object.defineProperty(body, 'scrollHeight', { configurable: true, get: () => (isHidden(body) ? 0 : body.querySelectorAll('[data-block-id]').length * ROW) })
  Object.defineProperty(body, 'scrollTop', {
    configurable: true,
    get: () => (isHidden(body) ? 0 : top),
    set: (v: number) => { if (!isHidden(body)) top = Math.max(0, v) }
  })
}

describe('a Transcript in a hidden panel', () => {
  it('keeps the reader\'s place while hidden, and holds their row when rows arrive after it is shown again', async () => {
    let head: Page = { items: Array.from({ length: 8 }, (_, i) => row(`r${i}`, 10 + i)), hasMore: false, nextCursor: null }
    let listener: (() => void) | null = null
    // The operator names answer only after the panel has been hidden: a change
    // to the rows on screen while it is display:none.
    let answerNames: (names: Array<{ id: string; name: string }>) => void = () => {}
    ;(window as unknown as { redlog: unknown }).redlog = {
      events: {
        queryPage: vi.fn().mockImplementation((opts: { agentType: string }) => Promise.resolve(opts.agentType === 'agent' ? head : empty)),
        runQuery: vi.fn(),
        toolCounterparts: vi.fn().mockResolvedValue([]),
        commandOutput: vi.fn().mockResolvedValue({ items: [], hasMore: false }),
        onNewBatch: (cb: () => void) => { listener = cb; return () => { listener = null } }
      },
      operators: { list: vi.fn().mockImplementation(() => new Promise((resolve) => { answerNames = resolve })) },
      clipboard: { writeText: vi.fn().mockResolvedValue(true), readText: vi.fn().mockResolvedValue('') }
    }
    const { default: TranscriptView } = await import('../src/renderer/src/components/TranscriptView')
    const panel = (shown: boolean) => <div hidden={!shown}><TranscriptView active={shown} /></div>
    const view = render(panel(true))
    await screen.findByText('message r0')
    const body = screen.getByTestId('transcript-body')
    scrollLikeABrowser(body)

    // Newest first: r7 at 0 ... r0 at 700. Read from the fourth row.
    body.scrollTop = 300
    fireEvent.scroll(body)

    view.rerender(panel(false))
    await act(async () => { answerNames([{ id: 'op', name: 'Operator' }]) })
    // A batch while hidden is caught up once the panel is shown.
    head = { items: [...head.items, row('new', 99)], hasMore: false, nextCursor: null }
    act(() => { listener?.() })

    view.rerender(panel(true))
    await screen.findByText('message new')
    // One row arrived above: the row being read, and the view, moved down one.
    expect(body.scrollTop).toBe(400)
    expect(screen.getByTestId('transcript-unseen').textContent).toBe('transcript.unseen')
  })
})
