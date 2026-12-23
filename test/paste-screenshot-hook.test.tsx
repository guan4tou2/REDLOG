// @vitest-environment jsdom
//
// A2: the page takes a paste that carries an image, and only when it is on
// screen and the paste was not meant for a text field.
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { usePasteScreenshot } from '../src/renderer/src/lib/pasteScreenshot'

vi.mock('../src/renderer/src/components/Toast', () => ({ toast: vi.fn() }))
const t = (k: string): string => k
afterEach(cleanup)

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
  const pasteIpc = vi.fn(async () => ({ ok: true, filePath: '/p/s.jpg' }))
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
