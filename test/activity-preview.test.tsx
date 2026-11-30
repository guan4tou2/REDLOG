// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ActivitySummary } from '../src/core/activity-contract'
import type { ContentDescriptor, ContentField, ContentRef } from '../src/core/content-contract'
import type { RedLogEvent } from '../src/core/db/events'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

const parsed = { text: '', conditions: [], tokens: [] }
const snapshot = { chainedMaxRowId: 2, loggedMaxRowId: 2 }
const start = { id: 'start', timestamp: 1000, agentType: 'shell', data: { subtype: 'command_start', command: 'printf sample' } } as RedLogEvent
const end = { ...start, id: 'end', timestamp: 2000, data: { ...start.data, subtype: 'command_end' } }
const other = { ...start, id: 'other', timestamp: 3000 }
const item = { id: 'a', key: 'a', projectId: 'p', kind: 'command', anchor: start, firstAt: 1000, sourceCount: 3 } as ActivitySummary
const request = { parsed }

function field(event: RedLogEvent, name: ContentField, bytes = 200): ContentDescriptor {
  return { field: name, status: 'available', ref: { eventId: event.id, projectId: 'p', field: name, version: 'v1' }, bytes, format: 'utf8', capture: 'unknown' }
}

function result(text: string, hasMore = false) {
  return { ok: true, value: { text, format: 'utf8', hasMore, offset: 0, end: text.length, total: 200, nextCursor: hasMore ? { offset: text.length, version: 'v1' } : null } }
}

function mount() {
  const input = field(start, 'command')
  const output = field(end, 'stdout')
  const activityMembers = vi.fn().mockResolvedValue({ items: [start, end, other].map(event => ({ event, matched: true })) })
  const list = vi.fn().mockImplementation(async ({ eventId }: { eventId: string }) => ({
    ok: true, value: eventId === start.id ? [input] : [field(end, 'command'), output]
  }))
  const read = vi.fn().mockImplementation(async ({ ref }: { ref: ContentRef }) =>
    result(ref.eventId === start.id ? 'printf first\nprintf second' : 'first output\nsecond output'))
  vi.stubGlobal('redlog', {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: {
      onNewBatch: () => () => {},
      activityPage: vi.fn().mockResolvedValue({ items: [item, { ...item, id: 'b', anchor: other }], totalGroups: 2, hasMore: false, snapshot }),
      activityMembers
    },
    content: { list, read }
  })
  return { ...render(<ActivityResults request={request} />), activityMembers, list, read, input, output }
}

