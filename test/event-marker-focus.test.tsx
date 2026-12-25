// @vitest-environment jsdom
//
// t16j polish: ⌘⇧M takes focus to the marker's title, and gives it back when
// the row closes — saved or dismissed with Escape — so the next keystroke
// lands where the operator was typing.

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))
vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))

import EventMarker from '../src/renderer/src/components/EventMarker'

const create = vi.fn()
beforeEach(() => {
  create.mockReset().mockResolvedValue({ id: 'm1' })
  ;(window as unknown as { redlog: unknown }).redlog = {
    cdp: { getTab: vi.fn().mockResolvedValue(null) },
    targetContext: { get: async () => null, set: async () => ({ ok: true, target: null }), onChange: () => () => {} },
    marker: { create },
    screenshot: { capture: vi.fn() }
  }
})
afterEach(cleanup)

function Page(): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <textarea data-testid="terminal-input" onKeyDown={(e) => { if (e.key === 'M' && e.metaKey) setOpen(true) }} />
      <button data-testid="elsewhere">elsewhere</button>
      {open && <EventMarker onClose={() => setOpen(false)} />}
    </div>
  )
}

// The row hands focus back in a passive effect's cleanup, which React runs
// after the commit that removes the row. `waitFor` resolves on that commit, so
// on a loaded runner the next line could read focus before the cleanup ran
// (failed on macOS CI in two PRs: activeElement was <body>). Flush pending
// effects before reading focus.
async function closed(): Promise<void> {
  await waitFor(() => expect(screen.queryByTestId('mark-line')).toBeNull())
  await act(async () => {})
}

const title = (): HTMLInputElement => screen.getByPlaceholderText('marker.placeholder') as HTMLInputElement

describe('the marker row and focus', () => {
  it('returns focus to the field it was opened from, after Escape', async () => {
    render(<Page />)
    const term = screen.getByTestId('terminal-input')
    term.focus()
    fireEvent.keyDown(term, { key: 'M', metaKey: true })
    await waitFor(() => expect(document.activeElement).toBe(title()))
    fireEvent.keyDown(title(), { key: 'Escape' })
    await closed()
    expect(document.activeElement).toBe(term)
  })

  it('returns focus after a save', async () => {
    render(<Page />)
    const term = screen.getByTestId('terminal-input')
    term.focus()
    fireEvent.keyDown(term, { key: 'M', metaKey: true })
    await waitFor(() => expect(document.activeElement).toBe(title()))
    fireEvent.change(title(), { target: { value: 'got a shell' } })
    fireEvent.keyDown(title(), { key: 'Enter' })
    await closed()
    expect(create).toHaveBeenCalled()
    expect(document.activeElement).toBe(term)
  })

  it('leaves focus where the operator moved it before the row closed', async () => {
    render(<Page />)
    const term = screen.getByTestId('terminal-input')
    term.focus()
    fireEvent.keyDown(term, { key: 'M', metaKey: true })
    await waitFor(() => expect(document.activeElement).toBe(title()))
    const other = screen.getByTestId('elsewhere')
    other.focus()
    // The owner closes the row while focus is elsewhere.
    fireEvent.keyDown(title(), { key: 'Escape' })
    await closed()
    expect(document.activeElement).toBe(other)
  })
})
