// @vitest-environment jsdom
//
// The Activity list under the keyboard contract every other list has
// (docs/UIUX-STANDARD.md §9, lib/useListKeyboard): one Tab stop, ↑ ↓ Home End,
// Enter, ⌘/Ctrl+Enter, Escape one layer at a time. It was a Tab stop per row.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => v ? `${k} ${JSON.stringify(v)}` : k }) }))
vi.mock('../src/renderer/src/components/CopyButton', () => ({ CopyButton: ({ text }: { text: string }) => <button>{text}</button> }))

const ev = (id: string, over: Record<string, unknown> = {}) => ({
  id, timestamp: 1000, agentType: 'shell', sessionId: `sess-${id}`, targetId: null, hash: `hash-${id}`, prevHash: `prev-${id}`,
  data: { command: id, subtype: 'command_start' }, ...over
})
const summary = (id: string, over: Record<string, unknown> = {}) => ({
  id, kind: 'command', state: 'paired', toolAction: 'unknown', provider: null, firstAt: Date.now(), anchor: ev(id, { timestamp: Date.now() }),
  matchedCount: 1, sourceCount: 1, contextCount: 0, matchedPreview: { ids: [id], hasMore: false }, sourcePreview: { ids: [id], hasMore: false }, ...over
})
/** A row RedLog wrote about itself: three or more in a run fold into one line. */
const system = (id: string) => summary(id, { kind: 'event', anchor: ev(id, { timestamp: Date.now(), agentType: 'system', data: { subtype: 'proxy_started' } }) })

let push: (events: unknown[]) => void = () => {}
const api = { activityPage: vi.fn(), activityMembers: vi.fn(), query: vi.fn() }
const onOpen = vi.fn()
const reply = (items: unknown[]) => ({ items, hasMore: false, nextCursor: null, totalGroups: items.length, totalMatches: items.length, snapshot: {} })
function mount(items: unknown[], totalMatches = items.length): void {
  api.activityPage.mockResolvedValue({ ...reply(items), totalMatches })
  api.activityMembers.mockResolvedValue({ items: [], hasMore: false, nextCursor: null, sourceCount: 0, matchedCount: 0, snapshot: {} })
  api.query.mockResolvedValue([])
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { onNewBatch: (cb: (e: unknown[]) => void) => { push = cb; return () => {} }, ...api },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  render(<ActivityResults request={{ parsed: { text: '', conditions: [], tokens: [] } } as any} onOpen={onOpen} />)
}
const list = (): HTMLElement => screen.getByTestId('activity-list')
const rows = (): HTMLElement[] => screen.getAllByTestId('activity-row')
const key = (k: string, more: Record<string, unknown> = {}): void => { fireEvent.keyDown(document.activeElement ?? list(), { key: k, ...more }) }

