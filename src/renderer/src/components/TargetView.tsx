import { PAGE_BODY, SCROLL_GUTTER } from '../lib/pageLayout'
import { listRow } from '../lib/listRow'
import { Button, FIELD_FOCUS_RING } from './Button'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { formatDateTime, formatWhen } from '../lib/time'
import { formatSeenRange } from '../lib/seenTime'
import { eventTitle } from '../lib/eventTitle'
import { agentTypeLabel } from '../lib/timelineDomain'
import { toast, toastDeferred } from './Toast'
import { useListKeyboard } from '../lib/useListKeyboard'
import { EmptyState } from './EmptyState'
import { Crosshair } from '@phosphor-icons/react'
import { scopeConfigured, targetInScope } from '../lib/scope'
import { classifyScope } from '../../../core/scope-evaluator'
import { useSharedFilter } from '../lib/FilterContext'
import { createThrottledRead, type ThrottledRead } from '../lib/throttledRead'
import { useLivePagedQuery } from '../hooks/useLivePagedQuery'
import { useDeliveryExclusions } from '../hooks/useDeliveryExclusions'
import { DeliveryExcludedIcon } from './DeliveryExcludedIcon'
import type { RedLogEvent } from '../../../core/db/events'
import { useProjectReadOnly } from '../lib/shellStore'

interface TargetEntry {
  target: string
  firstSeen: number
  lastSeen: number
  inScope: boolean | null
  /** Matches an exclusion rule; false when the scope could not be read. */
  excluded: boolean
  eventCount: number
}

interface TargetViewProps {
  /** §7: a target row leads to the Timeline, narrowed to that target through
   *  the shared filter (spec 038), which this view sets before calling. Optional
   *  so the view still renders standalone in tests. */
  onOpenInTimeline?: (ts: number, eventId?: string) => void
  /** The target's activity, read through the shared target this view sets. */
  onOpenActivity?: () => void
  /** UI v2 PR 3a: Targets is a master-detail view, and it holds which target
   *  is open. Left out, the list holds it itself, as it does standalone. */
  selected?: string | null
  onSelect?: (target: string | null) => void
  /** Where the open target's summary and activity go: the detail column of
   *  the master-detail view. Left out, they open under the target's row. */
  slots?: { summary: HTMLElement | null; activity: HTMLElement | null }
  /** Drawn inside the master column: no page padding or scroller of its own. */
  embedded?: boolean
}

type Aggregate = Awaited<ReturnType<typeof window.redlog.events.aggregateTargets>>

const EVIDENCE_PAGE_SIZE = 200

/** relation | address | first–last seen | events, one 36px line over a 1px
 *  rule, as the Activity list's rows are. Narrow, the times go first; they are
 *  still in the row's title. */
const ROW_GRID = 'grid-cols-[112px_minmax(0,1fr)_56px] @min-[640px]:grid-cols-[112px_minmax(0,1fr)_184px_56px]'

/** The rule that decided a target's relation, when one did: an allowed rule
 *  it matched, or an exclusion. Nothing while no readable rule set exists, and
 *  nothing for a target outside every rule. */
function MatchedRule({ target, rules }: { target: string; rules: { targets: string[]; excludeTargets: string[] } | null }): JSX.Element | null {
  const { t } = useI18n()
  if (!rules) return null
  const c = classifyScope(target, rules)
  if (!c.matchedBy) return null
  return <span data-testid="target-matched-rule" title={c.matchedBy} className="min-w-0 truncate font-mono text-xs text-redlog-text-dim">
    {t(c.status === 'excluded' ? 'targets.matchedExclude' : 'targets.matchedRule', { rule: c.matchedBy })}
  </span>
}

/** The target's relation to the scope: four states, each with its own shape
 *  as well as its word, never colour alone. Out of scope is the loud one, in
 *  scope the quiet one; not set (no rule declared) and unknown (the rules
 *  could not be read) are different facts. An excluded target is out of scope
 *  and says which kind in its word. */
