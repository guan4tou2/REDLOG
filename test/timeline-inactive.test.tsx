// @vitest-environment jsdom
//
// The Timeline stays mounted when the operator goes to another page (App keeps
// it, hidden and inert), so what it does while hidden is decided here: it asks
// for nothing, takes no key, offers no export scope, holds no open layer, reads
// no layout, runs no clock and does no live work. Coming back, it is the same
// panel, and catches up on what arrived.

import { act, cleanup, fireEvent, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TimelinePanel, { type TimelineFilterRequest } from '../src/renderer/src/components/Timeline'
import { FilterProvider } from '../src/renderer/src/lib/FilterContext'
import { I18nProvider } from '../src/renderer/src/i18n'
import { getViewExport } from '../src/renderer/src/lib/exportScope'
import { writeSelectedEventId } from '../src/renderer/src/lib/selectedEvent'
import { deferred, installTimelineBridge, makeEvent, page, type TimelineBridge } from './helpers/timeline-bridge'

const T0 = 1_700_000_000_000
const SELECTED = 'redlog-timeline-focus-event'
const ZOOM = 'redlog-timeline-zoom'
const ANCHOR = 'redlog-timeline-focus-anchor:p1'

const tree = (active: boolean, extra: { focusEventId?: string; tierChip?: boolean; filterRequest?: TimelineFilterRequest | null; onFilterRequestApplied?: () => void } = {}): JSX.Element => (
  <I18nProvider><FilterProvider><TimelinePanel active={active} {...extra} /></FilterProvider></I18nProvider>
)
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** Polls with real timers (waitFor leans on setInterval, which one test fakes). */
async function until(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await act(() => sleep(10))
  }
}
const dots = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-timeline-event]')]
/** Row ids on the track, left to right. */
const rowIds = (): string[] => dots()
  .sort((a, b) => parseFloat(a.style.left) - parseFloat(b.style.left))
  .map((d) => /cmd (\w+)/.exec(d.getAttribute('aria-label') ?? '')?.[1] ?? '?')
const press = (key: string, target: EventTarget = window): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => { target.dispatchEvent(e) })
  return e
}
const requests = (b: TimelineBridge): { queryPage: number; span: number; count: number } =>
  ({ queryPage: b.queryPage.mock.calls.length, span: b.span.mock.calls.length, count: b.count.mock.calls.length })

let b: TimelineBridge
let view: RenderResult
const three = [makeEvent('e1', T0), makeEvent('e2', T0 + 1000), makeEvent('e3', T0 + 2000)]
async function mountActive(extra: { focusEventId?: string } = {}): Promise<void> {
  view = render(tree(true, extra))
  await until(() => dots().length >= 1, 'the first page')
  await act(() => sleep(30))
}
const hide = (extra: { focusEventId?: string } = {}): void => { view.rerender(tree(false, extra)) }
const show = (extra: { focusEventId?: string } = {}): void => { view.rerender(tree(true, extra)) }

