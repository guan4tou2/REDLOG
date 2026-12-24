import { ArrowUpRight } from 'lucide-react'
// The Timeline's bottom bar (Stitch 05): one compact summary of the selected
// event, shown while something is selected and the Inspector body is closed.
// It carries the event's identity, the facts it really has, and the ways on
// from it. With the body open the bar is not drawn (2026-12-01, D45): the
// Inspector states the same event, and holds the two actions and the facts
// (TimelineEventInspector reads useScopePolicy and scopeStateKey from here).

import { useEffect, useState } from 'react'
import { Button } from '../Button'
import { classifyScope } from '../../../../core/scope-evaluator'
import type { RedLogEvent } from '../../../../core/db/event-types'
import { formatTime } from '../../lib/time'
import { LANE_LABEL_KEYS, toLane, type PluginEventType } from '../../lib/timelineDomain'
import { exitSignalHint } from '../../lib/commandStatus'
import { hasContentReader } from '../../lib/timelineEvents'
import { titleWithoutExit } from '../../lib/timelineCard'
import { safeDisplay } from '../../lib/evidenceText'
import { tmuxDetail, tmuxPaneOf } from '../../lib/tmuxPane'

type Translate = (key: string, vars?: Record<string, string | number>) => string
type ScopePolicy = { targets: string[]; excludeTargets: string[] }

/** `undefined` while the policy is being read; `null` when it could not be.
 *  Not read at all for an event with no target, and read again when the scope
 *  changes (as the HTTP log does). */
export function useScopePolicy(wanted: boolean): ScopePolicy | null | undefined {
  const [policy, setPolicy] = useState<ScopePolicy | null | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!wanted) return
    let live = true
    new Promise<ScopePolicy | null>((resolve) => resolve(window.redlog.scope.policy()))
      .then((p) => { if (live) setPolicy(p ?? null) }, () => { if (live) setPolicy(null) })
    return () => { live = false }
  }, [wanted, attempt])
  useEffect(() => {
    if (!wanted) return
    try {
      return window.redlog.events.onNewBatch((events) => {
        if (events.some((e) => e.data?.subtype === 'config_changed' || e.data?.subtype === 'scope_recomputed')) setAttempt((n) => n + 1)
      })
    } catch { return undefined }
  }, [wanted])
  return policy
}

/** FR-002: no declared scope is "not judged yet", never out of scope. */
export function scopeStateKey(target: string, policy: ScopePolicy | null | undefined): string | null {
  if (policy === undefined) return null
  if (policy === null) return 'httpScope.unknown'
  const status = classifyScope(target, policy).status
  if (status === 'in-scope') return 'targets.inScope'
  if (status === 'no-scope') return 'timeline.bar.scopeUnjudged'
  return 'httpScope.out-of-scope'
}

const SEP = <span aria-hidden="true" className="text-redlog-text-faint"> · </span>

export function TimelineDetailBar({
  event, pluginTypes, titleOf, onOpenInActivity,
  onToggleBody, onOpenReader, t
}: {
  event: RedLogEvent
  pluginTypes: PluginEventType[]
  titleOf: (e: RedLogEvent) => string
  onOpenInActivity?: (eventId: string, ts: number) => void
  onToggleBody: () => void
  onOpenReader: () => void
  t: Translate
}): JSX.Element {
  const policy = useScopePolicy(!!event.targetId)
  const lane = toLane(event.agentType, event.data?.subtype as string | undefined, pluginTypes)
  const exit = event.data?.exit_code
  const duration = event.data?.duration_sec
  const pid = event.data?.pid
  const stateKey = event.targetId ? scopeStateKey(event.targetId, policy) : null
  // The exit code is a fact below; the title does not end with it again.
  const title = titleWithoutExit(titleOf(event), exit)
  const facts: JSX.Element[] = []
  if (typeof exit === 'number') {
    facts.push(<span key="exit">{t('timeline.detail.exit')} <span data-testid="detail-exit" title={exitSignalHint(exit, t, event.data?.shell)} className={exit === 0 ? '' : 'text-redlog-warn'}>{exit}</span></span>)
  }
  if (typeof duration === 'number') facts.push(<span key="dur">{t('timeline.detail.duration')} {duration} s</span>)
  if (typeof pid === 'number') facts.push(<span key="pid">PID: {pid}</span>)
  const tmux = tmuxPaneOf(event.data)
  if (tmux) facts.push(<span key="tmux" data-testid="detail-tmux">{t('timeline.detail.tmux')}: {safeDisplay(tmuxDetail(tmux))}</span>)
  if (event.targetId) {
    facts.push(
      <span key="target" title={event.targetId} className="min-w-0 truncate">
        {t('timeline.detail.target')}: {event.targetId}
        {stateKey && <> ({t('timeline.bar.scope', { state: t(stateKey) })})</>}
      </span>
    )
  }
  return (
    <div
      data-testid="timeline-detail-panel"
      className="shrink-0 border-t border-redlog-border/50 bg-redlog-surface/80 px-4 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5"
    >
      <div className="min-w-0 flex-1 basis-64 text-xs">
        <p className="font-mono truncate" title={`${formatTime(event.timestamp, { seconds: true })} · ${t(LANE_LABEL_KEYS[lane])} · ${title}`}>
          <span className="tabular-nums text-redlog-text-dim">{formatTime(event.timestamp, { seconds: true })}</span>
          {SEP}<span className="text-redlog-text-dim">{t(LANE_LABEL_KEYS[lane])}</span>
          {SEP}<span data-testid="timeline-bar-title" className="text-redlog-text">{title}</span>
        </p>
        {facts.length > 0 && (
          <p data-testid="timeline-bar-facts" className="mt-0.5 flex items-center gap-x-1.5 font-mono text-redlog-text-faint min-w-0">
            {facts.map((f, i) => <span key={i} className={`flex items-center gap-x-1.5 ${i === facts.length - 1 ? 'min-w-0' : 'shrink-0'}`}>{i > 0 && SEP}{f}</span>)}
          </p>
        )}
      </div>
      {/* One primary, 閱讀, and one secondary. Stepping is ← → and Enter
          toggles the body (both in the ? list); copying the reference and
          exclude-from-export are in the inspector. 閱讀 opens the Reader
          where there is saved content to read, and the body otherwise. */}
      <div className="flex flex-wrap items-center gap-2 ml-auto">
        {onOpenInActivity && (
          <Button size="compact" level="secondary" type="button" data-testid="detail-open-activity" aria-keyshortcuts="a"
            onClick={() => onOpenInActivity(event.id, event.timestamp)}
          >{t('timeline.openInActivity')} <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden /></Button>
        )}
        <Button size="compact" level="primary" type="button" data-testid="detail-toggle-body" aria-expanded={false}
          onClick={hasContentReader(event) ? onOpenReader : onToggleBody}
        >{t('timeline.bar.read')}</Button>
      </div>
    </div>
  )
}
