// @vitest-environment jsdom
// #387: an item of the title bar that grows by itself (a project name or a
// status that arrives after the row was laid out) pushes the right group past
// the OS window buttons without resizing the row or the group's own box.
// The row watched only those two, so nothing told it to take the next step,
// and Settings stayed under the buttons. Every item of the row is watched now.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../src/renderer/src/components/ExportMenu', () => ({ ExportMenu: () => <button type="button">export</button> }))
vi.mock('../src/renderer/src/components/shell/IpStatus', () => ({ IpStatus: () => <span data-testid="ip">ip</span> }))
vi.mock('../src/renderer/src/components/shell/RecordingStatus', () => ({ RecordingStatus: () => <span>rec</span> }))
vi.mock('../src/renderer/src/components/shell/ProjectMenu', () => ({ ProjectMenu: () => <span data-testid="project-name">project</span> }))
vi.mock('../src/renderer/src/components/shell/ViewNav', () => ({ ViewTabs: () => <span>views</span> }))
vi.mock('../src/renderer/src/components/shell/MoreMenu', () => ({ MoreMenu: () => <button type="button">more</button> }))

import { TopBar } from '../src/renderer/src/components/shell/TopBar'

/** A ResizeObserver that reports only the elements it was asked to watch. */
const observers = new Set<FakeObserver>()
class FakeObserver {
  watched = new Set<Element>()
  constructor(private readonly cb: ResizeObserverCallback) { observers.add(this) }
  observe(el: Element): void { this.watched.add(el) }
  unobserve(el: Element): void { this.watched.delete(el) }
  disconnect(): void { this.watched.clear(); observers.delete(this) }
  fire(el: Element): void { if (this.watched.has(el)) this.cb([{ target: el } as ResizeObserverEntry], this as unknown as ResizeObserver) }
}
const resized = (el: Element): void => { for (const o of [...observers]) o.fire(el) }

/** The group's right edge: inside the row, or pushed past it. */
let groupRight = 690
const box = (right: number): DOMRect => ({ left: right - 20, right, top: 0, bottom: 40, width: 20, height: 40, x: right - 20, y: 0, toJSON: () => ({}) }) as DOMRect

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeObserver)
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 700 })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('data-testid') === 'titlebar') return box(700)
    const settings = document.querySelector('[data-view-btn="settings"]')
    if (this === settings) return box(groupRight)
    if (this === settings?.parentElement) return box(groupRight)
    return box(0)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); observers.clear(); groupRight = 690 })

const project = { id: 'p', name: 'caption-geometry', readOnly: false } as never

it('takes the next step when an item of the row grows by itself', () => {
  render(<TopBar project={project} view="dashboard" recording={true} exportableCount={0}
    onCloseProject={() => {}} onSwitchProject={() => {}} onNavigate={() => {}} onOpenPalette={() => {}} onOpenScopeSettings={() => {}} />)
  const bar = screen.getByTestId('titlebar')
  // 700 wide is the narrow layout's step, and the row fits.
  expect(bar.getAttribute('data-squeeze')).toBe('2')
  // The project name grows: only its own item changes size. The right group
  // is pushed past the row's edge, its box the same width as before.
  groupRight = 720
  const item = [...bar.children].find((c) => c.contains(screen.getByTestId('project-name')))!
  act(() => { resized(item) })
  expect(bar.getAttribute('data-squeeze')).toBe('3')
  // The last step moves the status pair out of the row.
  expect(screen.queryByTestId('ip')).toBeNull()
})
