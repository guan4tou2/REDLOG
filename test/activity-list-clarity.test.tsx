// @vitest-environment jsdom
//
// The Activity list against the 01-activity prototype (2026-11-18): rows on a
// rule rather than cards in gaps, no column header, one count, a paged list
// that says how much of it is loaded.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'
import { ROW_GRID } from '../src/renderer/src/components/ActivityRow'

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

let push: (events: unknown[]) => void = () => {}
const api = { activityPage: vi.fn(), activityMembers: vi.fn(), query: vi.fn() }
function mount(items: unknown[], page: Record<string, unknown> = {}): void {
  api.activityPage.mockResolvedValue({ items, hasMore: false, nextCursor: null, totalGroups: items.length, totalMatches: items.length * 2, snapshot: {}, ...page })
  api.activityMembers.mockResolvedValue({ items: [], hasMore: false, nextCursor: null, sourceCount: 0, matchedCount: 0, snapshot: {} })
  api.query.mockResolvedValue([])
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { onNewBatch: (cb: (e: unknown[]) => void) => { push = cb; return () => {} }, ...api },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  render(<ActivityResults request={{ parsed: { text: '', conditions: [], tokens: [] } } as any} />)
}

beforeEach(() => { localStorage.clear(); Object.values(api).forEach((f) => f.mockReset()) })
afterEach(() => cleanup())

it('draws no column header over the rows', async () => {
  mount([summary('a'), summary('b')])
  await screen.findAllByTestId('activity-row')
  for (const key of ['activity.col.time', 'activity.col.source', 'activity.col.content', 'activity.col.view']) {
    expect(screen.queryByText(key), key).toBeNull()
  }
})

it('separates rows by a rule, not by gaps between rounded cards', async () => {
  mount([summary('a'), summary('b')])
  const rows = await screen.findAllByTestId('activity-row')
  for (const row of rows) {
    const line = row.parentElement as HTMLElement
    expect(line.className).toContain('border-b')
    expect(line.className).not.toMatch(/\brounded/)
    expect(line.className).not.toMatch(/\bbg-redlog-surface\b/)
    expect(row.className).not.toMatch(/\brounded/)
    // 36px and the 1px rule: a 37px pitch, without touching the global --row-h.
    expect(row.className).toContain('min-h-9')
    expect(row.className).not.toContain('var(--row-h)')
  }
  expect((rows[0].closest('[data-testid="activity-list"]') as HTMLElement).className).not.toMatch(/\bgap-/)
})

it('counts activities once, not activities and source events', async () => {
  mount([summary('a'), summary('b')])
  await screen.findAllByTestId('activity-row')
  const stats = screen.getByTestId('activity-stats').textContent ?? ''
  expect(stats).toContain('activity.count {"groups":2}')
  expect(stats).not.toContain('matches')
})

it('offers new events as a quiet link, not a bordered button', async () => {
  mount([summary('a')], { hasMore: true, nextCursor: 'c' })
  await screen.findByTestId('activity-row')
  act(() => { push([{}, {}, {}]) })
  const link = screen.getByTestId('activity-new-events')
  expect(link.textContent).toBe('activity.refresh')
  expect(link.className).not.toMatch(/\bborder\b/)
  expect(link.className).toContain('underline')
})

it('says how much of a paged list is loaded, beside the way to load more', async () => {
  mount([summary('a'), summary('b')], { hasMore: true, nextCursor: 'next', totalGroups: 120 })
  await screen.findAllByTestId('activity-row')
  expect(screen.getByTestId('activity-loaded').textContent).toBe('list.loadedOfTotal {"shown":2,"total":120}')
  expect(screen.getByRole('button', { name: 'search.loadMore' })).toBeTruthy()
})

it('says nothing about loading once the whole list is on screen', async () => {
  mount([summary('a'), summary('b')])
  await screen.findAllByTestId('activity-row')
  expect(screen.queryByTestId('activity-loaded')).toBeNull()
})

it('draws the date separator as a rule with the date, not a bordered chip', async () => {
  mount([summary('a')])
  await screen.findByTestId('activity-row')
  const day = screen.getByTestId('activity-day')
  expect(day.textContent).toMatch(/^activity\.today \d{4}-\d{2}-\d{2}/)
  const framed = Array.from(day.querySelectorAll('*')).filter((el) => /(^|\s)(rounded|border)\b/.test(el.getAttribute('class') ?? ''))
  expect(framed).toEqual([])
})

