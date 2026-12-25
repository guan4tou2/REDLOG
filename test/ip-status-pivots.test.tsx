// @vitest-environment jsdom
//
// Spec 069 T019 (dashboard): relay nodes are listed as detected, never drawn as
// a route, and their read is independent of the IP read and of "none".

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import IPStatusCard from '../src/renderer/src/components/IPStatusCard'

type Pivot = { via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }
const NOW = Date.now()
const two: Pivot[] = [
  { via: '192.0.2.24:11601', tool: 'ligolo-ng', route: '172.16.10.0/24', ts: NOW - 35_000, end: 'running' },
  { via: 'user@192.0.2.30', tool: 'ssh', ts: NOW - 5_000, end: 'background' }
]
const ip = { externalIP: '203.0.113.18', internalIP: '10.0.2.15', ipSafety: 'unknown', lastCheck: NOW }

let change: (p: Pivot[]) => void = () => {}
function install(opts: { ip?: 'ok' | 'fail'; pivots?: 'ok' | 'fail'; list?: Pivot[] }): void {
  const getActive = vi.fn(async () => { if (opts.pivots === 'fail') throw new Error('x'); return opts.list ?? [] })
  ;(window as unknown as { redlog: unknown }).redlog = {
    ip: {
      getStatus: vi.fn(async () => { if (opts.ip === 'fail') throw new Error('x'); return ip }),
      onStatus: () => () => {}
    },
    pivots: { getActive, onChange: (cb: (p: Pivot[]) => void) => { change = cb; return () => {} } }
  }
}
const mount = (): void => { render(<I18nProvider><IPStatusCard /></I18nProvider>) }

beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en') })
afterEach(() => { cleanup(); window.localStorage.clear() })

// #176, decision 2026-12-25 §1: a tool left running in the background has no
// recorded end, and its row says so; a node still running says nothing more.
it('says when a node\'s end is not recorded because its tool runs in the background', async () => {
  install({ list: two }); mount()
  const notes = await screen.findAllByTestId('pivot-end-background')
  expect(notes).toHaveLength(1)
  expect(notes[0].textContent).toBe('End not recorded: the tool kept running in the background')
})

it('lists detected nodes with tool, address, route and last seen, with no arrows and no health claim', async () => {
  install({ list: two }); mount()
  const nodes = await screen.findAllByTestId('pivot-node')
  expect(nodes).toHaveLength(2)
  expect(nodes[0].textContent).toContain('ligolo-ng')
  expect(nodes[0].textContent).toContain('192.0.2.24:11601')
  expect(nodes[0].textContent).toContain('subnet route: 172.16.10.0/24')
  expect(nodes[1].textContent).not.toContain('route')
  const block = screen.getByTestId('pivot-nodes').textContent ?? ''
  expect(block).toContain('Active relay nodes (2)')
  expect(block).toContain('Separate nodes (route not linked)')
  expect(block).toContain('not checked')
  expect(screen.getByTestId('ip-status-card').textContent).not.toMatch(/→|healthy|active tunnel/i)
})

it('still lists the nodes when the IP read failed', async () => {
  install({ ip: 'fail', list: two }); mount()
  expect(await screen.findByText('Could not read the IP status.')).toBeTruthy()
  expect(await screen.findAllByTestId('pivot-node')).toHaveLength(2)
})

it('shows nothing about relays when there are none', async () => {
  install({ list: [] }); mount()
  await screen.findByText('203.0.113.18')
  expect(screen.queryByTestId('pivot-nodes')).toBeNull()
  expect(screen.queryByTestId('pivot-error')).toBeNull()
})

it('says a failed pivot read is a failed read, not "none", and retries', async () => {
  install({ pivots: 'fail' }); mount()
  const err = await screen.findByTestId('pivot-error')
  expect(err.textContent).toContain('Could not read relay nodes')
  expect(screen.queryByTestId('pivot-nodes')).toBeNull()
  install({ list: two })
  fireEvent.click(within(err).getByRole('button', { name: 'Retry' }))
  expect(await screen.findAllByTestId('pivot-node')).toHaveLength(2)
  expect(screen.queryByTestId('pivot-error')).toBeNull()
})

