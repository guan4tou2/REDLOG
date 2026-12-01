import { ArrowUpRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ActivityKind, ActivityPage, ActivityRequest, ActivitySummary } from '../../../core/activity-contract'
import type { BodySearchCoverage } from '../../../core/http-body-index'
import { useI18n } from '../i18n'
import { useReadState } from '../lib/readState'
import { useBodyIndexCatchUp, type IndexBehind } from '../lib/bodyIndexCatchUp'
import { eventTitle, type Translate } from '../lib/eventTitle'
import { titleWithoutExit } from '../lib/timelineCard'
import { listRow } from '../lib/listRow'
import type { MarkEventAnchor } from '../lib/markAnchor'
import { foldSystemRuns } from '../lib/activityFolds'
import { useListKeyboard } from '../lib/useListKeyboard'
import { formatDate, formatTime } from '../lib/time'
import { Button } from './Button'
import { activityResultLabel } from '../lib/commandStatus'
import { ActivityReader, sourceName } from './ActivityReader'
import { ActivityPreview } from './ActivityPreview'
import { ActivityAround } from './ActivityAround'
import { narrowsEvents } from '../lib/filterNarrowing'

/** time | kind | content | target | result | source (01-activity prototype).
 *  The list is the container; narrow, the target column goes first. */
const ROW_GRID = 'grid-cols-[72px_16px_minmax(0,1fr)_104px_72px] @min-[720px]:grid-cols-[72px_16px_minmax(0,1fr)_132px_104px_72px]'
/** The kind of activity as one leading mark. Chosen by the projection's kind,
 *  not by event type: an HTTP exchange and an AI tool call are kinds already. */
const KIND_GLYPH: Record<ActivityKind, string> = { command: '$', http: '→', tool: '◇', message: '◇', event: '·' }
/** What `eventTitle` leads a title with to say its kind. The glyph column says
 *  it on this row, so the content does not begin with it again. */
const KIND_LEAD: Partial<Record<ActivityKind, string>> = { command: '$ ', http: '[req] ' }
/** The row's content: the anchor's title, less what another column of the same
 *  row states — the kind (the glyph) and the exit code, when the result column
 *  shows that code. A result with no code leaves the title as it is. */
function rowTitle(item: ActivitySummary, t: Translate): string {
  const title = eventTitle(item.anchor, t)
  const lead = KIND_LEAD[item.kind]
  const body = lead && title.startsWith(lead) ? title.slice(lead.length) : title
  return titleWithoutExit(body, item.result?.exitCode)
}
const PAGE_SIZE = 50

export function SearchCoverage({ coverage, behind }: { coverage?: BodySearchCoverage; behind?: IndexBehind }): JSX.Element | null {
  const { t } = useI18n()
  const describe=(counts:Partial<BodySearchCoverage>):string[] => (['missing','limited','partial','pending','binary','failed','unsupported'] as const)
    .filter(status=>(counts[status]??0)>0).map(status=>t(`activity.coverage.${status}`,{count:counts[status]??0}))
  const issues=coverage?.sources?.flatMap(source=>{
    const states=describe(source)
    if(!states.length)return []
    const label=source.kind==='ai-raw'?t('content.field.ai_raw'):source.kind==='artifact'?t('content.field.artifact'):t('activity.coverage.body')
    return [`${label}: ${states.join(' · ')}`]
  })??(coverage ? describe(coverage) : [])
  if (!behind && !issues.length) return null
  return <>
    {behind && <p role="status" className="mb-2 text-xs text-amber-300">{t('activity.coverage.behind', { done: Math.max(0, behind.total - behind.rows), total: behind.total })}</p>}
    {issues.length > 0 && <p role="status" className="mb-2 text-xs text-amber-300">{issues.join(' · ')}</p>}
  </>
}

