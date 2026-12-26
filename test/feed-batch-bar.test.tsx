// @vitest-environment jsdom
//
// UI v2 §3.3a: Shift-click takes a range of the visible list, Cmd/Ctrl-click
// adds or removes one row, and two or more selected rows put the batch bar in
// the context row: "N selected", Pin, Do not deliver, Copy as Markdown and
// Clear. The writing actions are disabled in a read-only project. Esc clears
// the selection at its layer of the Esc stack.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'
import { loadPins, resetPins } from '../src/renderer/src/lib/pinBasket'
import { _getShellState, _resetShellState, claimInspector, setProjectReadOnly } from '../src/renderer/src/lib/shellStore'
import { InspectorColumn } from '../src/renderer/src/components/shell/Inspector'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => v ? `${k} ${JSON.stringify(v)}` : k }) }))
vi.mock('../src/renderer/src/components/CopyButton', () => ({ CopyButton: ({ text }: { text: string }) => <button>{text}</button> }))
const toasts = vi.hoisted(() => [] as unknown[][])
// The platform is read once at import; the getter lets each test choose.
const platform = vi.hoisted(() => ({ mac: true }))
vi.mock('../src/renderer/src/lib/platform', async (real) => ({ ...(await real<object>()), get isMac() { return platform.mac } }))
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: (...args: unknown[]) => { toasts.push(args) } }))

const row = (id: string) => ({
  id, kind: 'command', toolAction: 'unknown', provider: null, firstAt: 1000, matchedCount: 1, sourceCount: 1, contextCount: 0,
  anchor: { id, timestamp: 1000, agentType: 'shell', sessionId: 's', targetId: null, hash: `h-${id}`, prevHash: `p-${id}`, data: { command: `echo ${id}`, subtype: 'command_start' } }
})

const setPinned = vi.fn()
const writeText = vi.fn()
const contextMenu = vi.fn()
const changeActivitySelection = vi.fn()
const onBatch = vi.fn()
const httpRow = (id: string) => ({
  id, kind: 'http', toolAction: 'unknown', provider: null, firstAt: 1000, matchedCount: 1, sourceCount: 1, contextCount: 0,
  anchor: { id, timestamp: 1000, agentType: 'scanner', sessionId: 's', targetId: 'h.test', hash: `h-${id}`, prevHash: `p-${id}`, data: { subtype: 'http_request_start', flow_id: `f-${id}`, method: 'GET', url: 'https://h.test/' } }
})
async function mount({ readOnly = false, slot = false, http = false, inspector = false }: { readOnly?: boolean; slot?: boolean; http?: boolean; inspector?: boolean } = {}): Promise<HTMLElement | null> {
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: {
      onNewBatch: () => () => {},
      activityPage: vi.fn().mockResolvedValue({ items: ['a', 'b', 'c', 'd'].map((id) => http && id === 'c' ? httpRow(id) : row(id)), hasMore: false, nextCursor: null, totalGroups: 4, totalMatches: 4, snapshot: {} }),
      activityMembers: vi.fn().mockResolvedValue({ items: [], hasMore: false, nextCursor: null, sourceCount: 0, matchedCount: 0, snapshot: {} }),
      pins: async () => ({ ok: true, ids: [], readOnly }),
      setPinned,
      // The HTTP row's exchange cannot be read.
      queryByFlowId: vi.fn().mockRejectedValue(new Error('database unavailable')),
      getById: vi.fn().mockRejectedValue(new Error('database unavailable'))
    },
    delivery: { activitySelection: vi.fn().mockResolvedValue({ excluded: false, excludedIds: [], ruleLocked: false, pathRule: false, command: true }), changeActivitySelection },
    ui: { contextMenu },
    clipboard: { writeText },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  if (readOnly) setProjectReadOnly(true)
  await act(async () => { await loadPins('p') })
  const holder = slot ? document.createElement('div') : null
  if (holder) document.body.appendChild(holder)
  render(<>
    <ActivityResults request={{ projectId: 'p', parsed: { text: '', conditions: [], tokens: [] } } as any} batchSlot={holder} onBatch={onBatch} />
    {inspector && <InspectorColumn />}
  </>)
  await screen.findAllByTestId('activity-row')
  return holder
}
const rows = (): HTMLElement[] => screen.getAllByTestId('activity-row')
// In the selection: the range or a picked row (the cursor alone is not).
const selected = (): string[] => rows().filter((r) => r.dataset.selected === 'true').map((r) => r.getAttribute('data-activity-id')!)
const bar = (): HTMLElement | null => screen.queryByTestId('feed-batch-bar')

