import { ArrowUpRight } from '@phosphor-icons/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ActivityDeliveryAction, ActivityKind, ActivityPage, ActivityRequest, ActivitySummary } from '../../../core/activity-contract'
import type { BodySearchCoverage } from '../../../core/http-body-index'
import { useI18n } from '../i18n'
import { useReadState } from '../lib/readState'
import { useBodyIndexCatchUp, type IndexBehind } from '../lib/bodyIndexCatchUp'
import { eventTitle } from '../lib/eventTitle'
import { listRow } from '../lib/listRow'
import type { MarkEventAnchor } from '../lib/markAnchor'
import { foldSystemRuns } from '../lib/activityFolds'
import { ACTIVITY_DELIVERY_SHORTCUT } from '../lib/shortcuts'
import { useListKeyboard } from '../lib/useListKeyboard'
import { formatDate, formatTime } from '../lib/time'
import { useEscapeLayer } from '../lib/escapeStack'
import { fromLocalInputValue, toLocalInputValue } from '../lib/timeRangeInput'
import { Button } from './Button'
import { ActivityReader } from './ActivityReader'
import { useDeliveryExclusions } from '../hooks/useDeliveryExclusions'
import { reopenDay0 } from '../lib/day0Store'
import { useCleanupTodoIds } from '../hooks/useCleanupTodoIds'
import { isMarkerOriginal } from '../lib/markerFold'
import { unlessProjectChanged } from '../../../core/ipc-outcome'
import { ActivityRowCells, KindIcon, ROW_GRID } from './ActivityRow'
import { ActivityPreview } from './ActivityPreview'
import { ActivityAround } from './ActivityAround'
import { narrowsEvents } from '../lib/filterNarrowing'
import { getPinBasket, setPins, usePinBasket } from '../lib/pinBasket'
import { isProjectReadOnly, useShell } from '../lib/shellStore'
import { activityCommand, activityMarkdown, activityRequestCopy } from '../lib/activityCopy'
import { writeClipboard } from '../lib/clipboard'
import { toast } from './Toast'
import { FeedBatchBar } from './FeedBatchBar'
import { isMac } from '../lib/platform'

const PAGE_SIZE = 50

export function SearchCoverage({ coverage, behind }: { coverage?: BodySearchCoverage; behind?: IndexBehind }): JSX.Element | null {
  const { t } = useI18n()
  const describe=(counts:Partial<BodySearchCoverage>):string[] => (['missing','limited','partial','pending','binary','failed','unsupported'] as const)
    .filter(status=>(counts[status]??0)>0).map(status=>t(`activity.coverage.${status}`,{count:counts[status]??0}))
  const issues=coverage?.sources?.flatMap(source=>{
    const states=describe(source)
    if(!states.length)return []
    const label=source.kind==='ai-raw'?t('content.field.ai_raw'):source.kind==='artifact'?t('content.field.artifact'):t('activity.coverage.body')
    return [`${label}: ${states.join(', ')}`]
  })??(coverage ? describe(coverage) : [])
  if (!behind && !issues.length) return null
  return <>
    {behind && <p role="status" className="mb-2 text-xs text-redlog-warn">{t('activity.coverage.behind', { done: Math.max(0, behind.total - behind.rows), total: behind.total })}</p>}
    {issues.length > 0 && <p role="status" className="mb-2 text-xs text-redlog-warn">{issues.join(', ')}</p>}
  </>
}

/** What a content search reads, said where it matters: a query that found
 *  nothing. */
export function SearchScopeNote(): JSX.Element {
  const { t } = useI18n()
  return <p data-testid="search-scope-note" className="mt-2 text-xs text-redlog-text-dim">{t('workspace.coverageBoundary')}</p>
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
  /** UI v2 §3.3a: where the batch bar goes (the context row), and how many
   *  rows it acts on: 0 while there is no bar, so the host can give the row
   *  back to its own controls. */
  batchSlot?: HTMLElement | null
  onBatch?: (count: number) => void
}

