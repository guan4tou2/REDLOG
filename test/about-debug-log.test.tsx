// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { act, render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import AboutPage from '../src/renderer/src/components/settings/AboutPage'

const t = (key: string): string => key

function draw(initial: boolean, failFirst = false) {
  const state = { enabled: initial, path: '/home/u/.redlog/debug.log' }
  const debug = {
    status: vi.fn(async () => {
      if (failFirst) { failFirst = false; throw Error('denied') }
      return { ...state }
    }),
    set: vi.fn(async (on: boolean) => { state.enabled = on; return { ...state } }),
    reveal: vi.fn(async () => {})
  }
  ;(window as unknown as { redlog: unknown }).redlog = { debug, app: { checkForUpdates: vi.fn(), updateStatus: vi.fn(() => new Promise(() => {})), onUpdateStatus: vi.fn(() => () => {}) } }
  ;(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = 'test'
  render(<AboutPage t={t} />)
  return debug
}

afterEach(() => cleanup())

describe('settings: debug log switch', () => {
  it('never reports a read failure as disabled and retries without writing', async () => {
    const debug = draw(true, true)
    expect(await screen.findByText('preferences.logReadFailed')).toBeTruthy()
    expect(screen.queryByTestId('debug-log-toggle')).toBeNull()
    fireEvent.click(screen.getByText('common.retry'))
    expect((await screen.findByTestId('debug-log-toggle') as HTMLInputElement).checked).toBe(true)
    expect(debug.set).not.toHaveBeenCalled()
  })

  it('reports a rejected change and allows independent retries for showing the folder', async () => {
    const debug = draw(true)
    debug.set.mockResolvedValueOnce({ enabled: true, path: '/demo' })
    debug.reveal.mockRejectedValueOnce(new Error('private filename'))
    const toggle = await screen.findByTestId('debug-log-toggle') as HTMLInputElement
    fireEvent.click(toggle)
    expect(await screen.findByText('preferences.saveFailed')).toBeTruthy()
    expect(toggle.checked).toBe(true)
    fireEvent.click(screen.getByText('localPath.show'))
    fireEvent.click(screen.getByText('settings.debugLogReveal'))
    expect(await screen.findByText('preferences.folderFailed')).toBeTruthy()
    expect(screen.queryByText('private filename')).toBeNull()
    fireEvent.click(screen.getByText('settings.debugLogReveal'))
    await waitFor(() => expect(screen.queryByText('preferences.folderFailed')).toBeNull())
    expect(screen.getByText('preferences.saveFailed')).toBeTruthy()
    fireEvent.click(toggle)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('keeps focus and opens the folder only once while waiting', async () => {
    const debug = draw(true)
    let finish!: () => void
    debug.reveal.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    fireEvent.click(await screen.findByText('localPath.show'))
    const button = screen.getByText('settings.debugLogReveal')
    button.focus()
    fireEvent.click(button)
    fireEvent.click(button)
    expect(debug.reveal).toHaveBeenCalledTimes(1)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(button)
    await act(async () => finish())
    expect(button.getAttribute('aria-disabled')).not.toBe('true')
    expect(document.activeElement).toBe(button)
  })

  it('ignores a late folder error after the log location changes', async () => {
    const debug = draw(true)
    let fail!: () => void
    debug.reveal.mockImplementationOnce(() => new Promise<void>((_, reject) => {
      fail = () => reject(Error('old folder'))
    }))
    fireEvent.click(await screen.findByText('localPath.show'))
    fireEvent.click(screen.getByText('settings.debugLogReveal'))
    debug.set.mockResolvedValueOnce({ enabled: false, path: '/new/debug.log' })
    fireEvent.click(screen.getByTestId('debug-log-toggle'))
    await screen.findByText('/new/debug.log')
    await act(async () => fail())
    fireEvent.click(screen.getByText('localPath.show'))
    expect(screen.queryByText('preferences.folderFailed')).toBeNull()
  })

  it('shows the current state and the file path', async () => {
    draw(true)
    const toggle = (await screen.findByTestId('debug-log-toggle')) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    expect(screen.getByTestId('debug-log-path').textContent).toBe('/home/u/.redlog/debug.log')
  })

  it('turns the log on and reflects what main reports back', async () => {
    const debug = draw(false)
    const toggle = (await screen.findByTestId('debug-log-toggle')) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.checked).toBe(true))
    expect(debug.set).toHaveBeenCalledWith(true)
  })

  it('flips at once, before main has answered', async () => {
    const debug = draw(false)
    debug.set.mockImplementation(() => new Promise(() => {})) // never answers
    const toggle = (await screen.findByTestId('debug-log-toggle')) as HTMLInputElement
    fireEvent.click(toggle)
    expect(toggle.checked).toBe(true)
  })

  it('goes back to what main reports when switching fails', async () => {
    const debug = draw(false)
    debug.set.mockRejectedValueOnce(new Error('disk full'))
    const toggle = (await screen.findByTestId('debug-log-toggle')) as HTMLInputElement
    fireEvent.click(toggle)
    await waitFor(() => expect(debug.status.mock.calls.length).toBeGreaterThan(1))
    await waitFor(() => expect(toggle.checked).toBe(false))
  })

  it('reveals the file on request', async () => {
    const debug = draw(false)
    fireEvent.click(await screen.findByText('localPath.show'))
    fireEvent.click(await screen.findByText('settings.debugLogReveal'))
    expect(debug.reveal).toHaveBeenCalled()
  })
})
