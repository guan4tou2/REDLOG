import { useState, useEffect, useRef } from 'react'

/** Wall-clock tick that pauses while `running` is false or the window is hidden,
 *  and syncs immediately when returning to view. */
export function useTick(intervalMs = 1000, running = true): number {
  const [now, setNow] = useState(Date.now)
  const paused = useRef(false)
  useEffect(() => {
    if (!running) {
      paused.current = true
      return
    }
    let id: number | undefined
    const stop = (): void => {
      if (id !== undefined) {
        window.clearInterval(id)
        id = undefined
      }
      paused.current = true
    }
    const sync = (): void => {
      if (document.hidden) {
        stop()
        return
      }
      if (paused.current) {
        paused.current = false
        setNow(Date.now())
      }
      if (id === undefined) {
        id = window.setInterval(() => setNow(Date.now()), intervalMs)
      }
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      stop()
    }
  }, [intervalMs, running])
  return now
}
