import type { MarkEventAnchor } from '../lib/markAnchor'
import { EVENT_SOURCES } from '../../../core/event-source'
import { Button, FIELD_FOCUS_RING } from './Button'
import { TabBar } from './TabBar'
import { SearchInput } from './SearchInput'
import SourceSessionPicker from './SourceSessionPicker'
import type { SourceSession } from '../../../core/source-sessions'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShell } from '../lib/shellStore'
import { selectPinCount, usePinBasket } from '../lib/pinBasket'
import { ExportPinned, PinnedCount } from './PinBasket'
import { useShortViewport } from '../hooks/useNarrowViewport'
import { useI18n } from '../i18n'
import { SearchPanel } from './SearchPanel'
import { useSharedFilter, SOURCE_LABEL } from '../lib/FilterContext'
import { ArrowUpRight } from '@phosphor-icons/react'
import { useCaptureHealthState } from '../lib/useCaptureHealth'
import { keepFocusedInRow } from '../lib/rowScroll'
import { HEADER_GUTTER } from '../lib/pageLayout'
import { agentSourceName } from '../lib/agentSourceName'
import { formatDateTime } from '../lib/time'

/** A capture source that failed, as the event type its rows carry — so the
 *  alert can narrow the list to it. Sources without a single type of their own
 *  are named but not filterable. */
const SOURCE_AGENT_TYPE: Record<string, string> = { terminal: 'shell', mitmproxy: 'http', screenshot: 'screenshot' }

/** A capture source that reports a failure, beside the title: the one thing
 *  about capture this page says that the recording status does not, because it can
 *  narrow the list to that source. Recording state and the project's event
 *  count are the recording status's, on every page. */
function SourceAlert({ onFilter, knownAgentTypes }: { onFilter: (agentType: string) => void; knownAgentTypes: string[] }): JSX.Element | null {
  const { t } = useI18n()
  const { health, status } = useCaptureHealthState()
  const failing = status === 'ok' ? (health?.sources ?? []).filter((s) => s.state === 'error' && !s.informational) : []
  if (failing.length === 0) return null
  const filterable = failing.map((s) => SOURCE_AGENT_TYPE[s.id]).find((at) => at && knownAgentTypes.includes(at))
  return <button type="button" data-testid="activity-source-alert" disabled={!filterable}
    onClick={() => { if (filterable) onFilter(filterable) }}
    className="flex items-center gap-1 rounded border border-redlog-danger/80 bg-redlog-danger/15 px-2 py-0.5 text-xs font-medium text-redlog-danger hover:bg-redlog-danger/25 disabled:cursor-default">
    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-redlog-danger" />
    {t('activity.status.sourceAlert', { count: failing.length, names: failing.map((s) => s.label ?? s.id).join('、') })}
    {filterable && <span aria-hidden>→</span>}
  </button>
}

/** The kinds the page offers as buttons, each the one event type it filters
 *  to. HTTP is not here: proxy traffic is `scanner`, which also holds
 *  connection and C2 rows, and browser navigation is a type of its own. Every
 *  other source stays in the FilterBar panel's full type list, whose chip shows
 *  it while none of these is pressed. */

const TranscriptView = lazy(() => import('./TranscriptView'))
/** AI sessions kept open beside "All sessions", each with its own place. */
const MAX_OPEN_SESSIONS = 4
const ALL_SESSIONS = 'all'
/** A session's tab id: its token, kept to what an element id holds. */
const sessionKey = (session: SourceSession | null): string => session ? `s-${session.token.replace(/[^A-Za-z0-9_-]/g, '_')}` : ALL_SESSIONS
type Reading = 'activities' | 'io' | 'ai' | 'events'
const LIST_READINGS = ['activities', 'events'] as const

const selectPinStatus = (s: { status: string }): string => s.status
const selectPinProject = (s: { projectId: string | null }): string | null => s.projectId

