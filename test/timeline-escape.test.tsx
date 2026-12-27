// @vitest-environment jsdom
//
// UI v2 P1-4, PR B. The Timeline's layers are on the shell's Escape stack
// (§12.3): one press closes one, a popover before the selection under it, the
// `/` field cleared before it gives up focus, the focus chain before the
// detail pane, the pane before the selection. The toolbar sits in the shell's
// context row, and a narrow window moves its low-frequency parts into 更多.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import TimelinePanel from '../src/renderer/src/components/Timeline'
import { ContextRow } from '../src/renderer/src/components/shell/ViewNav'
import { FilterProvider } from '../src/renderer/src/lib/FilterContext'
import { I18nProvider } from '../src/renderer/src/i18n'
import { _resetShellState, setBarSqueeze } from '../src/renderer/src/lib/shellStore'
import { installTimelineBridge, makeEvent, page } from './helpers/timeline-bridge'

const T0 = 1_700_000_000_000
const dots = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('[data-timeline-event]'))
const selected = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-timeline-event][aria-pressed="true"]')
const body = (): HTMLElement | null => screen.queryByTestId('timeline-detail-body')
const esc = (at: EventTarget = document.activeElement ?? window): void => {
  act(() => { at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('redlog-locale', 'en')
  _resetShellState()
  const b = installTimelineBridge()
  b.queryPage.mockResolvedValue(page([makeEvent('e1', T0 - 1000), makeEvent('e2', T0, 'http')]))
})
afterEach(() => { cleanup(); _resetShellState() })

async function timeline(withRow = false): Promise<void> {
  render(<I18nProvider><FilterProvider>
    {withRow && <ContextRow view="timeline" projectId="p" onNavigate={() => {}} />}
    <TimelinePanel />
  </FilterProvider></I18nProvider>)
  await waitFor(() => expect(dots()).toHaveLength(2))
}
async function select(): Promise<void> {
  fireEvent.click(dots()[0], { detail: 1 })
  await waitFor(() => expect(selected()).not.toBeNull())
}

describe('the Timeline on the Escape stack (§12.3)', () => {
  it('a popover open over a selection closes first; the next Escape drops the selection', async () => {
    await timeline()
    await select()
    fireEvent.click(screen.getByTestId('timeline-legend-button'))
    expect(screen.getByTestId('log-lane-legend')).toBeTruthy()
    esc()
    expect(screen.queryByTestId('log-lane-legend')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('timeline-legend-button'))
    expect(selected()).not.toBeNull()
    esc()
    expect(selected()).toBeNull()
  })

  it('the first Escape clears the highlight text, the second takes focus out of it, and the selection stays', async () => {
    await timeline()
    await select()
    const field = screen.getByTestId('timeline-search-input') as HTMLInputElement
    act(() => { field.focus() })
    fireEvent.change(field, { target: { value: 'nmap' } })
    expect(field.value).toBe('nmap')
    esc(field)
    expect(field.value).toBe('')
    expect(document.activeElement).toBe(field)
    esc(field)
    expect(document.activeElement).not.toBe(field)
    expect(selected()).not.toBeNull()
  })

  it('closes the More menu first and gives focus back to its button', async () => {
    await timeline()
    await select()
    fireEvent.click(screen.getByTestId('timeline-more-menu'))
    expect(screen.getByTestId('timeline-more-panel')).toBeTruthy()
    esc()
    expect(screen.queryByTestId('timeline-more-panel')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('timeline-more-menu'))
    expect(selected()).not.toBeNull()
  })

  it('the detail pane closes before the selection, one press each', async () => {
    await timeline()
    fireEvent.click(dots()[0], { detail: 1 })
    fireEvent.doubleClick(dots()[0])
    await waitFor(() => expect(body()).not.toBeNull())
    esc(window)
    await waitFor(() => expect(body()).toBeNull())
    expect(selected()).not.toBeNull()
    esc(window)
    expect(selected()).toBeNull()
  })

  it('the focus chain is left before the selection is dropped', async () => {
    await timeline()
    await select()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true })) })
    await waitFor(() => expect(screen.getByTestId('timeline-focus-badge')).toBeTruthy())
    esc(window)
    await waitFor(() => expect(screen.queryByTestId('timeline-focus-badge')).toBeNull())
    expect(selected()).not.toBeNull()
    esc(window)
    expect(selected()).toBeNull()
  })
})

describe('the Timeline toolbar in the context row', () => {
  it('is drawn in the shell context row, not as a row of its own', async () => {
    await timeline(true)
    const slot = screen.getByTestId('context-row-timeline')
    await waitFor(() => expect(slot.contains(screen.getByTestId('timeline-toolbar'))).toBe(true))
    expect(screen.getByTestId('timeline-toolbar').dataset.inline).toBe('true')
  })

  it('narrow, moves the loaded count and the legend into More', async () => {
    act(() => { setBarSqueeze(2) })
    await timeline(true)
    await waitFor(() => expect(screen.getByTestId('context-row-timeline').contains(screen.getByTestId('timeline-toolbar'))).toBe(true))
    expect(screen.queryByTestId('timeline-range-status')).toBeNull()
    expect(screen.queryByTestId('timeline-legend-button')).toBeNull()
    fireEvent.click(screen.getByTestId('timeline-more-menu'))
    const more = screen.getByTestId('timeline-more-status')
    expect(more.contains(screen.getByTestId('timeline-range-status'))).toBe(true)
    expect(more.contains(screen.getByTestId('timeline-legend-button'))).toBe(true)
  })
})
