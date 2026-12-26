// @vitest-environment jsdom
//
// UI v2 §3, the Feed row's context menu: Copy as Markdown, Copy command,
// the raw request and curl for HTTP only, events around this one, Pin or
// Unpin, and the delivery choices under one "Do not deliver" entry.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ActivityResults } from '../src/renderer/src/components/ActivityResults'
import { loadPins, resetPins } from '../src/renderer/src/lib/pinBasket'
import { _resetShellState, setProjectReadOnly } from '../src/renderer/src/lib/shellStore'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => v ? `${k} ${JSON.stringify(v)}` : k }) }))
vi.mock('../src/renderer/src/components/CopyButton', () => ({ CopyButton: ({ text }: { text: string }) => <button>{text}</button> }))
const toasts = vi.hoisted(() => [] as unknown[][])
vi.mock('../src/renderer/src/components/Toast', () => ({ toast: (...args: unknown[]) => { toasts.push(args) } }))

const command = {
  id: 'cmd', kind: 'command', toolAction: 'unknown', provider: null, firstAt: 1000, matchedCount: 1, sourceCount: 1, contextCount: 0,
  anchor: { id: 'cmd', timestamp: 1000, agentType: 'shell', sessionId: 's', targetId: null, hash: 'h1', prevHash: 'p1', data: { command: 'nmap -sV 10.0.0.5', subtype: 'command_start' } }
}
// As the proxy records it: HTTP rows are agent_type scanner (kinds registry).
const requestRow = {
  id: 'req', timestamp: 2000, agentType: 'scanner', sessionId: 's', targetId: null, hash: 'h2', prevHash: 'p2',
  data: { subtype: 'http_request_start', flow_id: 'f1', method: 'GET', url: 'http://10.0.0.5/login', http_version: 'HTTP/1.1', request_headers: [['Host', '10.0.0.5']] }
}
const responseRow = { ...requestRow, id: 'res', data: { subtype: 'http_response', flow_id: 'f1', status: 200, http_version: 'HTTP/1.1' } }
// The exchange anchored on its response: the request is read from the flow.
const http = { id: 'http', kind: 'http', toolAction: 'unknown', provider: null, firstAt: 2000, matchedCount: 1, sourceCount: 1, contextCount: 0, anchor: responseRow }

const contextMenu = vi.fn()
const writeText = vi.fn()
const setPinned = vi.fn()
async function mount(pinned: string[] = [], readOnly = false): Promise<void> {
  ;(window as any).redlog = {
    config: { get: vi.fn().mockResolvedValue({ engagement: { id: 'p' } }) },
    events: {
      onNewBatch: () => () => {},
      activityPage: vi.fn().mockResolvedValue({ items: [command, http], hasMore: false, nextCursor: null, totalGroups: 2, totalMatches: 2, snapshot: {} }),
      activityMembers: vi.fn().mockResolvedValue({ items: [], hasMore: false, nextCursor: null, sourceCount: 0, matchedCount: 0, snapshot: {} }),
      query: vi.fn().mockResolvedValue([]),
      queryByFlowId: vi.fn().mockResolvedValue([requestRow, responseRow]),
      getById: vi.fn().mockResolvedValue([]),
      pins: async () => ({ ok: true, ids: pinned, readOnly }),
      setPinned
    },
    delivery: { activitySelection: vi.fn().mockResolvedValue({ excluded: false, excludedIds: [], ruleLocked: false, pathRule: false, command: true }), changeActivitySelection: vi.fn().mockResolvedValue(true) },
    ui: { contextMenu },
    clipboard: { writeText },
    content: { list: vi.fn().mockResolvedValue({ ok: true, value: [] }), read: vi.fn() }
  }
  await act(async () => { await loadPins('p') })
  render(<ActivityResults request={{ projectId: 'p', parsed: { text: '', conditions: [], tokens: [] } } as any} />)
  await screen.findAllByTestId('activity-row')
}
const row = (id: string): HTMLElement => screen.getAllByTestId('activity-row').find((r) => r.getAttribute('data-activity-id') === id)!
type Item = { id?: string; label?: string; enabled?: boolean; type?: string; submenu?: Item[] }
const menuOf = async (id: string, pick: string | null = null): Promise<Item[]> => {
  contextMenu.mockReset().mockResolvedValue(pick)
  fireEvent.contextMenu(row(id))
  await waitFor(() => expect(contextMenu).toHaveBeenCalled())
  return contextMenu.mock.calls[0][0] as Item[]
}
const ids = (menu: Item[]): string[] => menu.map((i) => i.id ?? (i.submenu ? 'deliver' : 'separator'))

