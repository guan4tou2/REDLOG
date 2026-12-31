// @vitest-environment jsdom
//
// UI v2 §13.1: a Feed row in the evidence basket says so, quietly, and the
// Reader pins or unpins the row it reads. A read-only project keeps the
// toggle in place, disabled. ("Do not deliver" winning over a pin is
// PinToggle's, in test/pin-basket.test.tsx.)

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'
import { loadPins, resetPins } from '../src/renderer/src/lib/pinBasket'
import { _resetShellState, setProjectReadOnly } from '../src/renderer/src/lib/shellStore'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => v ? `${k} ${JSON.stringify(v)}` : k }) }))
vi.mock('../src/renderer/src/components/CopyButton', () => ({ CopyButton: ({ text }: { text: string }) => <button>{text}</button> }))

const ev = (id: string) => ({
  id, timestamp: 1000, agentType: 'shell', sessionId: `sess-${id}`, targetId: null, hash: `hash-${id}`, prevHash: `prev-${id}`,
  data: { command: id, subtype: 'command_start' }
})
const summary = (id: string) => ({ id, kind: 'command', toolAction: 'unknown', provider: null, firstAt: 1000, anchor: ev(id), matchedCount: 1, sourceCount: 1, contextCount: 0 })

const setPinned = vi.fn()
async function mount(pinned: string[], over: { readOnly?: boolean } = {}): Promise<void> {
  const items = ['a', 'b'].map(summary)
  setPinned.mockImplementation(async (ids: string[], on: boolean) => ({ ok: true, ids: on ? [...pinned, ...ids] : pinned.filter((id) => !ids.includes(id)) }))
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: {
      onNewBatch: () => () => {},
      activityPage: vi.fn().mockResolvedValue({ items, hasMore: false, nextCursor: null, totalGroups: 2, totalMatches: 2, snapshot: {} }),
      activityMembers: vi.fn(({ ref }: { ref: { id: string } }) => Promise.resolve({ items: [{ event: ev(ref.id), matched: true }], hasMore: false, nextCursor: null, sourceCount: 1, matchedCount: 1, snapshot: {} })),
      pins: async () => ({ ok: true, ids: pinned, readOnly: !!over.readOnly }),
      setPinned
    },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  await act(async () => { await loadPins('p') })
  render(<div data-testid="search-results"><ActivityResults request={{ parsed: { text: '', conditions: [], tokens: [] } } as any} /></div>)
}
const row = async (id: string): Promise<HTMLElement> => {
  await screen.findAllByTestId('activity-row')
  return screen.getAllByTestId('activity-row').find((r) => r.getAttribute('data-activity-id') === id)!
}
const openReader = async (id: string): Promise<HTMLElement> => {
  fireEvent.click(await row(id))
  fireEvent.click(await screen.findByTestId('activity-read'))
  return screen.findByTestId('activity-reader')
}

beforeEach(() => { localStorage.clear(); setPinned.mockReset() })
afterEach(() => { cleanup(); resetPins(); _resetShellState() })

it('marks the pinned row, and only that one, with a labelled icon', async () => {
  await mount(['b'])
  expect(within(await row('b')).getByTestId('activity-pinned').getAttribute('aria-label')).toBe('pins.pinned')
  expect(within(await row('a')).queryByTestId('activity-pinned')).toBeNull()
})

it('pins the row the Reader reads, and the list marks it', async () => {
  await mount([])
  const reader = await openReader('a')
  const toggle = within(reader).getByTestId('pin-toggle')
  expect(toggle.getAttribute('aria-pressed')).toBe('false')
  await act(async () => { fireEvent.click(toggle) })
  expect(setPinned).toHaveBeenCalledWith(['a'], true)
  await waitFor(() => expect(within(screen.getByTestId('activity-reader')).getByTestId('pin-toggle').getAttribute('aria-pressed')).toBe('true'))
})

it('unpins a pinned row from the Reader', async () => {
  await mount(['a'])
  const reader = await openReader('a')
  await act(async () => { fireEvent.click(within(reader).getByTestId('pin-toggle')) })
  expect(setPinned).toHaveBeenCalledWith(['a'], false)
})

it('keeps the toggle in place, disabled, in a read-only project, and sends nothing', async () => {
  setProjectReadOnly(true)
  await mount(['a'], { readOnly: true })
  const toggle = within(await openReader('a')).getByTestId('pin-toggle') as HTMLButtonElement
  expect(toggle.disabled).toBe(true)
  expect(toggle.title).toBe('shell.readOnlyBlocked')
  fireEvent.click(toggle)
  expect(setPinned).not.toHaveBeenCalled()
})
