// @vitest-environment jsdom
//
// Spec 069 T019: an expanded operation is a summary and two actions; the
// reading happens in the Reader, which steps between operations and keeps the
// saved-content reader inside it unchanged.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => v ? `${k} ${JSON.stringify(v)}` : k }) }))
vi.mock('../src/renderer/src/components/CopyButton', () => ({ CopyButton: ({ text }: { text: string }) => <button>{text}</button> }))

const ev = (id: string, over: Record<string, unknown> = {}) => ({
  id, timestamp: 1000, agentType: 'shell', sessionId: `sess-${id}`, targetId: null, hash: `hash-${id}`, prevHash: `prev-${id}`,
  data: { command: id, subtype: 'command_start' }, ...over
})
const summary = (id: string, anchor = ev(id)) => ({
  id, kind: 'command', toolAction: 'unknown', provider: null, firstAt: 1000, anchor, matchedCount: 1, sourceCount: 1, contextCount: 0
})

const api = { activityPage: vi.fn(), activityMembers: vi.fn() }
const onOpen = vi.fn()
function mount(items: ReturnType<typeof summary>[], over: { hasMore?: boolean; fields?: unknown[] } = {}): void {
  api.activityPage.mockResolvedValueOnce({ items, hasMore: over.hasMore ?? false, nextCursor: over.hasMore ? 'next' : null, totalGroups: items.length, totalMatches: items.length, snapshot: {} })
  api.activityMembers.mockImplementation(({ ref }: { ref: { id: string } }) => Promise.resolve({
    items: [{ event: items.find((i) => i.id === ref.id)?.anchor ?? ev(ref.id), matched: true }], hasMore: false, nextCursor: null, sourceCount: 1, matchedCount: 1, snapshot: {}
  }))
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { onNewBatch: () => () => {}, ...api },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: over.fields ?? [] }), read: vi.fn() }
  }
  // The scroll area the page gives the list (SearchPanel's), which the Reader shares.
  render(<div data-testid="search-results"><ActivityResults onOpen={onOpen} request={{ parsed: { text: '', conditions: [], tokens: [] } } as any} /></div>)
}
const scroller = (): HTMLElement => screen.getByTestId('search-results')
const rows = async (): Promise<HTMLElement[]> => { await screen.findAllByTestId('activity-row'); return screen.getAllByTestId('activity-row') }
const open = async (n = 0): Promise<void> => {
  fireEvent.click((await rows())[n])
  fireEvent.click(await screen.findByTestId('activity-read'))
  await screen.findByTestId('activity-reader')
}

beforeEach(() => { localStorage.clear(); onOpen.mockReset(); Object.values(api).forEach((f) => f.mockReset()) })
afterEach(() => cleanup())

it('expands to a summary with the two actions without opening the Reader', async () => {
  mount([summary('a')])
  fireEvent.click((await rows())[0])
  expect(await screen.findByTestId('activity-summary')).toBeTruthy()
  expect(screen.getByTestId('activity-read')).toBeTruthy()
  expect(screen.getByTestId('activity-locate')).toBeTruthy()
  expect(screen.queryByTestId('activity-reader')).toBeNull()
  expect(api.activityMembers).toHaveBeenCalledTimes(1)
  expect(api.activityMembers).toHaveBeenCalledWith(expect.objectContaining({ limit: 2, matchesFirst: true }))
})

