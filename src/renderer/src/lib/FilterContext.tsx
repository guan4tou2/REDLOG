import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import type { EventFilter } from '../../../core/db/events'
import type { EventSource } from '../../../core/event-source'
import { formatTime, formatDate, formatDateTime } from './time'
import { agentTypeLabel } from './timelineDomain'
import { mergeKnownAgentTypes, mergeKnownTargets, type KnownTarget } from './knownLists'
import { useRevalidateOnFocus } from '../hooks/useRevalidateOnFocus'
import type { RedLogEvent } from '../../../core/db/events'

export interface TimeRange {
  since?: number
  before?: number
}

export interface SharedFilter {
  targetId: string | null
  agentType: string | null
  /** UI v2: the Feed's source chip (core/event-source.ts). Absent or null
   *  is "All". */
  source?: EventSource | null
  /** UI v2 §13.7: the Markers chip's sub-filter, cleanup to-dos only. Set
   *  only with `source: 'marker'`; leaving that chip clears it. */
  cleanupTodo?: boolean
  timeRange: TimeRange | null
  inScopeOnly: boolean
  hidePersonal: boolean
  /** Spec 038: "chained only" is a condition of the investigation, applied
   *  by every view's query. Not persisted, like the rest of this state. */
  tier: 'all' | 'chained'
}

/** The Feed's source chips, in the order they are offered (UI v2 §7 PR 2). */
export const SOURCE_LABEL: Readonly<Record<EventSource, string>> = {
  command: 'filter.source.command',
  browser: 'filter.source.browser',
  ai: 'filter.source.ai',
  marker: 'filter.source.marker',
  other: 'filter.source.other'
}

/** Convert UI state into the canonical cross-process query contract. */
export function toEventFilter(filter: SharedFilter): EventFilter {
  return {
    ...(filter.targetId ? { targetId: filter.targetId } : {}),
    ...(filter.agentType ? { agentType: filter.agentType } : {}),
    ...(filter.source ? { source: filter.source } : {}),
    ...(filter.source === 'marker' && filter.cleanupTodo ? { cleanupTodo: true } : {}),
    ...(filter.timeRange?.since != null ? { since: filter.timeRange.since } : {}),
    ...(filter.timeRange?.before != null ? { before: filter.timeRange.before } : {}),
    ...(filter.inScopeOnly ? { inScopeOnly: true } : {}),
    ...(filter.hidePersonal ? { hidePersonal: true } : {}),
    ...(filter.tier === 'chained' ? { tier: 'chained' as const } : {})
  }
}

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** The same calendar day, in the zone the UI is displaying. Below that, the
 *  time of day is enough; across it, a bare `23:40 – 01:10` is a puzzle. */
const sameDisplayDay = (a: number, b: number): boolean => formatDate(a) === formatDate(b)

/** Never relative. The condition is a fixed window — a preset snapshots the
 *  last N hours at the moment it is clicked — so the chip has to print what
 *  the query actually holds. It used to repeat the button ("last 1h"), which
 *  stopped being true a minute later. */
export function formatTimeRange(range: TimeRange, t: Translate): string {
  const stamp = (ms: number, withDate: boolean): string =>
    withDate ? formatDateTime(ms, { seconds: false }) : formatTime(ms, { seconds: false })
  const today = Date.now()
  if (range.since && !range.before) {
    return t('filter.since', { time: stamp(range.since, !sameDisplayDay(range.since, today)) })
  }
  if (!range.since && range.before) {
    return t('filter.before', { time: stamp(range.before, !sameDisplayDay(range.before, today)) })
  }
  if (range.since && range.before) {
    const crossesDay = !sameDisplayDay(range.since, range.before)
    const notToday = !sameDisplayDay(range.since, today)
    if (crossesDay) {
      return `${formatDateTime(range.since, { seconds: false })} – ${formatDateTime(range.before, { seconds: false })}`
    }
    return notToday
      ? `${formatDate(range.since)} ${formatTime(range.since, { seconds: false })} – ${formatTime(range.before, { seconds: false })}`
      : `${formatTime(range.since, { seconds: false })} – ${formatTime(range.before, { seconds: false })}`
  }
  return ''
}