beforeEach(() => {
  localStorage.clear(); Object.values(api).forEach((f) => f.mockReset()); onOpen.mockReset()
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => cleanup())

it('is one Tab stop: the list until a row is selected, then that row', async () => {
  mount([summary('a'), summary('b'), summary('c')])
  await screen.findAllByTestId('activity-row')
  expect(list().getAttribute('role')).toBe('listbox')
  expect(list().tabIndex).toBe(0)
  expect(rows().map((r) => [r.getAttribute('role'), r.tabIndex])).toEqual([['option', -1], ['option', -1], ['option', -1]])

  act(() => { list().focus() })
  key('ArrowDown')
  await waitFor(() => expect(document.activeElement).toBe(rows()[0]))
  expect(list().tabIndex).toBe(-1)
  expect(rows().map((r) => r.tabIndex)).toEqual([0, -1, -1])
  expect(rows().map((r) => r.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])
})

it('moves with the arrow keys, Home and End, and stops at both ends', async () => {
  mount([summary('a'), summary('b'), summary('c')])
  await screen.findAllByTestId('activity-row')
  act(() => { list().focus() })
  key('ArrowDown'); key('ArrowDown')
  await waitFor(() => expect(document.activeElement).toBe(rows()[1]))
  key('End')
  await waitFor(() => expect(document.activeElement).toBe(rows()[2]))
  key('ArrowDown')
  await waitFor(() => expect(document.activeElement).toBe(rows()[2]))
  key('Home')
  await waitFor(() => expect(document.activeElement).toBe(rows()[0]))
  key('ArrowUp')
  await waitFor(() => expect(document.activeElement).toBe(rows()[0]))
})

it('opens and closes the selected row on Enter, and goes to the Timeline on Ctrl or Cmd Enter', async () => {
  const b = summary('b')
  mount([summary('a'), b])
  await screen.findAllByTestId('activity-row')
  act(() => { list().focus() })
  key('ArrowDown'); key('ArrowDown')
  await waitFor(() => expect(document.activeElement).toBe(rows()[1]))
  key('Enter')
  await waitFor(() => expect(rows()[1].getAttribute('aria-expanded')).toBe('true'))
  expect(onOpen).not.toHaveBeenCalled()
  key('Enter')
  await waitFor(() => expect(rows()[1].getAttribute('aria-expanded')).toBe('false'))
  key('Enter', { ctrlKey: true })
  expect(onOpen).toHaveBeenCalledWith(b.anchor.id, b.anchor.timestamp)
  key('Enter', { metaKey: true })
  expect(onOpen).toHaveBeenCalledTimes(2)
  expect(rows()[1].getAttribute('aria-expanded')).toBe('false')
})

it('a click selects the row it opens, so the arrows go on from there', async () => {
  mount([summary('a'), summary('b'), summary('c')])
  await screen.findAllByTestId('activity-row')
  fireEvent.click(rows()[1])
  await waitFor(() => expect(rows()[1].getAttribute('aria-expanded')).toBe('true'))
  await waitFor(() => expect(document.activeElement).toBe(rows()[1]))
  key('ArrowDown')
  await waitFor(() => expect(document.activeElement).toBe(rows()[2]))
})

it('Escape closes the open row first and keeps the focus on it, then drops the selection', async () => {
  mount([summary('a'), summary('b')])
  await screen.findAllByTestId('activity-row')
  fireEvent.click(rows()[0])
  const body = await screen.findByTestId('activity-summary')
  // From a control in the row's body, which goes away with it.
  const inner = body.querySelector('button') as HTMLElement
  act(() => { inner.focus() })
  key('Escape')
  await waitFor(() => expect(screen.queryByTestId('activity-summary')).toBeNull())
  expect(document.activeElement).toBe(rows()[0])
  expect(rows()[0].getAttribute('aria-selected')).toBe('true')
  key('Escape')
  await waitFor(() => expect(rows()[0].getAttribute('aria-selected')).toBe('false'))
  expect(list().tabIndex).toBe(0)
})

it("leaves the keys pressed inside an open row's body to that body", async () => {
  mount([summary('a'), summary('b')])
  await screen.findAllByTestId('activity-row')
  fireEvent.click(rows()[0])
  const body = await screen.findByTestId('activity-summary')
  const inner = body.querySelector('button') as HTMLElement
  act(() => { inner.focus() })
  key('ArrowDown'); key('End')
  await new Promise((r) => setTimeout(r, 10))
  expect(document.activeElement).toBe(inner)
  expect(rows()[0].getAttribute('aria-selected')).toBe('true')
})

it('applies P and the folder menu to the selected range', async () => {
  mount([summary('a'), summary('b'), summary('c')])
  const status = vi.fn().mockResolvedValue({ excluded: false, excludedIds: ['a'], ruleLocked: false, pathRule: true })
  const change = vi.fn().mockResolvedValue(true)
  const contextMenu = vi.fn().mockResolvedValue('project')
  Object.assign(window.redlog, { delivery: { activitySelection: status, changeActivitySelection: change }, ui: { contextMenu } })
  await screen.findByTestId('activity-delivery-excluded')
  act(() => { list().focus() })
  key('ArrowDown')
  key('ArrowDown', { shiftKey: true })
  expect(rows().map(row => row.getAttribute('aria-selected'))).toEqual(['true', 'true', 'false'])
  key('p')
  await waitFor(() => expect(change).toHaveBeenCalledWith('p', ['a', 'b'], 'toggle'))
  fireEvent.contextMenu(rows()[0])
  await waitFor(() => expect(change).toHaveBeenCalledWith('p', ['a', 'b'], 'project'))
  // UI v2 §3: the delivery choices sit under one "Do not deliver" entry; a
  // range copies nothing, so the menu has Pin and that group.
  const menu = contextMenu.mock.calls[0][0] as Array<{ id?: string; submenu?: Array<{ id?: string }> }>
  expect(menu.map(i => i.id ?? (i.submenu ? 'submenu' : 'separator'))).toEqual(['separator', 'pin', 'separator', 'submenu'])
  expect(menu[3].submenu?.map(i => i.id)).toEqual(['toggle', 'project', 'machine'])
})

it('shows the rule-controlled status when a selection cannot be cleared', async () => {
  mount([summary('a')])
  const status = vi.fn().mockResolvedValue({ excluded: true, excludedIds: ['a'], ruleLocked: true, pathRule: false })
  const change = vi.fn()
  const contextMenu = vi.fn().mockResolvedValue(null)
  Object.assign(window.redlog, { delivery: { activitySelection: status, changeActivitySelection: change }, ui: { contextMenu } })
  await screen.findByTestId('activity-delivery-excluded')
  act(() => { list().focus() })
  key('ArrowDown')
  key('p')
  await screen.findByText('timeline.doNotExportRuleLocked')
  expect(change).not.toHaveBeenCalled()
  fireEvent.contextMenu(rows()[0])
  await waitFor(() => expect(contextMenu).toHaveBeenCalledWith([
    { id: 'markdown', label: 'snippet.copy' },
    { id: 'copyCommand', label: 'activity.menu.copyCommand' },
    { id: 'around', label: 'filter.around' },
    { type: 'separator' },
    { id: 'pin', label: 'pins.pin', enabled: true },
    { type: 'separator' },
    { label: 'activity.menu.delivery', submenu: [{ id: 'toggle', label: 'timeline.doNotExportRuleLocked', enabled: false }] }
  ]))
})

it('counts a folded run of system events as one stop, and its rows once it is open', async () => {
  mount([summary('a'), system('s1'), system('s2'), system('s3'), summary('z')])
  await screen.findAllByTestId('activity-row')
  expect(rows()).toHaveLength(2)
  const fold = screen.getByTestId('activity-system-fold')
  expect(fold.getAttribute('role')).toBe('option')
  act(() => { list().focus() })
  key('ArrowDown'); key('ArrowDown')
  await waitFor(() => expect(document.activeElement).toBe(fold))
  key('ArrowDown')
  await waitFor(() => expect(document.activeElement).toBe(rows()[1]))
  key('ArrowUp')
  await waitFor(() => expect(document.activeElement).toBe(fold))
  key('Enter')
  await waitFor(() => expect(rows()).toHaveLength(5))
  expect(screen.getByTestId('activity-system-fold').getAttribute('aria-expanded')).toBe('true')
  key('ArrowDown')
  // The first row inside the run: the row after the fold line, before `z`.
  await waitFor(() => expect(document.activeElement).toBe(rows()[1]))
  expect(rows()[1].closest('[data-testid="activity-list"] .border-l')).not.toBeNull()
})

// The selection is a row, not a position. Read again with a new row on top,
// the same row is still the selected one, and the focus is left where the
// operator has since put it.
it('keeps the selection on the same row when the list is read again, without taking the focus', async () => {
  // Over what a list follows by itself, so the operator asks for the read.
  const long = (items: unknown[]) => ({ ...reply(items), totalMatches: 501 })
  mount([summary('a'), summary('b'), summary('c')], 501)
  await screen.findAllByTestId('activity-row')
  act(() => { list().focus() })
  key('ArrowDown'); key('ArrowDown')
  await waitFor(() => expect(document.activeElement).toBe(rows()[1]))
  const scroll = Element.prototype.scrollIntoView as unknown as ReturnType<typeof vi.fn>

  api.activityPage.mockResolvedValue(long([summary('new'), summary('a'), summary('b'), summary('c')]))
  act(() => { push([{}]) })
  const refresh = await screen.findByTestId('activity-new-events')
  act(() => { refresh.focus() })
  const before = scroll.mock.calls.length
  fireEvent.click(refresh)
  await waitFor(() => expect(rows()).toHaveLength(4))
  await waitFor(() => expect(rows().map((r) => r.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true', 'false']))
  expect(rows()[2].textContent).toContain('b')
  expect(scroll.mock.calls.length).toBe(before)
  expect(document.activeElement).not.toBe(rows()[2])

  // A row that is gone takes the selection with it; the list is the Tab stop again.
  api.activityPage.mockResolvedValue(long([summary('new'), summary('a'), summary('c')]))
  act(() => { push([{}]) })
  fireEvent.click(await screen.findByTestId('activity-new-events'))
  await waitFor(() => expect(rows()).toHaveLength(3))
  await waitFor(() => expect(rows().some((r) => r.getAttribute('aria-selected') === 'true')).toBe(false))
  expect(list().tabIndex).toBe(0)
})