/** Reading modes share a query; visited readers retain their own position. */
export default function RecordingWorkspace({ active = true, onOpenInTimeline, onOpenTimeline, onSelectEvent, externalQuery, requestedReading, requestedKind }: {
  active?: boolean
  /** The activity row selected, for the mark row. */
  onSelectEvent?: (anchor: MarkEventAnchor | null) => void
  requestedReading?: { mode: 'io' | 'ai'; at: number } | null
  /** A query handed in from elsewhere (the Timeline's "open in activity log");
   *  each new `at` replaces the box's text once, and the operator edits on from there. */
  externalQuery?: { text: string; at: number; eventId?: string } | null
  /** A source asked for from elsewhere (the Evidence page's counts): each new
   *  `at` chooses that source once, in the activities reading, with an empty query. */
  requestedKind?: { agentType: string; at: number } | null
  onOpenInTimeline?: (id: string, ts: number) => void
  /** Open the visual Timeline for this project, with no event focused. */
  onOpenTimeline?: () => void
}): JSX.Element {
  const { t } = useI18n()
  // The source choice is the filter context's own agent type, not a second
  // state: the FilterBar's chip, every other view and these buttons read one value.
  const { filter, setAgentType, setSource, setCleanupTodo, knownAgentTypes } = useSharedFilter()
  const [reading, setReading] = useState<Reading>('activities')
  // UI v2 §9.3: "Pinned N" is the Feed's own filter. A new project's basket
  // starts it off again.
  const [pinnedOnly, setPinnedOnly] = useState(false)
  const pinCount = usePinBasket(selectPinCount)
  const pinStatus = usePinBasket(selectPinStatus)
  const pinProject = usePinBasket(selectPinProject)
  useEffect(() => { setPinnedOnly(false) }, [pinProject])
  const clearPinned = useCallback(() => setPinnedOnly(false), [])
  // The list reading to return to when the AI chip or the input/output
  // presentation is left (UI v2 §9.2).
  const [listReading, setListReading] = useState<'activities' | 'events'>('activities')
  const feedSlot = useShell((s) => s.feedSlot)
  // A short window (800x500 at 200%) has no room for them in the context
  // row's capped height: it scrolled and cut them in half. They stay here.
  const short = useShortViewport()
  const [query, setQuery] = useState('')
  const [provider,setProvider]=useState('')
  // The AI sources this project has a conversation from, as the Session
  // catalogue reports them (ruling 59): a source is offered because it has
  // something to read, not because this file names it. The chosen one stays
  // listed while a read is in flight, so the control never shows a value it
  // does not offer.
  const [aiSources,setAiSources]=useState<string[]>([])
  const providerOptions=provider&&!aiSources.includes(provider) ? [...aiSources,provider].sort() : aiSources
  const [sessions,setSessions]=useState<Record<'io'|'ai',SourceSession|null>>({io:null,ai:null})
  // #15: the AI sessions opened from the picker, in the order opened. Each
  // keeps its own Transcript mounted, so switching back finds the place and
  // the open steps as they were. Past MAX_OPEN_SESSIONS the oldest one not on
  // screen is closed.
  const [openAi,setOpenAi]=useState<SourceSession[]>([])
  const chooseSession=(mode:'io'|'ai',session:SourceSession|null):void=>{
    setSessions(prev=>({...prev,[mode]:session}))
    if(mode!=='ai'||!session)return
    setOpenAi(prev=>{
      if(prev.some(s=>s.token===session.token))return prev.map(s=>s.token===session.token?session:s)
      const next=[...prev,session]
      return next.length>MAX_OPEN_SESSIONS?next.slice(next.length-MAX_OPEN_SESSIONS):next
    })
  }
  const aiQuery=(session:SourceSession|null):string=>[query,provider?`provider:${provider}`:'',session?`source:${session.token}`:''].filter(Boolean).join(' ')
  const currentAi=sessionKey(sessions.ai)
  const picked=reading==='io'||reading==='ai' ? sessions[reading] : null
  const effectiveQuery=[query,reading==='ai' && provider ? `provider:${provider}` : '',picked ? `source:${picked.token}` : ''].filter(Boolean).join(' ')
  const [visited, setVisited] = useState<Set<Reading>>(new Set(['activities']))
  const field = useRef<HTMLInputElement>(null)
  // State, not a ref: the list portals its count in, and has to render again
  // once the slot exists.
  const [statsSlot, setStatsSlot] = useState<HTMLDivElement | null>(null)
  // UI v2 §3.3a: two or more rows selected, the context row is the batch bar.
  const [batchSlot, setBatchSlot] = useState<HTMLDivElement | null>(null)
  const [batchCount, setBatchCount] = useState(0)
  // The query an arrival replaced, kept until the located record is left. It is
  // the operator's, only lent to the arrival: a second arrival before leaving
  // keeps the first loan.
  const [locating, setLocating] = useState<{ eventId: string; restore: string } | null>(null)
  const locatingRef = useRef(locating)
  locatingRef.current = locating
  const endLocating = (): void => {
    const lent = locatingRef.current
    if (!lent) return
    setLocating(null)
    setQuery(lent.restore)
  }
  useEffect(() => {
    if (!externalQuery) return
    if (externalQuery.eventId) setLocating({ eventId: externalQuery.eventId, restore: locatingRef.current?.restore ?? query })
    setQuery(externalQuery.text)
    setReading('activities')
  }, [externalQuery?.at]) // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the page is leaving the record: the way back finds the query the
  // operator had.
  useEffect(() => { if (!active) endLocating() }, [active]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!requestedReading) return
    setReading(requestedReading.mode)
    setVisited(previous => new Set([...previous, requestedReading.mode]))
  }, [requestedReading])
  const choose = (next: Reading): void => {
    if (next === 'activities' || next === 'events') setListReading(next)
    setReading(next)
    setVisited(prev => new Set([...prev, next]))
  }
  // An old search text would filter the arrival to nothing, which is the same
  // "I cannot find what I just added" the request exists to end.
  useEffect(() => {
    if (!requestedKind) return
    endLocating()
    setQuery('')
    // A source chip left on would intersect with the type and hide it.
    setSource(null)
    setAgentType(requestedKind.agentType)
    choose('activities')
  }, [requestedKind?.at]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!active) return
    const focus = (): void => { field.current?.focus(); field.current?.select() }
    window.addEventListener('redlog:find-in-page', focus)
    return () => window.removeEventListener('redlog:find-in-page', focus)
  }, [active])
  const searching = reading === 'activities' || reading === 'events'
  const readingControls = <div data-testid="feed-reading" className={`flex items-center gap-x-3 gap-y-1 ${short ? 'shrink-0 flex-nowrap' : 'flex-wrap'}`}>
    {reading !== 'ai' && <>
      {/* Short, the tabs are compact: py-2 made them 38px, and the one-line
          row's 42px less its 6px scrollbar cut the selected underline (#398). */}
      <TabBar label={t('activity.view')} idPrefix="reading-tab" wrap={!short} className={short ? '[&>button]:py-1' : ''} selected={reading === 'io' ? listReading : reading} onSelect={choose}
        tabs={LIST_READINGS.map((mode) => ({ id: mode, label: t(`workspace.reading.${mode}`), controls: 'reading-panel-search' }))} />
      {/* 呈現: the commands' input and output, each command with what it printed. */}
      <Button id="reading-tab-io" level="quiet" size="compact" aria-pressed={reading === 'io'} aria-controls="reading-panel-io"
        onClick={() => choose(reading === 'io' ? listReading : 'io')}>{t('workspace.presentation', { mode: t('workspace.reading.io') })}</Button>
    </>}
    {reading === 'ai' && <select aria-label={t('workspace.provider')} value={provider} onChange={e=>{setProvider(e.target.value);setSessions(prev=>({...prev,ai:null}))}} className="rounded border border-redlog-border bg-redlog-elevated px-2 py-1 text-xs">
      <option value="">{t('workspace.allProviders')}</option>{providerOptions.map(id=><option key={id} value={id}>{agentSourceName(id)}</option>)}
    </select>}
    {(reading === 'io' || reading === 'ai') && <SourceSessionPicker kind={reading==='ai'?'agent':'shell'} provider={reading==='ai'?provider||undefined:undefined} onSources={reading==='ai'?setAiSources:undefined} value={sessions[reading]} onChange={session=>chooseSession(reading,session)} />}
    {reading==='ai' && openAi.length>0 && <div data-testid="ai-session-tabs">
      <TabBar label={t('workspace.openSessions')} idPrefix="ai-session-tab" selected={currentAi}
        onSelect={key=>chooseSession('ai',openAi.find(s=>sessionKey(s)===key) ?? null)}
        tabs={[{id:ALL_SESSIONS,label:t('workspace.allSessions'),controls:`ai-session-panel-${ALL_SESSIONS}`},
          ...openAi.map(s=>({id:sessionKey(s),controls:`ai-session-panel-${sessionKey(s)}`,
            label:<span title={`${s.sessionId} ${s.captureSessionId}`}>{t('workspace.sessionTab',{source:agentSourceName(s.source),time:formatDateTime(s.lastAt),id:s.sessionId.slice(0,8)})}</span>}))]} />
    </div>}
  </div>
  // Short, and the shell's context row is there: the header goes into it.
  const folded = short && active && !!feedSlot
  const searchField = <SearchInput ref={field} size={folded ? 'compact' : 'normal'} data-testid="search-input"
    className={folded ? 'w-48 shrink-0' : short ? 'min-w-32 flex-1 basis-40' : 'flex-1 basis-60'} label={t('search.placeholder')}
    value={query} onChange={(v) => { setLocating(null); setQuery(v) }} placeholder={t('search.placeholder')} />
  const sourceChips = <div role="group" data-testid="activity-source" aria-label={t('activity.sourceLabel')} className={`flex items-center gap-1 ${short ? 'shrink-0 flex-nowrap' : 'flex-wrap'}`}>
    {/* UI v2 source chips: one at a time, "All" clears it. "Other" is
        every type the named chips leave out (core/event-source.ts).
        AI opens the AI conversations reading (§9.2), whose controls
        then take the context row; any other chip leaves it. */}
    <Button level="quiet" size="compact" data-testid="source-chip-all" aria-pressed={!filter.source && reading !== 'ai'} onClick={() => { setSource(null); if (reading === 'ai') choose(listReading) }}>{t('filter.source.all')}</Button>
    {EVENT_SOURCES.map((source) => source === 'ai'
      ? <Button key={source} id="reading-tab-ai" data-testid={`source-chip-${source}`} level="quiet" size="compact" aria-pressed={reading === 'ai'} aria-controls="reading-panel-ai"
          onClick={() => { if (reading === 'ai') choose(listReading); else { setSource(null); choose('ai') } }}>{t(SOURCE_LABEL[source])}</Button>
      : <Button key={source} data-testid={`source-chip-${source}`} level="quiet" size="compact" aria-pressed={filter.source === source && reading !== 'ai'}
          onClick={() => { const on = filter.source === source && reading !== 'ai'; setSource(on ? null : source); if (reading === 'ai') choose(listReading) }}>{t(SOURCE_LABEL[source])}</Button>)}
    {/* §13.7: the Markers chip's one sub-filter, shown while it is on. */}
    {filter.source === 'marker' && reading !== 'ai' && (
      <Button level="quiet" size="compact" data-testid="activity-source-cleanup" aria-pressed={!!filter.cleanupTodo}
        onClick={() => setCleanupTodo(!filter.cleanupTodo)}>{t('filter.source.cleanupTodo')}</Button>
    )}
  </div>
  // The evidence basket, inline in the context row (§9.3): its count is the
  // filter, and its export opens the export dialog on the pinned rows. The
  // lists read it; the AI and input/output readings do not.
  const basketGroup = searching ? <div role="group" data-testid="pin-basket" aria-label={t('pins.export')} className="flex shrink-0 items-center gap-1">
    <PinnedCount count={pinCount} active={pinnedOnly} loading={pinStatus === 'loading'} error={pinStatus === 'error'} onToggle={() => setPinnedOnly((on) => !on)} />
    <ExportPinned count={pinCount} />
  </div> : null
  // The batch bar takes the row's place while it is up; the slot stays mounted
  // so the list can portal into it.
  const batchingNow = searching && batchCount >= 2
  const basket = <>{batchingNow ? null : basketGroup}{searching && <div ref={setBatchSlot} data-testid="feed-batch-slot" className="flex shrink-0 items-center" />}</>
  // The activity count lands in the slot (ActivityResults portals it in),
  // beside the way to the Timeline, rather than on a row of its own.
  const statsAndTimeline = <>
    <div ref={setStatsSlot} data-testid="activity-stats-slot" className="ms-auto self-center flex shrink-0 items-center" />
    {onOpenTimeline && (
      <button type="button" onClick={onOpenTimeline} data-testid="workspace-open-timeline"
        className="shrink-0 ps-3 py-2 text-xs text-redlog-text-dim hover:text-redlog-text"
      >{t('workspace.openTimeline')} <ArrowUpRight size={16} aria-hidden className="inline-block align-middle" /></button>
    )}
  </>
  return <div className="h-full min-h-0 min-w-0 flex flex-col" data-testid="recording-workspace">
    {/* Short with the shell, the whole header joins the context row (#360):
        a row of its own left the list one whole row at 800 x 500 and 200%. */}
    {folded && createPortal(<>
      {searchField}
      {sourceChips}
      {batchingNow ? null : readingControls}
      {basket}
      {statsAndTimeline}
    </>, feedSlot!)}
    <div className={`flex px-pad shrink-0 ${short ? '' : 'pt-3'}`}>
    <div className={`min-w-0 flex-1 ${short ? 'space-y-1' : 'space-y-3'}`}>
      {/* Title and the controls that act on the whole page share one row,
          and wrap when the pane is narrow. Short (#360), the title goes to
          assistive technology only (the Feed tab names the page). With the
          shell the rest joins the context row; without it (a test, a
          detached page) it shares one row that scrolls sideways. */}
      <div data-testid="activity-title-row" data-one-line={short ? 'true' : undefined} className={`flex items-center gap-2 ${folded ? '' : short ? 'flex-nowrap border-b border-redlog-border' : 'flex-wrap'}`}>
        <h1 data-testid="activity-title" className={short ? 'sr-only' : 'text-lg font-semibold text-redlog-text'}>{t('activity.pageTitle')}</h1>
        {!folded && searchField}
        {folded ? null : short
          ? <div data-testid="activity-header-scroll" onFocus={keepFocusedInRow} className="rl-row-scroll flex min-w-0 flex-[1_1_0] flex-nowrap items-center gap-x-3 whitespace-nowrap px-1">
              {sourceChips}
              {batchingNow ? null : readingControls}
              {basket}
              {statsAndTimeline}
            </div>
          : sourceChips}
        <SourceAlert knownAgentTypes={knownAgentTypes} onFilter={(at) => { setAgentType(at); choose('activities') }} />
      </div>
      {!short && <div data-testid="activity-tab-row" className="flex flex-wrap items-center gap-x-2 border-b border-redlog-border">
        {/* The reading controls live in the context row (UI v2 §9.2); without
            the shell (a test, a detached page) they stay here. */}
        {active && feedSlot ? createPortal(<>{batchingNow ? null : readingControls}{basket}</>, feedSlot) : <>{batchingNow ? null : readingControls}{basket}</>}
        {statsAndTimeline}
      </div>}
    </div>
    {/* The results below keep a scrollbar gutter; this keeps the same one. */}
    <span aria-hidden data-scroll-gutter className={HEADER_GUTTER} />
    </div>
    <div role="tabpanel" id="reading-panel-search" aria-labelledby={`reading-tab-${reading === 'events' ? 'events' : 'activities'}`}
      hidden={!searching} className={searching ? 'flex-1 min-h-0' : undefined}>
      <SearchPanel browse pinnedOnly={pinnedOnly} onClearPinned={clearPinned} statsSlot={statsSlot} batchSlot={batchSlot} onBatch={setBatchCount} controlledQuery={query} viewMode={reading === 'events' ? 'events' : 'activities'} onClearQuery={() => { setLocating(null); setQuery('') }} locateEventId={locating?.eventId} onLocateEnd={endLocating} onSelectEvent={onSelectEvent} active={active && searching} onOpenInTimeline={onOpenInTimeline} />
    </div>
    {query.trim() && <details className="shrink-0 px-pad pb-2 text-xs text-redlog-text-dim"><summary>{t('workspace.searchCoverage')}</summary><p className="pt-1">{t('workspace.coverageBoundary')}</p></details>}
    {(['io', 'ai'] as const).filter(mode => visited.has(mode)).map(mode => <div key={mode} role="tabpanel"
      id={`reading-panel-${mode}`} aria-labelledby={`reading-tab-${mode}`} hidden={reading !== mode}
      className={reading === mode ? 'flex-1 min-h-0' : undefined}>
      <Suspense fallback={<div role="status" className="p-4 text-xs text-redlog-text-dim">{t('search.loading')}</div>}>
        {mode==='ai'
          ? [null,...openAi].map(session=>{
            const key=sessionKey(session)
            // The open sessions past the first are only mounted once chosen.
            if(session&&!openAi.some(s=>s.token===session.token))return null
            const shown=key===currentAi
            return <div key={key} id={`ai-session-panel-${key}`} data-testid="ai-session-panel" data-session={key}
              {...(openAi.length>0?{role:'tabpanel','aria-labelledby':`ai-session-tab-${key}`}:{})}
              hidden={!shown} className={shown?'h-full':undefined}>
              <TranscriptView reading="ai" active={active && reading === 'ai' && shown} externalQuery={aiQuery(session)}
                sessionExport={session ? {kind:'session',projectId:session.projectId,anchorEventId:session.anchorEventId,snapshot:session.snapshot} : undefined} onOpenInTimeline={onOpenInTimeline} />
            </div>
          })
          : <TranscriptView reading={mode} active={active && reading === mode} externalQuery={mode===reading ? effectiveQuery : query} sessionExport={sessions[mode] ? {kind:'session',projectId:sessions[mode]!.projectId,anchorEventId:sessions[mode]!.anchorEventId,snapshot:sessions[mode]!.snapshot} : undefined} onOpenInTimeline={onOpenInTimeline} />}
      </Suspense>
    </div>)}
  </div>
}