/** How each active condition is named: the FilterBar's chips, and any view
 *  that has to say which conditions explain what it shows. Personal traffic
 *  narrows only once personal domains are configured, which is also when the
 *  FilterBar shows its chip, so it is named only when `personalDomains` is
 *  passed and non-empty. */
export function conditionLabels(filter: SharedFilter, t: Translate, opts: { personalDomains?: string[] } = {}): {
  target?: string; type?: string; source?: string; time?: string; inScope?: string; tier?: string; personal?: string
} {
  return {
    ...(filter.targetId ? { target: `${t('filter.target')}: ${filter.targetId}` } : {}),
    // "Type: Shell", not the stored `shell` (Spec 034); the FilterBar puts the stored type in the tooltip.
    ...(filter.agentType ? { type: `${t('filter.type')}: ${agentTypeLabel(filter.agentType, t)}` } : {}),
    ...(filter.source ? { source: `${t('activity.sourceLabel')}: ${t(filter.source === 'marker' && filter.cleanupTodo ? 'filter.source.cleanupTodo' : SOURCE_LABEL[filter.source])}` } : {}),
    ...(filter.timeRange ? { time: `${t('filter.time')}: ${formatTimeRange(filter.timeRange, t)}` } : {}),
    ...(filter.inScopeOnly ? { inScope: t('filter.inScopeOnly') } : {}),
    ...(filter.tier === 'chained' ? { tier: t('filter.chainedOnly') } : {}),
    ...(filter.hidePersonal && opts.personalDomains?.length ? { personal: t('filter.personalHidden') } : {})
  }
}

/** Every condition narrowing what a view shows, named. Empty means nothing
 *  narrows it, so an empty view is an empty project. */
export const describeActiveConditions = (
  filter: SharedFilter, t: Translate, opts: { personalDomains?: string[] } = {}
): string[] =>
  Object.values(conditionLabels(filter, t, opts)).filter((l): l is string => !!l)

/** Whether the option lists behind the filter menus are loaded.
 *
 *  Empty and failed are not the same thing, and the menus used to render them
 *  identically: `refreshLists` and the scope read swallowed their rejections,
 *  so a failed first load left an empty menu that read as "this project has no
 *  targets", and a failed refresh left the previous values on screen with
 *  nothing to say they were stale. An operator choosing what to look at
 *  deserves to know which of those they are looking at. */
export type ListsStatus = 'loading' | 'ready' | 'error'

interface FilterContextValue {
  filter: SharedFilter
  setTargetId: (id: string | null) => void
  setAgentType: (type: string | null) => void
  setSource: (source: EventSource | null) => void
  /** On selects the Markers chip too; off keeps it. */
  setCleanupTodo: (v: boolean) => void
  setTimeRange: (range: TimeRange | null) => void
  setInScopeOnly: (v: boolean) => void
  setHidePersonal: (v: boolean) => void
  setTier: (tier: SharedFilter['tier']) => void
  clearAll: () => void
  activeCount: number
  knownTargets: Array<{ target: string; eventCount: number }>
  knownAgentTypes: string[]
  scopeTargets: string[]
  scopeExcludeTargets: string[]
  personalDomains: string[]
  scopePolicyKey: string
  /** Of the target/type menus. `error` keeps whatever loaded before. */
  listsStatus: ListsStatus
  /** Of the scope lists, which drive the in-scope and personal switches. */
  scopeStatus: ListsStatus
  /** Load the menus and the scope again, for the retry the operator is offered. */
  retryLists: () => void
}

const EMPTY: SharedFilter = { targetId: null, agentType: null, timeRange: null, inScopeOnly: false, hidePersonal: true, tier: 'all' }

const FilterContext = createContext<FilterContextValue>({
  filter: EMPTY,
  setTargetId: () => {},
  setAgentType: () => {},
  setSource: () => {},
  setCleanupTodo: () => {},
  setTimeRange: () => {},
  setInScopeOnly: () => {},
  setHidePersonal: () => {},
  setTier: () => {},
  clearAll: () => {},
  activeCount: 0,
  knownTargets: [],
  knownAgentTypes: [],
  scopeTargets: [],
  scopeExcludeTargets: [],
  personalDomains: [],
  scopePolicyKey: '',
  listsStatus: 'loading',
  scopeStatus: 'loading',
  retryLists: () => {}
})

