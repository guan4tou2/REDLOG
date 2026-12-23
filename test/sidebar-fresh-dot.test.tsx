// @vitest-environment jsdom
//
// B9: an event that arrives while the timeline is not on screen leaves a still
// dot on the Timeline row: no count, no pulse. Opening the timeline clears it.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import Sidebar from '../src/renderer/src/components/Sidebar'

let emit: (batch: unknown[]) => void = () => {}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('redlog-locale', 'en')
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { getCount: vi.fn(async () => 0), onNewBatch: (cb: (b: unknown[]) => void) => { emit = cb; return () => { emit = () => {} } } },
    loot: { getCount: vi.fn(async () => 0) },
    chain: { length: vi.fn(async () => 0) },
    scope: { getObservationCount: vi.fn(async () => 0), isConfigured: vi.fn(async () => true) },
    config: { get: vi.fn(async () => ({})) },
    targetContext: { get: vi.fn(async () => null), onChange: () => () => {}, set: vi.fn() }
  }
})
afterEach(() => { cleanup(); localStorage.clear() })

const draw = (active: string) => <I18nProvider><Sidebar active={active} onNavigate={vi.fn()} projectId="p1" /></I18nProvider>
const timelineRow = (): HTMLElement => document.querySelector('[data-view-btn="timeline"]') as HTMLElement

it('marks the Timeline row when events arrive elsewhere, still and uncounted, and clears on opening it', () => {
  const view = render(draw('dashboard'))
  expect(screen.queryByTestId('sidebar-fresh-dot')).toBeNull()
  act(() => emit([{ id: 'e1' }]))
  const dot = screen.getByTestId('sidebar-fresh-dot')
  expect(timelineRow().contains(dot)).toBe(true)
  expect(dot.className).not.toMatch(/animate-/)
  expect(dot.textContent).toBe('')
  expect(timelineRow().getAttribute('aria-label')).toContain('new events')
  view.rerender(draw('timeline'))
  expect(screen.queryByTestId('sidebar-fresh-dot')).toBeNull()
})

it('does not mark the row for events that arrive while the timeline is open', () => {
  render(draw('timeline'))
  act(() => emit([{ id: 'e1' }]))
  expect(screen.queryByTestId('sidebar-fresh-dot')).toBeNull()
})
