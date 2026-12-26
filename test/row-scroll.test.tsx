// @vitest-environment jsdom
// #398 review: in a one-line row that scrolls sideways, the control that takes
// the focus is scrolled whole into the row's visible part.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { keepFocusedInRow } from '../src/renderer/src/lib/rowScroll'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const rect = (left: number, width: number): DOMRect => ({ left, right: left + width, width, top: 0, bottom: 30, height: 30, x: left, y: 0, toJSON: () => ({}) }) as DOMRect

function row(scale: number, controlLeft: number): HTMLElement {
  render(<div data-testid="row" onFocus={keepFocusedInRow}><button type="button">a</button></div>)
  const el = screen.getByTestId('row')
  // 200 CSS px of visible row, drawn at `scale`.
  Object.defineProperty(el, 'offsetWidth', { configurable: true, value: 200 })
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: 200 })
  el.getBoundingClientRect = () => rect(0, 200 * scale)
  screen.getByRole('button').getBoundingClientRect = () => rect(controlLeft * scale, 40 * scale)
  el.scrollLeft = 100
  return el
}

it('scrolls a control past the row\'s end back in, with room to spare', () => {
  const el = row(1.8, 190)
  fireEvent.focus(screen.getByRole('button'))
  // 190 + 40 = 230 CSS px against 200 - 12: 42 more.
  expect(el.scrollLeft).toBeCloseTo(142)
})

it('scrolls a control before the row\'s start back in', () => {
  const el = row(1, -30)
  fireEvent.focus(screen.getByRole('button'))
  expect(el.scrollLeft).toBeCloseTo(58)
})

it('leaves a control that is already whole', () => {
  const el = row(1, 50)
  fireEvent.focus(screen.getByRole('button'))
  expect(el.scrollLeft).toBe(100)
})

// #398 review: the Feed's header is portalled into the context row. React's
// focus event follows the React tree, so a React onFocus on the row never saw
// a portalled control; the row listens for the DOM's focusin instead.
it('scrolls a control portalled into the row', async () => {
  const { createPortal } = await import('react-dom')
  const { watchFocusInRow } = await import('../src/renderer/src/lib/rowScroll')
  const host = document.createElement('div')
  host.setAttribute('data-testid', 'host-row')
  document.body.appendChild(host)
  const stop = watchFocusInRow(host)
  try {
    render(<div>{createPortal(<button type="button">portalled</button>, host)}</div>)
    Object.defineProperty(host, 'offsetWidth', { configurable: true, value: 200 })
    Object.defineProperty(host, 'clientWidth', { configurable: true, value: 200 })
    host.getBoundingClientRect = () => rect(0, 360)
    screen.getByRole('button').getBoundingClientRect = () => rect(190 * 1.8, 40 * 1.8)
    host.scrollLeft = 100
    screen.getByRole('button').focus()
    expect(host.scrollLeft).toBeCloseTo(142)
  } finally { stop(); host.remove() }
})