beforeEach(() => {
  b = installTimelineBridge()
  try { localStorage.clear() } catch { /* ignore */ }
  b.queryPage.mockResolvedValue(page(three))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('away and back', () => {
  it('asks for nothing and is the same panel', async () => {
    await mountActive()
    const panel = view.container.querySelector('[data-testid="timeline-split"]')
    expect(panel).not.toBeNull()
    const before = requests(b)
    expect(before.queryPage).toBeGreaterThan(0)
    hide()
    await act(() => sleep(50))
    show()
    await act(() => sleep(100))
    expect(requests(b)).toEqual(before)
    expect(view.container.querySelector('[data-testid="timeline-split"]')).toBe(panel)
    expect(rowIds()).toEqual(['e1', 'e2', 'e3'])
  })
})

describe('live batches while hidden', () => {
  it('are not admitted, not painted and start no timer; they are drawn once on return', async () => {
    await mountActive()
    const frames = vi.spyOn(window, 'requestAnimationFrame')
    hide()
    b.matchIds.mockClear()
    frames.mockClear()
    const queries = b.queryPage.mock.calls.length
    act(() => {
      b.emitBatch([makeEvent('e5', T0 + 4000)])
      b.emitBatch([makeEvent('e4', T0 + 3000), makeEvent('e2', T0 + 1000, 'shell', { data: { subtype: 'command_end', command: 'cmd e2' } })])
    })
    await act(() => sleep(400))
    expect(b.matchIds).not.toHaveBeenCalled()
    expect(frames).not.toHaveBeenCalled()
    expect(rowIds()).toEqual(['e1', 'e2', 'e3'])

    show()
    await until(() => dots().length === 5, 'the queued rows')
    // Each row once, in time order, without a reload.
    expect(rowIds()).toEqual(['e1', 'e2', 'e3', 'e4', 'e5'])
    expect(b.queryPage.mock.calls.length).toBe(queries)
    expect(b.matchIds).toHaveBeenCalled()
  })

  it('past the cap are dropped, and the return loads the first page once', async () => {
    await mountActive()
    hide()
    b.matchIds.mockClear()
    const queries = b.queryPage.mock.calls.length
    const many = Array.from({ length: 1001 }, (_, i) => makeEvent(`x${i}`, T0 + 10_000 + i))
    act(() => { b.emitBatch(many); b.emitBatch([makeEvent('late', T0 + 20_000)]) })
    await act(() => sleep(300))
    expect(b.matchIds).not.toHaveBeenCalled()
    expect(b.queryPage.mock.calls.length).toBe(queries)

    show()
    await until(() => b.queryPage.mock.calls.length > queries, 'the reload')
    await act(() => sleep(150))
    expect(b.queryPage.mock.calls.length).toBe(queries + 1)
    expect(b.matchIds).not.toHaveBeenCalled()
  })
})

describe('catching up on return', () => {
  const four = [...three, makeEvent('e4', T0 + 3000)]

  it('rows held and a filter change made while hidden: one reload, every row once', async () => {
    await mountActive()
    hide()
    const queries = b.queryPage.mock.calls.length
    act(() => { b.emitBatch([makeEvent('e4', T0 + 3000)]) })
    act(() => { fireEvent.click(document.querySelector('[data-testid="timeline-range-last1h"]')!) })
    // The reload reads what is stored now, the held row included.
    b.queryPage.mockResolvedValue(page(four))
    show()
    await until(() => dots().length === 4, 'the four rows')
    await act(() => sleep(300))
    expect(b.queryPage.mock.calls.length).toBe(queries + 1)
    expect(rowIds()).toEqual(['e1', 'e2', 'e3', 'e4'])
  })

  it('two hide and show cycles that each overflow reload once each', async () => {
    await mountActive()
    const many = (tag: string): ReturnType<typeof makeEvent>[] => Array.from({ length: 1001 }, (_, i) => makeEvent(`${tag}${i}`, T0 + 10_000 + i))
    for (const tag of ['a', 'b']) {
      const before = b.queryPage.mock.calls.length
      hide()
      act(() => { b.emitBatch(many(tag)) })
      show()
      await until(() => b.queryPage.mock.calls.length === before + 1, `the reload after ${tag}`)
      await act(() => sleep(150))
      expect(b.queryPage.mock.calls.length).toBe(before + 1)
    }
  })

  it('an admission already in flight when the panel is hidden lands once and is not admitted again', async () => {
    await mountActive()
    const hits = deferred<string[]>()
    b.matchIds.mockReset()
    b.matchIds.mockReturnValueOnce(hits.promise)
    b.matchIds.mockImplementation(async (req: { ids: string[] }) => req.ids)
    act(() => { b.emitBatch([makeEvent('e4', T0 + 3000)]) })
    await until(() => b.matchIds.mock.calls.length === 1, 'the admission')
    hide()
    hits.resolve(['e4'])
    await act(() => sleep(100))
    show()
    await until(() => dots().length === 4, 'the row')
    await act(() => sleep(300))
    expect(rowIds()).toEqual(['e1', 'e2', 'e3', 'e4'])
    expect(b.matchIds.mock.calls.length).toBe(1)
  })
})

describe('timers', () => {
  it('the one-second clocks stop while hidden and start again on return', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await mountActive()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    hide()
    expect(vi.getTimerCount()).toBe(0)
    show()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
  })
})

describe('keys and find while hidden', () => {
  beforeEach(() => { localStorage.setItem(SELECTED, 'e2') })

  it('are not taken, and nothing changes', async () => {
    await mountActive()
    await until(() => !!document.querySelector('[data-testid="timeline-detail-body"]'), 'the restored selection')
    // The same keys are taken while the panel is on screen.
    expect(press('+').defaultPrevented).toBe(true)
    await act(() => sleep(20))
    const zoom = localStorage.getItem(ZOOM)
    expect(zoom).not.toBe('1')

    hide()
    for (const key of ['ArrowLeft', '+', 'f', 'Escape']) expect(press(key).defaultPrevented, key).toBe(false)
    await act(() => sleep(50))
    expect(localStorage.getItem(ZOOM)).toBe(zoom)
    expect(localStorage.getItem(SELECTED)).toBe('e2')
    expect(localStorage.getItem(ANCHOR)).toBeNull()
    show()
    expect(document.querySelector('[data-testid="timeline-detail-body"]')).not.toBeNull()
  })

  it('leave the search box alone when a find arrives', async () => {
    await mountActive()
    const input = document.querySelector<HTMLInputElement>('[data-testid="timeline-search-input"]')!
    window.dispatchEvent(new CustomEvent('redlog:find-in-page'))
    expect(document.activeElement).toBe(input)
    input.blur()
    hide()
    window.dispatchEvent(new CustomEvent('redlog:find-in-page'))
    expect(document.activeElement).not.toBe(input)
  })

  it('do not leave a load-back swallowing Escape', async () => {
    b.queryPage.mockReset()
    const older = deferred<ReturnType<typeof page>>()
    b.queryPage.mockResolvedValueOnce({ ...page([makeEvent('e3', T0)]), hasMore: true, nextCursor: 'older' })
    b.queryPage.mockReturnValue(older.promise)
    b.matchIds.mockResolvedValue(['old'])
    localStorage.setItem(SELECTED, 'old')
    // Scrolled off the left edge, so the panel does not page history in itself.
    vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockReturnValue(500)
    view = render(tree(true))
    await until(() => b.queryPage.mock.calls.length >= 2, 'the load-back')
    // Aimed at the body: the load-back's handler is a capture listener on the
    // window, so it runs before anything on the way down and can stop the key.
    const seen = vi.fn()
    document.body.addEventListener('keydown', seen)
    try {
      // Hidden, the load-back is stopped (below), so there is nothing for the
      // capture handler to take Escape for.
      hide()
      press('Escape', document.body)
      expect(seen).toHaveBeenCalledTimes(1)
      show()
      press('Escape', document.body)
      expect(seen).toHaveBeenCalledTimes(2)
    } finally { document.body.removeEventListener('keydown', seen); older.resolve(page([])) }
  })
})

describe('a load-back or a reference lookup running when the panel is hidden', () => {
  it('a load-back is stopped as Escape stops it: no further page, no selection, the stop shown on return', async () => {
    b.queryPage.mockReset()
    const older = deferred<ReturnType<typeof page>>()
    b.queryPage.mockResolvedValueOnce({ ...page([makeEvent('e3', T0)]), hasMore: true, nextCursor: 'older' })
    b.queryPage.mockReturnValue(older.promise)
    b.matchIds.mockResolvedValue(['old'])
    localStorage.setItem(SELECTED, 'old')
    vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockReturnValue(500)
    view = render(tree(true))
    await until(() => b.queryPage.mock.calls.length >= 2, 'the load-back')
    hide()
    // The Reader on the page now shown picks the event the Timeline has loaded.
    writeSelectedEventId('e3')
    // The page that was in flight lands, and holds what the load-back wanted.
    older.resolve(page([makeEvent('old', T0 - 5000)]))
    await act(() => sleep(200))
    expect(b.queryPage.mock.calls.length).toBe(2)
    expect(localStorage.getItem(SELECTED)).toBe('e3')
    show()
    await until(() => !!document.querySelector('[data-testid="timeline-loadback-cancelled"]'), 'the stop')
    expect(localStorage.getItem(SELECTED)).toBe('e3')
  })

  it('a lookup of a referenced event does not select it while hidden', async () => {
    const cause = makeEvent('e2', T0 + 1000, 'shell', { data: { subtype: 'command_end', command: 'cmd e2', _causes: ['far'] } })
    b.queryPage.mockResolvedValue(page([makeEvent('e1', T0), cause, makeEvent('e3', T0 + 2000)]))
    const fetched = deferred<unknown[]>()
    b.getById.mockReturnValue(fetched.promise)
    await mountActive({ focusEventId: 'e2' })
    await until(() => !!document.querySelector('button[title="far"]'), 'the cause chip')
    fireEvent.click(document.querySelector('button[title="far"]')!)
    expect(b.getById).toHaveBeenCalledTimes(1)
    hide({ focusEventId: 'e2' })
    fetched.resolve([makeEvent('far', T0 - 9000)])
    await act(() => sleep(200))
    expect(localStorage.getItem(SELECTED)).toBe('e2')
  })
})

describe('the "this view" export', () => {
  it('is offered only while the Timeline is on screen', async () => {
    await mountActive()
    expect(getViewExport()).not.toBeNull()
    hide()
    expect(getViewExport()).toBeNull()
    show()
    expect(getViewExport()).not.toBeNull()
  })
})

describe('open layers', () => {
  it('the help dialog, the Inspector and the detail bar are not in the DOM while hidden', async () => {
    localStorage.setItem(SELECTED, 'e2')
    await mountActive()
    await until(() => !!document.querySelector('[data-testid="timeline-detail-body"]'), 'the Inspector')
    press('?')
    await until(() => !!document.querySelector('[role="dialog"]'), 'the help dialog')
    hide()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('[data-testid="timeline-detail-body"]')).toBeNull()
    show()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="timeline-detail-body"]')).not.toBeNull()
    // Close the dialog, then the body: the bar is what is left.
    press('Escape')
    press('Escape')
    await until(() => !!document.querySelector('[data-testid="timeline-detail-panel"]'), 'the detail bar')
    hide()
    expect(document.querySelector('[data-testid="timeline-detail-panel"]')).toBeNull()
    show()
    expect(document.querySelector('[data-testid="timeline-detail-panel"]')).not.toBeNull()
  })

  it('the cluster popover is not in the DOM while hidden (and does not come back, below)', async () => {
    b.queryPage.mockResolvedValue(page([makeEvent('c1', T0), makeEvent('c2', T0), makeEvent('c3', T0)]))
    await mountActive()
    fireEvent.click(dots()[0])
    await until(() => !!document.querySelector('[data-timeline-popup]'), 'the popover')
    hide()
    expect(document.querySelector('[data-timeline-popup]')).toBeNull()
  })
})

