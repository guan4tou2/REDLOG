// Landing on one source's row in Settings (#590). A row that a link can land on
// carries `data-source-id` (the capture health id) and is focusable without
// being a tab stop, so the landing is visible and a keyboard or screen-reader
// user starts at that row rather than at the top of the page.

/** Classes of a row a link can land on; pair with `tabIndex={-1}`. */
export const SOURCE_ROW = 'scroll-mt-4 rounded outline-none focus:ring-1 focus:ring-redlog-accent'

export function landOnSourceRow(el: HTMLElement | null): void {
  if (!el) return
  el.scrollIntoView?.({ block: 'center' })
  el.focus?.({ preventScroll: true })
}

/** Keeps a row that was just landed on where it was put while the page above
 *  it finishes drawing.
 *
 *  A page of sources reads each group's state before it draws the group, so
 *  the row is scrolled to on a page that is still short; a group that then
 *  appears above pushes it out of view. The screenshot group did exactly that
 *  once it became the last thing on its page: focused, and off screen.
 *
 *  The hold lasts until the page has been still for the window, or until the
 *  operator touches it — a scroll of their own is never fought. Returns the
 *  function that ends it. */
export function holdSourceRow(row: HTMLElement, root: HTMLElement, windowMs = 3_000): () => void {
  let top = row.getBoundingClientRect().top
  const observer = new MutationObserver(() => {
    if (!row.isConnected) { stop(); return }
    if (Math.abs(row.getBoundingClientRect().top - top) <= 1) return
    row.scrollIntoView?.({ block: 'center' })
    top = row.getBoundingClientRect().top
  })
  const OPERATOR = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const
  function stop(): void {
    observer.disconnect()
    clearTimeout(timer)
    for (const type of OPERATOR) root.removeEventListener(type, stop)
  }
  observer.observe(root, { childList: true, subtree: true })
  const timer = setTimeout(stop, windowMs)
  for (const type of OPERATOR) root.addEventListener(type, stop, { passive: true })
  return stop
}
