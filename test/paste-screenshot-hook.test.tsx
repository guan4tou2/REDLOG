// @vitest-environment jsdom
//
// A2: the page takes a paste that carries an image, and only when it is on
// screen and the paste was not meant for a text field.
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { usePasteScreenshot } from '../src/renderer/src/lib/pasteScreenshot'

const toasts = vi.hoisted(() => ({ toast: vi.fn(), toastUndo: vi.fn() }))
vi.mock('../src/renderer/src/components/Toast', () => toasts)
const t = (k: string): string => k
afterEach(() => { cleanup(); toasts.toast.mockReset(); toasts.toastUndo.mockReset() })

function Page({ hidden = false }: { hidden?: boolean }): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  usePasteScreenshot(root, t)
  return <div hidden={hidden}><div ref={root}><input data-testid="field" /></div></div>
}
function paste(target: EventTarget, type = 'image/png'): Event {
  const e = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'clipboardData', { value: { items: [{ kind: 'file', type }] } })
  target.dispatchEvent(e)
  return e
}

it('stores an image pasted on the page, and leaves text and fields alone', async () => {
  const pasteIpc = vi.fn(async () => ({ ok: true, token: 'tok-1', undoMs: 5000 }))
  ;(window as any).redlog = { screenshot: { paste: pasteIpc } }
  const view = render(<Page />)
  expect(paste(document.body).defaultPrevented).toBe(true)
  expect(pasteIpc).toHaveBeenCalledOnce()
  expect(paste(document.body, 'text/plain').defaultPrevented).toBe(false)
  expect(paste(view.getByTestId('field')).defaultPrevented).toBe(false)
  expect(pasteIpc).toHaveBeenCalledOnce()
})

it('does nothing while the page is kept mounted behind another', () => {
  const pasteIpc = vi.fn()
  ;(window as any).redlog = { screenshot: { paste: pasteIpc } }
  render(<Page hidden />)
  expect(paste(document.body).defaultPrevented).toBe(false)
  expect(pasteIpc).not.toHaveBeenCalled()
})

// C3.4: main holds the image and runs the window; the toast shows it, and its
// Undo hands the token back. Main says whether it was still in time.
it('offers Undo for as long as main holds the paste, and hands main the token', async () => {
  const discardPaste = vi.fn(async () => ({ ok: true }))
  ;(window as any).redlog = { screenshot: { paste: vi.fn(async () => ({ ok: true, token: 'tok-1', undoMs: 5000 })), discardPaste } }
  render(<Page />)
  paste(document.body)
  await waitFor(() => expect(toasts.toastUndo).toHaveBeenCalledOnce())
  const [message, onUndo, opts] = toasts.toastUndo.mock.calls[0]
  expect(message).toBe('screenshots.pasted')
  expect(opts).toMatchObject({ duration: 5000 })
  expect(discardPaste).not.toHaveBeenCalled()
  onUndo()
  await waitFor(() => expect(toasts.toast).toHaveBeenCalledWith('screenshots.pasteUndone', 'info'))
  expect(discardPaste).toHaveBeenCalledWith('tok-1')
})

it('says the image is already saved when main refuses a late Undo', async () => {
  ;(window as any).redlog = { screenshot: { paste: vi.fn(async () => ({ ok: true, token: 'tok-2', undoMs: 5000 })), discardPaste: vi.fn(async () => ({ ok: false, reason: 'unknown' })) } }
  render(<Page />)
  paste(document.body)
  await waitFor(() => expect(toasts.toastUndo).toHaveBeenCalledOnce())
  toasts.toastUndo.mock.calls[0][1]()
  await waitFor(() => expect(toasts.toast).toHaveBeenCalledWith('screenshots.pasteUndoLate', 'info'))
})

it('says the image is saved, with no Undo, when main saved it at once', async () => {
  ;(window as any).redlog = { screenshot: { paste: vi.fn(async () => ({ ok: true, undoMs: 0 })), discardPaste: vi.fn() } }
  render(<Page />)
  paste(document.body)
  await waitFor(() => expect(toasts.toast).toHaveBeenCalledWith('screenshots.pastedSaved', 'success'))
  expect(toasts.toastUndo).not.toHaveBeenCalled()
})