describe('layers that were open when the panel was hidden', () => {
  /** The `mousedown` listeners on the document that are live right now. */
  const mousedown = new Set<unknown>()
  beforeEach(() => {
    mousedown.clear()
    const add = document.addEventListener.bind(document)
    const remove = document.removeEventListener.bind(document)
    vi.spyOn(document, 'addEventListener').mockImplementation(((type: string, l: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
      if (type === 'mousedown') mousedown.add(l)
      add(type, l, o)
    }) as typeof document.addEventListener)
    vi.spyOn(document, 'removeEventListener').mockImplementation(((type: string, l: EventListenerOrEventListenerObject, o?: boolean | EventListenerOptions) => {
      if (type === 'mousedown') mousedown.delete(l)
      remove(type, l, o)
    }) as typeof document.removeEventListener)
  })

  it('the legend popover is closed on return and leaves no listener while hidden', async () => {
    b.queryPage.mockResolvedValue(page([makeEvent('e1', T0), makeEvent('e2', T0 + 1000, 'scanner'), makeEvent('e3', T0 + 2000, 'agent')]))
    await mountActive()
    fireEvent.click(document.querySelector('[data-testid="timeline-legend-button"]')!)
    expect(document.querySelector('[data-testid="log-lane-legend"]')).not.toBeNull()
    expect(mousedown.size).toBeGreaterThan(0)
    hide()
    expect(mousedown.size).toBe(0)
    show()
    expect(document.querySelector('[data-testid="log-lane-legend"]')).toBeNull()
  })

  it('the More menu is closed on return, backdrop and all', async () => {
    await mountActive()
    fireEvent.click(document.querySelector('[data-testid="timeline-more-menu"]')!)
    expect(document.querySelector('[data-testid="timeline-more-panel"]')).not.toBeNull()
    hide()
    show()
    expect(document.querySelector('[data-testid="timeline-more-panel"]')).toBeNull()
    expect(document.querySelector('.fixed.inset-0.z-30')).toBeNull()
  })

  it('a cluster popover is closed on return, not drawn again from a box that was hidden', async () => {
    b.queryPage.mockResolvedValue(page([makeEvent('c1', T0), makeEvent('c2', T0), makeEvent('c3', T0)]))
    await mountActive()
    fireEvent.click(dots()[0])
    await until(() => !!document.querySelector('[data-timeline-popup]'), 'the popover')
    hide()
    show()
    expect(document.querySelector('[data-timeline-popup]')).toBeNull()
  })
})

