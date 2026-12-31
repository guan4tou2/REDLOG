import { useCleanupTodoIds } from '../hooks/useCleanupTodoIds'
import { useShortViewport } from '../hooks/useNarrowViewport'
import type { MarkEventAnchor } from '../lib/markAnchor'
import { ActivityResults, SearchCoverage, SearchScopeNote } from './ActivityResults'
import type { BodySearchCoverage } from '../../../core/http-body-index'
import { Button, FIELD_FOCUS_RING } from './Button'
import { eventTitle, type Translate } from '../lib/eventTitle'
import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { useListKeyboard } from '../lib/useListKeyboard'
import { useKeepScroll } from '../lib/useKeepScroll'
import { useI18n } from '../i18n'
import { formatWhen } from '../lib/time'
import { SCROLL_GUTTER } from '../lib/pageLayout'
import { CastResults, type CastHit } from './CastResults'
import { isMarkerAmendment, isMarkerOriginal, foldAllMarkers, type MarkerFold } from '../lib/markerFold'
import { isCommandStreamChunk } from '../lib/lateOutput'
import { useContributeExport } from '../lib/exportScope'
import { toEventFilter, useSharedFilter } from '../lib/FilterContext'
import { parseQuery, type ParseOutcome } from '../../../core/query/contract'
import { QueryReadout } from './QueryReadout'
import { useReadState } from '../lib/readState'
import { useBodyIndexCatchUp } from '../lib/bodyIndexCatchUp'
import { indexStatusOf } from '../lib/castIndexStatus'
import { narrowsEvents } from '../lib/filterNarrowing'
import { pickedSubset, usePinBasket } from '../lib/pinBasket'
import { agentTypeLabel } from '../lib/timelineDomain'
import { listRow } from '../lib/listRow'
import type { ExportRequest } from '../../../core/export-plan'
import type { RedLogEvent } from '../../../core/db/events'
import { unlessProjectChanged } from '../../../core/ipc-outcome'

// §1 collapsed the timeline's eighteen lane hues into one grey, because a
// colour per category means colour says nothing when something is actually
// wrong. The same map lived here and in TargetView, one hue per event type.
// The type is already written next to the icon; the colour was decoration
// competing with out-of-scope and error for the operator's eye.

function eventSummary(e: RedLogEvent, t: Translate, fold?: MarkerFold): string {
  return eventTitle(fold ? { ...e, data: { ...e.data, ...fold.effective } } : e, t)
}

/** Compose rather than replace: the hover has to reveal the full DISPLAYED
 *  value (§9), and for a corrected marker it also carries the title the search
 *  actually matched on — otherwise a hit on the old wording looks like a
 *  mismatch. */
function hoverTitle(e: RedLogEvent, shown: string, fold: MarkerFold | undefined, t: Translate): string {
  if (!fold) return shown
  return `${shown}\n${t('search.amendedOriginalTitle', { title: String(e.data.title ?? '') })}`
}

/** Resolve orphaned amendments back to their original markers, then build
 *  folds for all markers in the result set. Returns the (possibly adjusted)
 *  rows and the fold map. */
/** A hit inside what a background command printed after its prompt came back is
 *  a hit on that command. The follow-up rows are hidden from the Timeline, so
 *  opening one would land nowhere; the command is the row that opens. A chunk
 *  whose command cannot be found stays as it is. */
async function foldLateOutputHits(rows: RedLogEvent[]): Promise<RedLogEvent[]> {
  const commandIds = [...new Set(rows.filter(isCommandStreamChunk).map((e) => e.data.command_id as string))]
  if (commandIds.length === 0) return rows
  const ends = (await window.redlog.events.commandEnds(commandIds).catch(() => [])) ?? []
  const endByCommand = new Map(ends.map((e) => [String(e.data.command_id), e]))
  const shown = new Set(rows.filter((e) => !isCommandStreamChunk(e)).map((e) => e.id))
  return rows.flatMap((e) => {
    if (!isCommandStreamChunk(e)) return [e]
    const end = endByCommand.get(e.data.command_id as string)
    if (!end) return [e]
    if (shown.has(end.id)) return []
    shown.add(end.id)
    return [end]
  })
}

