/** `setInterval` for work whose only result is something on screen: a counter
 *  redrawn, a status re-read for a card. While the window is hidden nobody
 *  sees the result, and the app spends most of an engagement hidden behind the
 *  operator's tools, so the timer is taken down then and put back on return.
 *
 *  Coming back runs `tick` once at once: what is on screen is then as old as
 *  the time the window was away, not as old as the next interval.
 *
 *  Not for a timer whose result leaves the window — one that raises an issue,
 *  a notification or a write. Those keep `setInterval`, and
 *  `test/visible-interval.test.ts` lists them by name.
 *
 *  Returns the function that stops it. */
export function visibleInterval(tick: () => void, intervalMs: number): () => void {
  let id: number | undefined
  let away = false
  let stopped = false
  const sync = (): void => {
    if (stopped) return
    if (document.hidden) {
      if (id !== undefined) window.clearInterval(id)
      id = undefined
      away = true
      return
    }
    if (id !== undefined) return
    id = window.setInterval(tick, intervalMs)
    if (away) {
      away = false
      tick()
    }
  }
  sync()
  document.addEventListener('visibilitychange', sync)
  return () => {
    stopped = true
    document.removeEventListener('visibilitychange', sync)
    if (id !== undefined) window.clearInterval(id)
    id = undefined
  }
}