describe('a filter change while hidden', () => {
  it('reloads once on return and not before', async () => {
    await mountActive()
    hide()
    const queries = b.queryPage.mock.calls.length
    const spans = b.span.mock.calls.length
    // The range chip is what changes the key here; on screen it is the operator's
    // click, hidden it stands for the same change made on another page.
    act(() => { fireEvent.click(document.querySelector('[data-testid="timeline-range-last1h"]')!) })
    await act(() => sleep(150))
    expect(b.queryPage.mock.calls.length).toBe(queries)
    expect(b.span.mock.calls.length).toBe(spans)
    show()
    await until(() => b.queryPage.mock.calls.length > queries, 'the reload')
    await act(() => sleep(150))
    expect(b.queryPage.mock.calls.length).toBe(queries + 1)
    expect(b.span.mock.calls.length).toBe(spans + 1)
  })
})

describe('the palette filtering the Timeline while it is hidden', () => {
  it('is applied, and reported as applied once', async () => {
    await mountActive()
    hide()
    const applied = vi.fn()
    view.rerender(tree(false, { filterRequest: { kind: 'host', value: '10.0.0.5' }, onFilterRequestApplied: applied }))
    expect(document.querySelector<HTMLInputElement>('[data-testid="timeline-search-input"]')!.value).toBe('"10.0.0.5"')
    expect(applied).toHaveBeenCalledTimes(1)
  })

  it('is applied by a Timeline that mounts with the request already waiting', async () => {
    // The first visit: the page move and the pick are one act, and the panel
    // mounts after both. An event sent in between was heard by nobody (#153).
    const applied = vi.fn()
    view = render(tree(true, { filterRequest: { kind: 'operator', value: 'op-2' }, onFilterRequestApplied: applied }))
    await until(() => document.querySelector<HTMLInputElement>('[data-testid="timeline-search-input"]')?.value === 'operator:op-2', 'the waiting request to be applied')
    expect(applied).toHaveBeenCalledTimes(1)
  })
})