// The row, in the prototype's order: time | kind glyph | content | target |
// result | source. The target is the anchor's own, already on the item.
it('lays a row out as time, kind, content, target, result and source', async () => {
  mount([summary('a', { result: { exitCode: 0 }, anchor: ev('a', { timestamp: Date.now(), targetId: '10.10.10.5', data: { command: 'nmap 10.10.10.5', subtype: 'command_end', exit_code: 0 } }) })])
  const row = await screen.findByTestId('activity-row')
  const cells = Array.from(row.children).map((el) => el.getAttribute('data-testid') ?? el.tagName.toLowerCase())
  expect(cells).toEqual(['time', 'activity-kind', 'activity-content', 'activity-target', 'activity-result', 'activity-row-source'])
  const target = screen.getByTestId('activity-target')
  expect(target.textContent).toBe('10.10.10.5')
  expect(target.getAttribute('title')).toBe('10.10.10.5')
  expect(target.className).toContain('truncate')
  expect(screen.getByTestId('activity-result').textContent).toBe('0')
})

it('leaves the target empty, and the result position empty, when there is none to show', async () => {
  mount([summary('a', { state: 'unknown' })])
  await screen.findByTestId('activity-row')
  const target = screen.getByTestId('activity-target')
  expect(target.textContent).toBe('')
  expect(target.getAttribute('title')).toBeNull()
  expect(screen.getByTestId('activity-result').textContent).toBe('')
})

// The glyph column says the kind and the result column says the exit code, so
// the content says neither again: `$ nmap … → exit 0` beside `$` and `0` read
// as the same two facts twice on every row.
it('does not repeat the kind mark or the exit code in the content', async () => {
  const now = Date.now()
  mount([
    summary('started', { anchor: ev('started', { timestamp: now, data: { command: 'nmap -sV 10.10.10.5', subtype: 'command_start' } }) }),
    summary('ended', { result: { exitCode: 7 }, anchor: ev('ended', { timestamp: now, data: { command: 'curl -I https://t.test', subtype: 'command_end', exit_code: 7 } }) }),
    summary('request', { kind: 'http', anchor: ev('request', { timestamp: now, agentType: 'scanner', data: { subtype: 'http_request_start', method: 'GET', url: 'https://t.test:8443/login' } }) }),
    // No result on the row: the title is then the only place that has the code.
    summary('unpaired', { state: 'result-only', anchor: ev('unpaired', { timestamp: now, data: { command: 'id', subtype: 'command_end', exit_code: 0 } }) }),
    // A marker's own text is the operator's; nothing is taken off it.
    summary('note', { kind: 'event', anchor: ev('note', { timestamp: now, agentType: 'marker', data: { title: '$ is the prompt here' } }) })
  ])
  await screen.findAllByTestId('activity-row')
  const content = screen.getAllByTestId('activity-content').map((c) => c.firstElementChild as HTMLElement)
  expect(content.slice(0, 4).map((c) => c.textContent)).toEqual([
    'nmap -sV 10.10.10.5',
    'curl -I https://t.test',
    // Scheme, host and port stay: the target column has none of the first and
    // last, and is the first column to go when the list is narrow.
    'GET https://t.test:8443/login',
    'id → exit 0'
  ])
  expect(content[4].textContent).toContain('$ is the prompt here')
  // The tooltip is for a truncated row, so it is the same text.
  for (const c of content) expect(c.getAttribute('title')).toBe(c.textContent)
  expect(screen.getAllByTestId('activity-result').map((r) => r.textContent)).toEqual(['', 'activity.result.failed {"code":7}', '', '', ''])
  // An exit code is a numeric status: amber, never danger red (UIUX-STANDARD
  // line 74). The word beside it keeps the medium weight.
  const failed = screen.getAllByTestId('activity-result')[1]
  expect(failed.className).toContain('font-medium')
  expect(failed.className).toContain('text-redlog-warn')
  expect(failed.className).not.toContain('text-red-300')
})

// The glyph comes from the activity's kind, never from comparing event types.
it('chooses the icon by the kind of activity', async () => {
  const kinds = ['command', 'http', 'tool', 'message', 'event'] as const
  mount(kinds.map((kind) => summary(kind, { kind })))
  await screen.findAllByTestId('activity-row')
  // A Phosphor icon per kind, with no Unicode mark beside it.
  expect(screen.getAllByTestId('activity-kind').map((g) => g.querySelector('svg')?.getAttribute('data-kind-icon'))).toEqual([...kinds])
  expect(screen.getAllByTestId('activity-kind').map((g) => g.textContent)).toEqual(['', '', '', '', ''])
  for (const g of screen.getAllByTestId('activity-kind')) expect(g.getAttribute('role')).toBe('img')
})

// Narrow, the target column goes first; the others keep their place.
it('collapses the target column first when the list is narrow', async () => {
  mount([summary('a')])
  const row = await screen.findByTestId('activity-row')
  expect(row.closest('[data-testid="activity-list"]')?.className).toMatch(/(^|\s)@container(\s|$)/)
  expect(screen.getByTestId('activity-target').className).toMatch(/(^|\s)hidden(\s|$)/)
  expect(screen.getByTestId('activity-target').className).toContain('@min-[720px]:block')
})

