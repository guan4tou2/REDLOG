// @vitest-environment jsdom
//
// #175 item 1: the first-run page says the screenshot permission is missing
// before the first ⌘⇧2 does, and offers the pane. It never blocks.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../src/renderer/src/i18n'
import { ScreenRecordingNotice } from '../src/renderer/src/components/ScreenRecordingNotice'
import type { RuntimePreflight } from '../src/preload/api-contract'

const PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
const openPrerequisiteFix = vi.fn()
beforeEach(() => {
  window.localStorage.setItem('redlog-locale', 'en')
  openPrerequisiteFix.mockReset().mockResolvedValue({ ok: true })
  ;(window as unknown as { redlog: unknown }).redlog = { capture: { openPrerequisiteFix } }
})
afterEach(cleanup)

const pre = (platform: string, screenRecording?: RuntimePreflight['screenRecording']): RuntimePreflight =>
  ({ platform, shell: null, checks: [], screenRecording })
const mount = (p: RuntimePreflight | null): void => { render(<I18nProvider><ScreenRecordingNotice preflight={p} /></I18nProvider>) }

describe('the screen-recording notice', () => {
  it('says what a denied permission does, and opens the one pane', async () => {
    mount(pre('darwin', { id: 'screen-recording', state: 'missing', fix: { kind: 'open', url: PANE } }))
    const note = screen.getByTestId('first-run-screen-recording')
    expect(note.textContent).toContain('only the wallpaper')
    expect(note.textContent).toContain('quit and reopen')
    expect(note.querySelector('[role="alert"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open System Settings' }))
    await waitFor(() => expect(openPrerequisiteFix).toHaveBeenCalledWith(PANE))
  })

  it('says where to go by hand when the pane does not open', async () => {
    openPrerequisiteFix.mockResolvedValue({ ok: false })
    mount(pre('darwin', { id: 'screen-recording', state: 'missing', fix: { kind: 'open', url: PANE } }))
    fireEvent.click(screen.getByRole('button', { name: 'Open System Settings' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Privacy & Security')
  })

  it('on macOS before the first ask, says the first screenshot will ask', () => {
    mount(pre('darwin', { id: 'screen-recording', state: 'unknown' }))
    expect(screen.getByTestId('first-run-screen-recording-ask')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it.each([
    ['granted on macOS', pre('darwin', { id: 'screen-recording', state: 'granted' })],
    ['the Wayland portal', pre('linux', { id: 'screen-recording', state: 'unknown' })],
    ['Windows', pre('win32', { id: 'screen-recording', state: 'not-applicable' })],
    ['an older main without the field', pre('darwin')],
    ['no preflight yet', null]
  ])('says nothing for %s', (_label, p) => {
    const { container } = render(<I18nProvider><ScreenRecordingNotice preflight={p} /></I18nProvider>)
    expect(container.textContent).toBe('')
  })
})