export function FilterProvider({ children }: { children: ReactNode }): JSX.Element {
  const [filter, setFilter] = useState<SharedFilter>(EMPTY)
  const [knownTargets, setKnownTargets] = useState<KnownTarget[]>([])
  const [knownAgentTypes, setKnownAgentTypes] = useState<string[]>([])
  const [scopeTargets, setScopeTargets] = useState<string[]>([])
  const [scopeExcludeTargets, setScopeExcludeTargets] = useState<string[]>([])
  const [personalDomains, setPersonalDomains] = useState<string[]>([])

  const [listsStatus, setListsStatus] = useState<ListsStatus>('loading')
  const [scopeStatus, setScopeStatus] = useState<ListsStatus>('loading')

  // A late reply must not write into a provider that has gone away — the
  // provider unmounts when the project closes, so a reply in flight then
  // belongs to a project that is no longer open.
  //
  // Re-armed in setup, not only cleared in cleanup: React.StrictMode runs
  // mount → cleanup → mount in development, and a ref that only ever goes
  // false left every later reply dropped — filters that never loaded (#223).
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  // Batches that arrived while a full read was in flight. The read may have
  // been taken before they were written, so its reply is topped up with any
  // target or type they add — presence only, since it may have counted them.
  // Null while no read is in flight.
  const sinceRead = useRef<RedLogEvent[] | null>(null)
  // Only the newest full read is applied: a retry starts one even while another
  // is in flight, and the older reply is then dropped.
  const readGen = useRef(0)

  const refreshLists = useCallback((opts: { ifIdle?: boolean } = {}) => {
    if (opts.ifIdle && sinceRead.current) return
    const gen = ++readGen.current
    const buffered: RedLogEvent[] = []
    sinceRead.current = buffered
    const current = (): boolean => live.current && gen === readGen.current
    // A failure keeps whatever loaded before rather than blanking the menus:
    // stale-and-labelled beats empty-and-silent, which reads as "no data".
    const targets = window.redlog.events.aggregateTargets()
      .then((rows) => {
        if (!current()) return
        const read = rows.map((r) => ({ target: r.target, eventCount: r.eventCount, lastSeen: r.lastSeen }))
        setKnownTargets(mergeKnownTargets(read, buffered, 'presence'))
      })
    const types = (window.redlog.events as { distinctAgentTypes?: () => Promise<string[]> })
      .distinctAgentTypes?.()
      .then((list) => { if (current()) setKnownAgentTypes(mergeKnownAgentTypes(list ?? [], buffered)) })
      ?? Promise.resolve()
    void Promise.allSettled([targets, types]).then((results) => {
      if (gen !== readGen.current) return
      sinceRead.current = null
      if (!live.current) return
      setListsStatus(results.some((r) => r.status === 'rejected') ? 'error' : 'ready')
    })
  }, [])
  const refreshListsOnFocus = useCallback(() => refreshLists({ ifIdle: true }), [refreshLists])

  const refreshScope = useCallback((): void => {
    window.redlog.config.get().then((c) => {
      if (!live.current) return
      const cfg = c as { scope?: { targets?: string[]; excludeTargets?: string[]; personalDomains?: string[] } } | null
      setScopeTargets(cfg?.scope?.targets ?? [])
      setScopeExcludeTargets(cfg?.scope?.excludeTargets ?? [])
      setPersonalDomains(cfg?.scope?.personalDomains ?? [])
      setScopeStatus('ready')
    }).catch(() => { if (live.current) setScopeStatus('error') })
  }, [])

  useEffect(() => {
    refreshScope()
    window.addEventListener('redlog:config-saved', refreshScope)
    return () => window.removeEventListener('redlog:config-saved', refreshScope)
  }, [refreshScope])

  // Read in full on mount — the provider mounts with each open project — and
  // when the operator comes back to the window. In between, each live batch
  // adds what it carries: the full read used to follow every batch by two
  // seconds for as long as anything was recording, on every view.
  useEffect(() => {
    refreshLists()
    return window.redlog.events.onNewBatch((events) => {
      sinceRead.current?.push(...events)
      setKnownTargets((prev) => mergeKnownTargets(prev, events))
      setKnownAgentTypes((prev) => mergeKnownAgentTypes(prev, events))
    })
  }, [refreshLists])
  useRevalidateOnFocus(refreshListsOnFocus, { minIntervalMs: 5_000 })

  const setTargetId = useCallback((id: string | null) => {
    setFilter((prev) => ({ ...prev, targetId: id }))
  }, [])
  const setAgentType = useCallback((type: string | null) => {
    setFilter((prev) => ({ ...prev, agentType: type }))
  }, [])
  const setSource = useCallback((source: EventSource | null) => {
    setFilter((prev) => ({ ...prev, source, cleanupTodo: source === 'marker' ? prev.cleanupTodo : false }))
  }, [])
  const setCleanupTodo = useCallback((v: boolean) => {
    setFilter((prev) => ({ ...prev, cleanupTodo: v, source: v ? 'marker' : prev.source }))
  }, [])
  const setTimeRange = useCallback((range: TimeRange | null) => {
    setFilter((prev) => ({ ...prev, timeRange: range }))
  }, [])
  const setInScopeOnly = useCallback((v: boolean) => {
    setFilter((prev) => ({ ...prev, inScopeOnly: v }))
  }, [])
  const setHidePersonal = useCallback((v: boolean) => {
    setFilter((prev) => ({ ...prev, hidePersonal: v }))
  }, [])
  const setTier = useCallback((tier: SharedFilter['tier']) => {
    setFilter((prev) => ({ ...prev, tier }))
  }, [])
  const clearAll = useCallback(() => setFilter(EMPTY), [])

  const activeCount = (filter.targetId ? 1 : 0)
    + (filter.agentType ? 1 : 0)
    + (filter.source ? 1 : 0)
    + (filter.timeRange ? 1 : 0)
    + (filter.inScopeOnly ? 1 : 0)
    + (filter.tier === 'chained' ? 1 : 0)

  // The one retry the operator is offered, so it retries everything that can
  // fail behind it. It used to reload only the menus: a failed scope read
  // stayed failed however often the button was pressed (#223).
  const retryLists = useCallback(() => {
    setListsStatus('loading')
    setScopeStatus('loading')
    refreshLists()
    refreshScope()
  }, [refreshLists, refreshScope])

  const { inScopeOnly, hidePersonal } = filter
  const scopePolicy = useMemo(() => inScopeOnly || hidePersonal
    ? JSON.stringify([scopeTargets, scopeExcludeTargets, hidePersonal ? personalDomains : []])
    : '', [inScopeOnly, hidePersonal, scopeTargets, scopeExcludeTargets, personalDomains])
  // Counts changes of the policy after it was first read. The first read is
  // not a change: the pages' opening queries were already answered under the
  // stored policy (it is applied where the events are stored), and a key that
  // moved when the lists arrived asked every mounted page twice at each open.
  const [policySeen, setPolicySeen] = useState<{ policy: string; changes: number } | null>(null)
  if (scopeStatus === 'ready' && policySeen?.policy !== scopePolicy) {
    setPolicySeen({ policy: scopePolicy, changes: policySeen ? policySeen.changes + 1 : 0 })
  }
  const scopePolicyKey = String(policySeen?.changes ?? 0)

  const value = useMemo(() => ({
    filter, setTargetId, setAgentType, setSource, setCleanupTodo, setTimeRange, setInScopeOnly, setHidePersonal, setTier, clearAll,
    activeCount, knownTargets, knownAgentTypes, scopeTargets, scopeExcludeTargets, personalDomains, scopePolicyKey,
    listsStatus, scopeStatus, retryLists
  }), [filter, setTargetId, setAgentType, setSource, setCleanupTodo, setTimeRange, setInScopeOnly, setHidePersonal, setTier, clearAll,
       activeCount, knownTargets, knownAgentTypes, scopeTargets, scopeExcludeTargets, personalDomains, scopePolicyKey,
       listsStatus, scopeStatus, retryLists])

  return <FilterContext value={value}>{children}</FilterContext>
}

export function useSharedFilter(): FilterContextValue {
  return useContext(FilterContext)
}
