import { useLayoutEffect, useRef, useState } from 'react'
import { visibleInterval } from './visibleInterval'

export interface IndexBehind { rows: number; total: number }

export function useBodyIndexCatchUp(behind: IndexBehind | undefined, onCaughtUp: () => void): IndexBehind | undefined {
  const [latest, setLatest] = useState<{ source: IndexBehind; value: IndexBehind | undefined }>()
  const onCaughtUpRef = useRef(onCaughtUp)
  onCaughtUpRef.current = onCaughtUp
  const pending = useRef(false)

  useLayoutEffect(() => {
    setLatest(undefined)
    if (!behind) return
    let live = true
    const stop = visibleInterval(() => void (async () => {
      if (pending.current) return
      pending.current = true
      let status: IndexBehind
      try {
        status = await window.redlog.events.bodyIndexStatus()
      } catch {
        return
      } finally {
        pending.current = false
      }
      if (!live || !status || !Number.isSafeInteger(status.rows) || status.rows < 0 ||
        !Number.isSafeInteger(status.total) || status.total < 0) return
      if (status.rows === 0) {
        stop()
        setLatest({ source: behind, value: undefined })
        onCaughtUpRef.current()
      } else {
        setLatest({ source: behind, value: status })
      }
    })(), 1000)
    return () => {
      live = false
      stop()
    }
  }, [behind])

  return latest && latest.source === behind ? latest.value : behind
}
