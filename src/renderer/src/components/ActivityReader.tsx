import { InexactMarker } from './BundleViewBanner'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PinToggle } from './PinBasket'
import { togglePin, useIsPinned, usePinBasket } from '../lib/pinBasket'
import { useProjectReadOnly } from '../lib/shellStore'
import { ChevronDown, ChevronLeft, ChevronUp } from 'lucide-react'
import type { ActivityMembersPage, ActivityPage, ActivityRequest, ActivitySummary } from '../../../core/activity-contract'
import type { RedLogEvent } from '../../../core/db/events'
import { unlessProjectChanged } from '../../../core/ipc-outcome'
import { useI18n } from '../i18n'
import { useReadState } from '../lib/readState'
import { readSelectedEventId, writeSelectedEventId } from '../lib/selectedEvent'
import { eventTitle } from '../lib/eventTitle'
import { SCOPE_VIOLATION_SUBTYPE } from '../../../core/scope-vocabulary'
import { agentTypeLabel } from '../lib/timelineDomain'
import { formatDateTime, formatWhen } from '../lib/time'
import { Button } from './Button'
import { IconButton } from './IconButton'
import { SectionLabel } from './SectionLabel'
import { ActivityRowStatic } from './ActivityRow'
import { EventContentReader } from './EventContentReader'
import { commandReaderProps } from '../lib/commandOutputNote'
import { isAgentEvent } from '../lib/timelineEvents'

type T = (key: string, vars?: Record<string, string | number>) => string

/** The label a source-event tab carries: what the event is, and when. A
 *  scope verdict is a source of the command or request it judged (decision
 *  2026-11-15 §2); its title says the verdict and the target. */
export function sourceLabel(event: RedLogEvent, t: T): string {
  const subtype = String(event.data.subtype ?? event.agentType)
  const what = subtype === 'command_start' ? t('content.field.command')
    : subtype === 'command_end' ? t('activity.commandResult')
      : subtype === 'tool_call' ? t('content.field.tool_input')
        : subtype === 'tool_result' ? t(isAgentEvent(event) ? 'content.field.output_agent' : 'content.field.output')
          : subtype === SCOPE_VIOLATION_SUBTYPE ? eventTitle(event, t) : subtype
  return `${what}, ${formatWhen(event.timestamp, { seconds: true })}`
}

export function readActivitySources(request: ActivityRequest, ref: ActivitySummary, snapshot: ActivityPage['snapshot'], limit: number, cursor?: string): Promise<ActivityMembersPage> {
  return window.redlog.events.activityMembers({ ...request, ref, snapshot, limit, matchesFirst: true, ...(cursor ? { cursor } : {}) }).then(unlessProjectChanged)
}

function Tile({ label, value, mono = false, testid }: { label: string; value: string; mono?: boolean; testid?: string }): JSX.Element {
  return (
    <div data-testid={testid} className="min-w-0 rounded bg-redlog-bg p-2">
      <dt className="text-xs text-redlog-text-faint">{label}</dt>
      <dd title={value} className={`${mono ? 'font-mono ' : ''}m-0 truncate text-xs text-redlog-text`}>{value}</dd>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 py-0.5">
      <dt className="text-redlog-text-faint">{label}</dt>
      <dd className="m-0 break-all text-right font-mono text-redlog-text">{value}</dd>
    </div>
  )
}

/** What the store holds about one event, as stored. The hashes are shown, not
 *  checked: this view cannot say the chain is intact, only what it recorded. */