async function resolveAndFold(
  rawItems: RedLogEvent[]
): Promise<{ rows: RedLogEvent[]; newFolds: Map<string, MarkerFold> }> {
  const markerIds = new Set(
    rawItems.filter((e) => e.agentType === 'marker' && !isMarkerAmendment(e)).map((e) => e.id)
  )
  const orphaned = rawItems
    .filter(isMarkerAmendment)
    .map((e) => String((e.data as Record<string, unknown>).markerId ?? ''))
    .filter((id) => id && !markerIds.has(id))

  let rows = rawItems
  if (orphaned.length > 0) {
    const originals = (await window.redlog.events.getById([...new Set(orphaned)])) ?? []
    for (const o of originals) markerIds.add(o.id)
    const seen = new Set<string>()
    rows = rawItems.flatMap((e) => {
      if (!isMarkerAmendment(e)) return [e]
      const id = String((e.data as Record<string, unknown>).markerId ?? '')
      const original = originals.find((o) => o.id === id)
      if (!original || seen.has(id)) return []
      seen.add(id)
      return [original]
    })
  }

  const amendments = markerIds.size > 0
    ? (await window.redlog.marker.amendments([...markerIds])) ?? []
    : []
  // Originals come from the page; amendments only from the fetch, so an
  // amendment that also matched the query is not counted twice.
  const newFolds = foldAllMarkers([...rows.filter((e) => !isMarkerAmendment(e)), ...amendments])
  return { rows: await foldLateOutputHits(rows), newFolds }
}

const PAGE_SIZE = 100
const selectPinIds = (s: { ids: readonly string[] }): readonly string[] => s.ids
// Date, time with seconds and the UTC suffix can occupy 20 mono characters.
const EVENT_ROW_GRID = 'grid-cols-[160px_112px_minmax(0,1fr)] @min-[720px]:grid-cols-[160px_112px_minmax(0,1fr)_132px]'