beforeEach(() => {
  platform.mac = true
  localStorage.clear(); toasts.length = 0; onBatch.mockReset()
  setPinned.mockReset().mockImplementation(async (ids: string[], on: boolean) => ({ ok: true, ids: on ? ids : [] }))
  writeText.mockReset().mockResolvedValue(true)
  contextMenu.mockReset(); changeActivitySelection.mockReset().mockResolvedValue(true)
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => { cleanup(); resetPins(); _resetShellState(); document.body.innerHTML = '' })

it('shows no bar for one row, and the bar with the count for a Shift range', async () => {
  await mount()
  fireEvent.click(rows()[0])
  expect(bar()).toBeNull()
  fireEvent.click(rows()[2], { shiftKey: true })
  expect(selected()).toEqual(['a', 'b', 'c'])
  expect(within(bar()!).getByTestId('feed-batch-count').textContent).toBe('activity.batch.count {"count":3}')
  expect(onBatch).toHaveBeenLastCalledWith(3)
})

it('adds and removes single rows with Cmd/Ctrl-click, keeping a range held so far', async () => {
  await mount()
  fireEvent.click(rows()[0])
  fireEvent.click(rows()[1], { shiftKey: true })
  fireEvent.click(rows()[3], { metaKey: true })
  expect(selected()).toEqual(['a', 'b', 'd'])
  fireEvent.click(rows()[0], { metaKey: true })
  expect(selected()).toEqual(['b', 'd'])
  expect(within(bar()!).getByTestId('feed-batch-count').textContent).toBe('activity.batch.count {"count":2}')
  fireEvent.click(within(bar()!).getByTestId('feed-batch-clear'))
  expect(bar()).toBeNull()
  expect(onBatch).toHaveBeenLastCalledWith(0)
})

it('pins the selection, and Unpin once all of it is pinned', async () => {
  await mount()
  fireEvent.click(rows()[1])
  fireEvent.click(rows()[2], { metaKey: true })
  expect(selected()).toEqual(['b', 'c'])
  await act(async () => { fireEvent.click(within(bar()!).getByTestId('feed-batch-pin')) })
  expect(setPinned).toHaveBeenCalledWith(['b', 'c'], true)
  await waitFor(() => expect(within(bar()!).getByTestId('feed-batch-pin').textContent).toBe('pins.unpin'))
})

it('opens the delivery choices for the selection and applies the one picked', async () => {
  await mount()
  fireEvent.click(rows()[0])
  fireEvent.click(rows()[1], { shiftKey: true })
  contextMenu.mockResolvedValue('command')
  await act(async () => { fireEvent.click(within(bar()!).getByTestId('feed-batch-deliver')) })
  await waitFor(() => expect(changeActivitySelection).toHaveBeenCalledWith('p', ['a', 'b'], 'command'))
  expect((contextMenu.mock.calls[0][0] as Array<{ id: string }>).map((i) => i.id)).toEqual(['toggle', 'command'])
})

it('copies every selected row as Markdown, in the list order', async () => {
  await mount()
  fireEvent.click(rows()[3])
  fireEvent.click(rows()[1], { metaKey: true })
  await act(async () => { fireEvent.click(within(bar()!).getByTestId('feed-batch-copy')) })
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
  const text = writeText.mock.calls[0][0] as string
  expect(text.indexOf('echo b')).toBeGreaterThan(-1)
  expect(text.indexOf('echo b')).toBeLessThan(text.indexOf('echo d'))
  expect(text).not.toContain('echo a')
  expect(toasts.at(-1)).toEqual(['activity.batch.copied {"count":2}', 'success'])
})

it('keeps Pin and Do not deliver in place, disabled, in a read-only project; copy and clear still work', async () => {
  await mount({ readOnly: true })
  fireEvent.click(rows()[0])
  fireEvent.click(rows()[1], { shiftKey: true })
  for (const id of ['feed-batch-pin', 'feed-batch-deliver']) {
    const b = within(bar()!).getByTestId(id) as HTMLButtonElement
    expect(b.disabled).toBe(true)
    expect(b.title).toBe('shell.readOnlyBlocked')
  }
  expect((within(bar()!).getByTestId('feed-batch-copy') as HTMLButtonElement).disabled).toBe(false)
  expect((within(bar()!).getByTestId('feed-batch-clear') as HTMLButtonElement).disabled).toBe(false)
})

it('clears with Esc at the selection layer', async () => {
  await mount()
  fireEvent.click(rows()[0])
  fireEvent.click(rows()[2], { shiftKey: true })
  expect(bar()).not.toBeNull()
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(bar()).toBeNull()
  expect(selected()).toEqual([])
})

it('copies nothing when any selected row cannot be read: no partial text on the clipboard', async () => {
  await mount({ http: true })
  fireEvent.click(rows()[1])
  fireEvent.click(rows()[3], { shiftKey: true })
  expect(selected()).toEqual(['b', 'c', 'd'])
  await act(async () => { fireEvent.click(within(bar()!).getByTestId('feed-batch-copy')) })
  await waitFor(() => expect(toasts.at(-1)).toEqual(['common.copyFailed {"count":3}', 'error']))
  expect(writeText).not.toHaveBeenCalled()
})

it('with the Inspector open, Esc clears the selection first (step 5) and closes the Inspector on the next press (step 6)', async () => {
  await mount({ inspector: true })
  const onClose = vi.fn()
  act(() => { claimInspector({ owner: 'test', label: 'Detail', onClose }) })
  fireEvent.click(rows()[0])
  fireEvent.click(rows()[2], { shiftKey: true })
  expect(bar()).not.toBeNull()
  const esc = (): void => { act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) }) }
  esc()
  expect(bar()).toBeNull()
  expect(selected()).toEqual([])
  expect(_getShellState().inspector).not.toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  esc()
  expect(_getShellState().inspector).toBeNull()
})