async function open(): Promise<HTMLElement> {
  const [row] = await screen.findAllByTestId('activity-row')
  fireEvent.click(row)
  return row
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

it('reads the first two members and their first content windows only on opening', async () => {
  const { activityMembers, list, read, input, output } = mount()
  const [row] = await screen.findAllByTestId('activity-row')
  expect(activityMembers).not.toHaveBeenCalled()
  expect(list).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(row)
  const preview = await screen.findByTestId('activity-preview')
  const [first, second] = within(preview).getAllByTestId('activity-preview-part')
  expect(first.textContent).toContain('content.field.command')
  expect(within(first).getByText('printf second')).toBeTruthy()
  expect(second.textContent).toContain('activity.commandResult')
  expect(within(second).getByText('200 B')).toBeTruthy()
  expect(within(second).getByText('second output')).toBeTruthy()
  expect(preview.nextElementSibling?.contains(screen.getByTestId('activity-read'))).toBe(true)
  expect(activityMembers.mock.calls).toEqual([[{ ...request, projectId: 'p', ref: item, snapshot, limit: 2, matchesFirst: true }]])
  expect(list.mock.calls).toEqual([[{ projectId: 'p', eventId: start.id }], [{ projectId: 'p', eventId: end.id }]])
  expect(read.mock.calls).toEqual([[{ ref: input.ref, offset: 0, limit: 4096 }], [{ ref: output.ref, offset: 0, limit: 4096 }]])
})

it.each([
  { text: 'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven', hasMore: false, last: 'six' },
  { text: 'one', hasMore: true, last: 'one' }
])('shows only the first six lines or one byte window, with a continuation hint', async ({ text, hasMore, last }) => {
  const { read } = mount()
  read.mockResolvedValueOnce(result(text, hasMore))
  await open()
  const [first] = await screen.findAllByTestId('activity-preview-part')
  expect(within(first).getByText(last)).toBeTruthy()
  expect(within(first).queryByText('seven')).toBeNull()
  expect(within(first).getByText('activity.preview.more')).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(2)
})

it('shows missing output even when its event carries a command, and omits binary bytes', async () => {
  const { input, output, list, read } = mount()
  list.mockResolvedValueOnce({ ok: true, value: [{ ...input, format: 'binary' }] })
  list.mockResolvedValueOnce({ ok: true, value: [field(end, 'command'), { ...output, status: 'not-captured', ref: null, bytes: 0 }] })
  await open()
  expect(await screen.findByText('content.binary')).toBeTruthy()
  expect(screen.getByText('content.status.not-captured')).toBeTruthy()
  expect(read).not.toHaveBeenCalled()
})

it('omits the preview when there are no content fields', async () => {
  const { list, read } = mount()
  list.mockResolvedValueOnce({ ok: true, value: [field(start, 'event_data')] })
  list.mockResolvedValueOnce({ ok: true, value: [] })
  await open()
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  await act(async () => {})
  expect(read).not.toHaveBeenCalled()
  expect(screen.queryByTestId('activity-preview')).toBeNull()
})

it('omits a complete one-line command contained in the row title', async () => {
  const { read } = mount()
  read.mockResolvedValueOnce(result('printf sample\n'))
  await open()
  const parts = await screen.findAllByTestId('activity-preview-part')
  expect(parts).toHaveLength(1)
  expect(within(parts[0]).getByText('first output')).toBeTruthy()
})

it('keeps a long command that the row title truncates', async () => {
  const { read } = mount()
  const command = 'printf sample '.repeat(10)
  read.mockResolvedValueOnce(result(command))
  await open()
  expect(await screen.findByText(command.trim())).toBeTruthy()
})

it.each(['close', 'replace'] as const)('drops a pending content window after %s', async action => {
  const { read, rerender } = mount()
  let resolveWindow!: (value: ReturnType<typeof result>) => void
  read.mockImplementationOnce(() => new Promise(resolve => { resolveWindow = resolve }))
  const row = await open()
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  const consoleError = vi.spyOn(console, 'error')
  if (action === 'close') fireEvent.click(row)
  else rerender(<ActivityResults request={{ parsed: { ...parsed, text: 'different' } }} />)
  await act(async () => { resolveWindow(result('stale')) })
  expect(screen.queryByTestId('activity-preview')).toBeNull()
  expect(screen.queryByText('stale')).toBeNull()
  expect(consoleError).not.toHaveBeenCalled()
})

it('waits 300 ms before showing loading', async () => {
  const { activityMembers, list } = mount()
  const [row] = await screen.findAllByTestId('activity-row')
  vi.useFakeTimers()
  let resolveMembers!: (value: { items: [] }) => void
  activityMembers.mockImplementationOnce(() => new Promise(resolve => { resolveMembers = resolve }))
  fireEvent.click(row)
  act(() => { vi.advanceTimersByTime(299) })
  expect(screen.queryByTestId('activity-preview')).toBeNull()
  act(() => { vi.advanceTimersByTime(1) })
  expect(within(screen.getByTestId('activity-preview')).getByRole('status').textContent).toBe('search.loading')
  fireEvent.click(row)
  await act(async () => { resolveMembers({ items: [] }) })
  expect(list).not.toHaveBeenCalled()
  expect(screen.queryByTestId('activity-preview')).toBeNull()
})

it('shows a failed content read and retries the preview', async () => {
  const { activityMembers, read } = mount()
  read.mockResolvedValueOnce({ ok: false, status: 'failed', message: 'disk error' })
  await open()
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('content.status.failed')
  fireEvent.click(within(alert).getByRole('button', { name: 'common.retry' }))
  expect(await screen.findByText('printf second')).toBeTruthy()
  expect(activityMembers).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledTimes(4)
  expect(screen.queryByRole('alert')).toBeNull()
})