beforeEach(() => { localStorage.clear(); toasts.length = 0; writeText.mockReset().mockResolvedValue(true); setPinned.mockReset().mockImplementation(async (list: string[], on: boolean) => ({ ok: true, ids: on ? list : [] })) })
afterEach(() => { cleanup(); resetPins(); _resetShellState() })

it('offers the command copies on a command row, and the request copies only on an HTTP row', async () => {
  await mount()
  expect(ids(await menuOf('cmd'))).toEqual(['markdown', 'copyCommand', 'around', 'separator', 'pin', 'separator', 'deliver'])
  expect(ids(await menuOf('http'))).toEqual(['markdown', 'req', 'curl', 'around', 'separator', 'pin', 'separator', 'deliver'])
})

it('puts every delivery choice under one "Do not deliver" entry', async () => {
  await mount()
  const deliver = (await menuOf('cmd')).find((i) => i.submenu)!
  expect(deliver.label).toBe('activity.menu.delivery')
  expect(deliver.submenu!.map((i) => i.id)).toEqual(['toggle', 'command'])
})

it('copies the command as typed', async () => {
  await mount()
  await menuOf('cmd', 'copyCommand')
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('nmap -sV 10.0.0.5'))
  expect(toasts.at(-1)).toEqual(['common.copied', 'success'])
})

it('copies a row as the same Markdown snippet the Timeline gives it', async () => {
  await mount()
  await menuOf('cmd', 'markdown')
  await waitFor(() => expect(writeText).toHaveBeenCalled())
  const text = writeText.mock.calls[0][0] as string
  expect(text).toMatch(/^### /)
  expect(text).toContain('nmap -sV 10.0.0.5')
})

it('copies an HTTP exchange anchored on its response: the request is read from its flow', async () => {
  await mount()
  await menuOf('http', 'req')
  await waitFor(() => expect(writeText).toHaveBeenCalled())
  expect(writeText.mock.calls[0][0]).toMatch(/^GET \/login HTTP\/1\.1\r?\n/)
  writeText.mockClear()
  await menuOf('http', 'curl')
  await waitFor(() => expect(writeText).toHaveBeenCalled())
  expect(writeText.mock.calls[0][0]).toContain('http://10.0.0.5/login')
  writeText.mockClear()
  await menuOf('http', 'markdown')
  await waitFor(() => expect(writeText).toHaveBeenCalled())
  expect(writeText.mock.calls[0][0]).toContain('GET http://10.0.0.5/login HTTP/1.1')
})

it('says why a request cannot be copied, and copies nothing', async () => {
  await mount()
  ;(window as any).redlog.events.queryByFlowId.mockResolvedValue([responseRow, { ...requestRow, data: { ...requestRow.data, request_headers: { truncated: true } } }])
  await menuOf('http', 'curl')
  await waitFor(() => expect(toasts.length).toBe(1))
  expect(toasts[0][0]).toBe('http.copyCurl.failed')
  expect(writeText).not.toHaveBeenCalled()
})

it('opens the row with its surrounding events', async () => {
  await mount()
  await menuOf('cmd', 'around')
  expect(await screen.findByTestId('activity-around')).toBeTruthy()
  expect(screen.getByTestId('activity-around-toggle').getAttribute('aria-expanded')).toBe('true')
})

it('pins and unpins through the basket', async () => {
  await mount()
  await menuOf('cmd', 'pin')
  await waitFor(() => expect(setPinned).toHaveBeenCalledWith(['cmd'], true))
  const menu = await menuOf('cmd')
  expect(menu.find((i) => i.id === 'pin')?.label).toBe('pins.unpin')
})

it('keeps Pin in a read-only project, disabled', async () => {
  setProjectReadOnly(true)
  await mount([], true)
  expect((await menuOf('cmd')).find((i) => i.id === 'pin')).toEqual({ id: 'pin', label: 'pins.pin', enabled: false })
})