it('portals into the context row when the host gives it a place', async () => {
  const slot = await mount({ slot: true })
  fireEvent.click(rows()[0])
  fireEvent.click(rows()[1], { shiftKey: true })
  expect(within(slot!).getByTestId('feed-batch-bar')).toBeTruthy()
})

describe('the add-a-row modifier', () => {
  it('is Cmd on macOS, and Ctrl-click there neither toggles nor clears the selection', async () => {
    platform.mac = true
    await mount()
    fireEvent.click(rows()[0])
    fireEvent.click(rows()[2], { metaKey: true })
    expect(selected()).toEqual(['a', 'c'])
    fireEvent.click(rows()[3], { ctrlKey: true })
    expect(selected()).toEqual(['a', 'c'])
    expect(within(bar()!).getByTestId('feed-batch-count').textContent).toBe('activity.batch.count {"count":2}')
  })

  it('is Ctrl on Windows and Linux, where Cmd (the Windows key) does nothing extra', async () => {
    platform.mac = false
    await mount()
    fireEvent.click(rows()[0])
    fireEvent.click(rows()[2], { ctrlKey: true })
    expect(selected()).toEqual(['a', 'c'])
    fireEvent.click(rows()[3], { metaKey: true })
    // A meta-click is a plain click there: the selection is cleared.
    expect(selected()).toEqual([])
    expect(bar()).toBeNull()
  })
})
