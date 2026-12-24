import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { EventFilter } from '../../../core/db/events'
import { parseQuery } from '../../../core/query/contract'

/** #179 (v0.6.91 W1): the Timeline's `/` box. Its query and the focus anchor
 *  are stored per project and restored once per project, without ever
 *  overwriting what the operator typed this visit. On a focus arrival a stored
 *  query is held back unless it matches the event jumped to. Empty means no
 *  filter. */
export function useTimelineQueryBox({ focusEventId, focusTs, projectIdForKeys, focusStore, focusAnchorId, eventFilterRef }: {
  focusEventId?: string
  focusTs?: number
  /** The project the settings are keyed by; null until it is known. */
  projectIdForKeys: string | null
  focusStore: { setAnchor(id: string | null): void }
  focusAnchorId: string | null
  eventFilterRef: MutableRefObject<EventFilter>
}): {
  filterQuery: string
  setFilterQuery: Dispatch<SetStateAction<string>>
  /** What the operator types: once used, a late restore no longer applies. */
  typeFilterQuery: (value: string) => void
} {
  const [filterQuery, setFilterQuery] = useState('')
  // What the operator typed this visit is never overwritten by what is
  // restored: the project's stored settings arrive asynchronously (one IPC
  // round trip, seconds late under a capture burst), and applying them after
  // the operator had started typing replaced the box with the stored query, or
  // restored a focus anchor whose chain then cleared the box.
  const queryTouchedRef = useRef(false)
  const filterQueryRef = useRef(filterQuery)
  filterQueryRef.current = filterQuery
  const typeFilterQuery = useCallback((value: string): void => {
    queryTouchedRef.current = true
    setFilterQuery(value)
  }, [])
  // How this mount was opened, decided once: later prop changes in the same
  // mount are navigation inside the panel, not a new arrival.
  const arrivalRef = useRef<{ kind: 'plain' | 'focus-id' | 'focus-ts'; id?: string }>(
    focusEventId ? { kind: 'focus-id', id: focusEventId } : { kind: focusTs ? 'focus-ts' : 'plain' }
  )
  // A stored query held back on a focus arrival (it may dim the event the
  // operator jumped to). While set, the box is untouched and an empty box does
  // not erase the stored value; the operator's first non-empty input clears it.
  const heldQueryRef = useRef<string | null>(null)
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])
  const settingsLoadedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!projectIdForKeys) return
    if (settingsLoadedFor.current === projectIdForKeys) return
    settingsLoadedFor.current = projectIdForKeys
    const load = <T,>(base: string, decode: (s: string) => T, apply: (v: T) => void): void => {
      try {
        const stored = localStorage.getItem(`${base}:${projectIdForKeys}`)
        if (stored !== null) apply(decode(stored))
      } catch { /* ignore */ }
    }
    load('redlog-timeline-focus-anchor', (s) => s, (anchor) => { if (!filterQueryRef.current) focusStore.setAnchor(anchor) })
    load('redlog-timeline-filter-query', (s) => s, (stored) => {
      if (queryTouchedRef.current) return
      const { kind, id: focusId } = arrivalRef.current
      if (!stored || kind === 'plain') { setFilterQuery(stored); return }
      heldQueryRef.current = stored
      if (kind !== 'focus-id' || !focusId) return
      // A return visit (goBack) arrives with the id too: keep the query when
      // the event it focuses is one the query matches. Same parse and request
      // shape as the box itself; unparsable or a failed check is "no match".
      const outcome = stored.trim() ? parseQuery(stored) : null
      if (!outcome?.ok) return
      window.redlog.events.matchIds({
        ids: [focusId], parsed: outcome.parsed, filter: eventFilterRef.current, excludeHousekeeping: true
      }).then((hit) => {
        if (!aliveRef.current || heldQueryRef.current !== stored || queryTouchedRef.current) return
        if (!hit.includes(focusId)) return
        heldQueryRef.current = null
        setFilterQuery(stored)
      }).catch(() => { /* stays held: box empty, stored value kept */ })
    })
  }, [projectIdForKeys])
  useEffect(() => {
    if (!projectIdForKeys) return
    try {
      const scoped = `redlog-timeline-focus-anchor:${projectIdForKeys}`
      if (focusAnchorId) localStorage.setItem(scoped, focusAnchorId)
      else localStorage.removeItem(scoped)
    } catch { /* ignore */ }
  }, [focusAnchorId, projectIdForKeys])
  // Inline `/` search dims events whose title / command / URL /
  // host / operator doesn't substring-match the query. Persisted so the
  // filter survives a reload; empty string means "no filter".
  // The target is not a Timeline control (spec 038): it is the shared
  // filter's target_id, set by the FilterBar or by the Targets page, and the
  // pages above never return a row outside it.

  useEffect(() => {
    if (!projectIdForKeys) return
    if (heldQueryRef.current !== null) {
      if (!filterQuery) return
      heldQueryRef.current = null
    }
    try {
      const scoped = `redlog-timeline-filter-query:${projectIdForKeys}`
      if (filterQuery) localStorage.setItem(scoped, filterQuery)
      else localStorage.removeItem(scoped)
    } catch { /* ignore */ }
  }, [filterQuery, projectIdForKeys])
  return { filterQuery, setFilterQuery, typeFilterQuery }
}
