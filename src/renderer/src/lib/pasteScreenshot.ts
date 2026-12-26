// A2: ⌘V / Ctrl+V on the Screenshots or Evidence page stores the clipboard's
// image as a screenshot of this project. Main reads the clipboard itself and
// writes, hashes and records the file; the page only says when to.
import { useEffect, type RefObject } from 'react'
import { toast, toastUndo } from '../components/Toast'
import { isProjectReadOnly } from './shellStore'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** A paste meant for a text field is the field's. */
function editable(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null
  return !!el?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}

/** Whether the paste carries an image the system clipboard can give main. */
function clipboardHasImage(data: DataTransfer | null): boolean {
  if (!data) return false
  return [...data.items].some((item) => item.kind === 'file' && item.type.startsWith('image/'))
}

/** Undo of a paste main is still holding. Main decides: past its window the
 *  image is already saved, and the token is refused. */
async function undoPaste(token: string, t: Translate): Promise<void> {
  try {
    const reply = await window.redlog.screenshot.discardPaste(token)
    toast(reply.ok ? t('screenshots.pasteUndone') : t('screenshots.pasteUndoLate'), 'info')
  } catch (err) {
    toast(t('screenshots.pasteUndoLate'), { type: 'error', detail: err instanceof Error ? err.message : String(err) })
  }
}

/** Hands the clipboard image to main, and says what happened. C3.4: main
 *  holds it for `undoMs` before writing it; the toast's Undo takes it back.
 *  The timer is main's: this toast only shows the window. */
async function pasteScreenshotWithFeedback(t: Translate): Promise<boolean> {
  try {
    const reply = await window.redlog.screenshot.paste()
    if (reply.ok) {
      const token = reply.token
      // Saved at once (an image over the waiting cap): nothing to take back.
      if (!token || reply.undoMs <= 0) { toast(t('screenshots.pastedSaved'), 'success'); return true }
      toastUndo(t('screenshots.pasted'), () => { void undoPaste(token, t) }, { type: 'info', duration: reply.undoMs })
      return true
    }
    toast(t('screenshots.pasteFailed'), { type: reply.reason === 'failed' ? 'error' : 'warning', why: t(`screenshots.pasteWhy.${reply.reason}`) })
  } catch (err) {
    toast(t('screenshots.pasteFailed'), { type: 'error', detail: err instanceof Error ? err.message : String(err) })
  }
  return false
}

/** Listens for a paste while `root` is on screen (a page kept mounted behind
 *  another is `hidden`, and must not take it). */
export function usePasteScreenshot(root: RefObject<HTMLElement | null>, t: Translate): void {
  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      const el = root.current
      if (!el || el.closest('[hidden]') || editable(e.target) || !clipboardHasImage(e.clipboardData)) return
      e.preventDefault()
      // Read-only stores nothing (spec §10.2); it says so instead.
      if (isProjectReadOnly()) { toast(t('shell.readOnlyBlocked'), 'info'); return }
      void pasteScreenshotWithFeedback(t)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [root, t])
}