function ActivityReadError({ error, retry }: { error: string; retry: () => void }): JSX.Element {
  const { t } = useI18n()
  return <div role="alert" title={error} className="mb-3 rounded border border-redlog-border px-3 py-2 text-sm">
    <p className="font-medium text-redlog-text">{t('search.failedTitle')}</p>
    <p className="mt-1 text-redlog-text-dim">{t('search.failedBody')}</p>
    <Button type="button" level="quiet" size="compact" className="mt-2" onClick={retry}>{t('common.retry')}</Button>
  </div>
}

const selectPinSet = (s: { set: ReadonlySet<string> }): ReadonlySet<string> => s.set
const selectPinsReadOnly = (s: { readOnly: boolean }): boolean => s.readOnly
/** UI v2 §3.3a: the add-a-row modifier is the platform's own. Cmd on macOS,
 *  where Ctrl-click is the context menu; Ctrl on Windows and Linux. */
const addsToSelection = (e: { metaKey: boolean; ctrlKey: boolean }): boolean => isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey

/** A list that follows live capture is read at most this often, and only up to this many events. */
const FOLLOW_MS = 1000
const FOLLOW_MATCHES = 500

export function ActivityResults({ request, onOpen, onClearQuery, active = true, statsSlot, refreshKey = '', ...hooks }: { active?: boolean; statsSlot?: HTMLElement | null; onClearQuery?: () => void; request: Omit<ActivityRequest, 'projectId'>; onOpen?: (id: string, ts: number) => void
  /** Reads the list again when it changes, for what the request cannot carry:
   *  the evidence basket's rows while the list is filtered to it. */
  refreshKey?: string } & ActivityListHooks): JSX.Element {
  const { t } = useI18n()
  const project = useReadState(async () => {
    const config = await window.redlog.config.get() as { engagement?: unknown }
    const engagement = config.engagement as { id?: unknown } | undefined
    if (typeof engagement?.id !== 'string' || !engagement.id) throw new Error(t('content.status.denied'))
    return engagement.id
  })
  if (project.state.phase === 'failed') return <ActivityReadError error={project.state.error} retry={project.retry} />
  if (!project.state.value) return <span role="status">{t('search.loading')}</span>
  return <ActivityList key={`${project.state.value}:${JSON.stringify(request)}:${refreshKey}`} active={active} request={{ ...request, projectId: project.state.value }} onOpen={onOpen} onClearQuery={onClearQuery} statsSlot={statsSlot} {...hooks} />
}
function ActivityList({ request, onOpen, onClearQuery, active, statsSlot, locateEventId, onLocateEnd, onClearConditions, onSelectEvent, batchSlot, onBatch }: { active: boolean; statsSlot?: HTMLElement | null; onClearQuery?: () => void; request: ActivityRequest; onOpen?: (id: string, ts: number) => void } & ActivityListHooks): JSX.Element {
  const { t } = useI18n()
  // An archived project has no setup to show again (§10.2).
  const readOnly = useShell((s) => s.readOnly)
  const pinned = usePinBasket(selectPinSet)
  const pinsReadOnly = usePinBasket(selectPinsReadOnly)
  const readPage = (cursor?: string): Promise<ActivityPage> =>
    window.redlog.events.activityPage({ ...request, ...(cursor ? { cursor } : {}), limit: PAGE_SIZE }).then(unlessProjectChanged)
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
  // The row whose neighbours the menu's "events around this one" opened.
  const [aroundOpen, setAroundOpen] = useState<string | null>(null)
  // System-event folds the operator opened, by the first row's id.
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set())
  // The operation being read in the Reader, by id so a refresh does not move it.
  const [readerId, setReaderId] = useState<string | null>(null)
  // The Reader takes the list's place in the list's scroll area, so the list
  // keeps its own place by hand: where it was scrolled when the Reader opened
  // from it (not when it stepped), and which row was read last.
  const top = useRef<HTMLDivElement>(null)
  const listScroll = useRef(0)
  const lastRead = useRef<string | null>(null)
  const wasReading = useRef(false)
  const scroller = (): HTMLElement | null => top.current?.closest<HTMLElement>('[data-testid="search-results"]') ?? null
  const openReader = (id: string): void => {
    if (readerId === null) listScroll.current = scroller()?.scrollTop ?? 0
    setReaderId(id)
  }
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
  const [deliveryRevision, setDeliveryRevision] = useState(0)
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
  // Reading is the Reader being drawn. A row that is no longer in the page (a
  // refresh reads the first page only) ends it: the list must not stay hidden,
  // and its keys must not stay off, for a Reader that is not there.
  const reading = readerIndex >= 0
  useEffect(() => { if (readerId !== null && page && readerIndex < 0) setReaderId(null) }, [readerId, page, readerIndex])
  useEffect(() => { if (readerId !== null) lastRead.current = readerId }, [readerId])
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
    // The Reader stands in for the list and has its own keys.
    enabled: !reading,
    onActivate: (i) => {
      const stop = stops[i]
      if (stop?.item) { const id = stop.item.id; setExpanded((open) => (open === id ? null : id)) }
      else if (stop?.fold) toggleFold(stop.fold)
    },
    onJumpToTimeline: (i) => { const item = stops[i]?.item; if (item) onOpen?.(item.anchor.id, item.anchor.timestamp) }
  })
  const anchors = useMemo(() => page?.items.map(item => item.anchor.id) ?? [], [page?.items])
  const excludedIds = useDeliveryExclusions(active ? request.projectId : undefined, anchors, deliveryRevision)
  const markerAnchors = useMemo(() => page?.items.filter(item => isMarkerOriginal(item.anchor)).map(item => item.anchor.id) ?? [], [page?.items])
  const cleanupIds = useCleanupTodoIds(active ? request.projectId : undefined, markerAnchors)
  const [deliveryRange, setDeliveryRange] = useState<{ ids: string[]; from: number; minimum: number; end: string } | null>(null)
  const [selectionStart, setSelectionStart] = useState<string | null>(null)
  // UI v2 §3.3a: rows added one at a time with Cmd/Ctrl-click, beside the
  // Shift range. Both are by the visible list's order, so a row the filter
  // hides is never in either.
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set())
  const selecting = selectionStart !== null || picked.size > 0
  const clearSelection = (): void => { setSelectionStart(null); setPicked(new Set()) }
  useEscapeLayer(5, selecting && !reading, clearSelection)
  const [deliveryNotice, setDeliveryNotice] = useState<string | null>(null)
  const startAt = selectionStart === null ? undefined : stopAt.get(selectionStart)
  const inRange = (at: number): boolean => startAt !== undefined
    && at >= Math.min(startAt, listNav.index) && at <= Math.max(startAt, listNav.index)
  const isSelected = (at: number): boolean => inRange(at) || (!!stops[at]?.item && picked.has(stops[at].id))
  const selectedItems = stops.filter((stop, i) => stop.item && isSelected(i)).flatMap(stop => stop.item ? [stop.item] : [])
  const selectionAt = (at: number): string[] => {
    const chosen = isSelected(at) ? stops.filter((stop, i) => stop.item && isSelected(i)) : [stops[at]]
    return chosen.flatMap(stop => stop?.item ? [stop.item.anchor.id] : [])
  }
  /** Cmd/Ctrl-click: the row joins or leaves the selection, and a Shift range
   *  held so far becomes rows picked one by one, so the next click keeps it. */
  const togglePicked = (at: number): void => {
    const stop = stops[at]
    if (!stop?.item) return
    const next = new Set(picked)
    stops.forEach((s, i) => { if (s.item && inRange(i)) next.add(s.id) })
    // With nothing selected yet, the row under the cursor is the selection.
    const cursor = stops[listNav.index]
    if (!selecting && cursor?.item && listNav.index !== at) next.add(cursor.id)
    if (isSelected(at)) next.delete(stop.id)
    else next.add(stop.id)
    setSelectionStart(null)
    setPicked(next)
    listNav.setIndex(at)
  }
  const recordDeliveryChange = async (change: () => Promise<boolean>): Promise<void> => {
    setDeliveryNotice(null)
    try {
      const changed = await change()
      if (!alive.current) return
      if (changed) setDeliveryRevision(revision => revision + 1)
      else setDeliveryNotice(t('timeline.doNotExportFailed'))
    } catch {
      if (alive.current) setDeliveryNotice(t('timeline.doNotExportFailed'))
    }
  }
  const changeDelivery = (ids: string[], action: ActivityDeliveryAction, endAt?: number): Promise<void> =>
    recordDeliveryChange(() => endAt === undefined
      ? window.redlog.delivery.changeActivitySelection(request.projectId, ids, action)
      : window.redlog.delivery.changeActivitySelection(request.projectId, ids, action, endAt))
  type DeliveryStatus = Awaited<ReturnType<typeof window.redlog.delivery.activitySelection>>
  const deliveryItems = (status: DeliveryStatus | null): Array<{ id: string; label: string; enabled?: boolean }> => status ? [
      { id: 'toggle', label: t(status.ruleLocked ? 'timeline.doNotExportRuleLocked' : status.excluded ? 'activity.delivery.clear' : 'activity.delivery.exclude'), enabled: !status.ruleLocked },
      ...(status.command ? [{ id: 'command', label: t('activity.delivery.command') }] : []),
      ...(status.aiSession ? [{ id: 'aiSession', label: t('activity.delivery.aiSession') }] : []),
      ...(status.terminalRange ? [{ id: 'terminalRange', label: t('activity.delivery.terminalRange') }] : []),
      ...(page?.matchKey && (filtering || narrowsEvents(request.filter) || Object.values(request.activityFilter ?? {}).some(values => values?.length))
        ? [{ id: 'filter', label: t('activity.delivery.filtered') }] : []),
      ...(status.pathRule ? [
        { id: 'project', label: t('activity.delivery.projectPath') },
        { id: 'machine', label: t('activity.delivery.machinePath') }
      ] : [])
    ] : []
  const applyDelivery = async (selected: string, ids: string[], status: NonNullable<DeliveryStatus>): Promise<void> => {
    if (selected === 'toggle') await changeDelivery(ids, status.excluded ? 'clear' : 'withhold')
    if (selected === 'command' || selected === 'aiSession' || selected === 'project' || selected === 'machine') await changeDelivery(ids, selected)
    if (selected === 'terminalRange' && status.terminalRange) {
      const { from, to } = status.terminalRange
      const end = Math.ceil(Math.max(Date.now(), to) / 1000) * 1000
      setDeliveryRange({ ids, from, minimum: to, end: toLocalInputValue(end, true) })
    }
    if (selected === 'filter' && page?.matchKey) {
      // A project change refuses like any other failed write.
      await recordDeliveryChange(async () => await window.redlog.events.excludeActivityMatches({ ...request, snapshot: page.snapshot }, page.matchKey) === true)
    }
  }
  // UI v2 §3: the row's context menu. The copies and "events around this
  // one" act on the row right-clicked; Pin and the delivery group act on the
  // selection when the row is in it. The delivery group keeps every choice the
  // old menu had (P1-3), under one "Do not deliver" entry.
  const showRowMenu = async (e: MouseEvent<HTMLButtonElement>, at: number): Promise<void> => {
    const item = stops[at]?.item
    if (!window.redlog.ui || !item) return
    e.preventDefault()
    const ids = selectionAt(at)
    const single = ids.length === 1
    const status = window.redlog.delivery ? await window.redlog.delivery.activitySelection(request.projectId, ids).catch(() => null) : null
    if (!alive.current) return
    const basket = getPinBasket()
    const allPinned = ids.every(id => basket.set.has(id))
    const command = single ? activityCommand(item) : null
    const http = single && item.kind === 'http'
    const delivery = deliveryItems(status)
    const selected = await window.redlog.ui.contextMenu([
      ...(single ? [{ id: 'markdown', label: t('snippet.copy') }] : []),
      ...(command ? [{ id: 'copyCommand', label: t('activity.menu.copyCommand') }] : []),
      ...(http ? [{ id: 'req', label: t('http.copyRaw.label') }, { id: 'curl', label: t('http.copyCurl.label') }] : []),
      ...(single ? [{ id: 'around', label: t('filter.around') }] : []),
      { type: 'separator' as const },
      { id: 'pin', label: t(allPinned ? 'pins.unpin' : 'pins.pin'), enabled: !basket.readOnly && !isProjectReadOnly() },
      { type: 'separator' as const },
      ...(delivery.length ? [{ label: t('activity.menu.delivery'), submenu: delivery }] : [])
    ]).catch(() => null)
    if (!alive.current || !selected) return
    if (selected === 'markdown' || selected === 'copyCommand' || selected === 'req' || selected === 'curl') {
      await copyFromRow(item, selected)
      return
    }
    if (selected === 'around') { listNav.setIndex(at); setExpanded(item.id); setAroundOpen(item.id); return }
    if (selected === 'pin') { await setPins(ids, !allPinned); return }
    if (status) await applyDelivery(selected, ids, status)
  }
  const copyFromRow = async (item: ActivitySummary, what: 'markdown' | 'copyCommand' | 'req' | 'curl'): Promise<void> => {
    let text: string | null = null
    if (what === 'markdown') text = await activityMarkdown(item, t).catch(() => null)
    else if (what === 'copyCommand') text = activityCommand(item)
    else {
      const result = await activityRequestCopy(item, request.projectId, what === 'req' ? 'raw' : 'curl').catch(() => ({ error: 'readFailed' as const }))
      if ('error' in result) {
        toast(t(what === 'req' ? 'http.copyRaw.failed' : 'http.copyCurl.failed'), { type: 'error', why: t(`http.copyCurl.${result.error}`) })
        return
      }
      text = result.text
    }
    const ok = text !== null && await writeClipboard(text)
    toast(t(ok ? 'common.copied' : 'common.copyFailed'), ok ? 'success' : 'error')
  }
  // UI v2 §3.3a: the batch bar, for two or more selected rows. Pin and the
  // delivery group are the menu's, acting on the whole selection; the copy is
  // each row's Markdown snippet in the list's order. One copy that cannot be
  // read fails the whole copy: a paste missing a row reads as complete.
  const batchIds = selectedItems.map(item => item.anchor.id)
  const batchPinned = batchIds.length > 0 && batchIds.every(id => pinned.has(id))
  const [batchBusy, setBatchBusy] = useState(false)
  const batchWrite = async (write: () => Promise<unknown>): Promise<void> => {
    setBatchBusy(true)
    try { await write() } finally { if (alive.current) setBatchBusy(false) }
  }
  const pinBatch = (): void => { void batchWrite(() => setPins(batchIds, !batchPinned)) }
  const deliverBatch = (): void => {
    if (!window.redlog.ui || !window.redlog.delivery) return
    const ids = batchIds
    void batchWrite(async () => {
      const status = await window.redlog.delivery.activitySelection(request.projectId, ids).catch(() => null)
      if (!alive.current) return
      if (!status) { setDeliveryNotice(t('timeline.doNotExportFailed')); return }
      const selected = await window.redlog.ui.contextMenu(deliveryItems(status)).catch(() => null)
      if (alive.current && selected) await applyDelivery(selected, ids, status)
    })
  }
  const copyBatch = async (): Promise<void> => {
    const texts = await Promise.all(selectedItems.map(item => activityMarkdown(item, t).catch(() => null)))
    const ok = texts.every((text): text is string => text !== null) && await writeClipboard(texts.join('\n'))
    toast(t(ok ? 'activity.batch.copied' : 'common.copyFailed', { count: texts.length }), ok ? 'success' : 'error')
  }
  const batchCount = selectedItems.length
  const batching = batchCount >= 2
  useEffect(() => {
    onBatch?.(batching && active ? batchCount : 0)
  }, [onBatch, batching, batchCount, active])
  useEffect(() => () => onBatch?.(0), [onBatch])
  const batchBar = batching
    ? <FeedBatchBar count={batchCount} allPinned={batchPinned} readOnly={readOnly || pinsReadOnly} busy={batchBusy}
        onPin={pinBatch} onDeliver={deliverBatch} onCopy={() => void copyBatch()} onClear={clearSelection} />
    : null
  // Back from the Reader: the list shows again, is put back where it was
  // scrolled, and the row last read is the selected one and holds the focus.
  // The list is already shown here (`hidden` goes in the same commit), so the
  // focus has something to land on.
  useLayoutEffect(() => {
    if (reading) { wasReading.current = true; return }
    if (!wasReading.current) return
    wasReading.current = false
    const el = scroller()
    if (el) el.scrollTop = listScroll.current
    const id = lastRead.current
    const at = id === null ? undefined : stopAt.get(id)
    if (id === null || at === undefined) return
    listNav.setIndex(at)
    if (active) {
      const row = [...(top.current?.querySelectorAll<HTMLElement>('[data-testid="activity-row"]') ?? [])].find(r => r.dataset.activityId === id)
      row?.scrollIntoView?.({ block: 'nearest' })
      row?.focus({ preventScroll: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading])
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
  // Reading the list costs the main process with the size of the project, so a
  // long one waits for the operator behind the "new events" link. A project
  // that still fits one page is cheap to read, and is where the first command
  // has to show up by itself: the Feed is the page a project opens on. It
  // follows only while nothing in it is open, picked or narrowed.
  const follows = active && !!page && !page.hasMore && page.totalMatches <= FOLLOW_MATCHES
    && read.state.phase !== 'failed' && error === null
    && !filtering && !narrowsEvents(request.filter)
    && expanded === null && readerId === null && aroundOpen === null && openFolds.size === 0
    && picked.size === 0 && deliveryRange === null
  const followDue = follows && newEvents && read.state.phase !== 'loading'
  useEffect(() => {
    if (!followDue) return
    // Batches during the wait or the read ask for one more read after it.
    const timer = setTimeout(() => { pageRead.current = { restore: page?.items.length ?? 0 }; retry() }, FOLLOW_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followDue])
  const deliveryRangeEnd = deliveryRange === null ? undefined : fromLocalInputValue(deliveryRange.end)
  return <div ref={top} className="min-w-0" aria-busy={read.state.phase === 'loading' || busy}>
    {deliveryRange && active && <form className="mb-2 flex flex-wrap items-end gap-2 text-xs"
      onSubmit={e => {
        e.preventDefault()
        if (deliveryRangeEnd === undefined || deliveryRangeEnd < deliveryRange.minimum) return
        setDeliveryRange(null)
        void changeDelivery(deliveryRange.ids, 'terminalRange', deliveryRangeEnd)
      }}>
      <span>{t('filter.from')} {formatDate(deliveryRange.from)} {formatTime(deliveryRange.from, { seconds: true })}</span>
      <label className="flex flex-col gap-1">{t('filter.to')}
        <input type="datetime-local" step="1" value={deliveryRange.end} autoFocus
          onChange={e => setDeliveryRange({ ...deliveryRange, end: e.target.value })}
          className="rounded border border-redlog-border bg-redlog-bg px-1.5 py-0.5 text-redlog-text" />
      </label>
      <Button size="compact" type="submit" disabled={deliveryRangeEnd === undefined || deliveryRangeEnd < deliveryRange.minimum}>
        {t('activity.delivery.exclude')}
      </Button>
      <Button size="compact" level="quiet" type="button" onClick={() => setDeliveryRange(null)}>{t('common.cancel')}</Button>
    </form>}
    {deliveryNotice && <p role="status" className="mb-2 text-xs text-redlog-text-dim">{deliveryNotice}</p>}
    {batchBar && active && (batchSlot ? createPortal(batchBar, batchSlot) : <div className="mb-2">{batchBar}</div>)}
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
            {filtering && onClearQuery && <button type="button" data-testid="activity-clear-filter" onClick={onClearQuery} className="ml-2 underline hover:text-redlog-text focus-visible:outline focus-visible:outline-redlog-accent">{t('activity.clearFilter')}</button>}
          </span>
          {newEvents && !follows && <button type="button" data-testid="activity-new-events" onClick={refresh} className="underline underline-offset-2 text-redlog-text-dim hover:text-redlog-text focus-visible:outline focus-visible:outline-redlog-accent">{t('activity.refresh')}</button>}
        </div>
        if (!statsSlot) return stats
        return active ? createPortal(stats, statsSlot) : null
      })()}
      {page.items.length === 0 && (() => {
        // Three different empties: the filter bar's conditions emptied it, a
        // typed query matched nothing, or there is nothing recorded to match.
        const narrowed = narrowsEvents(request.filter)
        return <div data-testid="activity-empty" className="text-sm text-redlog-text-faint">
          {t(narrowed ? 'activity.noMatchesFiltered' : filtering ? 'activity.noMatches' : 'activity.empty')}
          {narrowed && onClearConditions && <button type="button" data-testid="activity-clear-conditions" onClick={onClearConditions} className="ml-2 underline hover:text-redlog-text focus-visible:outline focus-visible:outline-redlog-accent">{t('filter.clearAll')}</button>}
          {/* UI v2 §11: the setup the operator put off is one step away. */}
          {!narrowed && !filtering && request.projectId && !readOnly && <Button size="compact" level="quiet" data-testid="day0-reopen" className="ml-2" onClick={() => reopenDay0(request.projectId)}>{t('day0.reopen')}</Button>}
          {filtering && <SearchScopeNote />}
        </div>
      })()}
      <div hidden={reading}>
      <div data-testid="activity-list" className="@container flex flex-col" {...listNav.containerProps}
        aria-label={t('activity.count', { groups: page.totalGroups })} aria-multiselectable="true"
        onKeyDown={(e) => {
          if (e.defaultPrevented || reading) return
          if (e.key === 'Escape' && expanded !== null && !selecting) {
            e.preventDefault()
            const at = stopAt.get(expanded) ?? -1
            setExpanded(null)
            if (at !== listNav.index) listNav.setIndex(at)
            else e.currentTarget.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus({ preventScroll: true })
            return
          }
          if ((e.target as HTMLElement).closest?.('[data-testid="activity-summary"]')) return
          if (e.key === ACTIVITY_DELIVERY_SHORTCUT && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
            && window.redlog.delivery && stops[listNav.index]?.item) {
            e.preventDefault()
            const ids = selectionAt(listNav.index)
            void window.redlog.delivery.activitySelection(request.projectId, ids).then(status => {
              if (!alive.current) return
              if (status?.ruleLocked) setDeliveryNotice(t('timeline.doNotExportRuleLocked'))
              else if (status) void changeDelivery(ids, 'toggle')
            }).catch(() => { if (alive.current) setDeliveryNotice(t('timeline.doNotExportFailed')) })
            return
          }
          if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
            if (e.shiftKey && stops[listNav.index]?.item) { setPicked(new Set()); setSelectionStart(selectionStart ?? stops[listNav.index].id) }
            else clearSelection()
          }
          listNav.containerProps.onKeyDown(e)
        }}>
        {(() => {
          const day = (at: number): JSX.Element | null => (at === 0 || formatDate(page.items[at - 1].firstAt) !== formatDate(page.items[at].firstAt))
            ? <div data-testid="activity-day" role="separator" className="mt-2 flex h-7 items-center gap-3 text-xs text-redlog-text-dim select-none">
              <span className="h-px w-4 bg-redlog-border-subtle" /><span>{formatDate(page.items[at].firstAt) === formatDate(Date.now()) && `${t('activity.today')} `}<span className="font-mono tabular-nums">{formatDate(page.items[at].firstAt)}</span></span><span className="h-px flex-1 bg-redlog-border-subtle" />
            </div>
            : null
          const row = (item: ActivitySummary, at: number, withDay: boolean): JSX.Element => {
            const index = stopAt.get(item.id) ?? -1
            return <div key={item.id} className="min-w-0">
          {withDay && day(at)}
          <div className={`${listRow.background} ${expanded === item.id || isSelected(index) ? 'bg-redlog-elevated' : listRow.hover}`}>
          <div className={listRow.rule}>
          <button type="button" data-testid="activity-row" data-activity-id={item.id} {...(index >= 0 ? listNav.itemProps(index) : {})}
            aria-selected={index === listNav.index || isSelected(index)} data-selected={isSelected(index) ? 'true' : undefined} aria-keyshortcuts={ACTIVITY_DELIVERY_SHORTCUT}
            aria-expanded={expanded === item.id} className={`${ROW_GRID} ${listRow.box} ${listRow.meta} ${listRow.focus}`}
            onContextMenu={e => void showRowMenu(e, index)}
            onClick={e => {
              // macOS: Ctrl-click is the context menu there, so it neither
              // toggles nor acts as a plain click; the menu opens on its own.
              if (isMac && e.ctrlKey) return
              if (addsToSelection(e) && index >= 0) { togglePicked(index); return }
              if (e.shiftKey && stops[listNav.index]?.item) {
                setPicked(new Set())
                setSelectionStart(selectionStart ?? stops[listNav.index].id)
                listNav.setIndex(index)
                return
              }
              clearSelection()
              setAroundOpen(null)
              if (index >= 0) listNav.setIndex(index)
              setExpanded(expanded === item.id ? null : item.id)
            }}>
            <ActivityRowCells item={item} filtering={filtering} place="list" excluded={excludedIds.has(item.anchor.id)} cleanupTodo={cleanupIds.has(item.anchor.id)} pinned={pinned.has(item.anchor.id)} />
          </button>
          {expanded === item.id && <div data-testid="activity-summary" className="pb-3 space-y-2">
            <ActivityPreview item={item} request={request} snapshot={page.snapshot} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button level="primary" size="compact" data-testid="activity-read" onClick={() => openReader(item.id)}>{t('activity.reader.open')} <ArrowUpRight size={16} aria-hidden /></Button>
                {onOpen && <Button size="compact" data-testid="activity-locate" onClick={() => onOpen(item.anchor.id, item.anchor.timestamp)}>{t('activity.reader.locate')}</Button>}
              </div>
              {/* Hit counts are on the row while a query is active, and the
                  session and PID are under 事件資訊 in the Reader. With no
                  query the row has no count, so the source count is said here. */}
              {!filtering && <p data-testid="activity-summary-meta" className="text-xs text-redlog-text-faint">{t('activity.summary.sources', { count: item.sourceCount })}</p>}
            </div>
            <ActivityAround key={aroundOpen === item.id ? 'around-open' : 'around'} defaultOpen={aroundOpen === item.id} item={item} projectId={request.projectId} scope={{ inScopeOnly: request.filter?.inScopeOnly, hidePersonal: request.filter?.hidePersonal }} />
          </div>}
          </div>
          </div>
        </div>
          }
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
                    <span aria-hidden="true" className="flex items-center justify-center text-redlog-text-faint"><KindIcon kind="event" /></span>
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
      </div>
      {reading && <ActivityReader items={page.items} index={readerIndex} request={request} snapshot={page.snapshot} active={active} filtering={filtering} excluded={excludedIds.has(page.items[readerIndex].anchor.id)} deliveryRevision={deliveryRevision}
        hasMore={page.hasMore} loading={busy || restoring}
        onStep={step} onClose={() => setReaderId(null)}
        // The Reader stays open under the Timeline, so coming back lands where the reading was (#589).
        onLocate={onOpen ? (event) => onOpen(event.id, event.timestamp) : undefined} />}
      </>
    })()}
  </div>
}
