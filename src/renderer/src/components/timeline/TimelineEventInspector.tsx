import { InexactMarker } from '../BundleViewBanner'
import { Button } from '../Button'
import { titleWithoutExit } from '../../lib/timelineCard'
import { writeClipboard } from '../../lib/clipboard'
import { evidenceToMarkdown, timelineSnippet } from '../../lib/evidenceSnippet'
import { CopyButton } from '../CopyButton'
import { toast } from '../Toast'
// The Timeline's detail panel body: everything shown for the selected event,
// below the resize handle. Moved out of Timeline.tsx (UI/UX audit F13); every
// value arrives as a prop, so — like MarkerDetail — nothing here can read a
// Timeline value before it is declared.

import { lazy, Suspense, useState, type Ref } from 'react'
import type { RedLogEvent } from '../../../../core/db/event-types'
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, PanelBottom, PanelRight, X } from 'lucide-react'
import type { DetailLayout } from '../../lib/detailLayout'
import { EventNoteField } from './EventNoteField'
import { useProjectReadOnly } from '../../lib/shellStore'
import { formatDateTime, formatTime } from '../../lib/time'
import { LANE_COLORS, LANE_LABEL_KEYS, toLane, type EventBadge, type PluginEventType } from '../../lib/timelineDomain'
import { exitSignalHint } from '../../lib/commandStatus'
import type { MarkerFold, AmendableValues } from '../../lib/markerFold'
import { isMarkerAmendment } from '../../lib/markerFold'
import { TierBadge } from '../TierBadge'
import { ReplayCommand } from '../ReplayCommand'
import { CommandEndDetail, CommandUnfinishedNote, AgentTurnDetail, BrowserConsoleDetail, EvidenceFileDetail, GenericEventDetail, ScreenshotDetail } from '../TimelineEventDetails'
import { eventReader, hasContentReader, isAgentEvent } from '../../lib/timelineEvents'
import { scopeStateKey, useScopePolicy } from './TimelineDetailBar'
import { HttpDetail } from '../HttpDetail'
import { MarkerDetail } from '../MarkerDetail'
import { EventContentReader, type ReaderControl } from '../EventContentReader'
import { safeDisplay } from '../../lib/evidenceText'
import { tmuxDetail, tmuxPaneOf } from '../../lib/tmuxPane'
import { RELATED_RELATION_KEY, relatedCommandRelation } from '../../lib/relatedCommandRelation'
import { TunnelFacts } from './TunnelFacts'

// Loaded when the graph is first opened, so @dagrejs/dagre is not part of the
// first screen's script (#153). The fallback is the line the graph itself
// shows while it reads the chain.
const CausalGraph = lazy(() => import('./CausalGraph').then((m) => ({ default: m.CausalGraph })))

type Translate = (key: string, vars?: Record<string, string | number>) => string

export interface TimelineEventInspectorProps {
  headerRef: Ref<HTMLDivElement>
  event: RedLogEvent
  pluginTypes: PluginEventType[]
  tierChip: boolean
  doNotExport: boolean
  exportRuleLocked?: boolean
  /** An automatic screenshot: excluded until the operator includes it (owner
   *  ruling 2026-12-25 §3); turning the switch off is that pick. */
  exportAutomatic?: boolean
  onToggleDoNotExport: () => void
  /** Narrow the shared time filter to a window around this event. */
  onAround: () => void
  operatorLabel: (id: string) => string
  titleOf: (e: RedLogEvent) => string
  badges: EventBadge[] | undefined
  /** Ids of the events that name this one as a cause. */
  effects: string[] | undefined
  fold: MarkerFold | undefined
  paired: { kind: 'call' | 'result'; data: Record<string, unknown> } | undefined
  /** A command_start with no end among the loaded events. */
  unfinished?: boolean
  allLoaded: boolean
  focusChainOn: boolean
  showJson: boolean
  /** A loaded event by id; undefined when it is not paged in. */
  lookup: (id: string) => RedLogEvent | undefined
  /** Select an event and scroll the track to it. */
  onJump: (e: RedLogEvent) => void
  /** The saved-content Reader, opened from the bar or from the body's own
   *  button; the state lives with the selection so both reach the same one. */
  reader?: ReaderControl
  /** Dock position, and a toggle for it, so the control sits in the pane's own
   *  header (as on the HTTP log) rather than off on the toolbar. */
  layout?: DetailLayout
  onToggleLayout?: () => void
  /** Close the pane from its own header. */
  onClose?: () => void
  /** The summary bar is not drawn while this pane is open, so its way on to
   *  the activity log is here. Absent where there is nowhere to go. */
  onOpenInActivity?: (eventId: string, ts: number) => void
  /** Select an event without scrolling. */
  onSelect: (e: RedLogEvent) => void
  /** Fetch an event outside the loaded page and select it. */
  onResolve: (id: string) => void
  scrollToTs: (ts: number) => void
  onAmend: (markerId: string, changes: Partial<AmendableValues>) => void
  t: Translate
}