function Relation({ inScope, excluded, scopeFailed }: { inScope: boolean | null; excluded: boolean; scopeFailed: boolean }): JSX.Element {
  const { t } = useI18n()
  const [glyph, word, tone] = inScope === true
    ? ['●', t('targets.inScopeBadge'), 'text-redlog-text-dim']
    : inScope === false
      ? ['▲', t(excluded ? 'targets.excluded' : 'targets.out'), 'font-medium text-redlog-warn']
      : scopeFailed
        ? ['○', t('targets.scopeUnknown'), 'text-redlog-warn']
        : ['–', t('targets.scopeUnset'), 'text-redlog-text-faint']
  return <span data-testid="target-relation" className={`flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs ${tone}`}>
    <span aria-hidden="true" className={`w-3 shrink-0 text-center font-mono ${inScope === true ? 'text-redlog-safe' : ''}`}>{glyph}</span>
    <span className="min-w-0 overflow-hidden text-ellipsis" title={word}>{word}</span>
  </span>
}
const eventKey = (event: RedLogEvent): string => event.id

export function TargetView({ onOpenInTimeline, onOpenActivity, selected: heldSelected, onSelect, slots, embedded = false }: TargetViewProps = {}): JSX.Element {
  const { setTargetId } = useSharedFilter()
  const [rows, setRows] = useState<Omit<TargetEntry, 'inScope' | 'excluded'>[]>([])
  // §5.4: distinguish "still loading" from "genuinely empty" so a project that
  // has targets doesn't flash the no-targets empty state on the initial async.
  const [loading, setLoading] = useState(true)
  // A failed read is shown as one, never as an empty project (no targets) or
  // as everything in scope (no rules).
  const [loadError, setLoadError] = useState<string | null>(null)
  const [scopeFailed, setScopeFailed] = useState(false)
  const [filter, setFilter] = useState<'all' | 'in_scope' | 'out_scope'>('all')
  const [ownSelected, setOwnSelected] = useState<string | null>(null)
  const selected = heldSelected !== undefined ? heldSelected : ownSelected
  const setSelected = onSelect ?? setOwnSelected
  const [query, setQuery] = useState('')
  // The open target's evidence. Housekeeping aside, as the count and the
  // Timeline leave it (spec 038 SC-002). Opening another target is a new
  // question: B never shows A's rows, and A's late reply is dropped. A failed
  // first page is not "no events".
  const evidenceRead = useLivePagedQuery<RedLogEvent>({
    key: selected ?? '',
    enabled: selected !== null,
    fetch: async (cursor) => {
      const page = await window.redlog.events.queryPage({ targetId: selected ?? '', excludeHousekeeping: true, limit: EVIDENCE_PAGE_SIZE, ...(cursor ? { cursor } : {}) })
      return { rows: page.items, nextCursor: page.hasMore ? page.nextCursor : null }
    },
    rowKey: eventKey
  })
  const evidence = evidenceRead.rows
  const evidenceIds = useMemo(() => evidence.map(eventKey), [evidence])
  const excludedEvidence = useDeliveryExclusions(evidence[0]?.engagementId, evidenceIds)
  const evidencePhase = evidenceRead.state.phase
  const { hasMore, loadingMore, loadMore, update: updateEvidence, refresh: refreshEvidence } = evidenceRead
  // Scope target list from project config — used to compute the inScope column
  // on each target. Empty when config isn't set (in which case every target
  // shows as "in-scope" since there's no rule to violate).
  const [scopeTargets, setScopeTargets] = useState<string[]>([])
  const [excludeTargets, setExcludeTargets] = useState<string[]>([])
  const [activeTarget, setActiveTarget] = useState<string | null>(null)
  // Classified at render from the scope in force, not when the rows are read:
  // the live-batch subscription below is the first render's, and classifying
  // there used the first render's empty scope — every target turned unclassified
  // after the first live event. Unknown, not in scope, when the rules could not
  // be read, and also when no target is allowed (core's rule): exclusions
  // alone draw no boundary to be inside of.
  const targets = useMemo<TargetEntry[]>(() => rows.map((r) => ({
    ...r,
    inScope: scopeFailed ? null : targetInScope(r.target, { targets: scopeTargets, excludeTargets }),
    excluded: !scopeFailed && classifyScope(r.target, { targets: scopeTargets, excludeTargets }).status === 'excluded'
  })), [rows, scopeTargets, excludeTargets, scopeFailed])
  // The aggregate is a whole-project scan over both tiers and a recording sends
  // batches faster than it answers: live batches share one read in flight and
  // one trailing read at most every two seconds; an older reply is dropped.
  const targetsReadRef = useRef<ThrottledRead | null>(null)
  // Only the newest scope read is applied: a recompute and a save can land together.
  const scopeSeq = useRef(0)
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const { t } = useI18n()
  // UI v2 §10.2: an archived project keeps these controls in place, disabled,
  // with the reason; main refuses the writes as well.
  const readOnly = useProjectReadOnly()
  const blocked = readOnly ? t('shell.readOnlyBlocked') : undefined
  const moreFailed = evidenceRead.moreFailed
  useEffect(() => {
    if (moreFailed) toast(t('targets.evidenceFailed'), { type: 'error', detail: moreFailed.error })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moreFailed])

  useEffect(() => {
    // Scope on mount, on a save from Settings, and when the record says it
    // changed while this page is open.
    loadScope()
    const onConfigSaved = (): void => loadScope()
    window.addEventListener('redlog:config-saved', onConfigSaved)
    // Created here, not at render: StrictMode's mount → cleanup → mount would
    // otherwise leave the second mount holding a disposed reader.
    const targetsRead = createThrottledRead<Aggregate>({
      read: () => window.redlog.events.aggregateTargets(),
      apply: applyTargets,
      fail: (err) => {
        setLoadError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      },
      minIntervalMs: 2000
    })
    targetsReadRef.current = targetsRead
    targetsRead.now()
    const unsub = window.redlog.events.onNewBatch((events) => {
      if (events.some((evt) => evt.targetId || evt.data?.detectedTarget)) targetsRead.request()
      if (events.some((evt) => evt.data?.subtype === 'config_changed' || evt.data?.subtype === 'scope_recomputed')) loadScope()
      const sel = selectedRef.current
      const candidates = sel ? events.filter((evt) => evt.targetId).slice(-1000) : []
      if (!sel || candidates.length === 0) return
      // A live row joins the list through the page's own predicates: the
      // target in any casing, and housekeeping aside. A plain `===` here
      // missed the other casing and let plumbing rows in (spec 038 SC-002).
      window.redlog.events.matchIds({ ids: candidates.map((e) => e.id), filter: { targetId: sel }, excludeHousekeeping: true })
        .then((ids) => {
          if (selectedRef.current !== sel || ids.length === 0) return
          const admitted = new Set(ids)
          updateEvidence((prev) => {
            const known = new Set(prev.map((e) => e.id))
            return [...candidates.filter((e) => admitted.has(e.id) && !known.has(e.id)).reverse(), ...prev]
          })
        })
        // The header count is the aggregate, so a missed row shows as
        // "loaded N of M" rather than as a complete list; re-read the pages
        // loaded, not just the first — the operator's older pages stay.
        .catch(() => { if (selectedRef.current === sel) refreshEvidence() })
    })
    void window.redlog.targetContext.get().then(setActiveTarget)
    const unsubTarget = window.redlog.targetContext.onChange(setActiveTarget)
    return () => {
      unsub()
      unsubTarget()
      window.removeEventListener('redlog:config-saved', onConfigSaved)
      targetsRead.dispose()
      if (targetsReadRef.current === targetsRead) targetsReadRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function loadScope(): void {
    const mine = ++scopeSeq.current
    window.redlog.config.get().then((c) => {
      if (mine !== scopeSeq.current) return
      const cfg = c as { scope?: { targets?: string[]; excludeTargets?: string[] } } | null
      setScopeTargets(cfg?.scope?.targets ?? [])
      setExcludeTargets(cfg?.scope?.excludeTargets ?? [])
      setScopeFailed(false)
    }).catch(() => { if (mine === scopeSeq.current) setScopeFailed(true) })
  }

  function applyTargets(found: Aggregate): void {
    // Counts + first/last-seen are aggregated in SQL over the whole timeline
    // (both tiers), covering every event type that carries detectedTarget —
    // loot / http_navigation / screenshots, not only shell (audit finding #34).
    // This replaced a client-side rollup over a capped 1000-row window, which
    // dropped targets seen only in older events and truncated every count (§9).
    setLoadError(null)
    setRows(found.map((r) => ({ target: r.target, firstSeen: r.firstSeen, lastSeen: r.lastSeen, eventCount: r.eventCount })))
    setLoading(false)
  }

  // The badge says "working now" only for a target the main process recorded.
  function setWorkingTarget(target: string | null): void {
    const failed = (detail?: string): void => { toast(t('activeTarget.setFailed'), { type: 'error', detail }) }
    window.redlog.targetContext.set(target)
      .then((res) => {
        if (!res?.ok) { failed(); return }
        setActiveTarget(res.target)
      })
      .catch((err: unknown) => failed(err instanceof Error ? err.message : String(err)))
  }
  const workOn = (target: string): void => setWorkingTarget(target)
  const stopWork = (): void => setWorkingTarget(null)

  async function addToScope(tgt: TargetEntry): Promise<void> {
    // One-click round-trip to Settings ▸ Scope: append
    // this target to config.scope.targets and reload
    // scope config (audit #36).
    const cfg = await window.redlog.config.get() as
      { scope?: { targets?: string[] }; engagement?: { id?: string } } | null
    if ((cfg?.scope?.targets ?? []).includes(tgt.target)) return
    // Which project this button was pressed in. The write
    // happens seconds from now; the main process merges the
    // one target into the config as it is THEN, and refuses
    // if another project is open by that time.
    const projectId = cfg?.engagement?.id
    // Widening scope is the one direction that can turn
    // an out-of-scope finding into an in-scope one after
    // the fact, so §10 defers the write: the chip shows
    // the target as in-scope at once, but nothing is
    // saved — and no `system.config_changed` is written
    // — until the undo window closes.
    setScopeTargets((prev) => prev.includes(tgt.target) ? prev : [...prev, tgt.target])
    toastDeferred(
      t('targets.addedToScope', { target: tgt.target }),
      () => {
        const failed = (detail?: string): void => {
          setScopeTargets((prev) => prev.filter((x) => x !== tgt.target))
          toast(t('targets.addToScopeFailed', { target: tgt.target }), { type: 'error', detail })
        }
        window.redlog.scope.addTarget(tgt.target, { expectProjectId: projectId })
          .then((ok) => {
            // `{ ok: false, error: 'project-changed' }` is a refusal too; an
            // archived project's says why in the read-only words.
            if (ok === true) window.dispatchEvent(new CustomEvent('redlog:config-saved'))
            else failed(typeof ok === 'object' && ok.error === 'project-archived' ? t('shell.readOnlyBlocked') : t('targets.addToScopeFailedWhy'))
          })
          .catch((err) => failed(err instanceof Error ? err.message : String(err)))
      },
      {
        why: t('targets.addedToScopeWhy'),
        revert: () => setScopeTargets((prev) => prev.filter((x) => x !== tgt.target))
      }
    )
  }


  // Under its row, a second click closes a target; in the detail column it
  // stays open, as any selected row does.
  const loadEvidence = useCallback((target: string): void => {
    setSelected(!slots && selected === target ? null : target)
  }, [selected, slots, setSelected])

  // The filtered target list must be fully built BEFORE the keyboard hook
  // reads its length. These were interleaved — `listNav` sat inside the
  // `targets.filter` callback and read `filtered.length` mid-filter — which is
  // a temporal-dead-zone crash that only fires once there is a target to
  // filter, and a Rules-of-Hooks violation besides. The static keyboard
  // contract test is a grep, so it never saw it; e2e/timeline-evidence.spec.ts did.
  const needle = query.trim().toLowerCase()
  const filtered = targets.filter((tgt) => {
    if (needle && !tgt.target.toLowerCase().includes(needle)) return false
    if (filter === 'in_scope') return tgt.inScope === true
    if (filter === 'out_scope') return tgt.inScope === false
    return true
  })
  // With no readable rule there is no in/out to filter by.
  const scopeKnown = !scopeFailed && scopeConfigured({ targets: scopeTargets })
  const relationCounts = useMemo(() => ({
    all: targets.length,
    in_scope: targets.filter((tgt) => tgt.inScope === true).length,
    out_scope: targets.filter((tgt) => tgt.inScope === false).length
  }), [targets])

  // One rule for the button and for ⌘↩: an open target lands on its newest
  // evidence row, by id, so the Timeline can select it; a closed one has only
  // its last-seen time. One target control: the FilterBar chip, the same
  // target_id predicate the count on this page comes from.
  const jumpToTimeline = (tgt: TargetEntry): void => {
    setTargetId(tgt.target)
    const newest = selected === tgt.target ? evidence[0] : undefined
    if (newest) onOpenInTimeline?.(newest.timestamp, newest.id)
    else onOpenInTimeline?.(tgt.lastSeen)
  }

  // The Activity page reads the shared target, as the Timeline does.
  const openInActivity = (tgt: TargetEntry): void => {
    setTargetId(tgt.target)
    onOpenActivity?.()
  }

  // §7's main path: target → expand its commands → ⌘↩ to the Timeline.
  const listNav = useListKeyboard({
    count: filtered.length,
    onActivate: (i) => { const tgt = filtered[i]; if (tgt) void loadEvidence(tgt.target) },
    onJumpToTimeline: (i) => { const tgt = filtered[i]; if (tgt) jumpToTimeline(tgt) },
    onEscape: () => setSelected(null)
  })

  // The open target's actions and its activity: under its row standalone, in
  // the detail column's slots in the master-detail view.
  const actionsFor = (tgt: TargetEntry): JSX.Element => (
                  <div data-testid="target-actions" className="flex flex-wrap items-center gap-2 pb-2">
                    {/* One primary: the target's activity, read through the
                        shared target the Activity page already filters by. */}
                    <Button level="primary" size="compact" data-testid="target-open-activity" onClick={() => openInActivity(tgt)}>{t('targets.openInActivity')}</Button>
                    {onOpenInTimeline && (
                      <Button size="compact" data-testid="target-locate" onClick={() => jumpToTimeline(tgt)}>{t('targets.openInTimeline')}</Button>
                    )}
                    {activeTarget === tgt.target ? (
                      <Button size="compact" data-testid="target-stop-work" disabled={readOnly} title={blocked} onClick={stopWork}>{t('activeTarget.stop')}</Button>
                    ) : (
                      <Button size="compact" data-testid="target-work-on" disabled={readOnly} title={blocked} onClick={() => workOn(tgt.target)}>{t('activeTarget.workOn')}</Button>
                    )}
                    {tgt.inScope === false && (
                      <Button size="compact" data-testid="target-add-to-scope" disabled={readOnly} title={blocked} onClick={() => { void addToScope(tgt) }}>{t('targets.addToScope')}</Button>
                    )}
                    <MatchedRule target={tgt.target} rules={scopeKnown ? { targets: scopeTargets, excludeTargets } : null} />
                  </div>
  )
  const evidenceFor = (tgt: TargetEntry): JSX.Element => (<>
                  {evidencePhase === 'loading' ? (
                    <p data-testid="target-evidence-loading" role="status" className="text-redlog-text-faint text-xs">{t('targets.loading')}</p>
                  ) : evidencePhase === 'failed' ? (
                    <div data-testid="target-evidence-failed" role="alert" className="flex flex-wrap items-center gap-2 text-xs text-redlog-danger">
                      <span>{t('targets.evidenceFailed')}</span>
                      <Button size="compact" level="quiet" onClick={evidenceRead.retry}>{t('common.retry')}</Button>
                    </div>
                  ) : evidence.length === 0 ? (
                    <p className="text-redlog-text-faint text-xs">{t('targets.noEvidence')}</p>
                  ) : (
                    <>
                      {/* Counted from what is loaded: while the target has more,
                          each chip is a lower bound and says so. */}
                      <div className="flex flex-wrap gap-2 mb-2">
                        {Object.entries(
                          evidence.reduce<Record<string, number>>((acc, e) => {
                            acc[e.agentType] = (acc[e.agentType] || 0) + 1
                            return acc
                          }, {})
                        ).map(([type, count]) => (
                          <span key={type} className="text-xs text-redlog-text-dim bg-redlog-elevated px-1.5 py-0.5 rounded">
                            {agentTypeLabel(type, t)}: {hasMore || tgt.eventCount > evidence.length ? `${count}+` : count}
                          </span>
                        ))}
                      </div>
                      <p className="text-redlog-text-dim text-xs mb-1">
                        {t('targets.loaded', { loaded: evidence.length, total: tgt.eventCount })}
                      </p>
                      {evidence.map((e) => (
                        <div key={e.id} className="flex items-start gap-2 text-xs">
                          <span className="w-16 shrink-0 truncate text-redlog-text-faint" title={agentTypeLabel(e.agentType, t)}>{agentTypeLabel(e.agentType, t)}</span>
                          <span className="text-redlog-text-faint w-16 shrink-0">
                            {formatWhen(e.timestamp, { seconds: true })}
                          </span>
                          {/* The same one-line title the Timeline and the Reader give this
                              event, in the interface language: a type with no row of its
                              own here (HTTP, DNS, a plugin's) is named, not dumped as JSON. */}
                          {excludedEvidence.has(e.id) && <DeliveryExcludedIcon testId="target-delivery-excluded" />}
                          <span title={eventTitle(e, t)} className="text-redlog-text truncate">{eventTitle(e, t)}</span>
                        </div>
                      ))}
                      {hasMore && (
                        <Button size="compact" level="quiet" className="mt-2"
                          onClick={loadMore}
                          disabled={loadingMore}
                        >
                          {loadingMore ? t('targets.loading') : t('targets.loadMore', { loaded: evidence.length, total: tgt.eventCount })}
                        </Button>
                      )}
                    </>
                  )}
  </>)
  const openTarget = slots && selected ? targets.find((tgt) => tgt.target === selected) : undefined

  return (
    <div className={embedded ? 'min-w-0' : `p-pad h-full overflow-auto ${SCROLL_GUTTER}`}><div className={embedded ? 'space-y-4' : `${PAGE_BODY} space-y-4`}>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 py-3 border-b border-redlog-border">
          <input type="search" data-escape-clears="" data-testid="targets-search" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={t('targets.searchPlaceholder')} aria-label={t('targets.searchLabel')}
            className={`min-w-[12rem] flex-1 max-w-md rounded border border-redlog-border bg-redlog-elevated px-3 h-[var(--control-h)] text-sm text-redlog-text placeholder-redlog-muted focus:border-redlog-accent ${FIELD_FOCUS_RING}`} />
          <div className="flex gap-1 rounded border border-redlog-border p-0.5" role="group" aria-label={t('targets.scopeFilter')}>
            {(['all', 'in_scope', 'out_scope'] as const).map((f) => (
              <button
                key={f}
                type="button"
                data-filter={f}
                disabled={f !== 'all' && !scopeKnown}
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={`px-2.5 py-1 text-xs rounded disabled:opacity-50 disabled:cursor-default ${
                  filter === f ? 'bg-redlog-elevated text-redlog-text' : 'text-redlog-text-dim hover:text-redlog-text'
                }`}
              >
                {f === 'all' ? t('targets.all') : f === 'in_scope' ? t('targets.inScope') : t('targets.outOfScope')}{' '}
                {/* Project-wide, whatever the search: with no readable rule
                    there is no in or out to count, and 0 would say there was. */}
                {f !== 'all' && !scopeKnown
                  ? <span data-testid="targets-filter-count" aria-label={t('targetsScope.noCount')} className="ml-0.5 font-mono text-redlog-text-faint">—</span>
                  : <span data-testid="targets-filter-count" className="ml-0.5 font-mono tabular-nums">{relationCounts[f]}</span>}
              </button>
            ))}
          </div>
          {/* The one place the app says it: a target is listed because it was
              seen, and being seen is not being authorised. */}
          <span data-testid="targets-not-authorised" className="text-xs text-redlog-text-faint">{t('targets.notAuthorised')}</span>
        </div>

      {scopeFailed && (
        <div data-testid="targets-scope-failed" role="status" className="my-2 rounded-lg border border-redlog-warn/40 bg-redlog-warn/12 px-3 py-2 text-xs text-redlog-warn">
          {t('targets.scopeFailed')}{' '}
          <Button size="compact" level="quiet" onClick={loadScope}>{t('common.retry')}</Button>
        </div>
      )}
      {loadError && (
        <div data-testid="targets-load-error" role="alert" className="my-2 rounded-lg border border-redlog-danger/40 bg-redlog-danger/12 px-3 py-2 text-xs text-redlog-danger">
          <div>{t('targets.loadFailed')}</div>
          <div className="mt-1 truncate font-mono text-redlog-text-dim" title={loadError}>{loadError}</div>
          <Button size="compact" level="quiet" className="mt-2" onClick={() => { setLoading(true); targetsReadRef.current?.now() }}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {filtered.length === 0 ? (
        // Hold the empty state until the first aggregation resolves — otherwise
        // a project that has targets flashes "no targets" for a frame (m9).
        loading || loadError ? null : targets.length > 0 ? (
          <p className="px-4 py-8 text-center text-sm text-redlog-text-dim">{t('targets.noneMatch')}</p>
        ) : (
          <EmptyState
            icon={Crosshair}
            title={t('targets.empty')}
            reason={t('targets.emptyReason')}
          />
        )
      ) : (
        <div className="@container" {...listNav.containerProps} aria-label={t('targets.listLabel', { count: filtered.length })}>
          {filtered.map((tgt, i) => {
            const rowProps = listNav.itemProps(i)
            const open = selected === tgt.target
            return (
            <div key={tgt.target}>
              <div className={`${listRow.background} ${open || rowProps['aria-selected'] ? 'bg-redlog-elevated' : listRow.hover}`}>
                <div className={listRow.rule}>
                  <div
                    {...rowProps}
                    ref={(el) => rowProps.ref(el)}
                    onClick={() => { rowProps.onClick(); loadEvidence(tgt.target) }}
                    data-target-row={tgt.target}
                    aria-expanded={slots ? undefined : open}
                    aria-current={slots && open ? 'true' : undefined}
                    className={`${ROW_GRID} ${listRow.box} ${listRow.focus} cursor-pointer`}
                  >
                    <Relation inScope={tgt.inScope} excluded={tgt.excluded} scopeFailed={scopeFailed} />
                    <span className="flex min-w-0 items-center gap-2">
                      <span title={tgt.target} className={listRow.primary}>{tgt.target}</span>
                      {activeTarget === tgt.target && <span className="shrink-0 whitespace-nowrap text-xs text-redlog-accent">{t('activeTarget.current')}</span>}
                    </span>
                    {(() => {
                      // The words once, for a pointer and a screen reader; the row shows the times alone.
                      const full = `${t('targets.first', { time: formatDateTime(tgt.firstSeen, { seconds: true }) })}, ${t('targets.last', { time: formatDateTime(tgt.lastSeen, { seconds: true }) })}`
                      return <span data-testid="target-seen" title={full} className="hidden @min-[640px]:block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-xs text-redlog-text-dim">
                        <span aria-hidden="true">{formatSeenRange(tgt.firstSeen, tgt.lastSeen)}</span><span className="sr-only">{full}</span>
                      </span>
                    })()}
                    <span data-testid="target-count" title={t('targets.events', { count: tgt.eventCount })} className="whitespace-nowrap text-right font-mono text-xs tabular-nums text-redlog-text-dim">
                      <span aria-hidden="true">{tgt.eventCount}</span><span className="sr-only">{t('targets.events', { count: tgt.eventCount })}</span>
                    </span>
                  </div>
                </div>
              </div>
              {open && !slots && (
                <div className="mb-3 border-l-2 border-redlog-border pl-3 space-y-1 py-1">
                  {actionsFor(tgt)}
                  {evidenceFor(tgt)}
                </div>
              )}
            </div>
            )
          })}
        </div>
      )}
      </div>
    </div>
      {/* The master-detail view's detail column: the open target's summary
          above its tabs, its activity under the Activity tab. */}
      {openTarget && slots?.summary && createPortal(
        <div data-testid="target-summary" className="space-y-2">
          <h2 title={openTarget.target} className="min-w-0 truncate text-base font-semibold text-redlog-text">{openTarget.target}</h2>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Relation inScope={openTarget.inScope} excluded={openTarget.excluded} scopeFailed={scopeFailed} />
            <span data-testid="target-summary-seen" className="font-mono text-xs text-redlog-text-dim">{t('targets.first', { time: formatDateTime(openTarget.firstSeen, { seconds: true }) })}, {t('targets.last', { time: formatDateTime(openTarget.lastSeen, { seconds: true }) })}</span>
            <span className="text-xs text-redlog-text-dim">{t('targets.events', { count: openTarget.eventCount })}</span>
          </div>
          {actionsFor(openTarget)}
        </div>, slots.summary)}
      {openTarget && slots?.activity && createPortal(
        <div data-testid="target-activity" className="space-y-1">{evidenceFor(openTarget)}</div>, slots.activity)}
    </div>
  )
}
