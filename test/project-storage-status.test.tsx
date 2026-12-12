// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectStorageStatus } from '../src/renderer/src/components/ProjectStorageStatus'
import { I18nProvider } from '../src/renderer/src/i18n'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('only warns on low capacity and refreshes on return', async () => {
  const availableBytes = vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(1024 ** 3)
  vi.stubGlobal('redlog', { project: { availableBytes } })
  render(<I18nProvider><ProjectStorageStatus /></I18nProvider>)
  expect((await screen.findByRole('alert')).textContent).toContain('0 B')
  act(() => { window.dispatchEvent(new Event('focus')) })
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(availableBytes).toHaveBeenCalledTimes(2)
})

it('does not claim full capacity or no space on a failed read', async () => {
  vi.stubGlobal('redlog', { project: { availableBytes: async () => { throw Error('Unavailable') } } })
  render(<I18nProvider><ProjectStorageStatus /></I18nProvider>)
  expect((await screen.findByRole('status')).textContent).toContain('could not be read')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('rechecks a visible window, skips duplicate reads, and stops on unmount', async () => {
  vi.useFakeTimers()
  let finish!: (value: number) => void
  const availableBytes = vi.fn().mockReturnValueOnce(new Promise<number>(resolve => { finish = resolve }))
    .mockResolvedValueOnce(2 ** 30)
  vi.stubGlobal('redlog', { project: { availableBytes } })
  const view = render(<I18nProvider><ProjectStorageStatus /></I18nProvider>)
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(availableBytes).toHaveBeenCalledTimes(1)
  await act(async () => finish(0))
  expect(screen.getByRole('alert')).toBeTruthy()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(availableBytes).toHaveBeenCalledTimes(1)
  hidden.mockReturnValue(false)
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(screen.queryByRole('alert')).toBeNull()
  view.unmount()
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(availableBytes).toHaveBeenCalledTimes(2)
})