it('names the operation and its place among those loaded, and steps between them', async () => {
  mount([summary('a'), summary('b'), summary('c')])
  await open(0)
  expect(screen.getByTestId('reader-headline').textContent).toContain('a')
  expect(screen.getByTestId('reader-counter').textContent).toContain('"index":1')
  expect((screen.getByTestId('reader-prev') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByTestId('reader-next'))
  await waitFor(() => expect(screen.getByTestId('reader-counter').textContent).toContain('"index":2'))
  expect(screen.getByTestId('reader-headline').textContent).toContain('b')
  fireEvent.click(screen.getByTestId('reader-next'))
  await waitFor(() => expect(screen.getByTestId('reader-counter').textContent).toContain('"index":3'))
  expect((screen.getByTestId('reader-next') as HTMLButtonElement).disabled).toBe(true)
})

it('steps with the arrow keys, but leaves the arrows to text being read or typed', async () => {
  mount([summary('a'), summary('b')])
  await open(0)
  const reader = screen.getByTestId('activity-reader')
  fireEvent.keyDown(reader, { key: 'ArrowDown' })
  await waitFor(() => expect(screen.getByTestId('reader-headline').textContent).toContain('b'))
  // The element that holds the focus owns the arrows: text being read (pre), typed (input, textarea),
  // chosen from (select) and the source tabs.
  for (const tag of ['pre', 'input', 'textarea', 'select', 'tab']) {
    const field = document.createElement(tag === 'tab' ? 'button' : tag)
    if (tag === 'tab') field.setAttribute('role', 'tab')
    reader.appendChild(field)
    fireEvent.keyDown(field, { key: 'ArrowUp' })
    expect(screen.getByTestId('reader-headline').textContent, tag).toContain('b')
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    field.remove()
  }
  fireEvent.keyDown(reader, { key: 'ArrowUp' })
  await waitFor(() => expect(screen.getByTestId('reader-headline').textContent).toContain('a'))
})

it('closes with Escape and with the close control', async () => {
  mount([summary('a')])
  await open()
  fireEvent.keyDown(screen.getByTestId('activity-reader'), { key: 'Escape' })
  expect(screen.queryByTestId('activity-reader')).toBeNull()
  // The row stays expanded behind it, so the Reader opens again from there.
  fireEvent.click(screen.getByTestId('activity-read'))
  fireEvent.click(await screen.findByTestId('reader-close'))
  expect(screen.queryByTestId('activity-reader')).toBeNull()
})

it('reads on into the next page when stepping past the last loaded operation', async () => {
  mount([summary('a')], { hasMore: true })
  api.activityPage.mockResolvedValueOnce({ items: [summary('b')], hasMore: false, nextCursor: null, totalGroups: 2, totalMatches: 2, snapshot: {} })
  await open()
  fireEvent.click(screen.getByTestId('reader-next'))
  await waitFor(() => expect(screen.getByTestId('reader-headline').textContent).toContain('b'))
})

it('locates the event being read in the Timeline, and keeps the Reader where it was for the way back', async () => {
  mount([summary('a')])
  await open()
  await screen.findAllByTestId('reader-source-tab')
  await waitFor(() => expect((screen.getByTestId('reader-locate') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByTestId('reader-locate'))
  expect(onOpen).toHaveBeenCalledWith('a', 1000)
  expect(screen.getByTestId('activity-reader')).toBeTruthy()
})

it('shows the event as stored: its identifiers, and its hashes, under a heading that does not say they were verified', async () => {
  mount([summary('a')])
  await open()
  const info = await screen.findByTestId('reader-event-info')
  expect(info.textContent).toContain('sess-a')
  const integrity = screen.getByTestId('reader-integrity') as HTMLDetailsElement
  expect(integrity.open).toBe(false)
  expect(integrity.textContent).toContain('hash-a')
  expect(integrity.textContent).toContain('prev-a')
  expect(integrity.textContent).not.toContain('activity.reader.integrityNote')
  // A row outside the chain has no hash to show; it says so.
  cleanup()
  mount([summary('b', ev('b', { hash: null, prevHash: null }))])
  await open()
  expect((await screen.findByTestId('reader-integrity')).textContent).toContain('activity.reader.notChained')
})

it('lays the list out as one separator per day and a stats line with the way to clear', async () => {
  const day = 86_400_000
  const old = summary('old', ev('old', { timestamp: 1000 }))
  mount([summary('a', ev('a', { timestamp: 5 * day })), { ...summary('b', ev('b', { timestamp: 5 * day + 1000 })), firstAt: 5 * day + 1000 }, { ...old, firstAt: 1000 }].map((i, n) => n === 0 ? { ...i, firstAt: 5 * day } : i) as any)
  await rows()
  expect(screen.getByTestId('activity-stats').textContent).toContain('activity.count')
  expect(screen.getAllByTestId('activity-day')).toHaveLength(2)
  expect(screen.queryByTestId('activity-clear-filter')).toBeNull()
})

it('titles rows and the Reader through the interface language, not the English fallback', async () => {
  const shot = ev('s', { agentType: 'screenshot', data: { subtype: 'screenshot', trigger: 'manual' } })
  mount([summary('s', shot)])
  await open(0)
  // The mocked translator returns keys; the English fallback would have printed "Screenshot".
  expect(screen.getByTestId('reader-headline').textContent).toContain('eventTitle.')
  expect(screen.getAllByTestId('activity-row')[0].textContent).toContain('eventTitle.')
})

it('names the source the way the filter does, not by the stored event type', async () => {
  mount([summary('a')])
  const row = (await rows())[0]
  // The mocked translator returns keys: the lane label key, not the raw event type.
  expect(row.textContent).toContain('timeline.shell')
  fireEvent.click(row)
  fireEvent.click(await screen.findByTestId('activity-read'))
  await screen.findByTestId('activity-reader')
  expect(screen.getByTestId('reader-badge').textContent).toContain('timeline.shell')
  expect(screen.getByTestId('reader-event-info').textContent).toContain('timeline.shell')
})

it('shows what a finished command carries, and nothing for an event without it', async () => {
  const done = ev('d', { data: { command: 'ls', subtype: 'command_end', exit_code: 2, duration_sec: 1.5, pid: 4242, cwd: '/opt/tools' } })
  mount([summary('d', done), summary('e')])
  await open(0)
  const info = screen.getByTestId('reader-event-info').textContent ?? ''
  expect(info).toContain('/opt/tools')
  expect(info).toContain('4242')
  expect(info).toContain('1.5 s')
  fireEvent.click(screen.getByTestId('reader-next'))
  await waitFor(() => expect(screen.getByTestId('reader-headline').textContent).toContain('e'))
  expect(screen.getByTestId('reader-event-info').textContent).not.toContain('activity.reader.field.exit')
})

// Decision 2026-11-15 §1 item 8: the expanded row repeated the row's hit
// counts and printed the session UUID, both of which the row or the Reader
// (事件資訊) already shows. The source count stays: with no query the row has
// no count of its own, and the Reader shows its sources as tabs, not a number.
it('says each thing once on the expanded summary, and marks today in the day separator', async () => {
  const now = Date.now()
  mount([summary('p', ev('p', { timestamp: now, data: { command: 'p', subtype: 'command_start', pid: 77 } }))].map((s) => ({ ...s, firstAt: now, sourceCount: 3 })))
  fireEvent.click((await rows())[0])
  const summaryBox = await screen.findByTestId('activity-summary')
  expect(summaryBox.textContent).not.toContain('sess-p')
  expect(summaryBox.textContent).not.toContain('activity.reader.field.session')
  expect(summaryBox.textContent).not.toContain('77')
  expect(screen.getByTestId('activity-summary-meta').textContent).toContain('activity.summary.sources {"count":3}')
  expect(screen.getByTestId('activity-day').textContent).toContain('activity.today')
  fireEvent.click(screen.getByTestId('activity-read'))
  expect((await screen.findByTestId('reader-event-info')).textContent).toContain('sess-p')
})

it('shows the hit counts on the row only, not again when it is expanded', async () => {
  const item = { ...summary('q'), matchedCount: 2, contextCount: 0 }
  api.activityPage.mockResolvedValueOnce({ items: [item], hasMore: false, nextCursor: null, totalGroups: 1, totalMatches: 2, snapshot: {} })
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { onNewBatch: () => () => {}, ...api },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  render(<ActivityResults request={{ parsed: { text: 'q', conditions: [], tokens: [] } } as any} />)
  fireEvent.click((await rows())[0])
  await screen.findByTestId('activity-summary')
  const counts = 'activity.sources {"matches":2,"context":0}'
  expect(screen.getAllByText(counts)).toHaveLength(1)
  expect(screen.getByTestId('activity-summary').textContent).not.toContain(counts)
  expect(screen.queryByTestId('activity-summary-meta')).toBeNull()
})

// 2026-11-14: with a slot to sit in (the workspace's tab row) the count goes
// there instead of taking a row, and the day separator no longer repeats the
// zone the workspace states once.
it('draws the count in the slot it is given, only while active, and no zone on the day separator', async () => {
  const slot = document.createElement('div')
  document.body.appendChild(slot)
  api.activityPage.mockResolvedValueOnce({ items: [summary('a')], hasMore: false, nextCursor: null, totalGroups: 1, totalMatches: 1, snapshot: {} })
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { onNewBatch: () => () => {}, ...api },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  const { rerender } = render(<ActivityResults statsSlot={slot} request={{ parsed: { text: '', conditions: [], tokens: [] } } as any} />)
  await rows()
  expect(slot.querySelector('[data-testid="activity-stats"]')?.textContent).toContain('activity.count')
  expect(screen.getAllByTestId('activity-stats')).toHaveLength(1)
  const day = screen.getByTestId('activity-day').textContent ?? ''
  expect(day).not.toContain('filter.localTime')
  expect(day).not.toContain('UTC')
  rerender(<ActivityResults active={false} statsSlot={slot} request={{ parsed: { text: '', conditions: [], tokens: [] } } as any} />)
  expect(slot.querySelector('[data-testid="activity-stats"]')).toBeNull()
  slot.remove()
})

// Decision 2026-11-15 §1 item 6: clean scope verdicts match a search for the
// command they judged (their `action` repeats it). They fold under a query as
// they do without one; an observation that is not clean stays a row, and the
// count still counts every operation.
it('folds clean scope verdicts in search results, keeps an observation as a row, and keeps the count', async () => {
  const verdict = (id: string, distance: string, severity: string) => ({
    ...summary(id, ev(id, { agentType: 'system', data: { subtype: 'scope_violation', distance, severity, authority: 'fact', target: '10.20.0.5', action: 'nmap 10.20.0.5' } })),
    kind: 'security'
  })
  const items = [summary('nmap'), verdict('c1', 'in_scope', 'clean'), verdict('c2', 'in_scope', 'clean'), verdict('c3', 'in_scope', 'clean'), verdict('x', 'excluded', 'critical')]
  api.activityPage.mockResolvedValueOnce({ items, hasMore: false, nextCursor: null, totalGroups: 5, totalMatches: 5, snapshot: {} })
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { onNewBatch: () => () => {}, ...api },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  render(<ActivityResults request={{ parsed: { text: 'nmap', conditions: [], tokens: [] } } as any} />)
  expect(await rows()).toHaveLength(2)
  const fold = screen.getByTestId('activity-system-fold')
  expect(fold.textContent).toContain('activity.systemFold {"count":3}')
  expect(screen.getByTestId('activity-stats').textContent).toContain('activity.count {"groups":5}')
  fireEvent.click(fold)
  expect(screen.getAllByTestId('activity-row')).toHaveLength(5)
})

it('names a joined scope verdict\'s tab by what it says, and locates its own mark on the Timeline', async () => {
  // Decision 2026-11-15 §2: a clean verdict is a source event of the command it
  // judged, so the Reader shows it as a tab of that command.
  const start = ev('a')
  const verdict = ev('v', { agentType: 'system', timestamp: 1001, data: { subtype: 'scope_violation', target: '10.20.0.5', action: 'a', distance: 'in_scope', authority: 'fact', _causes: ['a'] } })
  mount([summary('a', start)])
  api.activityMembers.mockImplementation(() => Promise.resolve({
    items: [{ event: start, matched: true }, { event: verdict, matched: true }], hasMore: false, nextCursor: null, sourceCount: 2, matchedCount: 2, snapshot: {}
  }))
  await open()
  const tabs = await screen.findAllByTestId('reader-source-tab')
  const tab = tabs.find((b) => b.getAttribute('data-event-id') === 'v')!
  expect(tab.textContent).toContain('eventTitle.scopeInScope {"target":"10.20.0.5"}')
  expect(tab.textContent).not.toContain('scope_violation')
  fireEvent.click(tab)
  await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'))
  fireEvent.click(screen.getByTestId('reader-locate'))
  expect(onOpen).toHaveBeenCalledWith('v', 1001)
})


// The Reader stands where the list stood. The list is hidden, not removed: it is
// not virtualised, and drawing it again would send every row's preview request
// again and fold what the operator had unfolded (search-coverage-behind.test.tsx).
it('takes the list\'s column: the list stays mounted and hidden while reading, and the Reader is no dialog', async () => {
  mount([summary('a'), summary('b')])
  const row = (await rows())[0]
  await open(0)
  const reader = screen.getByTestId('activity-reader')
  expect(row.isConnected).toBe(true)
  expect(row.closest('[hidden]')).not.toBeNull()
  expect(reader.closest('[hidden]')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(reader.getAttribute('aria-modal')).toBeNull()
  expect(reader.className).not.toMatch(/max-w-|fixed|rounded|shadow|overflow/)
  // The keys act on it from the moment it opens.
  expect(document.activeElement).toBe(reader)
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByTestId('activity-reader')).toBeNull()
  expect((await rows())[0]).toBe(row)
  expect(row.closest('[hidden]')).toBeNull()
})

it('draws the open row once more at the head, and the next two faintly under it, neither clickable', async () => {
  mount([summary('a'), summary('b'), summary('c'), summary('d')])
  await open(0)
  expect(screen.getAllByTestId('activity-row')).toHaveLength(4)
  const reader = screen.getByTestId('activity-reader')
  expect(reader.querySelector('[data-testid="activity-row"], button[aria-expanded]')).toBeNull()
  const behind = reader.querySelector('[aria-hidden="true"].opacity-45') as HTMLElement
  expect(behind.textContent).toContain('b')
  expect(behind.textContent).toContain('c')
  expect(behind.textContent).not.toContain('d')
  expect(behind.querySelector('button, a, [tabindex]')).toBeNull()
  fireEvent.click(screen.getByTestId('reader-next'))
  await waitFor(() => expect(screen.getByTestId('reader-headline').textContent).toContain('b'))
  expect(reader.querySelector('[aria-hidden="true"].opacity-45')!.textContent).toContain('d')
})

it('goes back to the list with the last-read row selected and focused, and the scroll where it was', async () => {
  mount([summary('a'), summary('b'), summary('c')])
  await rows()
  scroller().scrollTop = 420
  const focused: Array<{ id: string | undefined; hidden: boolean }> = []
  const track = (e: Event): void => {
    const el = e.target as HTMLElement
    focused.push({ id: el.dataset?.activityId, hidden: el.closest('[hidden]') !== null })
  }
  document.addEventListener('focusin', track)
  await open(0)
  fireEvent.click(screen.getByTestId('reader-next'))
  await waitFor(() => expect(screen.getByTestId('reader-headline').textContent).toContain('b'))
  // Stepping does not take the place again: the list's scroll is what it was on the way in.
  // (The hidden list leaves the area short, so the browser has moved it by now.)
  scroller().scrollTop = 7
  focused.length = 0
  fireEvent.click(screen.getByTestId('reader-close'))
  const b = (await rows())[1]
  expect(scroller().scrollTop).toBe(420)
  expect(b.getAttribute('aria-selected')).toBe('true')
  expect(b.getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(b)
  // The focus landed after the list was shown again, not on a hidden row.
  expect(focused.filter((f) => f.id === 'b').every((f) => !f.hidden)).toBe(true)
  expect(focused.some((f) => f.id === 'b')).toBe(true)
  document.removeEventListener('focusin', track)
})

it('goes back the same way with Escape', async () => {
  mount([summary('a'), summary('b')])
  await rows()
  scroller().scrollTop = 90
  await open(1)
  scroller().scrollTop = 0
  fireEvent.keyDown(screen.getByTestId('activity-reader'), { key: 'Escape' })
  const b = (await rows())[1]
  expect(scroller().scrollTop).toBe(90)
  expect(document.activeElement).toBe(b)
  expect(b.getAttribute('aria-selected')).toBe('true')
})

it('keeps the Reader open when a fragment is marked: the mark row is above the page, not under the Reader', async () => {
  mount([summary('a')])
  await open()
  await act(async () => { window.dispatchEvent(new CustomEvent('redlog:mark-content', { detail: {} })) })
  expect(screen.getByTestId('activity-reader')).toBeTruthy()
})

it('gives the list its keys back when the open row is gone after a refresh that reads only the first page', async () => {
  let arrived: () => void = () => {}
  const page = (items: ReturnType<typeof summary>[], more: boolean) => ({ items, hasMore: more, nextCursor: more ? 'next' : null, totalGroups: 2, totalMatches: 2, snapshot: {} })
  api.activityPage.mockResolvedValueOnce(page([summary('a')], true)).mockResolvedValueOnce(page([summary('b')], false)).mockResolvedValueOnce(page([summary('a')], false))
  api.activityMembers.mockResolvedValue({ items: [{ event: ev('b'), matched: true }], hasMore: false, nextCursor: null, sourceCount: 1, matchedCount: 1, snapshot: {} })
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { onNewBatch: (cb: () => void) => { arrived = cb; return () => {} }, ...api },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  render(<div data-testid="search-results"><ActivityResults request={{ parsed: { text: '', conditions: [], tokens: [] } } as any} /></div>)
  await rows()
  fireEvent.click(screen.getByText('search.loadMore'))
  await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(2))
  await open(1)
  act(() => arrived())
  fireEvent.click(await screen.findByTestId('activity-new-events'))
  await waitFor(() => expect(screen.queryByTestId('activity-reader')).toBeNull())
  const [only] = await rows()
  expect(screen.getAllByTestId('activity-row')).toHaveLength(1)
  expect(only.closest('[hidden]')).toBeNull()
  // The list answers the arrows again.
  fireEvent.keyDown(screen.getByTestId('activity-list'), { key: 'ArrowDown' })
  expect(only.getAttribute('aria-selected')).toBe('true')
})

// A tool result in an agent's transcript is what the agent says the tool
// returned, not output RedLog captured. The label says so; output from any
// other source keeps the plain one.
const outputField = { field: 'output', status: 'available', ref: { projectId: 'p', eventId: 'x', field: 'output', version: 'v' }, bytes: 4, format: 'utf8', capture: 'unknown' }

it('labels an agent tool result as reported by the agent, in the tab and in the field picker', async () => {
  const toolResult = ev('r', { agentType: 'agent', data: { subtype: 'tool_result', output: 'done' } })
  mount([summary('r', toolResult)], { fields: [outputField] })
  await open()
  expect((await screen.findByTestId('reader-source-tab')).textContent).toContain('content.field.output_agent')
  const picker = await screen.findByRole('combobox')
  expect(picker.textContent).toContain('content.field.output_agent')
  expect(picker.textContent).not.toMatch(/content\.field\.output(?!_agent)/)
})

it('keeps the plain tool-result label for output that did not come from an agent', async () => {
  const shellOutput = ev('s', { data: { subtype: 'command_end', command: 's', output: 'done' } })
  mount([summary('s', shellOutput)], { fields: [outputField] })
  await open()
  const picker = await screen.findByRole('combobox')
  expect(picker.textContent).toContain('content.field.output')
  expect(picker.textContent).not.toContain('content.field.output_agent')
})
