// @vitest-environment jsdom
//
// t16j polish: Copy answers in place — a check in the safe colour for 1.5 s,
// announced, without the button changing width.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../src/renderer/src/i18n'
import { CopyButton } from '../src/renderer/src/components/CopyButton'

vi.mock('../src/renderer/src/lib/clipboard', () => ({ writeClipboard: vi.fn(async () => true) }))

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('CopyButton', () => {
  it('shows a check in place for 1.5 s, then its label again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<I18nProvider><CopyButton text="echo hi" label="Copy line" /></I18nProvider>)
    const button = screen.getByRole('button', { name: 'Copy line' })
    const live = button.querySelector('[aria-live="polite"]')!
    expect(live).toBeTruthy()
    // The width of the other state is reserved from the start.
    expect(live.getAttribute('data-reserve')).toMatch(/Copied|已複製/)
    fireEvent.click(button)
    const done = await screen.findByTestId('copy-confirmed')
    expect(done.className).toContain('text-redlog-safe')
    expect(done.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(button.textContent).not.toContain('✓')
    expect(live.getAttribute('data-reserve')).toContain('Copy line')
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(screen.queryByTestId('copy-confirmed')).toBeNull()
    expect(button.textContent).toBe('Copy line')
  })
})
