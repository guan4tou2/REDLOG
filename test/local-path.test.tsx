// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
  fireEvent.click(copy)
  expect((await screen.findByRole('alert')).textContent).toBe('common.copyFailed')
  fireEvent.click(copy)
  expect((await screen.findByRole('status')).textContent).toBe('toast.copied')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(writeText).toHaveBeenLastCalledWith(path)
  expect(submit).not.toHaveBeenCalled()
})
