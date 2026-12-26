// A2: ⌘V / Ctrl+V on the Screenshots or Evidence page stores the clipboard's
// image as a screenshot of this project. Main reads the clipboard itself and
// writes, hashes and records the file; the page only says when to.
import { useEffect, type RefObject } from 'react'
import { toast, toastUndo } from '../components/Toast'
import { acquireCaptureHealth, getCaptureHealth, listenCaptureHealth } from './captureHealthStore'
import { isProjectReadOnly } from './shellStore'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** How long after the Undo window the page asks capture health whether the
 *  paste was saved, and how long it waits for an answer. */
const SAVE_CHECK_MARGIN_MS = 1000
const SAVE_CHECK_GIVE_UP_MS = 30_000

/** After a paste's Undo window: one fresh capture-health read, and an error
 *  toast if it holds this paste's save failure (`ref`, from main's reply).
 *  The user saw "Image pasted"; a save that failed later must not stay only in
 *  the status bar. No new channel: the store reads `capture.health()` as every
 *  reader does. The toast is the i18n string and a known cause by name, never
 *  the failure's own text, which can hold OS errors and paths. Returns the
 *  cancel, which the page calls when it goes (a project switch remounts it). */
function watchPasteSave(ref: string, waitMs: number, t: Translate): () => void {
  const checkAfter = Date.now() + waitMs
  let release: (() => void) | null = null
  let giveUp: ReturnType<typeof setTimeout> | null = null
  let stop: (() => void) | null = null
  const done = (): void => { stop?.(); stop = null; release?.(); release = null; if (giveUp) clearTimeout(giveUp); giveUp = null }
  const start = setTimeout(() => {
    stop = listenCaptureHealth(() => {
      const state = getCaptureHealth()
      // Only a read made after the window closed can know.
      if (state.status !== 'ok' || state.lastOkAt === null || state.lastOkAt < checkAfter) return
      const err = state.health?.sources.find((s) => s.id === 'screenshot')?.lastError
      if (err?.kind === 'paste' && err.ref === ref) {
        toast(t('screenshots.pasteSaveFailed'), { type: 'error', ...(err.cause ? { why: t(`screenshots.pasteSaveWhy.${err.cause}`) } : {}) })
      }
      done()
    })
    giveUp = setTimeout(done, SAVE_CHECK_GIVE_UP_MS)
    release = acquireCaptureHealth(0)
  }, waitMs + SAVE_CHECK_MARGIN_MS)
  return () => { clearTimeout(start); done() }
}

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
async function pasteScreenshotWithFeedback(t: Translate, watch: (cancel: () => void) => boolean): Promise<boolean> {
  try {
    const reply = await window.redlog.screenshot.paste()
    if (reply.ok) {
      const token = reply.token
      // Saved at once (an image over the waiting cap): nothing to take back.
      if (!token || reply.undoMs <= 0) { toast(t('screenshots.pastedSaved'), 'success'); return true }
      toastUndo(t('screenshots.pasted'), () => { void undoPaste(token, t) }, { type: 'info', duration: reply.undoMs })
      // The page may have gone while main answered: nothing to watch for it.
      if (reply.ref) { const ref = reply.ref; watch(watchPasteSave(ref, reply.undoMs, t)) }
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
    // Save checks this page started. Cleared when it goes: one started for
    // project A says nothing in project B.
    const watches = new Set<() => void>()
    let gone = false
    const watch = (cancel: () => void): boolean => {
      if (gone) { cancel(); return false }
      watches.add(cancel); return true
    }
    const onPaste = (e: ClipboardEvent): void => {
      const el = root.current
      if (!el || el.closest('[hidden]') || editable(e.target) || !clipboardHasImage(e.clipboardData)) return
      e.preventDefault()
      // Read-only stores nothing (spec §10.2); it says so instead.
      if (isProjectReadOnly()) { toast(t('shell.readOnlyBlocked'), 'info'); return }
      void pasteScreenshotWithFeedback(t, watch)
    }
    document.addEventListener('paste', onPaste)
    return () => {
      document.removeEventListener('paste', onPaste)
      gone = true
      for (const cancel of watches) cancel()
      watches.clear()
    }
  }, [root, t])
}
