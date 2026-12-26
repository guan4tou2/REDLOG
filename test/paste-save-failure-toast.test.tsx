// @vitest-environment jsdom
//
// Follow-up to #424 (C3.4). After a paste's Undo window the page asks capture
// health once whether main saved it; a paste failure newer than the paste is
// one error toast. The user had seen "Image pasted".
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { useRef } from 'react'

const toasts = vi.hoisted(() => ({ toast: vi.fn(), toastUndo: vi.fn() }))
vi.mock('../src/renderer/src/components/Toast', () => toasts)

type Health = { status: 'ok' | 'unknown'; lastOkAt: number | null; health: { sources: Array<{ id: string; lastError?: { at: number; message: string; kind?: string } }> } | null }
const store = vi.hoisted(() => ({
  state: { status: 'ok', lastOkAt: null, health: null } as Health,
  listeners: new Set<() => void>(),
  acquired: 0,
  released: 0
}))
vi.mock('../src/renderer/src/lib/captureHealthStore', () => ({
  getCaptureHealth: () => store.state,
  listenCaptureHealth: (cb: () => void) => { store.listeners.add(cb); return () => { store.listeners.delete(cb) } },
  acquireCaptureHealth: () => { store.acquired++; return () => { store.released++ } }
}))

const { usePasteScreenshot } = await import('../src/renderer/src/lib/pasteScreenshot')
const t = (k: string): string => k

function Page(): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  usePasteScreenshot(root, t)
  return <div ref={root} />
}
function paste(): void {
  const e = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'clipboardData', { value: { items: [{ kind: 'file', type: 'image/png' }] } })
  document.body.dispatchEvent(e)
}
/** A read lands: the store says so to its listeners. */
function read(lastError?: { at: number; message: string; kind?: string }): void {
  store.state = { status: 'ok', lastOkAt: Date.now(), health: { sources: [{ id: 'screenshot', ...(lastError ? { lastError } : {}) }] } }
  for (const l of [...store.listeners]) l()
}

beforeEach(() => {
  vi.useFakeTimers()
  store.state = { status: 'ok', lastOkAt: null, health: null }
  store.listeners.clear(); store.acquired = 0; store.released = 0
  ;(window as any).redlog = { screenshot: { paste: vi.fn(async () => ({ ok: true, token: 'tok', undoMs: 5000 })), discardPaste: vi.fn() } }
})
afterEach(() => { cleanup(); vi.useRealTimers(); toasts.toast.mockReset(); toasts.toastUndo.mockReset() })

it('one error toast when the health read after the window holds a paste failure', async () => {
  render(<Page />)
  const pastedAt = Date.now()
  paste()
  await vi.advanceTimersByTimeAsync(0)
  expect(toasts.toastUndo).toHaveBeenCalledOnce()
  // Nothing is asked inside the window.
  await vi.advanceTimersByTimeAsync(5000)
  expect(store.acquired).toBe(0)
  await vi.advanceTimersByTimeAsync(1000)
  expect(store.acquired).toBe(1)
  read({ at: pastedAt + 5000, message: 'A pasted screenshot was not saved: disk full', kind: 'paste' })
  expect(toasts.toast).toHaveBeenCalledOnce()
  expect(toasts.toast).toHaveBeenCalledWith('screenshots.pasteSaveFailed', { type: 'error', detail: 'A pasted screenshot was not saved: disk full' })
  // Done with it: the reader and the listener are gone.
  expect(store.released).toBe(1)
  expect(store.listeners.size).toBe(0)
})

it('no toast when the read after the window holds no paste failure, or an older or other one', async () => {
  render(<Page />)
  paste()
  await vi.advanceTimersByTimeAsync(6000)
  read({ at: Date.now(), message: 'Screen Recording permission is not granted', kind: undefined })
  await vi.advanceTimersByTimeAsync(0)
  paste()
  await vi.advanceTimersByTimeAsync(6000)
  read({ at: 1, message: 'old', kind: 'paste' })
  paste()
  await vi.advanceTimersByTimeAsync(6000)
  read()
  expect(toasts.toast).not.toHaveBeenCalled()
  expect(store.released).toBe(3)
})

it('a read from before the window closed does not decide; the next one does', async () => {
  render(<Page />)
  const pastedAt = Date.now()
  paste()
  await vi.advanceTimersByTimeAsync(6000)
  store.state = { status: 'ok', lastOkAt: pastedAt + 1000, health: { sources: [{ id: 'screenshot' }] } }
  for (const l of [...store.listeners]) l()
  expect(store.listeners.size).toBe(1)
  read({ at: pastedAt + 5000, message: 'x', kind: 'paste' })
  expect(toasts.toast).toHaveBeenCalledOnce()
})

it('two pastes waiting on one failure say it once', async () => {
  render(<Page />)
  const pastedAt = Date.now()
  paste()
  paste()
  await vi.advanceTimersByTimeAsync(6000)
  expect(store.listeners.size).toBe(2)
  read({ at: pastedAt + 5000, message: 'x', kind: 'paste' })
  expect(toasts.toast).toHaveBeenCalledOnce()
})

it('gives up after 30 seconds without a read', async () => {
  render(<Page />)
  paste()
  await vi.advanceTimersByTimeAsync(6000)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(store.listeners.size).toBe(0)
  expect(store.released).toBe(1)
  expect(toasts.toast).not.toHaveBeenCalled()
})