describe('the selection made on another page', () => {
  it('is read again on return', async () => {
    await mountActive()
    expect(document.querySelector('[data-testid="timeline-detail-body"]')).toBeNull()
    hide()
    // What the Activity Reader writes (Spec 069 FR-006).
    writeSelectedEventId('e3')
    show()
    await until(() => !!document.querySelector('[data-testid="timeline-detail-body"]'), 'the Inspector')
    expect(document.querySelector('[data-testid="timeline-detail-body"]')!.textContent).toContain('cmd e3')
  })
})

describe('layout', () => {
  const layoutReads = (): Array<ReturnType<typeof vi.spyOn>> => [
    vi.spyOn(Element.prototype, 'clientWidth', 'get'),
    vi.spyOn(Element.prototype, 'clientHeight', 'get'),
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get'),
    vi.spyOn(Element.prototype, 'scrollLeft', 'get'),
    vi.spyOn(Element.prototype, 'getBoundingClientRect')
  ]
  /** Observers that are watching an element right now. */
  const watching = new Set<object>()
  beforeEach(() => {
    watching.clear()
    ;(window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe(): void { watching.add(this) }
      unobserve(): void {}
      disconnect(): void { watching.delete(this) }
    }
  })

  it('is not read while hidden, whatever happens to the box', async () => {
    await mountActive()
    expect(watching.size).toBeGreaterThan(0)
    hide()
    const reads = layoutReads()
    const scroller = document.querySelector<HTMLElement>('[data-timeline-event]')!.closest<HTMLElement>('.overflow-x-auto')!
    act(() => { b.emitBatch([makeEvent('e4', T0 + 3000)]) })
    view.rerender(tree(false, { tierChip: false }))
    act(() => { fireEvent.scroll(scroller); window.dispatchEvent(new Event('resize')) })
    await act(() => sleep(300))
    expect(reads.map((r) => r.mock.calls.length)).toEqual([0, 0, 0, 0, 0])
    // Nothing is watching the box either: its callbacks would write 0x0.
    expect(watching.size).toBe(0)
    show()
    expect(watching.size).toBeGreaterThan(0)
  })

  it('is not read while hidden when terminal rows are drawn', async () => {
    b = installTimelineBridge({ timelineMode: 'standard' })
    const cmd = (id: string, ts: number, subtype: string, term: string, cid: string): ReturnType<typeof makeEvent> =>
      makeEvent(id, ts, 'shell', { data: { subtype, terminalId: term, command_id: cid, command: `run ${cid}`, shell: 'zsh', pid: 1, ...(subtype === 'command_end' ? { exit_code: 0 } : {}) } })
    b.queryPage.mockResolvedValue(page([
      cmd('s1', T0, 'command_start', 'ta', 'c1'), cmd('t1', T0 + 5000, 'command_end', 'ta', 'c1'),
      cmd('s2', T0 + 1000, 'command_start', 'tb', 'c2'), cmd('t2', T0 + 6000, 'command_end', 'tb', 'c2')
    ]))
    // The terminal rows are laid out against a scroller that has a width.
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) { return this.classList.contains('cursor-grab') ? 2000 : 0 })
    view = render(tree(true))
    await until(() => !!document.querySelector('[data-testid="timeline-command-track"]'), 'the terminal rows')
    const reads = layoutReads()
    view.rerender(tree(true, { tierChip: false }))
    // The check can see a read when the panel is on screen.
    expect(reads[2].mock.calls.length).toBeGreaterThan(0)
    reads.forEach((r) => r.mockClear())
    hide()
    view.rerender(tree(false, { tierChip: false }))
    act(() => { b.emitBatch([makeEvent('e4', T0 + 3000)]) })
    await act(() => sleep(300))
    expect(reads.map((r) => r.mock.calls.length)).toEqual([0, 0, 0, 0, 0])
  })
})