function EventFacts({ event, t }: { event: RedLogEvent; t: T }): JSX.Element {
  return (
    <>
      <section data-testid="reader-event-info" className="space-y-2 border-t border-redlog-border-subtle pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionLabel>{t('activity.reader.info')}</SectionLabel>
          <span className="font-mono text-xs text-redlog-text-faint">{t('activity.reader.field.session')} {event.sessionId}</span>
        </div>
        <dl className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2">
          <Tile label={t('activity.reader.field.time')} value={formatDateTime(event.timestamp)} mono />
          <Tile label={t('activity.reader.field.source')} value={agentTypeLabel(event.agentType, t)} />
          {event.targetId && <Tile label={t('activity.reader.field.target')} value={event.targetId} mono />}
          {/* What a finished command carries, when this event is one. Shown as
              stored: an event without them simply has no such tiles. */}
          {typeof event.data.exit_code === 'number' && <Tile label={t('activity.reader.field.exit')} value={String(event.data.exit_code)} mono />}
          {typeof event.data.duration_sec === 'number' && <Tile label={t('activity.reader.field.duration')} value={`${event.data.duration_sec} s`} mono />}
          {typeof event.data.pid === 'number' && <Tile label={t('activity.reader.field.pid')} value={String(event.data.pid)} mono />}
          {typeof event.data.cwd === 'string' && event.data.cwd && <Tile label={t('activity.reader.field.cwd')} value={event.data.cwd} mono />}
        </dl>
      </section>
      <details data-testid="reader-integrity" className="rounded border border-redlog-border bg-redlog-bg text-xs">
        <summary className="flex cursor-pointer items-center justify-between gap-2 p-2 text-redlog-text-faint hover:text-redlog-text">
          <span>{t('activity.reader.integrity')}</span>
          <span className="font-mono">{t('activity.reader.integrityKind')}</span>
        </summary>
        <dl className="space-y-0.5 border-t border-redlog-border-subtle px-3 pb-3 pt-2">
          <Row label={t('activity.reader.field.eventId')} value={event.id} />
          <Row label={t('activity.reader.field.hash')} value={event.hash ?? t('activity.reader.notChained')} />
          {event.hash && <Row label={t('activity.reader.field.prevHash')} value={event.prevHash ?? t('activity.reader.firstInChain')} />}
        </dl>
      </details>
    </>
  )
}

/** One operation's source events, read one at a time. The first source is
 *  chosen once, and a later page of sources must not replace what is being read. */
function ReaderSources({ item, request, snapshot, active, filtering, onChoose }: {
  item: ActivitySummary; request: ActivityRequest; snapshot: ActivityPage['snapshot']; active: boolean; filtering: boolean
  /** The event currently read, so the actions beside it can act on it. */
  onChoose: (event: RedLogEvent) => void
}): JSX.Element {
  const { t } = useI18n()
  const read = useReadState(() => readActivitySources(request, item, snapshot, 50), true, [snapshot])
  const [selected, setSelected] = useState<string | null>(null)
  const [visited, setVisited] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const more = async (): Promise<void> => {
    const current = read.state.value
    if (!current?.nextCursor || busy) return
    setBusy(true); setError(null)
    try {
      const next = await readActivitySources(request, item, snapshot, 50, current.nextCursor)
      if (live.current) read.update(() => ({ ...next, items: [...current.items, ...next.items] }))
    } catch (e) { if (live.current) setError(String(e)) }
    finally { if (live.current) setBusy(false) }
  }
  const sources = read.state.value?.items ?? []
  // The event selected elsewhere (Timeline, another view) wins when it is one of
  // this operation's sources; otherwise the most telling source.
  const shared = readSelectedEventId()
  const current = sources.find(r => r.event.id === selected)
    ?? sources.find(r => r.event.id === shared)
    ?? sources.find(r => r.matched && ['command_end', 'tool_result', 'http_response'].includes(String(r.event.data.subtype)))
    ?? sources.find(r => r.matched)
    ?? sources[0]
  useEffect(() => {
    if (!current) return
    if (selected === null) setSelected(current.event.id)
    writeSelectedEventId(current.event.id)
    onChoose(current.event)
    setVisited(prev => prev.has(current.event.id) ? prev : new Set([...prev, current.event.id]))
  }, [current?.event.id])
  return <div className="space-y-3 min-w-0">
    {read.state.phase === 'loading' && <span role="status">{t('search.loading')}</span>}
    {(error || read.state.phase === 'failed') && <div role="alert" className="text-xs text-redlog-warn">{error ?? (read.state.phase === 'failed' ? read.state.error : '')} <Button onClick={read.retry}>{t('activity.refresh')}</Button></div>}
    {current && <>
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <span className="text-xs text-redlog-text-dim">{t('activity.reader.sourceEvents')}</span>
        <div role="tablist" aria-label={t('activity.sourceEvent')} className="flex flex-wrap items-center gap-1 rounded border border-redlog-border bg-redlog-bg p-0.5 min-w-0">
          {sources.map(r => {
            const on = r.event.id === current.event.id
            return <button key={r.event.id} type="button" role="tab" aria-selected={on} data-testid="reader-source-tab" data-event-id={r.event.id}
              onClick={() => setSelected(r.event.id)}
              className={`px-2 py-1 rounded text-xs whitespace-nowrap ${on ? 'bg-redlog-elevated text-redlog-text' : 'text-redlog-text-dim hover:text-redlog-text'}`}>
              {filtering && <span className="text-redlog-text-faint">{r.matched ? t('activity.matchLabel') : t('activity.contextLabel')}, </span>}{sourceLabel(r.event, t)}
            </button>
          })}
        </div>
        {read.state.value?.hasMore && <Button size="compact" disabled={busy} onClick={() => void more()}>{t('activity.moreSources')}</Button>}
      </div>
      {sources.filter(source => visited.has(source.event.id) || source.event.id === current.event.id).map(source =>
        <div key={source.event.id} hidden={source.event.id !== current.event.id}>
          <EventContentReader active={active} projectId={request.projectId} eventId={source.event.id} agentSource={isAgentEvent(source.event)} {...commandReaderProps(source.event)} />
        </div>)}
      <EventFacts event={current.event} t={t} />
    </>}
  </div>
}

