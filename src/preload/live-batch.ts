// The renderer's side of live events (docs/ARCHITECTURE.md §4 "熱路徑與冷路徑":
// a high-rate stream renders in batches of 250–500 ms, not row by row).
//
// Main sends `events:new-batch` once per event-loop turn. A scanner such as
// ffuf or nuclei sends each request to the API on its own, so each turn holds
// one or two events and every view that listens re-reads or re-renders for
// each. Here they are merged: the first batch after a quiet window goes out at
// once, so a single command still shows without delay; whatever arrives
// within the next `windowMs` goes out together at the end of it, in arrival
// order. Nothing is dropped.

export interface LiveBatchTimers {
  set: (run: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

const defaultTimers: LiveBatchTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

/** A sink for batches that hands `deliver` at most one merged batch per
 *  `windowMs`. `cancel` drops what has not gone out yet. */
export function coalesceLiveBatches<T>(deliver: (items: T[]) => void, windowMs = 250, timers: LiveBatchTimers = defaultTimers): {
  push: (items: readonly T[]) => void
  cancel: () => void
} {
  let pending: T[] = []
  let timer: unknown = null
  const close = (): void => {
    if (pending.length === 0) { timer = null; return }
    const out = pending
    pending = []
    timer = timers.set(close, windowMs)
    deliver(out)
  }
  return {
    push(items) {
      if (items.length === 0) return
      if (timer !== null) { for (const item of items) pending.push(item); return }
      timer = timers.set(close, windowMs)
      deliver([...items])
    },
    cancel() {
      if (timer !== null) timers.clear(timer)
      timer = null
      pending = []
    }
  }
}

/** One listener for any number of subscribers. Each gets the merged batch,
 *  less what arrived before it subscribed (a view that mounts mid-window has
 *  read those rows itself). One that throws does not keep the batch from the
 *  others; its error is reported as an uncaught one, as it was when each
 *  subscriber had a listener of its own. */
export function liveBatchHub<T>(listen: (onBatch: (items: T[]) => void) => () => void, windowMs = 250, timers?: LiveBatchTimers): {
  subscribe: (cb: (items: T[]) => void) => () => void
} {
  // A function passed twice is two subscriptions, as two listeners were.
  const subscribers = new Set<{ cb: (items: T[]) => void; from: number }>()
  let unlisten: (() => void) | null = null
  let received = 0
  const sink = coalesceLiveBatches<{ n: number; item: T }>(entries => {
    const all = entries.map(entry => entry.item)
    for (const subscriber of [...subscribers]) {
      const first = entries.findIndex(entry => entry.n > subscriber.from)
      if (first < 0) continue
      try { subscriber.cb(first === 0 ? all : all.slice(first)) } catch (error) { queueMicrotask(() => { throw error }) }
    }
  }, windowMs, timers)
  return {
    subscribe(cb) {
      const subscriber = { cb, from: received }
      subscribers.add(subscriber)
      unlisten ??= listen(items => sink.push(items.map(item => ({ n: ++received, item }))))
      return () => {
        subscribers.delete(subscriber)
        if (subscribers.size === 0 && unlisten) {
          unlisten()
          unlisten = null
          sink.cancel()
        }
      }
    }
  }
}
