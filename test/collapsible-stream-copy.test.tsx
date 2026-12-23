// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CollapsibleStream, HttpDetail } from '../src/renderer/src/components/HttpDetail'
import { ToastContainer } from '../src/renderer/src/components/Toast'
import { I18nProvider } from '../src/renderer/src/i18n'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

// The renderer is denied navigator.clipboard (main/index.ts), so the only
// honest copy is the bridge's, and a copy button must say when it failed.
const BIG = 'x'.repeat(5000) // the copy control only exists past the inline preview

function mount(writeText: (text: string) => Promise<boolean>): void {
  ;(window as unknown as { redlog: unknown }).redlog = { clipboard: { writeText } }
  render(<I18nProvider><CollapsibleStream label="stdout" content={BIG} accent="emerald" startOpen /><ToastContainer /></I18nProvider>)
}

describe('copying a stream', () => {
  const copy = (): HTMLElement => screen.getAllByText(/Copy full/i)[0]

  beforeEach(() => {
    // jsdom has no clipboard; if the component reached for it the test would throw.
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('writes through the bridge and says it copied', async () => {
    const write = vi.fn(async () => true)
    mount(write)
    fireEvent.click(copy())
    await waitFor(() => expect(write).toHaveBeenCalledWith(BIG))
    expect(await screen.findByText('Copied to clipboard')).toBeTruthy()
  })

  it('says so when the clipboard refused the write, and does not show "copied"', async () => {
    mount(vi.fn(async () => false))
    fireEvent.click(copy())
    expect(await screen.findByText('Could not copy to clipboard')).toBeTruthy()
    expect(screen.queryByText('Copied to clipboard')).toBeNull()
  })
})

describe('the stream header', () => {
  // The copy control was a `role="button"` span inside the toggle button: one
  // control to a screen reader, two stops to a keyboard (#153).
  it('is two sibling buttons, neither inside the other', () => {
    mount(vi.fn(async () => true))
    const copy = screen.getByRole('button', { name: /Copy full/i })
    const toggle = screen.getByRole('button', { name: /stdout/i })
    expect(copy.tagName).toBe('BUTTON')
    expect(copy.parentElement?.closest('button')).toBeNull()
    expect(toggle.querySelector('button, [role="button"]')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('copies without folding the stream, and folds without copying', async () => {
    const write = vi.fn(async () => true)
    mount(write)
    const toggle = screen.getByRole('button', { name: /stdout/i })
    fireEvent.click(screen.getByRole('button', { name: /Copy full/i }))
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(write).toHaveBeenCalledTimes(1)
  })
})

describe('copying an HTTP start line and headers', () => {
  it.each([
    ['300 total, showing 250', '250 of 300 headers recorded'],
    ['unparseable', 'Not all headers were recorded']
  ])('shows the warning for %s and omits it and the marker from the copy', async (marker, warning) => {
    const writeText = vi.fn(async () => true)
    ;(window as unknown as { redlog: unknown }).redlog = { clipboard: { writeText } }
    const data = {
      subtype: 'http_response', status: 201, http_version: 'HTTP/1.1',
      response_headers: [
        ['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2'],
        ['X-Multiline', 'first\nsecond'], ['x-ReDlOg-TrUnCaTeD', marker]
      ]
    }
    const { container } = render(<I18nProvider><HttpDetail data={data} eventId="e" projectId="p" /></I18nProvider>)
    expect(screen.getByText(warning)).toBeTruthy()
    expect(container.textContent).not.toMatch(/x-redlog-truncated/i)
    const value = screen.getByText('first second')
    expect(value.textContent).toBe('first\nsecond')
    expect(value.parentElement?.classList.contains('whitespace-pre-wrap')).toBe(true)
    fireEvent.click(screen.getByTitle('Copy start line and headers'))
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(
      'HTTP/1.1 201\nSet-Cookie: a=1\nSet-Cookie: b=2\nX-Multiline: first\nsecond'
    ))
  })
})