/** How many of the rows after the open one are drawn under it, as a hint of
 *  what ↓ steps to. */
const BEHIND_ROWS = 2

/** The Reader for one operation, drawn in the list's own column in place of the
 *  list: the way back and the step controls, the open row once more, then the
 *  existing saved-content reader, unchanged. It has no scroll area of its own:
 *  the list's scroll area holds it. */
const selectPinsReadOnly = (s: { readOnly: boolean }): boolean => s.readOnly

export function ActivityReader({ items, index, request, snapshot, active, filtering, excluded, deliveryRevision, hasMore, loading, onStep, onClose, onLocate }: {
  items: ActivitySummary[]; index: number; request: ActivityRequest; snapshot: ActivityPage['snapshot']
  active: boolean; filtering: boolean; excluded?: boolean; deliveryRevision?: number
  /** More operations exist beyond those loaded; stepping past the last asks for them. */
  hasMore: boolean; loading: boolean
  onStep: (direction: -1 | 1) => void
  onClose: () => void
  onLocate?: (event: RedLogEvent) => void
}): JSX.Element {
  const { t } = useI18n()
  const item = items[index]
  const root = useRef<HTMLElement>(null)
  // On opening and on each step the Reader's top is what the operator sees, and
  // the keys act on it: focus goes to the Reader unless a control in it holds it
  // already (a step button that has just been disabled drops the focus on <body>).
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    el.scrollIntoView?.({ block: 'start' })
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true })
    // Only the operation read moves this: the page being shown again (`active`) leaves the place as it was.
  }, [item.id])
  // The event read, for the actions beside it. Remembered with its operation, so
  // a step to the next one never offers the previous one's event.
  const [chosen, setChosen] = useState<{ itemId: string; event: RedLogEvent } | null>(null)
  const current = chosen?.itemId === item.id ? chosen.event : null
  const deliveryId = current?.id ?? item.anchor.id
  const delivery = useReadState(async () => {
    const status = await window.redlog.delivery?.activitySelection?.(request.projectId, [deliveryId])
    return { id: deliveryId, state: status?.state, scopeThen: status?.scopeThen }
  }, active, [request.projectId, deliveryId, deliveryRevision])
  const read = delivery.state.value?.id === deliveryId ? delivery.state.value : undefined
  const state = read?.state
  // FR-117: a word when the scope at the time differs from the scope now.
  const scopeThenLabel = read?.scopeThen === 'out-of-scope-then' ? t('activity.delivery.scopeThenOut')
    : read?.scopeThen === 'unknown-then' ? t('activity.delivery.scopeThenUnknown') : null
  const stateLabel = state === 'deliver' ? t('activity.delivery.stateDeliver')
    : state === 'ask' ? t('activity.delivery.stateAsk')
      : state === 'out-of-scope' ? t('activity.delivery.stateOutOfScope')
        : state === 'cleared' ? t('activity.delivery.stateCleared')
          : state === 'operator-excluded' || (state === undefined && deliveryId === item.anchor.id && excluded) ? t('timeline.doNotExportActive') : null
  const atStart = index <= 0
  const atEnd = index >= items.length - 1 && !hasMore
  // UI v2 §13.1: the row read here goes in or out of the evidence basket. A
  // "do not deliver" mark wins over the pin, and the toggle says so.
  const pinned = useIsPinned(deliveryId)
  const pinsReadOnly = usePinBasket(selectPinsReadOnly)
  const projectReadOnly = useProjectReadOnly()
  const [pinning, setPinning] = useState(false)
  const notDelivered = state === 'operator-excluded' || (state === undefined && deliveryId === item.anchor.id && !!excluded)
  return (
    <section ref={root} aria-label={t('activity.reader.title')} data-testid="activity-reader" tabIndex={-1}
      onKeyDown={e => {
        // An inner expanded reader answers Escape itself and stops it first.
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return }
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        // Arrows belong to text being read, typed or chosen from.
        if ((e.target as HTMLElement).closest('pre,input,textarea,select,[role="tab"]')) return
        e.preventDefault()
        if (e.key === 'ArrowUp' ? !atStart : !atEnd) onStep(e.key === 'ArrowUp' ? -1 : 1)
      }}
      className="min-w-0 pb-4 outline-none">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-2 text-xs">
        <Button size="compact" level="quiet" data-testid="reader-close" onClick={onClose}><ChevronLeft size={14} aria-hidden />{t('activity.pageTitle')}</Button>
        <div className="flex items-center gap-1 text-redlog-text-faint">
          <IconButton label={t('activity.reader.prev')} data-testid="reader-prev" disabled={atStart} onClick={() => onStep(-1)}
            className="text-redlog-text-dim hover:text-redlog-text disabled:opacity-40"><ChevronUp size={14} aria-hidden /></IconButton>
          <span data-testid="reader-counter" className="px-1 font-mono text-redlog-text-dim">{t('activity.reader.counter', { index: index + 1, total: items.length })}{hasMore ? '+' : ''}</span>
          <IconButton label={t('activity.reader.next')} data-testid="reader-next" disabled={atEnd || loading} onClick={() => onStep(1)}
            className="text-redlog-text-dim hover:text-redlog-text disabled:opacity-40"><ChevronDown size={14} aria-hidden /></IconButton>
          <kbd aria-hidden className="ml-1 font-mono">Esc</kbd>
        </div>
      </div>
      {(stateLabel || scopeThenLabel) && <p className="mt-2 flex flex-wrap gap-x-3 text-xs text-redlog-text-dim">
        {stateLabel && <span data-testid="reader-delivery-state">{stateLabel}</span>}
        {scopeThenLabel && <span data-testid="reader-scope-then">{scopeThenLabel}</span>}
      </p>}
      <div className="mt-2">
        <ActivityRowStatic item={item} filtering={filtering} place="reader" />
      </div>
      <InexactMarker eventId={current?.id} />
      <div className="mt-3 min-w-0">
        <ReaderSources key={item.id} item={item} request={request} snapshot={snapshot} active={active} filtering={filtering} onChoose={(event) => setChosen({ itemId: item.id, event })} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {onLocate && <Button size="compact" data-testid="reader-locate" disabled={!current} onClick={() => current && onLocate(current)}>{t('activity.reader.locate')}</Button>}
        <PinToggle pinned={pinned} doNotDeliver={notDelivered} readOnly={pinsReadOnly || projectReadOnly} busy={pinning}
          onToggle={() => { setPinning(true); void togglePin(deliveryId).finally(() => setPinning(false)) }} />
      </div>
      {index + 1 < items.length && <div aria-hidden="true" className="pointer-events-none mt-4 select-none opacity-45">
        {items.slice(index + 1, index + 1 + BEHIND_ROWS).map(next => <ActivityRowStatic key={next.id} item={next} filtering={filtering} place="behind" />)}
      </div>}
    </section>
  )
}
