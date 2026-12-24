import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import type { RedLogEvent, EventFilter } from '../../../core/db/events'
import { binarySearchInsert } from '../lib/timelineDomain'
import { createPublishPacer, type PublishPacer } from '../lib/timelinePacer'

/** Shortest wait before the batches that have arrived are admitted together. */
const ADMIT_WINDOW_MS = 100
/** Rows kept for a hidden Timeline. More than this and the queue is dropped:
 * the first page is loaded again on return, which is cheaper than admitting them
 * a hundred ids at a time. */
const HIDDEN_QUEUE_CAP = 1000

/** Persistence admits live events against the same predicates as paging. Each
 * response is tied to the filter generation and latest version of its event.
 *
 * Main sends a batch per event-loop turn, which under a burst of separate
 * requests is one event each, fifty a second; each was an admission query to
 * main, a total update and a publish, every one a full render of the panel.
 * Batches are now queued and admitted together once the window has passed
 * and the last publish has paid for itself (lib/timelinePacer), and an
 * admission's count and rows land in one render (`commit`). Paged history
 * publishes through the same pacer (`schedule`, `flush`).
 *
 * While the panel is not `active` (the Timeline is kept mounted behind another
 * page) a batch is only queued: no admission query, no timer, no frame. On
 * return the queue goes through the same admission. Past HIDDEN_QUEUE_CAP rows
 * the queue is dropped and `overflowed` is called once, for the panel to load
 * its first page again when it is shown. */
export function useTimelineLive(filter: MutableRefObject<EventFilter>, generation: MutableRefObject<number>,
  rows: MutableRefObject<Map<string, RedLogEvent>>, sorted: MutableRefObject<RedLogEvent[]>,
  actions: {
    publish: (rows: RedLogEvent[]) => void
    count: (added: number) => void
    failed: (batch: RedLogEvent[] | null) => void
    /** Runs a publish's state updates as one render (the panel: flushSync). */
    commit?: (updates: () => void) => void
    /** Hidden batches passed the cap and were dropped. */
    overflowed?: () => void
  }, active = true) {
  const current = useRef(actions); current.current = actions
  const activeRef = useRef(active); activeRef.current = active
  const pause = useRef<(paused: boolean) => void>(() => {})
  const admit = useRef<(batch: RedLogEvent[]) => Promise<void>>(async () => {})
  const pacer = useRef<PublishPacer | null>(null)
  useEffect(() => {
    let alive = true, revision = 0, added = 0
    const publisher = createPublishPacer(() => {
      if (!alive) return
      const n = added
      added = 0
      const { commit = (updates: () => void) => updates(), count, publish } = current.current
      commit(() => { if (n) count(n); publish([...sorted.current]) })
    })
    pacer.current = publisher
    const latest = new Map<string, number>()
    admit.current = async batch => {
      const gen = generation.current, predicates = filter.current, version = ++revision
      for (const row of batch) latest.set(row.id, version)
      const admitted = new Set<string>()
      try {
        for (let i = 0; i < batch.length; i += 100) {
          const hits = await window.redlog.events.matchIds({ ids: batch.slice(i, i + 100).map(row => row.id), filter: predicates, excludeHousekeeping: true })
          if (!alive || gen !== generation.current) return
          for (const id of hits) admitted.add(id)
        }
        let changed = false
        for (const row of batch) {
          if (!admitted.has(row.id) || latest.get(row.id) !== version) continue
          const previous = rows.current.get(row.id)
          if (!previous) added++
          else {
            const index = sorted.current.findIndex(event => event.id === row.id)
            if (index >= 0) sorted.current.splice(index, 1)
          }
          binarySearchInsert(sorted.current, row)
          rows.current.set(row.id, row)
          changed = true
        }
        current.current.failed(null)
        // The admission waited for the pacer, so it publishes at once.
        if (changed) publisher.flush()
      } catch (error) {
        if (alive && gen === generation.current && batch.some(row => latest.get(row.id) === version)) current.current.failed(batch)
        throw error
      } finally {
        for (const row of batch) if (latest.get(row.id) === version) latest.delete(row.id)
      }
    }
    let queued: RedLogEvent[] = []
    let admitTimer: ReturnType<typeof setTimeout> | undefined
    const drain = (): void => {
      admitTimer = undefined
      const batch = queued
      queued = []
      if (batch.length) void admit.current(batch).catch(() => {})
    }
    let held: RedLogEvent[] = [], overflow = false
    // Going hidden takes back what has not been sent for admission yet; coming
    // back sends it, after what arrived while hidden.
    pause.current = paused => {
      if (paused) {
        if (admitTimer !== undefined) { clearTimeout(admitTimer); admitTimer = undefined }
        held = queued.concat(held)
        queued = []
        if (held.length > HIDDEN_QUEUE_CAP) { held = []; if (!overflow) { overflow = true; current.current.overflowed?.() } }
        return
      }
      overflow = false
      // What arrived after the render that made the panel active is newer.
      queued = held.concat(queued)
      held = []
      if (queued.length) admitTimer ??= setTimeout(drain, Math.max(ADMIT_WINDOW_MS, publisher.wait()))
    }
    const unsubscribe = window.redlog.events.onNewBatch(batch => {
      if (!batch.length) return
      if (!activeRef.current) {
        if (overflow) return
        held = held.length ? held.concat(batch) : batch
        if (held.length > HIDDEN_QUEUE_CAP) { held = []; overflow = true; current.current.overflowed?.() }
        return
      }
      queued = queued.length ? queued.concat(batch) : batch
      admitTimer ??= setTimeout(drain, Math.max(ADMIT_WINDOW_MS, publisher.wait()))
    })
    // Hidden from the start: nothing to take back, and a later show finds it empty.
    if (!activeRef.current) pause.current(true)
    return () => {
      alive = false; unsubscribe(); latest.clear()
      if (admitTimer !== undefined) clearTimeout(admitTimer)
      publisher.cancel()
      if (pacer.current === publisher) pacer.current = null
    }
  }, [filter, generation, rows, sorted])
  useEffect(() => { pause.current(!active) }, [active])
  /** Publish the stored rows when the pacer allows; `minGapMs` as the pacer's. */
  const schedule = useCallback((minGapMs?: number) => { pacer.current?.request(minGapMs) }, [])
  /** Publish the stored rows now. */
  const flush = useCallback(() => { pacer.current?.flush() }, [])
  return { admit, schedule, flush }
}