// jsdom has no layout. These stand in for the two things the panel relies on:
// a scroller that has a width, and Chromium discarding the offset of a box that
// is display:none.
describe('the scroll position', () => {
  const offsets = new WeakMap<Element, number>()
  const writes: number[] = []
  const scroller = (): HTMLElement => document.querySelector<HTMLElement>('[data-timeline-event]')!.closest<HTMLElement>('.overflow-x-auto')!
  beforeEach(() => {
    writes.length = 0
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800)
    vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockImplementation(function (this: Element) { return offsets.get(this) ?? 0 })
    vi.spyOn(Element.prototype, 'scrollLeft', 'set').mockImplementation(function (this: Element, v: number) { writes.push(v); offsets.set(this, v) })
  })
  const scrollTo = (x: number): void => { act(() => { offsets.set(scroller(), x); fireEvent.scroll(scroller()) }) }

  it('comes back where it was left, and a focus cleared meanwhile does not send it to now', async () => {
    await mountActive({ focusEventId: 'e2' })
    scrollTo(123)
    offsets.set(scroller(), 123)
    hide({ focusEventId: 'e2' })
    // A sidebar move clears the focus; the box is gone and its offset with it.
    view.rerender(tree(false))
    offsets.set(scroller(), 0)
    writes.length = 0
    show()
    await act(() => sleep(100))
    expect(offsets.get(scroller())).toBeCloseTo(123, 0)
    // 1200 is the right edge: where "now" and the live follow would put it.
    expect(writes).not.toContain(1200)
  })

  it('a first page that lands while hidden is placed on return, not while the box is gone', async () => {
    localStorage.setItem('redlog-timeline-follow-mode', '0')
    const first = deferred<ReturnType<typeof page>>()
    b.queryPage.mockReturnValue(first.promise)
    view = render(tree(true))
    await act(() => sleep(30))
    hide()
    first.resolve(page(three))
    await until(() => dots().length === 3, 'the page')
    expect(writes).toEqual([])
    show()
    await act(() => sleep(100))
    // The right edge, where "now" is for events this old.
    expect(offsets.get(scroller())).toBe(1200)
  })

  it.each([
    ['rows dropped at the cap', () => { b.emitBatch(Array.from({ length: 1001 }, (_, i) => makeEvent(`x${i}`, T0 + 10_000 + i))) }],
    ['a filter change made meanwhile', () => { fireEvent.click(document.querySelector('[data-testid="timeline-range-last1h"]')!) }]
  ])('a reload on return (%s) places the new page by the usual rule, not at the left edge', async (_name, cause) => {
    localStorage.setItem('redlog-timeline-follow-mode', '0')
    await mountActive()
    scrollTo(123)
    hide()
    act(() => { cause() })
    await act(() => sleep(50))
    const queries = b.queryPage.mock.calls.length
    writes.length = 0
    show()
    await until(() => b.queryPage.mock.calls.length > queries, 'the reload')
    await until(() => dots().length === 3 && offsets.get(scroller()) === 1200, 'the page placed')
    expect(offsets.get(scroller())).toBe(1200)
  })

  // The lane stack and the card rail scroll vertically. A box that is
  // display:none gives its offset up too.
  it('the lane stack and the rail come back at the height they were left at', async () => {
    const tops = new WeakMap<Element, number>()
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) { return tops.get(this) ?? 0 })
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, v: number) { tops.set(this, v) })
    b = installTimelineBridge({ timelineMode: 'standard' })
    b.queryPage.mockResolvedValue(page(three))
    await mountActive()
    const lanes = document.querySelector<HTMLElement>('[data-testid="timeline-lane-scroll"]')!
    const rail = document.querySelector<HTMLElement>('[data-testid="timeline-event-list"] .overflow-y-auto')!
    act(() => { tops.set(lanes, 40); fireEvent.scroll(lanes); tops.set(rail, 90); fireEvent.scroll(rail) })
    hide()
    tops.set(lanes, 0); tops.set(rail, 0)
    show()
    expect(tops.get(lanes)).toBe(40)
    expect(tops.get(rail)).toBe(90)
    // And again: the second return does not need a new scroll to remember it.
    hide()
    tops.set(lanes, 0); tops.set(rail, 0)
    show()
    expect(tops.get(lanes)).toBe(40)
    expect(tops.get(rail)).toBe(90)
  })

  it('following at the right edge: stays at the right edge after the queue drains', async () => {
    await mountActive()
    // Following puts the view at the right edge on its own.
    await until(() => offsets.get(scroller()) === 1200, 'the right edge')
    // A few pixels short of the edge counts as at it; a browser reports the move, jsdom does not.
    scrollTo(1195)
    hide()
    offsets.set(scroller(), 0)
    act(() => { b.emitBatch([makeEvent('e4', T0 + 3000)]) })
    writes.length = 0
    show()
    await until(() => dots().length === 4, 'the drained row')
    await act(() => sleep(100))
    expect(offsets.get(scroller())).toBe(1200)
    // Never put back at where the view was left as a fraction of the track.
    expect(writes.filter((w) => w !== 1200)).toEqual([])
  })
})
