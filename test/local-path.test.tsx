// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalPath } from '../src/renderer/src/components/LocalPath'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('hides paths by default and retries an explicit copy without submitting the parent form', async () => {
  const writeText = vi.fn().mockRejectedValueOnce(Error('failed')).mockResolvedValue(true)
  vi.stubGlobal('redlog', { clipboard: { writeText } })
  const path = '/local/' + '測試'.repeat(100)
  const submit = vi.fn()
  render(<form onSubmit={submit}><LocalPath path={path} t={key => key} /></form>)
  const summary = screen.getByText('localPath.show')
  expect(summary.closest('details')?.open).toBe(false)
  fireEvent.click(summary)
  expect(writeText).not.toHaveBeenCalled()
  const copy = screen.getByRole('button', { name: 'localPath.copy' })
  copy.focus()
  fireEvent.click(copy)
  summary.focus()
  expect((await screen.findByRole('alert')).textContent).toBe('common.copyFailed')
  expect(document.activeElement).toBe(summary)
  fireEvent.click(copy)
  expect((await screen.findByRole('status')).textContent).toBe('toast.copied')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(writeText).toHaveBeenLastCalledWith(path)
  expect(submit).not.toHaveBeenCalled()
})

it('ignores a late clipboard failure after closing and reopening the disclosure', async () => {
  let finish!: (ok: boolean) => void
  const late = new Promise<boolean>(resolve => { finish = resolve })
  const writeText = vi.fn().mockReturnValueOnce(late).mockResolvedValue(true)
  vi.stubGlobal('redlog', { clipboard: { writeText } })
  render(<LocalPath path="/example" t={key => key} />)
  const summary = screen.getByText('localPath.show')
  fireEvent.click(summary)
  const copy = screen.getByRole('button')
  fireEvent.click(copy)
  expect(copy.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(copy)
  expect(writeText).toHaveBeenCalledTimes(1)
  fireEvent.click(summary)
  await waitFor(() => expect(copy.getAttribute('aria-disabled')).toBe('false'))
  fireEvent.click(summary)
  fireEvent.click(copy)
  await screen.findByRole('status')
  await act(async () => { finish(false); await late })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe('toast.copied')
})