/** Same parsed query and EventFilter as raw Search; grouping happens in SQL. */
/** What the list is told about an arrival and about the filter bar. */
interface ActivityListHooks {
  /** The event the operator came from. The activity holding it is opened once
   *  the page answers the request that names it. */
  locateEventId?: string
  /** The located activity was closed: the host gives the operator's own query back. */
  onLocateEnd?: () => void
  /** Clears the filter bar's conditions, when an empty list is theirs to answer for. */
  onClearConditions?: () => void
  /** The row the cursor is on, or null when there is none or the list is not the one shown. */
  onSelectEvent?: (anchor: MarkEventAnchor | null) => void
}

function ActivityReadError({ error, retry }: { error: string; retry: () => void }): JSX.Element {
  const { t } = useI18n()
  return <div role="alert" title={error} className="mb-3 rounded border border-redlog-border px-3 py-2 text-sm">
    <p className="font-medium text-redlog-text">{t('search.failedTitle')}</p>
    <p className="mt-1 text-redlog-text-dim">{t('search.failedBody')}</p>
    <Button type="button" level="quiet" size="compact" className="mt-2" onClick={retry}>{t('common.retry')}</Button>
  </div>
}

export function ActivityResults({ request, onOpen, onClearQuery, active = true, statsSlot, ...hooks }: { active?: boolean; statsSlot?: HTMLElement | null; onClearQuery?: () => void; request: Omit<ActivityRequest, 'projectId'>; onOpen?: (id: string, ts: number) => void } & ActivityListHooks): JSX.Element {
  const { t } = useI18n()
  const project = useReadState(async () => {
    const config = await window.redlog.config.get() as { engagement?: unknown }
    const engagement = config.engagement as { id?: unknown } | undefined
    if (typeof engagement?.id !== 'string' || !engagement.id) throw new Error(t('content.status.denied'))
    return engagement.id
  })
  if (project.state.phase === 'failed') return <ActivityReadError error={project.state.error} retry={project.retry} />
  if (!project.state.value) return <span role="status">{t('search.loading')}</span>
  return <ActivityList key={`${project.state.value}:${JSON.stringify(request)}`} active={active} request={{ ...request, projectId: project.state.value }} onOpen={onOpen} onClearQuery={onClearQuery} statsSlot={statsSlot} {...hooks} />
}
function ActivityList({ request, onOpen, onClearQuery, active, statsSlot, locateEventId, onLocateEnd, onClearConditions, onSelectEvent }: { active: boolean; statsSlot?: HTMLElement | null; onClearQuery?: () => void; request: ActivityRequest; onOpen?: (id: string, ts: number) => void } & ActivityListHooks): JSX.Element {
  const { t } = useI18n()
  const readPage = (cursor?: string): Promise<ActivityPage> =>
    window.redlog.events.activityPage({ ...request, ...(cursor ? { cursor } : {}), limit: PAGE_SIZE })
  // A catch-up read replaces the cursor chain and invalidates any pending load-more.
  const pageRead = useRef<{ restore: number | null }>({ restore: null })
  const alive = useRef(true)
  const read = useReadState(async () => {
    const reading = pageRead.current
    const depth = reading.restore
    try {
      let page = await readPage()
      if (depth === null) return page
      const items = [...page.items]
      while (items.length < depth && page.hasMore && page.nextCursor && alive.current && pageRead.current === reading) {
        try {
          page = await readPage(page.nextCursor)
        } catch {
          break
        }
        items.push(...page.items)
      }
      return { ...page, items }
    } finally {
      reading.restore = null
    }
  })
  const [expanded, setExpanded] = useState<string | null>(null)
  // System-event folds the operator opened, by the first row's id.
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set())
  // The operation being read in the Reader, by id so a refresh does not move it.
  const [readerId, setReaderId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Raw arrivals may not match this query; only promise a fresh read.
  const [newEvents, setNewEvents] = useState(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  /** Loads the next page; answers the operations it added, for a caller that reads on into them. */
  const more = async (): Promise<ActivitySummary[]> => {
    const current = read.state.value
    if (!current?.nextCursor || busy || pageRead.current.restore !== null) return []
    const reading = pageRead.current
    setBusy(true); setError(null)
    try {
      const next = await readPage(current.nextCursor)
      if (!alive.current || pageRead.current !== reading) return []
      read.update(() => ({ ...next, items: [...current.items, ...next.items] }))
      return next.items
    } catch (e) { if (alive.current && pageRead.current === reading) setError(String(e)); return [] }
    finally { if (alive.current && pageRead.current === reading) setBusy(false) }
  }
  useEffect(() => window.redlog.events.onNewBatch(() => setNewEvents(true)), [])
  const retry = (): void => { setNewEvents(false); setError(null); read.retry() }
  const refresh = (): void => {
    if (pageRead.current.restore !== null) pageRead.current = { restore: null }
    retry()
  }
  const page = read.state.value
  // When shown again, the list resumes polling and reads status within a second.
  const behind = useBodyIndexCatchUp(active ? page?.bodyCoverage?.behind : undefined, () => {
    if (!page || read.state.phase === 'loading') return
    pageRead.current = { restore: page.items.length }
    setBusy(false)
    retry()
  })
  const restoring = pageRead.current.restore !== null
  const readerIndex = page && readerId !== null ? page.items.findIndex(item => item.id === readerId) : -1
  // Stepping past the last loaded operation loads the next page, then reads on.
  const step = (direction: -1 | 1): void => {
    if (!page || readerIndex < 0) return
    const next = readerIndex + direction
    if (next >= 0 && next < page.items.length) { setReaderId(page.items[next].id); setExpanded(page.items[next].id); return }
    if (direction === 1 && page.hasMore) {
      void more().then((added) => { if (added.length > 0 && alive.current) { setReaderId(added[0].id); setExpanded(added[0].id) } })
    }
  }
  // Arriving from a Timeline event. Only the request that names the event
  // counts: the one on screen while the typed query catches up is not it.
  const locating = locateEventId && request.parsed.conditions.some((c) => c.field === 'event' && c.value === locateEventId) ? locateEventId : null
  const located = useRef<string | null>(null)
  const locatedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!locating || !page || locatedFor.current === locating) return
    locatedFor.current = locating
    const holder = page.items.find((item) => item.matchedPreview.ids.includes(locating) || item.sourcePreview.ids.includes(locating) || item.anchor.id === locating)
    if (!holder) return
    located.current = holder.id
    setExpanded(holder.id)
  }, [locating, page])
  // Closing the row is leaving the record; stepping in the Reader moves the
  // open row but does not.
  useEffect(() => {
    if (located.current && expanded === null) { located.current = null; onLocateEnd?.() }
  }, [expanded]) // eslint-disable-line react-hooks/exhaustive-deps
  // Matched vs context is only a fact once a query splits a group's sources
  // into hits and everything else. With no query every group is 1 matched /
  // 0 context, so the same "命中 1 · 相關 0" would repeat down the whole
  // list and say nothing.
  const filtering = request.parsed.text.trim().length > 0 || request.parsed.conditions.length > 0
  // A query asked for these rows; of what it matched only clean scope
  // verdicts fold (src/renderer/src/lib/activityFolds.ts).
  const segments = useMemo(() => (page ? foldSystemRuns(page.items, !filtering) : []), [page, filtering])
  // A run holding the open row or the Reader's row stays open.
  const foldOpen = (seg: { key: string; items: ActivitySummary[] }): boolean =>
    openFolds.has(seg.key) || seg.items.some((it) => it.id === expanded || it.id === readerId)
  // What ↑ ↓ move through, top to bottom as drawn: every row, and the one
  // line a folded run of system events is. The list is one Tab stop (§9); it
  // was a Tab stop per row, fifty presses to get past a page of it, and the
  // one list in the app the arrow keys did nothing in.
  const stops = useMemo(() => {
    const out: Array<{ id: string; item?: ActivitySummary; fold?: string }> = []
    for (const seg of segments) {
      if (seg.kind === 'item') { out.push({ id: seg.item.id, item: seg.item }); continue }
      out.push({ id: `fold:${seg.key}`, fold: seg.key })
      if (foldOpen(seg)) for (const it of seg.items) out.push({ id: it.id, item: it })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segments, openFolds, expanded, readerId])
  const stopAt = useMemo(() => new Map(stops.map((stop, i) => [stop.id, i])), [stops])
  const toggleFold = (key: string): void => setOpenFolds((prev) => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key); else next.add(key)
    return next
  })
  const listNav = useListKeyboard({
    count: stops.length,
    // The Reader is a dialog over the list and has its own keys.
    enabled: readerId === null,
    onActivate: (i) => {
      const stop = stops[i]
      if (stop?.item) { const id = stop.item.id; setExpanded((open) => (open === id ? null : id)) }
      else if (stop?.fold) toggleFold(stop.fold)
    },
    onJumpToTimeline: (i) => { const item = stops[i]?.item; if (item) onOpen?.(item.anchor.id, item.anchor.timestamp) }
  })
  // The selection is a row, not a position. A list read again (a refresh, the
  // index catching up) may hold that row at another index; it is found again
  // without taking the focus from wherever the operator has put it since.
  const selectedStop = useRef<string | null>(null)
  useEffect(() => {
    selectedStop.current = listNav.index >= 0 ? stops[listNav.index]?.id ?? null : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listNav.index])
  useEffect(() => {
    const id = selectedStop.current
    if (id === null || stops[listNav.index]?.id === id) return
    listNav.retarget(stopAt.get(id) ?? -1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stops])
  // The mark row cites the row the cursor is on; none selected, it marks now.
  const cursorItem = listNav.index >= 0 ? stops[listNav.index]?.item : undefined
  const cursorId = active ? cursorItem?.anchor.id : undefined
  const cursorTs = cursorItem?.anchor.timestamp ?? 0
  const cursorTitle = cursorItem ? eventTitle(cursorItem.anchor, t) : ''
  useEffect(() => {
    onSelectEvent?.(cursorId ? { id: cursorId, ts: cursorTs, title: cursorTitle } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursorId, cursorTs, cursorTitle])
  useEffect(() => () => onSelectEvent?.(null), []) // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="min-w-0" aria-busy={read.state.phase === 'loading' || busy}>
    {read.state.phase === 'loading' && !restoring && <span role="status">{t('search.loading')}</span>}
    {/* Retry reads the list again from the top, for a failed next page too: the
        cursor it failed on may be the reason (the index moved under it), and
        asking for that page again would fail the same way for ever. */}
    {(read.state.phase === 'failed' || error !== null) && <ActivityReadError error={error ?? (read.state.phase === 'failed' ? read.state.error : '')} retry={refresh} />}
    {page && (() => {
      return <>
      <SearchCoverage coverage={page.bodyCoverage} behind={behind} />
      {(() => {
        // The count and what acts on it. With a host row to sit in (the
        // workspace's tab row) it goes there instead of taking a row of its
        // own, and only while this reading is the one shown.
        const stats = <div data-testid="activity-stats" className={`flex flex-wrap items-center gap-2 text-xs text-redlog-text-dim ${statsSlot ? '' : 'mb-2 justify-between'}`}>
          <span>{t('activity.count', { groups: page.totalGroups })}
            {filtering && onClearQuery && <button type="button" data-testid="activity-clear-filter" onClick={onClearQuery} className="ml-2 underline hover:text-redlog-text focus-visible:outline focus-visible:outline-red-400">{t('activity.clearFilter')}</button>}
          </span>
          {newEvents && <button type="button" data-testid="activity-new-events" onClick={refresh} className="underline underline-offset-2 text-redlog-text-dim hover:text-redlog-text focus-visible:outline focus-visible:outline-red-400">{t('activity.refresh')}</button>}
        </div>
        if (!statsSlot) return stats
        return active ? createPortal(stats, statsSlot) : null
      })()}
      {page.items.length === 0 && (() => {
        // Three different empties: the filter bar's conditions emptied it, a
        // typed query matched nothing, or there is nothing recorded to match.
        const narrowed = narrowsEvents(request.filter)
        return <p data-testid="activity-empty" className="text-sm text-redlog-text-faint">
          {t(narrowed ? 'activity.noMatchesFiltered' : filtering ? 'activity.noMatches' : 'activity.empty')}
          {narrowed && onClearConditions && <button type="button" data-testid="activity-clear-conditions" onClick={onClearConditions} className="ml-2 underline hover:text-redlog-text focus-visible:outline focus-visible:outline-red-400">{t('filter.clearAll')}</button>}
        </p>
      })()}
      <div data-testid="activity-list" className="@container flex flex-col" {...listNav.containerProps}
        aria-label={t('activity.count', { groups: page.totalGroups })}
        onKeyDown={(e) => {
          // One layer per Escape: the open row closes first, and the focus is
          // put back on it, since what held it (a button in the row's body) goes.
          if (e.key === 'Escape' && expanded !== null && !e.defaultPrevented && readerId === null) {
            e.preventDefault()
            const at = stopAt.get(expanded) ?? -1
            setExpanded(null)
            if (at !== listNav.index) listNav.setIndex(at)
            else e.currentTarget.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus({ preventScroll: true })
            return
          }
          // The open row's body has controls of its own; its keys are its own.
          if ((e.target as HTMLElement).closest?.('[data-testid="activity-summary"]')) return
          listNav.containerProps.onKeyDown(e)
        }}>
        {(() => {
          const day = (at: number): JSX.Element | null => (at === 0 || formatDate(page.items[at - 1].firstAt) !== formatDate(page.items[at].firstAt))
            ? <div data-testid="activity-day" role="separator" className="mt-2 flex h-7 items-center gap-3 text-xs text-redlog-text-dim select-none">
              <span className="h-px w-4 bg-redlog-border-subtle" /><span>{formatDate(page.items[at].firstAt) === formatDate(Date.now()) && `${t('activity.today')} `}<span className="font-mono tabular-nums">{formatDate(page.items[at].firstAt)}</span></span><span className="h-px flex-1 bg-redlog-border-subtle" />
            </div>
            : null
          const row = (item: ActivitySummary, at: number, withDay: boolean): JSX.Element => <div key={item.id} className="min-w-0">
          {withDay && day(at)}
          <div className={`${listRow.background} ${expanded === item.id ? 'bg-redlog-elevated' : listRow.hover}`}>
          <div className={listRow.rule}>
          <button type="button" data-testid="activity-row" {...(stopAt.has(item.id) ? listNav.itemProps(stopAt.get(item.id)!) : {})}
            aria-expanded={expanded === item.id} className={`${ROW_GRID} ${listRow.box} ${listRow.meta} ${listRow.focus}`}
            onClick={() => { if (stopAt.has(item.id)) listNav.setIndex(stopAt.get(item.id)!); setExpanded(expanded === item.id ? null : item.id) }}>
            <time className="font-mono tabular-nums text-redlog-text-dim">{formatTime(item.firstAt, { seconds: true })}</time>
            {(() => {
              const r = activityResultLabel(item, t)
              const source = sourceName(item, t)
              const kind = `${source} · ${t(item.kind === 'tool' ? `activity.tool.${item.toolAction}` : `activity.kind.${item.kind}`)}`
              const target = item.anchor.targetId
              const title = rowTitle(item, t)
              return <>
                <span data-testid="activity-kind" role="img" aria-label={kind} title={kind} className="text-center font-mono text-redlog-text-faint">{KIND_GLYPH[item.kind] ?? '·'}</span>
                <span data-testid="activity-content" className={listRow.content}>
                  <span className={listRow.primary} title={title}>{title}</span>
                  {filtering && <span className="shrink-0 text-redlog-text-dim">{t('activity.sources', { matches: item.matchedCount, context: item.contextCount })}</span>}
                </span>
                <span data-testid="activity-target" title={target ?? undefined} className={listRow.target}>{target ?? ''}</span>
                {/* A failure carries a word as well as its colour; success is the
                    code alone; a state not known shows nothing (lib/commandStatus). */}
                <span data-testid="activity-result" title={r?.title} className={`overflow-hidden text-ellipsis whitespace-nowrap text-right font-mono tabular-nums ${r?.tone === 'fail' ? 'font-medium text-red-300' : r?.tone === 'neutral' ? 'text-amber-300' : 'text-redlog-text-dim'}`}>
                  {r && r.title && r.title !== r.text ? <><span aria-hidden="true">{r.text}</span><span className="sr-only">{r.title}</span></> : r?.text ?? ''}
                </span>
                <span data-testid="activity-row-source" title={source} className="min-w-0 truncate text-right text-redlog-text-faint">{source}</span>
              </>
            })()}
          </button>
          {expanded === item.id && <div data-testid="activity-summary" className="pb-3 space-y-2">
            <ActivityPreview item={item} request={request} snapshot={page.snapshot} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button level="primary" size="compact" data-testid="activity-read" onClick={() => setReaderId(item.id)}>{t('activity.reader.open')} <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden /></Button>
                {onOpen && <Button size="compact" data-testid="activity-locate" onClick={() => onOpen(item.anchor.id, item.anchor.timestamp)}>{t('activity.reader.locate')}</Button>}
              </div>
              {/* Hit counts are on the row while a query is active, and the
                  session and PID are under 事件資訊 in the Reader. With no
                  query the row has no count, so the source count is said here. */}
              {!filtering && <p data-testid="activity-summary-meta" className="text-xs text-redlog-text-faint">{t('activity.summary.sources', { count: item.sourceCount })}</p>}
            </div>
            <ActivityAround item={item} projectId={request.projectId} scope={{ inScopeOnly: request.filter?.inScopeOnly, hidePersonal: request.filter?.hidePersonal }} />
          </div>}
          </div>
          </div>
        </div>
          return segments.map((seg) => {
            if (seg.kind === 'item') return row(seg.item, seg.at, true)
            const open = foldOpen(seg)
            const foldAt = stopAt.get(`fold:${seg.key}`)
            const toggle = (): void => { if (foldAt !== undefined) listNav.setIndex(foldAt); toggleFold(seg.key) }
            return <div key={`fold:${seg.key}`} className="min-w-0">
              {day(seg.at)}
              <div className={`${listRow.background} ${listRow.hover}`}>
                <div className={listRow.rule}>
                  <button type="button" data-testid="activity-system-fold" {...(foldAt !== undefined ? listNav.itemProps(foldAt) : {})} aria-expanded={open} onClick={toggle}
                    className={`${ROW_GRID} ${listRow.box} ${listRow.meta} ${listRow.focus}`}>
                    <time className="font-mono tabular-nums text-redlog-text-faint">{formatTime(seg.items[0].firstAt, { seconds: true })}</time>
                    <span aria-hidden="true" className="text-center font-mono text-redlog-text-faint">{KIND_GLYPH.event}</span>
                    <span className="col-[3/-1] min-w-0 text-redlog-text-dim">{t('activity.systemFold', { count: seg.items.length })} <span aria-hidden="true" className={`inline-block transition-transform ${open ? 'rotate-90' : ''}`}>›</span></span>
                  </button>
                </div>
              </div>
              {open && <div className="flex flex-col pl-3 border-l border-redlog-border-subtle">
                {seg.items.map((it, k) => row(it, seg.at + k, false))}
              </div>}
            </div>
          })
        })()}
      </div>
      {/* A paged list must not look complete: say how much of it is here. */}
      {page.hasMore && <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-redlog-text-faint">
        <span data-testid="activity-loaded" className="font-mono tabular-nums">{t('list.loadedOfTotal', { shown: page.items.length, total: page.totalGroups })}</span>
        {error === null && <Button size="compact" disabled={busy || restoring} onClick={() => void more()}>{t('search.loadMore')}</Button>}
      </div>}
      {readerIndex >= 0 && <ActivityReader items={page.items} index={readerIndex} request={request} snapshot={page.snapshot} active={active} filtering={filtering}
        hasMore={page.hasMore} loading={busy || restoring}
        onStep={step} onClose={() => setReaderId(null)}
        // The Reader stays open under the Timeline, so coming back lands where the reading was (#589).
        onLocate={onOpen ? (event) => onOpen(event.id, event.timestamp) : undefined} />}
      </>
    })()}
  </div>
}