export function TimelineEventInspector({
  headerRef,
  event, pluginTypes, tierChip, doNotExport: dneFlag, exportRuleLocked, exportAutomatic, onToggleDoNotExport, onAround,
  operatorLabel, titleOf, badges, effects, fold, paired, unfinished = false, allLoaded, focusChainOn,
  showJson, lookup, onJump, onSelect, onResolve, scrollToTs, onAmend, t,
  reader,
  layout, onToggleLayout, onClose, onOpenInActivity
}: TimelineEventInspectorProps): JSX.Element {
  // An archived project sets no delivery flag (UI v2 §10.2).
  const readOnly = useProjectReadOnly()
  // Local, and deliberately not persisted: it survives stepping and following
  // a node's selection (the pane stays mounted), and resets when the pane is
  // closed. A remembered-open graph would fire a causal-chain query on every
  // row an operator clicks through.
  const [graphOpen, setGraphOpen] = useState(false)
  const kindReader = eventReader(event)
  const policy = useScopePolicy(!!event.targetId)
  const stateKey = event.targetId ? scopeStateKey(event.targetId, policy) : null
  const exit = event.data?.exit_code
  const duration = event.data?.duration_sec
  const pid = event.data?.pid
  const tmux = tmuxPaneOf(event.data)
  const lane = toLane(event.agentType, event.data?.subtype as string | undefined, pluginTypes)
  return (
    <>
      {/* Pinned to the top of the pane, not scrolled with the body — so
          step/close/exclude stay reachable past the first screen. `sticky
          top-0` with the pane dropping its own top padding (`pb-3`, not
          `py-3`): the bar sits flush at the pane's top and holds that position
          as the body scrolls, rather than jumping up a padding's worth the
          moment scrolling begins (the old `-top-3` trick did that, and it read
          as the whole pane shifting). `-mx-4 px-4` still cancels the pane's
          horizontal padding so the bar is full-bleed. The background is opaque
          because the pane is translucent and the body scrolls underneath it.

          It WRAPS. Beside the list the pane is 440px by default and 280px at
          its narrowest, and a single non-wrapping row put both label buttons
          under a few pixels each: `Exclude from export` came out one letter
          per line, 匯出時排除 one character per line, and the bar grew taller
          than the title it sits above. The identity chips keep their line and
          the two actions drop to their own when there is no room for both. */}
      <div ref={headerRef} data-testid="timeline-detail-header" className="sticky top-0 z-10 -mx-4 px-4 pt-3 pb-2 mb-1 bg-redlog-surface border-b border-redlog-border-subtle flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: LANE_COLORS[lane] }} />
          {/* The kind by the name the detail bar and the legend use, not the
              raw stored agentType beside it: one name per kind. */}
          <span className="text-xs font-semibold shrink-0 whitespace-nowrap" style={{ color: LANE_COLORS[lane] }}>
            {t(LANE_LABEL_KEYS[lane])}
          </span>
          {/* The one thing here allowed to lose characters rather than lines:
              an operator id is long, arbitrary, and already in the tooltip. */}
          <span className="text-xs font-mono text-redlog-text-dim px-1.5 py-0.5 rounded bg-redlog-elevated/60 truncate" title={event.operatorId}>
            {operatorLabel(event.operatorId)}
          </span>
          <TierBadge tier={event.tier} variant="detail" show={tierChip} />
        </div>
        {/* No `shrink-0` and `flex-wrap`: at 280px these do not fit on one
            line, and a group that cannot wrap pushes the pane sideways. */}
        <div className="flex flex-wrap items-center justify-end gap-2 max-w-full ml-auto">
          {/* The two actions the summary bar carries while the body is closed.
              閱讀 is here only where there is saved content to read: with none it
              would be a second way to close the pane, and the X is the first. */}
          {onOpenInActivity && (
            <Button size="compact" level="secondary" type="button" data-testid="detail-open-activity" aria-keyshortcuts="a"
              onClick={() => onOpenInActivity(event.id, event.timestamp)}
            >{t('timeline.openInActivity')} <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden /></Button>
          )}
          {hasContentReader(event) && (
            <Button size="compact" level="primary" type="button" data-testid="detail-toggle-body"
              onClick={() => reader?.setMode('expanded')}
            >{t('timeline.bar.read')}</Button>
          )}
          {/* "What else was happening when this ran" is the commonest
              next question about an event, and there was no way to ask
              it: the bar offered only windows ending now.
              No `title`: it repeated the button's own text word for word, so
              hovering said nothing the label did not. The button names the
              action; the comment above says why it exists. */}
          <Button size="compact" level="quiet"
            type="button"
            data-testid="detail-around-event"
            onClick={onAround}
          >{t('filter.around')}</Button>
          <Button size="compact" level="quiet" type="button" data-testid="detail-copy-ref"
            onClick={() => { void writeClipboard(`event:${event.id}`).then((ok) => ok ? toast(t('common.copied'), 'success') : toast(t('common.copyFailed'), 'error')) }}
          >{t('timeline.copyRef')}</Button>
          <CopyButton size="compact" level="quiet" label={t('snippet.copy')}
            text={() => Promise.resolve(evidenceToMarkdown(timelineSnippet(event, t(LANE_LABEL_KEYS[lane]), titleOf(event)), t))} />
          <Button size="compact" level="quiet" aria-pressed={!!dneFlag}
            type="button"
            data-testid="detail-do-not-export"
            disabled={exportRuleLocked || readOnly}
            title={readOnly ? t('shell.readOnlyBlocked') : exportRuleLocked ? undefined : exportAutomatic && dneFlag ? t('timeline.automaticExcludedHint') : dneFlag ? t('timeline.doNotExportHint') : t('timeline.doNotExport')}
            onClick={onToggleDoNotExport}
          >
            {t(exportRuleLocked ? 'timeline.doNotExportRuleLocked' : dneFlag ? 'timeline.doNotExportActive' : 'timeline.doNotExport')}
          </Button>
          {/* Dock and close live in the pane's own header now, matching the
              HTTP log, so every detail pane is driven from one place instead of
              the dock control sitting off on the timeline toolbar. */}
          {layout && onToggleLayout && (
            <button
              type="button"
              data-testid="timeline-layout-toggle"
              onClick={onToggleLayout}
              title={t(layout === 'bottom' ? 'timeline.layoutToRight' : 'timeline.layoutToBottom')}
              aria-label={t(layout === 'bottom' ? 'timeline.layoutToRight' : 'timeline.layoutToBottom')}
              aria-pressed={layout === 'right'}
              className="relative w-5 h-5 flex items-center justify-center rounded border border-redlog-border/60 bg-redlog-elevated/40 text-redlog-text-dim hover:text-redlog-text hover:border-redlog-border transition-colors after:absolute after:-inset-1"
            >
              {layout === 'bottom'
                ? <PanelBottom size={12} strokeWidth={1.75} aria-hidden />
                : <PanelRight size={12} strokeWidth={1.75} aria-hidden />}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              data-testid="timeline-detail-close"
              onClick={onClose}
              title={t('httpHistory.closeDetail')}
              aria-label={t('httpHistory.closeDetail')}
              className="relative w-5 h-5 flex items-center justify-center rounded border border-redlog-border/60 bg-redlog-elevated/40 text-redlog-text-dim hover:text-redlog-text hover:border-redlog-border transition-colors after:absolute after:-inset-1"
            ><X size={12} strokeWidth={1.75} aria-hidden /></button>
          )}
        </div>
      </div>
      {/* The headline. One thing on this pane is the subject and everything
          else describes it — the command, the METHOD and URL, the marker's
          title. It used to render at the same 13px, the same weight and the
          same colour as the six facts under it, so the eye had nowhere to
          land first and the operator read the panel top to bottom every
          time. `break-all` because a URL with a query string is longer than
          any pane. */}
      {/* Without the ` → exit N` a finished command's title ends with: the
          exit code is a row of this pane's own list below. It was said three
          times within one screen. */}
      <p data-testid="timeline-detail-headline" className="mt-2 font-mono text-sm leading-relaxed text-redlog-text break-all">{titleWithoutExit(titleOf(event), event.data?.exit_code)}</p>
      <InexactMarker eventId={event.id} />
      {/* The facts, as label/value rather than prose.
          `目標：10.0.4.12` reads as a sentence and scans as nothing: every
          line began with a different word at a different length, so finding
          the target meant reading all of them. Labels left and dim, values
          right and mono — the values line up, which is what makes a column
          scannable rather than merely present. */}
      <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-redlog-text-faint">{t('timeline.detail.when')}</dt>
        <dd className="font-mono text-redlog-text-dim text-right tabular-nums">
          {formatTime(event.timestamp, { seconds: true })}
        </dd>
        {/* `timestamp` is when the thing happened at its source; `created_at`
            is when RedLog wrote it down. They are the same number for anything
            captured live, and this row would then be the same value twice — so
            it appears only when a replay actually pulled them apart, which is
            also the only time Invariant #8 has anything to keep distinct. */}
        {event.createdAt !== event.timestamp && (
          <>
            <dt className="text-redlog-text-faint">{t('timeline.detail.recorded')}</dt>
            <dd
              className="font-mono text-redlog-warn text-right tabular-nums"
              title={formatDateTime(event.createdAt, { seconds: true })}
            >
              {formatTime(event.createdAt, { seconds: true })}
            </dd>
          </>
        )}
        <dt className="text-redlog-text-faint">{t('timeline.detail.source')}</dt>
        <dd className="font-mono text-redlog-text-dim text-right truncate" title={event.hostname}>
          {event.hostname}
        </dd>
        {/* What the summary bar states while the body is closed, and only what
            the event has. */}
        {typeof exit === 'number' && (
          <>
            <dt className="text-redlog-text-faint">{t('timeline.detail.exit')}</dt>
            <dd data-testid="detail-exit" title={exitSignalHint(exit, t, event.data?.shell)} className={`font-mono text-right ${exit === 0 ? 'text-redlog-text-dim' : 'text-redlog-warn'}`}>{exit}</dd>
          </>
        )}
        {typeof duration === 'number' && (
          <>
            <dt className="text-redlog-text-faint">{t('timeline.detail.duration')}</dt>
            <dd className="font-mono text-redlog-text-dim text-right">{duration} s</dd>
          </>
        )}
        {typeof pid === 'number' && (
          <>
            <dt className="text-redlog-text-faint">PID</dt>
            <dd className="font-mono text-redlog-text-dim text-right">{pid}</dd>
          </>
        )}
        {tmux && (
          <>
            <dt className="text-redlog-text-faint">{t('timeline.detail.tmux')}</dt>
            <dd data-testid="detail-tmux" className="font-mono text-redlog-text-dim text-right truncate" title={safeDisplay(tmuxDetail(tmux))}>{safeDisplay(tmuxDetail(tmux))}</dd>
          </>
        )}
        {event.targetId && (
          <>
            <dt className="text-redlog-text-faint">{t('timeline.detail.target')}</dt>
            <dd data-testid="detail-target" className="font-mono text-redlog-text-dim text-right truncate" title={event.targetId}>
              {event.targetId}
              {stateKey && <> ({t('timeline.bar.scope', { state: t(stateKey) })})</>}
            </dd>
          </>
        )}
      </dl>
      <TunnelFacts event={event} t={t} />
      {/* v0.6.89.5 feature 3: full stacked-row of integrity badges next
          to the title so the operator sees every flag at once (the dot
          overlay only shows the first). Empty when the event has none. */}
      {(() => {
                    if (!badges || badges.length === 0) return null
        return (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {badges.map((b) => (
              <span
                key={b.key}
                className="text-xs px-1.5 py-0.5 rounded border border-redlog-warn/40 bg-redlog-warn/12 text-redlog-warn font-mono"
                title={b.reasonKey ? t(b.reasonKey) : b.reason}
              >
                {b.icon} {b.reasonKey ? t(b.reasonKey) : b.reason}
              </span>
            ))}
          </div>
        )
      })()}
      {/* v0.6.89.5 feature 1: `_causes` visualisation. Chips look up the
          cause in the in-memory events map; a click sets that event as
          the new selection and scrolls the track to centre it. A cause
          id not found in the map is a "chain broken" symptom — the T6
          case from the design grill — and gets a red chip so the
          operator can't miss it. */}
      {(() => {
        const causes = (event.data as { _causes?: unknown } | undefined)?._causes
        if (!Array.isArray(causes) || causes.length === 0) return null
        return (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <span className="text-xs text-redlog-text-dim font-mono">
              {t('timeline.detail.causedBy')}
            </span>
            {(causes as unknown[]).filter((c): c is string => typeof c === 'string').map((cid) => {
              const cev = lookup(cid)
              if (!cev) {
                // Two very different situations wore the same red chip. A
                // cause the panel simply has not paged in yet is normal —
                // an amendment is always newer than the marker it names, so
                // this is the DEFAULT path for one — while 「chain broken」 is
                // the app's most serious claim and must stay rare enough to
                // be believed. Offer to fetch it instead.
                // A retroactive violation cites a source event that is days
                // old and almost never inside the loaded window. Same honest
                // claim as the amendment case: not loaded, not broken.
                const srcTs = (event.data as Record<string, unknown> | undefined)?.source_ts
                if (typeof srcTs === 'number' && srcTs > 0) {
                  return (
                    <button
                      key={cid}
                      type="button"
                      onClick={() => scrollToTs(srcTs)}
                      className="text-xs px-1.5 py-0.5 rounded border border-redlog-border bg-redlog-elevated text-redlog-text-dim hover:text-redlog-text font-mono"
                      title={cid}
                    >
                      {t('timeline.detail.causeNotLoaded', { time: formatTime(srcTs, { seconds: true }) })}
                    </button>
                  )
                }
                if (isMarkerAmendment(event)) {
                  return (
                    <button
                      key={cid}
                      type="button"
                      onClick={() => onResolve(cid)}
                      className="text-xs px-1.5 py-0.5 rounded border border-redlog-border bg-redlog-elevated text-redlog-text-dim hover:text-redlog-text font-mono"
                      title={cid}
                    >
                      {t('timeline.detail.causeUnpaged')}
                    </button>
                  )
                }
                return (
                  <button
                    key={cid}
                    type="button"
                    onClick={() => onResolve(cid)}
                    className="text-xs px-1.5 py-0.5 rounded border border-redlog-warn/40 bg-redlog-warn/12 text-redlog-warn hover:text-redlog-warn font-mono"
                    title={cid}
                  >
                    {t('timeline.detail.causeNotFound', { id: cid.slice(0, 8) })}
                  </button>
                )
              }
              const clane = toLane(cev.agentType, cev.data?.subtype as string | undefined, pluginTypes)
              const cc = LANE_COLORS[clane]
              return (
                <button
                  key={cid}
                  onClick={() => onJump(cev)}
                  className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded font-mono max-w-[280px] hover:brightness-125 transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-redlog-text-dim"
                  style={{ color: cc, backgroundColor: `${cc}18`, border: `1px solid ${cc}40` }}
                  title={titleOf(cev)}
                >
                  <ChevronLeft size={16} strokeWidth={1.5} aria-hidden className="shrink-0" />
                  <span className="min-w-0 truncate" title={titleOf(cev)}>{titleOf(cev)}</span>
                </button>
              )
            })}
          </div>
        )
      })()}
      {(() => {
        const raw = (event.data as { related_commands?: unknown } | undefined)?.related_commands
        if (!Array.isArray(raw) || raw.length === 0) return null
        const candidates = raw.filter((value): value is { event_id: string; method: string; state?: unknown } => {
          if (!value || typeof value !== 'object') return false
          const candidate = value as Record<string, unknown>
          return typeof candidate.event_id === 'string' && typeof candidate.method === 'string'
        })
        if (candidates.length === 0) return null
        return (
          <div className="mt-1 rounded border border-redlog-warn/30 bg-redlog-warn/12 px-2 py-1.5">
            <p className="text-xs text-redlog-warn font-mono">{t('timeline.detail.relatedCommands')}</p>
            <p className="text-xs text-redlog-text-dim mt-0.5">{t('timeline.detail.relatedCommandsHint')}</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {candidates.map((candidate) => {
                const related = lookup(candidate.event_id)
                const label = related ? titleOf(related) : candidate.event_id.slice(0, 8)
                const relation = relatedCommandRelation(candidate, event, related)
                const relationText = relation ? t(RELATED_RELATION_KEY[relation]) : null
                return (
                  <button
                    key={`${candidate.event_id}:${candidate.method}`}
                    type="button"
                    data-testid="related-command"
                    onClick={() => related ? onJump(related) : onResolve(candidate.event_id)}
                    className="inline-flex max-w-full items-baseline gap-1.5 text-xs px-1.5 py-0.5 rounded border border-redlog-warn/40 bg-redlog-warn/12 text-redlog-warn hover:text-redlog-warn"
                    title={relationText ? `${label}\n${relationText}` : label}
                  >
                    <span className="min-w-0 truncate font-mono" title={label}>{label}</span>
                    {relationText && <span className="shrink-0 text-redlog-text-dim">{relationText}</span>}
                  </button>
                )
              })}
            </div>
          </div>
        )
      })()}
      {/* Effects (reverse map). Capped at 20 chips; overflow footer says
          how many more without rendering thousands of buttons. */}
      {(() => {
        const eff = effects
        if (!eff || eff.length === 0) return null
        const CAP = 20
        const shown = eff.slice(0, CAP)
        const more = eff.length - shown.length
        return (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <span className="text-xs text-redlog-text-dim font-mono">
              {t('timeline.detail.effects', { count: eff.length })}
            </span>
            {shown.map((eid) => {
              const ev = lookup(eid)
              if (!ev) return null
              const elane = toLane(ev.agentType, ev.data?.subtype as string | undefined, pluginTypes)
              const ec = LANE_COLORS[elane]
              return (
                <button
                  key={eid}
                  onClick={() => onJump(ev)}
                  className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded font-mono max-w-[280px] hover:brightness-125 transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-redlog-text-dim"
                  style={{ color: ec, backgroundColor: `${ec}18`, border: `1px solid ${ec}40` }}
                  title={titleOf(ev)}
                >
                  <ChevronRight size={16} strokeWidth={1.5} aria-hidden className="shrink-0" />
                  <span className="min-w-0 truncate" title={titleOf(ev)}>{titleOf(ev)}</span>
                </button>
              )
            })}
            {more > 0 && (
              <span className="text-xs text-redlog-text-dim font-mono">
                {t('timeline.detail.effectsMore', { count: more })}
              </span>
            )}
          </div>
        )
      })()}
      {/* The same relation as the two blocks above, at a different altitude:
          those name one hop each, this draws the whole component. Collapsed by
          default because most events are a link in a chain rather than the
          question — and because it costs a round trip to the backend, which
          should not happen just because a row was selected. */}
      <div className="mt-3">
        <button
          type="button"
          data-testid="causal-graph-toggle"
          aria-expanded={graphOpen}
          onClick={() => setGraphOpen((v) => !v)}
          className="flex min-h-7 items-center gap-1 text-xs text-redlog-text-dim hover:text-redlog-text transition-colors"
        >
          {graphOpen
            ? <ChevronDown size={12} strokeWidth={2} aria-hidden />
            : <ChevronRight size={12} strokeWidth={2} aria-hidden />}
          <span className="font-mono uppercase tracking-wider">{t('timeline.causalGraph.heading')}</span>
        </button>
        {graphOpen && (
          <div className="mt-2">
            <Suspense fallback={<p className="text-xs text-redlog-muted py-6 text-center">{t('timeline.causalGraph.loading')}</p>}>
              <CausalGraph
                anchorId={event.id}
                pluginTypes={pluginTypes}
                titleOf={titleOf}
                onSelect={onSelect}
                t={t}
              />
            </Suspense>
          </div>
        )}
      </div>
      {/* Focus-chain hint bubble (feature 2) — small nudge shown on the
          currently-selected event's detail panel when focus mode is OFF.
          Suppressed entirely once the operator is already in focus mode
          so it doesn't add noise. */}
      {!focusChainOn && (
        <p className="mt-1 text-xs text-redlog-text-faint font-mono">
          {t('timeline.focusChain.enterHint')}
        </p>
      )}
      {/* Structured stdout/stderr + metadata for shell command_end. */}
      {event.agentType === 'shell'
        && event.data?.subtype === 'command_end'
        && (
          <CommandEndDetail projectId={event.engagementId} eventId={event.id} data={event.data as Record<string, unknown>} reader={reader} />
        )}
      {unfinished && event.agentType === 'shell' && event.data?.subtype === 'command_start' && <CommandUnfinishedNote />}
      {/* v0.9.2 U1: agent-turn detail. Body text (user_message /
          assistant_message / thinking) shown open by default via
          CollapsibleStream so the operator sees the prompt/response
          on click without another expand. tool_call renders the
          parsed input JSON; tool_result its output stream. */}
      {kindReader === 'agent-turn' && (
        <AgentTurnDetail projectId={event.engagementId} eventId={event.id} reader={reader}
          data={event.data as Record<string, unknown>}
          paired={paired}
          allLoaded={allLoaded}
        />
      )}
      {/* v0.11.2 (T6): scanner and browser events carried their payloads
          all along — mitmproxy sends request params and a 2 KB
          `response_preview`, CDP sends the console message and stack — but
          neither had a detail body, so the only way to read any of it was
          the raw-JSON toggle: unformatted, redaction-masked, in a 120px
          box. Same treatment as shell and agent events now. Only HTTP-shaped
          scanner rows: a connection, C2 or pcap row has no request to show. */}
      {kindReader === 'http' && (
        <HttpDetail projectId={event.engagementId} data={event.data as Record<string, unknown>} eventId={event.id} reader={reader} />
      )}
      {kindReader === 'console' && (
        <BrowserConsoleDetail data={event.data as Record<string, unknown>} />
      )}
      {kindReader === 'artifact' && (
        <EvidenceFileDetail data={event.data as Record<string, unknown>} projectId={event.engagementId} eventId={event.id}
          onOpenEvent={(id) => { const related = lookup(id); if (related) onJump(related); else onResolve(id) }} />
      )}
      {/* Owner ruling on #319: an automatic capture keeps RedLog's own window
          visible, so a frame can show the Timeline, withheld rows included.
          Once picked for export, its preview says so. */}
      {kindReader === 'image' && exportAutomatic && !dneFlag && (
        <p data-testid="automatic-shot-window-warning" role="status" className="text-xs text-redlog-warn">{t('timeline.automaticShotWindowWarning')}</p>
      )}
      {kindReader === 'image' && (
        <ScreenshotDetail key={event.id} data={event.data as Record<string, unknown>} />
      )}
      {kindReader === 'generic' && (reader && reader.mode !== 'closed'
        ? <EventContentReader key={event.id} projectId={event.engagementId} eventId={event.id} agentSource={isAgentEvent(event)}
            expanded={reader.mode === 'expanded'} onExpandedChange={expanded => reader.setMode(expanded ? 'expanded' : 'inline')} />
        : <GenericEventDetail data={event.data as Record<string, unknown>}
            kind={[event.agentType, event.data?.subtype].filter(Boolean).join(', ')} />)}
      {event.agentType === 'marker' && (
        <MarkerDetail
          key={event.id}
          event={event}
          fold={fold}
          linkedScreenshots={(effects ?? [])
            .map((id) => lookup(id))
            .filter((e): e is RedLogEvent => !!e && e.agentType === 'screenshot')}
          operatorLabel={operatorLabel}
          onAmend={onAmend}
          onSelect={onSelect}
          onResolveOriginal={onResolve}
        />
      )}
      {/* Replay this command: only for shell.command_end from a builtin
          terminal — pulls the stdout window out of the session's .cast
          file instead of storing it in the chain. */}
      {event.agentType === 'shell'
        && event.data?.subtype === 'command_end'
        && event.data?.source === 'builtin-terminal'
        && (
          <ReplayCommand eventId={event.id} mode="command" />
        )}
      {/* Session-level replay: for session_start / session_end, replays
          the ENTIRE pty session. Critical when the operator ssh'd into
          a remote host — command_end only shows the local `ssh` line;
          session replay shows every keystroke and screen after that. */}
      {event.agentType === 'shell'
        && (event.data?.subtype === 'session_start' || event.data?.subtype === 'session_end')
        && event.data?.source === 'builtin-terminal'
        && (
          <ReplayCommand eventId={event.id} mode="session" />
        )}
      {/* Shown as recorded. See copyJson above — layer 3 display masking
          is gone; layer 4 still redacts everything that leaves. */}
      {showJson && (
        <pre className="mt-2 p-3 bg-redlog-bg rounded border border-redlog-border text-xs text-redlog-text-dim font-mono overflow-x-auto leading-relaxed max-h-[120px] overflow-y-auto">
          {JSON.stringify(event.data, null, 2)}
        </pre>
      )}
      {/* Last, because it is the operator's words about everything above it. */}
      <EventNoteField eventId={event.id} t={t} />
    </>
  )
}
