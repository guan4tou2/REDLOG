// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ErrorBoundary } from '../src/renderer/src/components/ErrorBoundary'
import { I18nProvider } from '../src/renderer/src/i18n'

const project = 'Example Project'
const message = `Could not open '/Users/Jane Example/${project}/settings.json' ${'x'.repeat(1000)}`

function FailedView(): never {
  throw new Error(message)
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps diagnostics local, copies only the preview, and opens a blank issue form', async () => {
  const openExternal = vi.fn().mockResolvedValue({ ok: true })
  const writeText = vi.fn().mockResolvedValue(true)
  vi.stubGlobal('redlog', { platform: 'darwin', app: { openExternal }, clipboard: { writeText } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  localStorage.setItem('redlog-locale', 'en')

  const { container } = render(
    <I18nProvider>
      <ErrorBoundary label="Settings"><FailedView /></ErrorBoundary>
    </I18nProvider>
  )

  expect(container.textContent).not.toContain(message)
  expect(screen.queryByRole('button', { name: 'Copy diagnostics' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Open GitHub issue form' })).toBeNull()
  expect(writeText).not.toHaveBeenCalled()
  expect(openExternal).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Diagnostics' }))
  const preview = screen.getByRole('region', { name: 'Diagnostics' })
  expect(preview.tabIndex).toBe(0)
  expect(preview.textContent).toContain('View: settings')
  expect(preview.textContent).not.toMatch(/settings\.json|Could not open|xxxx/)
  expect(preview.textContent).not.toContain('Jane Example')
  expect(preview.textContent).not.toContain(project)
  expect(writeText).not.toHaveBeenCalled()
  expect(openExternal).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Open GitHub issue form' }))
  expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/guan4tou2/REDLOG/issues/new')
  expect(writeText).not.toHaveBeenCalled()

  const copy = screen.getByRole('button', { name: 'Copy diagnostics' }) as HTMLButtonElement
  await waitFor(() => expect(copy.disabled).toBe(false))
  fireEvent.click(copy)
  expect(writeText).toHaveBeenCalledExactlyOnceWith(preview.textContent)
  await waitFor(() => expect(copy.disabled).toBe(false))
})

it('keeps failed actions local, ignores repeated clicks, and clears only the resolved error', async () => {
  const openExternal = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({ ok: true })
  const writeText = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  vi.stubGlobal('redlog', { platform: 'linux', app: { openExternal }, clipboard: { writeText } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  render(<I18nProvider><ErrorBoundary><FailedView /></ErrorBoundary></I18nProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Diagnostics' }))
  const copy = screen.getByRole('button', { name: 'Copy diagnostics' })
  const issue = screen.getByRole('button', { name: 'Open GitHub issue form' })
  fireEvent.click(copy)
  fireEvent.click(copy)
  expect(await screen.findByText('Could not copy to the clipboard')).toBeTruthy()
  expect(writeText).toHaveBeenCalledTimes(1)
  fireEvent.click(issue)
  expect(await screen.findByText('Could not open the GitHub issue form.')).toBeTruthy()
  fireEvent.click(copy)
  await waitFor(() => expect(screen.queryByText('Could not copy to the clipboard')).toBeNull())
  expect(screen.getByText('Could not open the GitHub issue form.')).toBeTruthy()
  fireEvent.click(issue)
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(screen.getByRole('region').textContent).toBe(writeText.mock.calls[1][0])
})
