// @vitest-environment jsdom
//
// Spec 069 T019: the evidence heading and its two tabs. A count appears only
// where it is a total over the project — loot's page counts matches inside
// events, so a second number for it would disagree with the page.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { EvidenceHeader } from '../src/renderer/src/components/EvidenceHeader'

// A bridge that still offers a `bookmarks` surface: the header must not touch it.
const bookmarksList = vi.fn(async () => [{ id: 'b0' }])
function install(shots = 14): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    events: { count: vi.fn(async () => shots), onNewBatch: () => () => {} },
    bookmarks: { list: bookmarksList }
  }
}
const onNavigate = vi.fn()
const mount = (page: 'screenshots' | 'loot' = 'screenshots'): void => {
  render(<I18nProvider><EvidenceHeader page={page} onNavigate={onNavigate} /></I18nProvider>)
}
beforeEach(() => { window.localStorage.setItem('redlog-locale', 'en'); onNavigate.mockReset(); bookmarksList.mockClear() })
afterEach(() => cleanup())

it('counts screenshots over the project, and gives loot no second number', async () => {
  install(14)
  mount()
  await waitFor(() => expect(screen.getByTestId('tab-count-screenshots').textContent).toBe('14'))
  expect(screen.queryByTestId('tab-count-loot')).toBeNull()
  expect(window.redlog.events.count).toHaveBeenCalledWith({ filter: { agentType: 'screenshot' } })
})

it('has exactly the screenshots and loot tabs, and makes no bookmarks call', async () => {
  install()
  mount()
  expect(screen.getAllByRole('tab').map((t) => t.getAttribute('data-view-btn'))).toEqual(['screenshots', 'loot'])
  expect(screen.queryByRole('tab', { name: /Bookmarks/ })).toBeNull()
  await waitFor(() => expect(screen.getByTestId('tab-count-screenshots')).toBeTruthy())
  expect(bookmarksList).not.toHaveBeenCalled()
})

it('moves between the two pages by click and by arrow key', async () => {
  install()
  mount('loot')
  fireEvent.click(screen.getByRole('tab', { name: /Screens/ }))
  expect(onNavigate).toHaveBeenCalledWith('screenshots')
  fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'ArrowRight' })
  expect(onNavigate).toHaveBeenLastCalledWith('screenshots')
  fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'ArrowLeft' })
  expect(onNavigate).toHaveBeenLastCalledWith('screenshots')
})

it('shows no count for a read that failed, rather than zero', async () => {
  install()
  window.redlog.events.count = vi.fn(async () => { throw new Error('boom') })
  mount()
  await waitFor(() => expect(window.redlog.events.count).toHaveBeenCalled())
  expect(screen.queryByTestId('tab-count-screenshots')).toBeNull()
})

// §26: the heading and its tabs say what the page is; the hint that repeated
// them is gone. Adding a file and exporting are in the title strip.
it('carries no explanatory hint under the heading', () => {
  install()
  mount()
  expect(screen.queryByText(/Screenshots, loot and bookmarks/)).toBeNull()
  const header = screen.getByTestId('evidence-header')
  expect(header.querySelector('h1 + p')).toBeNull()
})
