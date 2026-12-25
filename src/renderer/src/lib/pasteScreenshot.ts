// A2: ⌘V / Ctrl+V on the Screenshots or Evidence page stores the clipboard's
// image as a screenshot of this project. Main reads the clipboard itself and
// writes, hashes and records the file; the page only says when to.
import { useEffect, type RefObject } from 'react'
import { toast } from '../components/Toast'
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

/** Stores the clipboard image, and says what happened. */
async function pasteScreenshotWithFeedback(t: Translate): Promise<boolean> {
  try {
    const reply = await window.redlog.screenshot.paste()
    if (reply.ok) { toast(t('screenshots.pasted'), 'success'); return true }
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
