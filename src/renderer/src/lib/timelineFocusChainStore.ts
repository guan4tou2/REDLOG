import { useSyncExternalStore } from 'react'
import type { EventCausalChain, RedLogEvent } from '../../../core/db/events'

// #179 Phase 1: the Timeline's causal focus, out of the component. The
// operator picks an anchor; the backend walks its causal component across the
// whole project (both tiers), and the links the shared filter admits join the
// drawn range before the focus set is applied (spec 038 FR-004). Plain TS, so
// the rules below are tested without rendering the Timeline.
//
// One store per Timeline mount, as the useStates were.

export interface FocusMeta {
  loading: boolean
  truncated: boolean
  unavailable: number
  failed: boolean
  /** Chain links the shared filter does not admit. They stay out of the
   *  drawn range, like every other excluded row, and the badge says so. */
  excluded?: number
}

export interface FocusChain {
  anchorId: string | null
  /** Every event id in the anchor's causal component; null when focus is off,
   *  still loading or failed. */
  chain: ReadonlySet<string> | null
  meta: FocusMeta
}

export interface FocusChainDeps {
  walk(anchorId: string): Promise<EventCausalChain>
  /** Which of `ids` the shared filter admits. */
  admit(ids: string[]): Promise<string[]>
  /** Whether the row is already loaded. */
  has(id: string): boolean
  /** Adds admitted rows that were not loaded. Called once, with at least one. */
  merge(rows: RedLogEvent[]): void
  chunk: number
}

const IDLE: FocusMeta = { loading: false, truncated: false, unavailable: 0, failed: false }
const LOADING: FocusMeta = { loading: true, truncated: false, unavailable: 0, failed: false }
const FAILED: FocusMeta = { loading: false, truncated: false, unavailable: 0, failed: true }

export function createFocusChainStore(deps: FocusChainDeps) {
  let state: FocusChain = { anchorId: null, chain: null, meta: IDLE }
  // Bumped per anchor: an answer for an anchor the operator has left is dropped.
  let generation = 0
  const listeners = new Set<() => void>()
  const set = (next: FocusChain): void => { state = next; for (const l of listeners) l() }

  function setAnchor(anchorId: string | null): void {
    if (anchorId === state.anchorId) return
    const mine = ++generation
    if (!anchorId) { set({ anchorId: null, chain: null, meta: IDLE }); return }
    set({ anchorId, chain: null, meta: LOADING })
    const failed = (): void => { if (mine === generation) set({ anchorId, chain: null, meta: FAILED }) }
    void deps.walk(anchorId).then(async (result) => {
      if (mine !== generation) return
      if (!result.anchorFound) { failed(); return }
      const fresh = result.events.filter((event) => !deps.has(event.id))
      const admitted = new Set<string>()
      for (let i = 0; i < fresh.length; i += deps.chunk) {
        for (const id of await deps.admit(fresh.slice(i, i + deps.chunk).map((event) => event.id))) admitted.add(id)
      }
      if (mine !== generation) return
      const joined = fresh.filter((event) => admitted.has(event.id))
      if (joined.length > 0) deps.merge(joined)
      set({
        anchorId,
        chain: new Set(result.events.map((event) => event.id)),
        meta: {
          loading: false,
          truncated: result.truncated,
          unavailable: result.unavailableCauseIds.length,
          failed: false,
          excluded: fresh.length - admitted.size
        }
      })
    }).catch(failed)
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: (): FocusChain => state,
    setAnchor,
    /** Focus on `anchorId`, or leave focus when it is already the anchor. */
    toggle(anchorId: string): void { setAnchor(state.anchorId === anchorId ? null : anchorId) }
  }
}

export type FocusChainStore = ReturnType<typeof createFocusChainStore>

export function useFocusChain(store: FocusChainStore): FocusChain {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
