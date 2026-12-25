// @vitest-environment jsdom
//
// Spec 069 T019: the HUD lists relay nodes the same way the dashboard does —
// detected, not drawn as a route, and a failed read is not "none".

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import OverlayApp from '../src/renderer/src/OverlayApp'

type Pivot = { via: string; tool: string; route?: string; ts: number; end: 'running' | 'background' }
const unsub = (): void => {}
const NOW = Date.now()
const two: Pivot[] = [
  { via: '192.0.2.24:11601', tool: 'ligolo-ng', route: '172.16.10.0/24', ts: NOW - 35_000, end: 'running' },
  { via: 'user@192.0.2.30', tool: 'ssh', ts: NOW - 5_000, end: 'background' }
]

function install(getActive: () => Promise<Pivot[]>): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    overlay: {
      autosize: vi.fn(), hide: vi.fn(), mouseEnter: vi.fn(), mouseLeave: vi.fn(), setPassThrough: vi.fn(),
      releaseFocus: vi.fn(), addMarker: vi.fn(), quickMark: vi.fn(), onInteractive: vi.fn(() => unsub)
    },
    config: { getPrefs: async () => ({}) },
    ip: { getStatus: async () => ({ externalIP: '203.0.113.18', internalIP: '10.0.2.15', ipSafety: 'unknown', lastCheck: NOW }), onStatus: () => unsub },
    recording: { get: async () => null, onChange: () => unsub },
    pivots: { getActive, onChange: () => unsub }
  }
}
async function expanded(): Promise<void> {
  render(<I18nProvider><OverlayApp /></I18nProvider>)
  fireEvent.click(await screen.findByTestId('hud-expand'))
}

beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en') })
afterEach(() => { cleanup(); window.localStorage.clear() })

// 2026-11-18: the heading names the source and carries the count; the caveat
// sentence under the list is gone (the list's lack of arrows and health is what
// keeps it from claiming more — UX-005). Rows read "Route <cidr>" and the bare
// age, with "last seen" kept as the age's title.
// #176, decision 2026-12-25 §1: a tool left running in the background has no
// recorded end, and its row says so; a node still running says nothing more.
it('says when a node\'s end is not recorded because its tool runs in the background', async () => {
  install(async () => two); await expanded()
  const notes = await screen.findAllByTestId('hud-pivot-end-background')
  expect(notes).toHaveLength(1)
  expect(notes[0].textContent).toBe('End not recorded: the tool kept running in the background')
})

it('lists each node with tool, address, route and last seen — no arrows, no health claim', async () => {
  install(async () => two); await expanded()
  const block = await screen.findByTestId('hud-pivot-nodes')
  const text = block.textContent ?? ''
  expect(text).toContain('Relay nodes 2 · detected from commands')
  expect(text).toContain('ligolo-ng')
  expect(text).toContain('192.0.2.24:11601')
  expect(text).toContain('Route172.16.10.0/24')
  expect(block.querySelector('[title^="last seen"]')).not.toBeNull()
  expect(text).not.toMatch(/[→▸]/)
})

it('says a failed read is a failed read, not "none"', async () => {
  install(async () => { throw new Error('x') }); await expanded()
  expect((await screen.findByTestId('hud-pivot-error')).textContent).toContain('Could not read relay nodes')
  expect(screen.queryByTestId('hud-pivot-nodes')).toBeNull()
})

it('shows nothing about relays when there are none', async () => {
  install(async () => []); await expanded()
  await screen.findAllByText('203.0.113.18')
  expect(screen.queryByTestId('hud-pivot-nodes')).toBeNull()
  expect(screen.queryByTestId('hud-pivot-error')).toBeNull()
})

// #691: this used to assert the opposite — the warning said "the 2 below are
// the last list read" while the list itself was removed. Text and screen now
// agree: the expanded list keeps the last nodes, marked stale under the
// warning; the collapsed capsule (current nodes only) goes.
it('keeps the last list, marked stale, after an invalid update — and the capsule goes', async () => {
  install(async () => two)
  let notify!: (nodes: Pivot[]) => void
  window.redlog.pivots.onChange = callback => { notify = callback; return unsub }
  await expanded()
  await screen.findByTestId('hud-pivot-nodes')
  act(() => notify(null as unknown as Pivot[]))
  expect((await screen.findByTestId('hud-pivot-error')).textContent).toContain('Could not read; showing the last 2 read')
  const nodes = screen.getByTestId('hud-pivot-nodes')
  expect(nodes.getAttribute('data-stale')).toBe('true')
  expect(nodes.textContent).toContain(two[0].via)
  expect(screen.queryByTestId('hud-pivot-latest')).toBeNull()
})

it('retries a failed read from the HUD', async () => {
  let fail = true
  install(async () => { if (fail) throw new Error('x'); return two })
  await expanded()
  await screen.findByTestId('hud-pivot-error')
  fail = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  const nodes = await screen.findByTestId('hud-pivot-nodes')
  expect(nodes.getAttribute('data-stale')).toBeNull()
  expect(screen.queryByTestId('hud-pivot-error')).toBeNull()
})