// Export always exports the current view; the expanded row no longer offers a
// choice of scope. What it keeps: read (primary), locate, the events around
// it, and the source-event count.
it('offers no export scope in the expanded row, and keeps its four things', async () => {
  api.activityPage.mockResolvedValue({ items: [summary('a', { sourceCount: 3 })], hasMore: false, nextCursor: null, totalGroups: 1, totalMatches: 3, snapshot: {} })
  api.activityMembers.mockResolvedValue({ items: [], hasMore: false, nextCursor: null, sourceCount: 0, matchedCount: 0, snapshot: {} })
  api.query.mockResolvedValue([])
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: { onNewBatch: () => () => {}, ...api },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  render(<ActivityResults onOpen={vi.fn()} request={{ parsed: { text: '', conditions: [], tokens: [] } } as any} />)
  ;(await screen.findByTestId('activity-row')).click()
  const box = await screen.findByTestId('activity-summary')
  expect(box.querySelector('select')).toBeNull()
  expect(box.textContent).not.toContain('activity.export.')
  expect(screen.getByTestId('activity-read').className).toContain('bg-redlog-accent')
  expect(screen.getByTestId('activity-locate')).toBeTruthy()
  expect(screen.getByTestId('activity-around-toggle')).toBeTruthy()
  expect(screen.getByTestId('activity-summary-meta').textContent).toBe('activity.summary.sources {"count":3}')
})

// A code in the signal range is the shell's 128 + N: the row shows the code
// alone, in the same amber, and says the convention in its title. No word and
// no medium weight, because RedLog does not know whether the operator ended it.
it('shows a signal exit as the bare code, without the word failed', async () => {
  mount([summary('a', { result: { exitCode: 130 }, anchor: ev('a', { timestamp: Date.now(), data: { command: 'a', subtype: 'command_end', shell: 'zsh' } }) })])
  await screen.findByTestId('activity-row')
  const cell = screen.getByTestId('activity-result')
  // The visible text is the bare code; the sentence is the accessible name.
  expect(cell.querySelector('[aria-hidden="true"]')?.textContent).toBe('130')
  expect(cell.querySelector('.sr-only')?.textContent).toMatch(/^activity\.result\.signalNamed/)
  expect(cell.className).toContain('text-redlog-warn')
  expect(cell.className).not.toContain('font-medium')
  expect(cell.getAttribute('title')).toMatch(/^activity\.result\.signalNamed/)
})

// 2026-12-02: the convention is bash's and zsh's. A row whose shell RedLog
// cannot confirm keeps the bare code and says nothing about a signal.
it('keeps the bare code and no sentence for a shell it cannot confirm', async () => {
  mount([summary('a', { result: { exitCode: 130 }, anchor: ev('a', { timestamp: Date.now(), data: { command: 'a', subtype: 'command_end', shell: 'powershell' } }) })])
  await screen.findByTestId('activity-row')
  const cell = screen.getByTestId('activity-result')
  // No sentence, so the cell is the bare code and nothing else.
  expect(cell.textContent).toBe('130')
  expect(cell.querySelector('.sr-only')).toBeNull()
  expect(cell.getAttribute('title')).toBeNull()
})

// A row keeps one height whatever its result says: the result cell cannot
// wrap; a short word shows and the full sentence is its title and name.
it('keeps the result on one line, with the full state as its title and accessible name', async () => {
  mount([summary('a', { result: { exitCode: null } })])
  await screen.findByTestId('activity-row')
  const cell = screen.getByTestId('activity-result')
  expect(cell.className).toContain('whitespace-nowrap')
  expect(cell.className).not.toContain('leading-tight')
  expect(cell.getAttribute('title')).toBe('activity.result.ended')
  expect(cell.querySelector('[aria-hidden="true"]')?.textContent).toBe('activity.result.endedShort')
  expect(cell.querySelector('.sr-only')?.textContent).toBe('activity.result.ended')
})

// "Claude Code" was cut to "Claude C…" in a 72px column. jsdom has no layout, so
// this pins the template the list row and the Reader's copy of it share, and the
// last column's width in both of its forms; that the name fits is not shown here.
it('gives the source column room for "Claude Code" in the one grid every row shares', async () => {
  mount([summary('a', { kind: 'tool', toolAction: 'bash', provider: 'claude-code' })])
  const row = await screen.findByTestId('activity-row')
  const source = screen.getByTestId('activity-row-source')
  expect(source.textContent).toBe('Claude Code')
  expect(source.getAttribute('title')).toBe('Claude Code')
  expect(row.className).toContain(ROW_GRID)
  const [narrow, wide] = ROW_GRID.split(' @min-[720px]:')
  expect(narrow).toMatch(/_96px\]$/)
  expect(wide).toMatch(/_96px\]$/)
})