// #691: the stale message says "the N below are the last list read"; the list
// has to be there, marked as such, with the retry.
it('keeps the last list read, marked stale, when a later read fails', async () => {
  install({ list: two }); mount()
  expect(await screen.findAllByTestId('pivot-node')).toHaveLength(2)
  act(() => change(null as unknown as Pivot[]))
  const err = await screen.findByTestId('pivot-error')
  expect(err.textContent).toContain('the 2 below are the last list read')
  expect(screen.getByTestId('pivot-nodes').getAttribute('data-stale')).toBe('true')
  expect(screen.getAllByTestId('pivot-node')).toHaveLength(2)
  fireEvent.click(within(err).getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(screen.queryByTestId('pivot-error')).toBeNull())
  expect(screen.getByTestId('pivot-nodes').getAttribute('data-stale')).toBeNull()
})

it('follows pushed changes', async () => {
  install({ list: [] }); mount()
  await screen.findByText('203.0.113.18')
  await waitFor(() => expect(typeof change).toBe('function'))
  act(() => change(two))
  expect(await screen.findAllByTestId('pivot-node')).toHaveLength(2)
})

it('treats an answer that is not a list as a failed read, not as none', async () => {
  install({ list: [] })
  ;(window as unknown as { redlog: { pivots: { getActive: () => Promise<unknown> } } }).redlog.pivots.getActive = async () => undefined
  mount()
  expect(await screen.findByTestId('pivot-error')).toBeTruthy()
})

it('offers a retry when the IP read failed, re-reads on click, and keeps the relay area independent', async () => {
  install({ ip: 'fail', list: two }); mount()
  expect(await screen.findByText('Could not read the IP status.')).toBeTruthy()
  expect(await screen.findAllByTestId('pivot-node')).toHaveLength(2)
  const getStatus = (window as unknown as { redlog: { ip: { getStatus: ReturnType<typeof vi.fn> } } }).redlog.ip.getStatus
  const before = getStatus.mock.calls.length
  // The next read succeeds: the card must show the fresh values, and the
  // failure text must be gone.
  getStatus.mockImplementation(async () => ip)
  const buttons = screen.getAllByRole('button', { name: 'Check again' })
  fireEvent.click(buttons[0])
  expect(await screen.findByText('203.0.113.18')).toBeTruthy()
  expect(getStatus.mock.calls.length).toBe(before + 1)
  expect(screen.queryByText('Could not read the IP status.')).toBeNull()
})

it('a failed re-read does not keep the previous address as current', async () => {
  install({ list: [] }); mount()
  await screen.findByText('203.0.113.18')
  // status.error shows a retry beside it; make the re-read fail.
  const getStatus = (window as unknown as { redlog: { ip: { getStatus: ReturnType<typeof vi.fn> } } }).redlog.ip.getStatus
  getStatus.mockImplementation(async () => ({ ...ip, error: 'lookup failed' }))
  cleanup(); mount()
  await screen.findByText('lookup failed')
  getStatus.mockImplementation(async () => { throw new Error('x') })
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
  expect(await screen.findByText('Could not read the IP status.')).toBeTruthy()
  expect(screen.queryByText('203.0.113.18')).toBeNull()
})

it('says the list is capped only when it is full, so a full list does not read as complete', async () => {
  const five = Array.from({ length: 5 }, (_, i) => ({ via: `user@10.0.0.${i + 1}`, tool: 'ssh', ts: NOW - i * 1000, end: 'running' as const }))
  install({ list: five }); mount()
  expect((await screen.findByTestId('pivot-cap-note')).textContent).toContain('at most 5')
  cleanup()
  install({ list: two }); mount()
  await screen.findAllByTestId('pivot-node')
  expect(screen.queryByTestId('pivot-cap-note')).toBeNull()
})

it('shows both failed reads independently when the Pivot bridge is missing', async () => {
  install({ ip: 'fail' })
  Reflect.deleteProperty(window.redlog, 'pivots')
  mount()
  await screen.findByText('Could not read the IP status.')
  expect((await screen.findByTestId('pivot-error')).textContent).toContain('Could not read relay nodes')
})

it('keeps the newer live nodes when an initial read finishes later', async () => {
  install({})
  let finish!: (value: Pivot[]) => void
  vi.mocked(window.redlog.pivots.getActive).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  mount()
  await screen.findByText('Reading relay nodes…')
  act(() => change(two))
  await act(async () => finish([]))
  expect(screen.getAllByTestId('pivot-node')).toHaveLength(2)
})
