import { useSyncExternalStore } from 'react'
import type { ParsedQuery } from '../../../core/query/contract'
import type { RedLogEvent } from '../../../core/db/events'
import { appendedFrom } from './timelineIncremental'

// #179 Phase 1: which loaded rows the Timeline's query box matches (Spec 038
// US3), out of the component. The persistence layer answers by id; this
// store asks about each loaded row once per query and filter, and says how
// far the answer has got. Plain TS, so the caching rules below are tested
// without rendering the Timeline.

export type BoxState = 'idle' | 'matching' | 'matched' | 'failed'

export interface QueryMatches {
  /** null until the query's first answer arrives, and with no query. */
  matchedIds: ReadonlySet<string> | null
  boxState: BoxState
}

/** Asks which of `ids` match `parsed` under the Timeline's current filter. */
export type MatchAsk = (ids: string[], parsed: ParsedQuery) => Promise<string[]>

// `asked` is the row array whose every id has been asked about (or is being
// asked about), so a flush that appended to it asks about the new rows only;
// `inflight` holds the answer back until every check under way has replied.
interface MatchCache {
  key: string | null
  checked: Map<string, boolean>
  hits: Set<string>
  asked: readonly RedLogEvent[] | null
  inflight: number
  /** A check of this query is with the persistence layer. */
  busy: boolean
  /** The checks behind it, in the order they asked. */
  waiting: Array<() => void>
}
const freshCache = (key: string | null): MatchCache => ({ key, checked: new Map(), hits: new Set(), asked: null, inflight: 0, busy: false, waiting: [] })

export function createQueryMatchStore(ask: MatchAsk, chunk: number) {
  let state: QueryMatches = { matchedIds: null, boxState: 'idle' }
  let cache = freshCache(null)
  let last: { key: string | null; parsed: ParsedQuery | null; rows: readonly RedLogEvent[] } = { key: null, parsed: null, rows: [] }
  const listeners = new Set<() => void>()
  // One check of a query at a time. A page of history and a flush of live
  // rows each start a check, and while history pages in behind a live
  // recording they overlap; asked together they queue in the main process
  // ahead of the events it is being sent (#23, docs/records/2026-12-24 §10).
  // In turn, each answer comes back before the next is asked. A new query
  // does not wait for the old one's, and a check whose query has been
  // replaced by its turn asks nothing.
  const inTurn = async (mine: MatchCache, ids: string[], parsed: ParsedQuery): Promise<string[]> => {
    // A waiter is handed the turn by the check before it; `busy` stays set.
    if (mine.busy) await new Promise<void>((resume) => mine.waiting.push(resume))
    else mine.busy = true
    try {
      return cache === mine ? await ask(ids, parsed) : []
    } finally {
      const next = mine.waiting.shift()
      if (next) next(); else mine.busy = false
    }
  }
  const set = (next: Partial<QueryMatches>): void => {
    const merged = { ...state, ...next }
    if (merged.matchedIds === state.matchedIds && merged.boxState === state.boxState) return
    state = merged
    for (const l of listeners) l()
  }

  /** Brings the answer up to date with this query and these loaded rows.
   *  `key` names the query and the filter it runs under; a new key starts a
   *  new answer. */
  function sync(key: string | null, parsed: ParsedQuery | null, rows: readonly RedLogEvent[]): void {
    last = { key, parsed, rows }
    if (!parsed || !key) {
      cache = freshCache(null)
      set({ matchedIds: null, boxState: 'idle' })
      return
    }
    if (cache.key !== key) {
      cache = freshCache(key)
      set({ matchedIds: null })
    }
    const mine = cache
    // A publish with no new match keeps the set it has: under a live burst
    // every flush asks about its rows, and most of them do not match.
    const publish = (): void => {
      if (mine.inflight > 0) return
      const prev = state.matchedIds
      set({ matchedIds: prev && prev.size === mine.hits.size ? prev : new Set(mine.hits), boxState: 'matched' })
    }
    const from = mine.asked ? appendedFrom(mine.asked, rows) : -1
    const unchecked = (from >= 0
      ? rows.slice(from).filter((e) => !mine.checked.has(e.id))
      : rows.filter((e) => !mine.checked.has(e.id))).map((e) => e.id)
    mine.asked = rows
    if (unchecked.length === 0) { publish(); return }
    // Rows appended to an answered set are checked without taking the answer
    // back to "matching": the rows already drawn are still answered.
    if (from < 0 || mine.checked.size === 0) set({ boxState: 'matching' })
    mine.inflight++
    void (async () => {
      for (let i = 0; i < unchecked.length; i += chunk) {
        const ids = unchecked.slice(i, i + chunk)
        const hit = new Set(await inTurn(mine, ids, parsed))
        if (cache !== mine) return
        for (const id of ids) {
          mine.checked.set(id, hit.has(id))
          if (hit.has(id)) mine.hits.add(id)
        }
      }
      mine.inflight--
      if (cache === mine) publish()
    })().catch(() => { if (cache === mine) set({ boxState: 'failed' }) })
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: (): QueryMatches => state,
    sync,
    /** After a failed check: forget every answer and ask again. */
    retry(): void {
      cache = freshCache(null)
      sync(last.key, last.parsed, last.rows)
    }
  }
}

export type QueryMatchStore = ReturnType<typeof createQueryMatchStore>

export function useQueryMatches(store: QueryMatchStore): QueryMatches {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