function readProjectPage(parsed: import('../../../core/query/contract').ParsedQuery, filter: ReturnType<typeof toEventFilter>, cursor?: string | null): Promise<import('../../../core/db/events').EventQueryResult> {
  if(!parsed.text.trim() && !parsed.conditions.length) return window.redlog.events.queryPage({...filter,limit:PAGE_SIZE,...(cursor?{cursor}:{})}).then(page=>({...page,bodyCoverage:undefined,toolSession:undefined}))
  return window.redlog.events.runQuery({parsed,filter,limit:PAGE_SIZE,...(cursor?{cursor}:{})}).then(unlessProjectChanged)
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

interface SearchPanelProps {
  onOpenInTimeline?: (eventId: string, ts: number) => void
  active?: boolean
  browse?: boolean
  controlledQuery?: string
  viewMode?: 'events' | 'activities'
  /** Empties the shared query field that owns the conditions. */
  onClearQuery?: () => void
  /** Where the activity count is drawn, when the host has a row for it. */
  statsSlot?: HTMLElement | null
  /** The event the operator arrived from; the activity holding it opens. */
  locateEventId?: string
  /** The located activity was closed; the host restores the operator's query. */
  onLocateEnd?: () => void
  /** The activity row selected, for the mark row. */
  onSelectEvent?: (anchor: MarkEventAnchor | null) => void
  /** UI v2 §9.3: show only the evidence basket's rows. The Feed's own
   *  filter, not the shared one: the Timeline and the export's "current
   *  filter" do not read it. */
  pinnedOnly?: boolean
  /** Turns `pinnedOnly` off, for "clear all" on an empty filtered list. */
  onClearPinned?: () => void
  /** UI v2 §3.3a: the batch bar's place in the context row, and its count. */
  batchSlot?: HTMLElement | null
  onBatch?: (count: number) => void
}

export function SearchPanel({ onOpenInTimeline, active = true, browse = false, controlledQuery, viewMode, onClearQuery, statsSlot, locateEventId, onLocateEnd, onSelectEvent, pinnedOnly = false, onClearPinned, batchSlot, onBatch }: SearchPanelProps = {}): JSX.Element {
  // Short (#360), the list keeps the height the padding took.
  const short = useShortViewport()
  const { filter: sharedFilter, clearAll: clearShared } = useSharedFilter()
  // The basket as it is now: a pin or an unpin while the filter is on reads
  // the list again.
  const pinIds = usePinBasket(selectPinIds)
  const pinsKey = pinnedOnly ? pinIds.join(',') : ''
  const clearConditions = useCallback(() => { clearShared(); onClearPinned?.() }, [clearShared, onClearPinned])
  const [query, setQuery] = useState('')
  const [localMode, setMode] = useState<'events' | 'activities'>('events')
  const mode = viewMode ?? localMode
  const [submitted, setSubmitted] = useState('')
  const [bodyCoverage, setBodyCoverage] = useState<BodySearchCoverage | undefined>()
  const [results, setResults] = useState<RedLogEvent[]>([])
  const [folds, setFolds] = useState<Map<string, MarkerFold>>(new Map())
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)
  const [castHits, setCastHits] = useState<CastHit[]>([])
  // Index completeness is a read that can fail or not have answered yet, and
  // neither is "fully indexed" (#298): ready / pending / unknown / failed.
  const castStatus = useReadState(() => window.redlog.events.castIndexStatus())
  const castStatusPhase=useRef(castStatus.state.phase)
  castStatusPhase.current=castStatus.state.phase
  const indexStatus = indexStatusOf(castStatus.state)
  const castPending = indexStatus.kind === 'pending'||indexStatus.kind==='partial' ? indexStatus.pending : 0
  const hasRecordings = (castStatus.state.value?.total ?? 0) > 0
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [castError, setCastError] = useState<string | null>(null)
  const [castsRestricted, setCastsRestricted] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [toolSession, setToolSession] = useState<{ toolUseId: string; sessionId: string; otherSessionIds: string[] } | null>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const searchSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const queryRef = useRef(query)
  const resultsRef = useRef<HTMLDivElement>(null)
  useKeepScroll(resultsRef, active)
  queryRef.current = query
  const { t } = useI18n()
  const parse: ParseOutcome | null = useMemo(() => query.trim() ? parseQuery(query) : null, [query])

  // Export is always the current view; an expanded activity does not narrow it.
  const exportQuery = controlledQuery ?? query
  // Filtered to the basket, the export is the basket: its ids as an explicit
  // pick, as the context row's export button sends them (the plan has no
  // pinned filter; no export reads the pins table).
  const picked = pinnedOnly ? pickedSubset() : null
  const exportRequest = useMemo<ExportRequest>(() => picked ? { format: 'json', subset: picked } : ({ format: 'json', subset: {
    kind: 'selection', projection: 'events', filter: toEventFilter(sharedFilter), query: exportQuery,
    ...(browse && mode === 'activities' ? { excludeHousekeeping: true } : {})
  } }), [sharedFilter, exportQuery, mode, browse, pinsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useContributeExport(active ? { label: t(pinnedOnly ? 'pins.export' : mode === 'activities' ? 'activity.exportMatches' : 'export.current'), request: exportRequest,
    ...(pinnedOnly ? (picked ? {} : { disabledReason: t('pins.exportEmpty') }) : browse || exportQuery.trim() ? {} : { disabledReason: t('export.enterQuery') }) } : null)

  const filtered = results
  const markerIds = useMemo(() => filtered.filter(isMarkerOriginal).map(e => e.id), [filtered])
  const cleanupIds = useCleanupTodoIds(active ? filtered[0]?.engagementId : undefined, markerIds)
  const listNav = useListKeyboard({
    count: filtered.length,
    enabled: active && mode === 'events',
    onActivate: (i) => { const e = filtered[i]; if (e) onOpenInTimeline?.(e.id, e.timestamp) },
    onJumpToTimeline: (i) => { const e = filtered[i]; if (e) onOpenInTimeline?.(e.id, e.timestamp) }
  })

  const buildSearchOpts = useCallback(() => {
    return { ...toEventFilter(sharedFilter), ...(pinnedOnly ? { pinned: true } : {}) }
  }, [sharedFilter.agentType, sharedFilter.source, sharedFilter.cleanupTodo, sharedFilter.targetId, sharedFilter.timeRange, sharedFilter.inScopeOnly, sharedFilter.hidePersonal, sharedFilter.tier, pinnedOnly, pinsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const doSearch = useCallback((q: string) => {
    abortRef.current?.abort()
    ++searchSeqRef.current
    setSearching(false)
    setLoadingMore(false)
    setSubmitted(q)
    setBodyCoverage(undefined)
    setCastsRestricted(false)
    if (q.length < 1 && !browse) {
      setResults([])
      setCastHits([])
      setSearched(false)
      setHasMore(false)
      setNextCursor(null)
      setSearchError(null)
      setCastError(null)
      setLoadMoreError(null)
      setToolSession(null)
      return
    }
    const outcome = parseQuery(q)
    if (!outcome.ok) {
      abortRef.current?.abort()
      setResults([])
      setCastHits([])
      setSearching(false)
      setSearched(false)
      setSearchError(null)
      setToolSession(null)
      return
    }
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    setSearching(true)
    setSearched(false)
    setSearchError(null)
    setCastError(null)
    setLoadMoreError(null)
    setResults([])
    setFolds(new Map())
    setToolSession(null)
    setHasMore(false)
    setNextCursor(null)
    const seq = ++searchSeqRef.current
    const opts = buildSearchOpts()
    // Cast index rows carry no target, event type, scope, tier or session, and
    // their time is the start of a ~1800-character chunk rather than of the
    // match, so these conditions cannot be applied to a recording hit; under
    // any of them recordings are left out rather than shown as if they
    // satisfied it. Hiding non-work traffic is not among them: it is on by
    // default, and recordings are searched whatever it says (decision
    // 2026-11-15 §1 item 4), at the cost that non-work output a recording
    // happened to capture can show.
    const castsUnfilterable = Boolean(
      opts.targetId || opts.agentType || opts.since != null || opts.before != null || opts.inScopeOnly || opts.tier || outcome.parsed.conditions.length
    )
    const castText = outcome.parsed.text.trim()
    setCastsRestricted(castsUnfilterable && castText !== '')
    if (mode === 'events') readProjectPage(outcome.parsed,opts).then(async (page) => {
      if (ac.signal.aborted || seq !== searchSeqRef.current) return
      const { rows, newFolds } = await resolveAndFold(page.items)
      if (ac.signal.aborted || seq !== searchSeqRef.current) return
      setBodyCoverage(page.bodyCoverage)
      setFolds(newFolds)
      setResults(rows)
      setHasMore(page.hasMore)
      setNextCursor(page.nextCursor)
      setToolSession(page.toolSession ?? null)
      setSearching(false)
      setSearched(true)
    }).catch((error: unknown) => {
      if (ac.signal.aborted || seq !== searchSeqRef.current) return
      setSearchError(errorText(error))
      setSearching(false)
      setSearched(true)
    })
    setCastHits([])
    if (mode === 'activities') { setSearching(false); setSearched(true) }
    if (!castsUnfilterable && castText) {
      // A saved-content re-read advances the event sequence within this same search.
      window.redlog.events.searchCasts(outcome.parsed.text, 50)
        .then((r) => {
          if (ac.signal.aborted) return
          setCastHits(r ?? [])
          setCastError(null)
          if(castStatusPhase.current==='loaded')castStatus.retry()
        })
        .catch((error: unknown) => {
          if (ac.signal.aborted) return
          setCastHits([])
          setCastError(errorText(error))
        })
    }
  }, [buildSearchOpts, mode, browse])

  const rereadEvents = async (): Promise<void> => {
    if (queryRef.current !== submitted || searching) return
    const outcome = parseQuery(submitted)
    if (!outcome.ok) return
    const seq = ++searchSeqRef.current
    const opts = buildSearchOpts()
    const depth = results.length
    setLoadingMore(true)
    setLoadMoreError(null)
    try {
      const first = await readProjectPage(outcome.parsed, opts)
      if (seq !== searchSeqRef.current) return
      const { rows: firstRows, newFolds } = await resolveAndFold(first.items)
      const rows = [...firstRows]
      let page = first
      while (seq === searchSeqRef.current && rows.length < depth && page.hasMore && page.nextCursor) {
        try {
          const next = await readProjectPage(outcome.parsed, opts, page.nextCursor)
          if (seq !== searchSeqRef.current) return
          const folded = await resolveAndFold(next.items)
          rows.push(...folded.rows)
          for (const [id, fold] of folded.newFolds) newFolds.set(id, fold)
          page = next
        } catch (error: unknown) {
          // Pages that folded away to nothing are not a result to show as
          // "no results": with no row to keep, this is a failed read.
          if (rows.length === 0) throw error
          break
        }
      }
      if (seq !== searchSeqRef.current) return
      setResults(rows)
      setFolds(newFolds)
      setBodyCoverage(page.bodyCoverage)
      setHasMore(page.hasMore)
      setNextCursor(page.nextCursor)
      setToolSession(first.toolSession ?? null)
      setSearchError(null)
    } catch (error: unknown) {
      if (seq !== searchSeqRef.current) return
      setResults([])
      setFolds(new Map())
      setBodyCoverage(undefined)
      setHasMore(false)
      setNextCursor(null)
      setToolSession(null)
      setSearchError(errorText(error))
    } finally {
      if (seq === searchSeqRef.current) setLoadingMore(false)
    }
  }
  const behind = useBodyIndexCatchUp(active && mode === 'events' ? bodyCoverage?.behind : undefined, () => void rereadEvents())

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return
    setLoadingMore(true)
    setLoadMoreError(null)
    const opts = buildSearchOpts()
    const seq = searchSeqRef.current
    try {
      const outcome = parseQuery(queryRef.current)
      if (!outcome.ok) return
      const page = await readProjectPage(outcome.parsed,opts,nextCursor)
      const { rows, newFolds } = await resolveAndFold(page.items)
      if (seq !== searchSeqRef.current) return
      setBodyCoverage(page.bodyCoverage)
      setResults((prev) => [...prev, ...rows])
      setFolds((prev) => {
        const merged = new Map(prev)
        for (const [k, v] of newFolds) merged.set(k, v)
        return merged
      })
      setHasMore(page.hasMore)
      setNextCursor(page.nextCursor)
    } catch (error: unknown) {
      if (seq === searchSeqRef.current) setLoadMoreError(errorText(error))
    } finally {
      if (seq === searchSeqRef.current) setLoadingMore(false)
    }
  }, [nextCursor, loadingMore, buildSearchOpts])


  useEffect(() => {
    // A keystroke's pending search closed over the filter as it was. This
    // search already uses the new one, so the old one must not land after it.
    if (debounceRef.current) { clearTimeout(debounceRef.current); debounceRef.current = null }
    if (active && (query.length >= 1 || browse)) doSearch(query)
  }, [sharedFilter.agentType, sharedFilter.source, sharedFilter.cleanupTodo, sharedFilter.targetId, sharedFilter.timeRange, sharedFilter.inScopeOnly, sharedFilter.hidePersonal, sharedFilter.tier, pinnedOnly, pinsKey, mode, active])

  useEffect(() => () => { abortRef.current?.abort(); ++searchSeqRef.current; if (debounceRef.current) clearTimeout(debounceRef.current) }, [])

  const onChange = useCallback((val: string) => {
    setQuery(val)
    setSearching(val.trim().length > 0)
    abortRef.current?.abort(); ++searchSeqRef.current
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => doSearch(val), 300)
  }, [doSearch])

  useEffect(() => {
    if (active && controlledQuery !== undefined && controlledQuery !== query) onChange(controlledQuery)
  }, [controlledQuery, active])

  return (
    <div className={`${short ? 'py-1' : 'py-4'} h-full flex flex-col`}>
      {viewMode === undefined && <div className="flex flex-wrap gap-2 mb-3 px-pad shrink-0" role="group" aria-label={t('activity.view')}>
        <Button level="quiet" size="compact" aria-pressed={mode === 'activities'} onClick={() => setMode('activities')}>{t('activity.operations')}</Button>
        <Button level="quiet" size="compact" aria-pressed={mode === 'events'} onClick={() => setMode('events')}>{t('activity.rawEvents')}</Button>
      </div>}
      {controlledQuery === undefined && <div className="relative mb-3 px-pad shrink-0">
        <input
          value={query}
          data-testid="search-input"
          onChange={(e) => onChange(e.target.value)}
          placeholder={t('search.placeholder')}
          autoFocus
          className={`w-full bg-redlog-elevated border border-redlog-border rounded-lg px-4 py-2.5 text-sm text-redlog-text font-mono focus:border-redlog-accent placeholder-redlog-text-faint ${FIELD_FOCUS_RING}`}
        />
        {searching && (
          <span className="absolute right-3 top-3 text-redlog-text-dim text-xs">...</span>
        )}
      </div>}

      <div data-testid="search-results" ref={resultsRef} className={`flex-1 overflow-auto min-h-0 px-pad ${SCROLL_GUTTER} ${query !== submitted ? 'opacity-50' : ''}`} inert={query !== submitted} aria-busy={query !== submitted || searching}>
        {parse && (
          <div className="mb-2">
            <QueryReadout outcome={parse} testId="search-query" unparsableTitle={t('search.queryUnparsable')} />
          </div>
        )}
        {(browse || mode === 'activities') && (browse || submitted.trim()) && (() => {
          const parsed = parseQuery(submitted)
          return parsed.ok ? <div hidden={mode !== 'activities'}><ActivityResults active={active && mode === 'activities'} statsSlot={statsSlot} onClearQuery={onClearQuery} onClearConditions={clearConditions} locateEventId={locateEventId} onLocateEnd={onLocateEnd} onSelectEvent={onSelectEvent} request={{ parsed: parsed.parsed, filter: buildSearchOpts(), ...(browse ? { excludeHousekeeping: true } : {}) }} refreshKey={pinsKey} batchSlot={batchSlot} onBatch={onBatch} onOpen={onOpenInTimeline} /></div> : null
        })()}
        <SearchCoverage coverage={bodyCoverage} behind={behind} />
        {mode === 'events' && toolSession && (
          <div data-testid="search-tool-session" role="status" className="mb-3 rounded border border-redlog-cyan/40 bg-redlog-cyan/10 px-3 py-2 text-xs text-redlog-cyan">
            {t('search.queryToolSession', { tool: toolSession.toolUseId, session: toolSession.sessionId })}
          </div>
        )}
        {mode === 'events' && searchError && (
          <div data-testid="search-error" role="alert" className="mb-3 rounded border border-redlog-danger/40 bg-redlog-danger/12 px-3 py-2 text-sm text-redlog-text">
            <div className="font-medium">{t('search.failedTitle')}</div>
            <div className="mt-1 text-xs text-redlog-text-dim">{t('search.failedBody')}</div>
            <div className="mt-1 truncate font-mono text-xs text-redlog-text-faint" title={searchError}>{searchError}</div>
            <button type="button" onClick={() => doSearch(queryRef.current)} className="mt-2 text-xs text-redlog-danger underline hover:text-redlog-text">
              {t('common.retry')}
            </button>
          </div>
        )}
        {castError && !searchError && searched && (
          <div data-testid="search-partial-warning" role="status" className="mb-3 rounded border border-redlog-warn/40 bg-redlog-warn/12 px-3 py-2 text-xs text-redlog-warn">
            <div className="font-medium">{t('search.partialTitle')}</div>
            <div className="mt-1 text-redlog-text-dim">{t('search.partialBody')}</div>
            <button type="button" onClick={() => doSearch(queryRef.current)} className="mt-2 text-xs text-redlog-warn underline hover:text-redlog-warn">
              {t('common.retry')}
            </button>
          </div>
        )}
        {/* Whether the recordings index has been read is not known — either it
            has not answered or it could not. An empty or short output search
            is not authoritative then, and the panel must not read as if it
            were. Results below stay usable. ("pending" has its own wording,
            shown with the recording hits.) */}
        {searched && (indexStatus.kind === 'unknown' || indexStatus.kind === 'failed') && (
          <div data-testid="search-index-status" data-kind={indexStatus.kind} role="status" className="mb-3 rounded border border-redlog-warn/40 bg-redlog-warn/12 px-3 py-2 text-xs text-redlog-warn">
            <div className="font-medium">
              {indexStatus.kind === 'failed' ? t('castSearch.statusFailed') : t('castSearch.statusUnknown')}
            </div>
            <div className="mt-1 text-redlog-text-dim">{t('castSearch.statusIncomplete')}</div>
            {indexStatus.kind === 'failed' && indexStatus.error && (
              <div className="mt-1 truncate font-mono text-xs text-redlog-text-faint" title={indexStatus.error}>{indexStatus.error}</div>
            )}
            <button type="button" onClick={castStatus.retry} className="mt-2 text-xs text-redlog-warn underline hover:text-redlog-warn">
              {t('common.retry')}
            </button>
          </div>
        )}
        {searched && indexStatus.kind==='partial' && <p role="status" className="mb-2 text-xs text-redlog-warn">
          {t('castSearch.coverageFailures',indexStatus)}
        </p>}
        <div hidden={mode !== 'events'}>
        {!searched && !searching && (
          <div className="text-redlog-text-faint text-sm text-center mt-8">
            {t('search.hint')}
          </div>
        )}
        {searched && !searchError && results.length === 0 && castHits.length === 0 && (
          <div className="text-redlog-text-faint text-sm text-center mt-8">
            {narrowsEvents(buildSearchOpts()) ? <>
              {t('search.noEventsFiltered')}
              {clearConditions && <button type="button" onClick={clearConditions} className="ml-2 underline hover:text-redlog-text focus-visible:outline focus-visible:outline-redlog-accent">{t('filter.clearAll')}</button>}
            </> : t('search.noResults', { query })}
            {mode === 'events' && query.trim() && <SearchScopeNote />}
            {castPending > 0 && (
              <p className="text-xs text-redlog-warn/80 mt-2" role="status">
                {t('castSearch.stillIndexing', { pending: castPending })}
              </p>
            )}
          </div>
        )}
        {results.length > 0 && (() => {
          return (
          <>
            <div className="text-redlog-text-dim text-xs mb-2">
              {t('list.loaded', { count: filtered.length })}
            </div>
            <div className="@container flex flex-col" {...listNav.containerProps} aria-label={t('search.resultsLabel', { count: filtered.length })}>
              {filtered.map((e, i) => {
                const rowProps = listNav.itemProps(i)
                const source = agentTypeLabel(e.agentType, t)
                const fold = folds.get(e.id)
                const summary = eventSummary(e, t, fold)
                return (
                  <div key={e.id} className={`${listRow.background} ${onOpenInTimeline ? listRow.hover : ''}`}>
                    <div className={listRow.rule}>
                      <button
                        {...rowProps}
                        ref={(el) => rowProps.ref(el)}
                        onClick={() => { rowProps.onClick(); onOpenInTimeline?.(e.id, e.timestamp) }}
                        disabled={!onOpenInTimeline}
                        className={`${EVENT_ROW_GRID} ${listRow.box} ${listRow.meta} ${listRow.focus} disabled:cursor-default`}
                        title={onOpenInTimeline ? t('search.openInTimeline') : undefined}
                      >
                        <time className="font-mono tabular-nums whitespace-nowrap text-redlog-text-faint">
                          {formatWhen(e.timestamp, { seconds: true })}
                        </time>
                        <span title={source} className="truncate text-redlog-text-dim">{source}</span>
                        <span className={listRow.content}>
                          {cleanupIds.has(e.id) && <span data-testid="cleanup-todo-label" className="shrink-0 text-redlog-text-dim">{t('marker.cleanupTag')}</span>}
                          <span title={hoverTitle(e, summary, fold, t)} className={listRow.primary}>{summary}</span>
                          {fold && (
                            <span
                              data-testid="marker-amend-count"
                              className="text-redlog-text-dim font-mono tabular-nums shrink-0"
                              title={t('marker.amendedTimesHint')}
                            >
                              {t('marker.amendedTimes', { count: fold.amendCount })}
                            </span>
                          )}
                        </span>
                        <span className={`${listRow.target} text-right`}>{e.targetId ?? ''}</span>
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
            {hasMore && (
              <>
                {loadMoreError && (
                  <div data-testid="search-load-more-error" role="alert" className="mt-2 text-center text-xs text-redlog-warn">
                    {t('search.loadMoreFailed')}
                  </div>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-redlog-text-faint">
                  <Button size="compact" onClick={loadMore} disabled={loadingMore}>
                    {loadingMore ? t('search.loading') : t('search.loadMore')}
                  </Button>
                </div>
              </>
            )}
          </>
        )})()}

        </div>
        {/* Said only when something was left out: the status read already
            counts the project's recordings, so a project with none says nothing. */}
        {searched && castsRestricted && hasRecordings && <p role="status" className="mt-3 text-xs text-redlog-warn">{t('activity.castsRestricted')}</p>}
        {searched && castHits.length === 50 && <p role="status" className="mt-3 text-xs text-redlog-warn">{t('activity.castLimit')}</p>}
        {searched && (
          <CastResults
            hits={castHits}
            pending={castPending}
            onOpenAt={onOpenInTimeline ? (tMs) => onOpenInTimeline('', tMs) : undefined}
          />
        )}
      </div>
    </div>
  )
}
