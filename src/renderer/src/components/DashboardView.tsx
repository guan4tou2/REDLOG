import { PAGE_BODY } from '../lib/pageLayout'
import { useState, useEffect, useCallback } from 'react'
import { launchedToast, launchErrorText } from '../lib/browserLaunchOutcome'
import { Globe } from 'lucide-react'
import { Button, FIELD_FOCUS_RING, TITLEBAR_CONTROL, TITLEBAR_ICON } from './Button'
import { useNarrowViewport } from '../hooks/useNarrowViewport'
import { SectionLabel } from './SectionLabel'
import IPStatusCard from './IPStatusCard'
import { FirstRunView } from './FirstRunView'
import { CaptureHealthCard } from './CaptureHealth'
import { DashboardIssues } from './DashboardIssues'
import { useI18n } from '../i18n'
import { appShortcuts } from '../lib/shortcuts'
import { isMac } from '../lib/platform'
import { toast } from './Toast'
import { currentShortcutOrder } from '../hooks/useAppShortcuts'
import { formatFreshness, formatTime } from '../lib/time'
import { eventTitle } from '../lib/eventTitle'
import { isMarkerAmendment } from '../lib/markerFold'
import type { RedLogEvent } from '../../../core/db/events'
import { useAppCounts } from '../lib/useAppCounts'
import { eventTileStatus } from '../lib/eventTileStatus'
import { settingsTarget } from '../lib/navigation'
import { useRevalidateOnFocus } from '../hooks/useRevalidateOnFocus'
import { useCaptureHealthState } from '../lib/useCaptureHealth'
import { captureUnknownLine } from '../lib/captureUnknown'
import { createThrottledRead } from '../lib/throttledRead'
import { scopeConfigured } from '../lib/scope'
import { visibleInterval } from '../lib/visibleInterval'

type HudTone = 'red' | 'amber' | 'cyan'

/** How many of the newest markers the dashboard lists. */
const RECENT_MARKERS = 3

/** What the operator checks between commands (#136, UX-012): how much has been
 *  recorded, the last few markers, and the way into the activity page. The
 *  chain and anchor breakdown is the Evidence page's; here only what is wrong
 *  with it rides underneath (drift, a stale or failed anchor, a broken sample,
 *  an anchor list that could not be read). */
function RecordSummary({ total, countsUnknown, markers, markersFailed, sub, tone, onOpenActivity, onOpenMarker }: {
  total: number; countsUnknown: boolean
  markers: RedLogEvent[] | null; markersFailed: boolean
  sub: string | undefined; tone: HudTone; onOpenActivity: () => void
  onOpenMarker: (event: RedLogEvent) => void
}): JSX.Element {
  const { t } = useI18n()
  const note = tone === 'red' ? 'text-redlog-danger' : 'text-redlog-warn'
  return (
    <div data-testid="dashboard-record-summary" className="rounded-lg bg-redlog-surface border border-redlog-border p-pad shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <span data-testid="dashboard-record-total" className="text-xl font-mono font-semibold tabular-nums text-redlog-text">{countsUnknown ? t('evidence.readFailed') : total.toLocaleString()}</span>
          <span className="text-sm text-redlog-text-dim">{t('dashboard.recordedEvents')}</span>
        </div>
        <Button data-testid="dashboard-open-activity" onClick={onOpenActivity}>{t('dashboard.openActivity')}</Button>
      </div>
      {sub && <p data-testid="dashboard-record-warning" className={`mt-3 text-xs ${note}`}>{sub}</p>}
      <div data-testid="dashboard-recent-markers" className="mt-3 border-t border-redlog-border-subtle pt-3">
        <p className="text-xs text-redlog-text-dim">{t('dashboard.recentMarkers')}</p>
        {markersFailed
          ? <p className="mt-1 text-xs text-redlog-warn">{t('evidence.readFailed')}</p>
          : markers && markers.length === 0
            ? <p className="mt-1 text-xs text-redlog-text-faint">{t('dashboard.noMarkers')}</p>
            : (
              <ul className="mt-1">
                {(markers ?? []).map((m) => (
                  <li key={m.id}>
                    <Button level="quiet" size="compact" className="w-full justify-start gap-3" data-testid="dashboard-marker" onClick={() => onOpenMarker(m)}>
                      <span className="shrink-0 font-mono tabular-nums text-redlog-text-faint">{formatTime(m.timestamp)}</span>
                      <span className="min-w-0 truncate text-redlog-text" title={eventTitle(m, t)}>{eventTitle(m, t)}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
      </div>
    </div>
  )
}

/** A failed anchor read is a condition, said with the others under the total. */
function withAnchorRead(status: { sub: string | undefined; tone: HudTone }, readFailed: string | undefined): { sub: string | undefined; tone: HudTone } {
  if (!readFailed) return status
  return { sub: status.sub ? `${status.sub} ${readFailed}` : readFailed, tone: status.tone === 'red' ? 'red' : 'amber' }
}

function SummaryRow({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
      <dt className="text-xs text-redlog-text-dim">{label}</dt>
      <dd className="m-0 flex items-center">{children}</dd>
    </div>
  )
}

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** Start the capture browser and say how it went. The launch button and the
 *  command palette share it (UI v2 P1-8). Resolves to whether it is running. */
export async function launchCaptureBrowser(t: Translate, onNavigate: (v: string) => void): Promise<boolean> {
  const failed = (detail: string | undefined): void => {
    toast(t('browser.failed'), {
      type: 'error',
      why: t('browser.failedWhy', { page: t('settings.pageBrowser') }),
      detail,
      action: { label: t('browser.openSettings'), onClick: () => onNavigate(settingsTarget('browser')) }
    })
  }
  try {
    const r = await window.redlog.browser.launch()
    if (!r.ok) { failed(launchErrorText(r, t)); return false }
    const said = launchedToast(r)
    toast(t(said.key), said.level)
    return true
  } catch (err) {
    failed(err instanceof Error ? err.message : String(err))
    return false
  }
}

export function LaunchBrowserButton({ onNavigate }: { onNavigate: (v: string) => void }): JSX.Element {
  const [running, setRunning] = useState(false)
  const [busy, setBusy] = useState(false)
  const { t } = useI18n()
  const narrow = useNarrowViewport()

  const readStatus = useCallback(() => {
    window.redlog.browser.status().then((s) => setRunning(s.running)).catch(() => {})
  }, [])

  useEffect(() => {
    readStatus()
    // The operator closing the browser window themselves is the ordinary way
    // a capture session ends, and it used to leave this control offering to
    // stop something that was already gone -- the status was read once, on
    // mount. Main knows the moment it happens, so it says so.
    return window.redlog.browser.onExited(() => setRunning(false))
  }, [readStatus])

  // Belt and braces for the case main cannot see: a launcher process that
  // exits while the browser it started lives on. Coming back to the RedLog
  // window is exactly when the answer gets looked at.
  useRevalidateOnFocus(readStatus)

  const handleClick = async (): Promise<void> => {
    setBusy(true)
    try {
      if (running) {
        await window.redlog.browser.stop()
        setRunning(false)
        toast(t('browser.stopped'), 'info')
      } else if (await launchCaptureBrowser(t, onNavigate)) setRunning(true)
    } catch (err) {
      toast(t('capture.actionFailed'), {
        type: 'error',
        detail: err instanceof Error ? err.message : String(err),
        action: { label: t('browser.openSettings'), onClick: () => onNavigate(settingsTarget('browser')) }
      })
    } finally {
      setBusy(false)
    }
  }

  // The proxy toggle used to sit here too, in the most expensive strip in the
  // app, for an action taken at most a few times an engagement -- and it
  // already exists in the HTTP card and on Settings > Browser. Three places
  // for one switch (docs/UIUX-STANDARD.md §25.2, question 3).
  const label = running ? t('browser.stop') : t('browser.launch')
  return (
    <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
    {/* Narrow, this is the widest thing on the strip and it is the one the
        operator touches least, so it gives way first: the icon, with the
        action — which flips between start and stop — as its accessible name
        and tooltip (#298). */}
    <button
      onClick={handleClick}
      disabled={busy}
      aria-label={narrow ? label : undefined}
      title={narrow ? `${label} — ${t('browser.hint', { page: t('settings.pageBrowser') })}` : t('browser.hint', { page: t('settings.pageBrowser') })}
      className={`${narrow ? TITLEBAR_ICON : TITLEBAR_CONTROL} ${
        running
          ? 'bg-redlog-safe/10 text-redlog-safe border-redlog-safe/25 hover:bg-redlog-safe/20'
          : 'bg-redlog-elevated/60 text-redlog-text-dim border-redlog-border/50 hover:bg-redlog-elevated-hover/60 hover:text-redlog-text'
      }`}
    >
      {narrow ? <Globe size={14} strokeWidth={1.75} aria-hidden /> : busy ? '…' : label}
    </button>
    </div>
  )
}

export function DashboardView({ onNavigate, onOpenEvent, firstRun = false }: { onNavigate: (v: string) => void; onOpenEvent?: (id: string, ts: number) => void; firstRun?: boolean; projectName: string }): JSX.Element {
  const { eventCount, loggedCount, chainLen, countsUnknown, loading: countsLoading } = useAppCounts()
  const [config, setConfig] = useState<Record<string, Record<string, unknown>> | null>(null)
  const [configFailed, setConfigFailed] = useState(false)
  // The store's snapshot, shared with the status bar. After a failed read
  // `capture` is the last good one, kept to date it and never drawn as current.
  const { health: capture, status: captureStatus, lastOkAt, refresh: refreshCapture } = useCaptureHealthState()
  // v0.6.88 P2-B: dashboard shows most-recent anchor age so operators can spot
  // a stalled OTS submission at a glance (e.g. "last anchor: 3h ago" vs "26h ago").
  // Set only by a failed read: before the first answer there is nothing to say.
  const [anchorUnknown, setAnchorUnknown] = useState(false)
  const [lastAnchor, setLastAnchor] = useState<{ createdAt: number; status: string } | null>(null)
  const [markers, setMarkers] = useState<RedLogEvent[] | null>(null)
  const [markersFailed, setMarkersFailed] = useState(false)
  const [localLoading, setLocalLoading] = useState(true)
  // Spec 073 FR-032: an archived project's session captures nothing; its
  // capture card would describe this machine's sources, not this project.
  const [readOnly, setReadOnly] = useState(false)
  useEffect(() => {
    let alive = true
    window.redlog.project.active().then((p) => { if (alive) setReadOnly(p?.readOnly === true) }).catch(() => {})
    return () => { alive = false }
  }, [])
  // Fixed since §5.3 — no state, no subscription. It was both when the
  // sidebar could be dragged.
  const shortcutOrder = currentShortcutOrder()

  const loading = countsLoading || localLoading
  const scopeSet = scopeConfigured(config?.scope as { targets?: string[] } | undefined)
  const scopeCount = ((config?.scope?.targets as string[] | undefined) ?? []).length
  const excludeCount = ((config?.scope?.excludeTargets as string[] | undefined) ?? []).length

  const { t } = useI18n()
  const unknown = captureStatus === 'unknown' ? captureUnknownLine(t, capture, lastOkAt) : undefined
  const projectId = typeof config?.engagement?.id === 'string' ? config.engagement.id : undefined

  // A failed read is said in the summary's place, not left as a missing block.
  const loadConfig = useCallback((): void => {
    window.redlog.config.get()
      .then((c) => { setConfig(c as Record<string, Record<string, unknown>>); setConfigFailed(false) })
      .catch(() => setConfigFailed(true))
      .finally(() => setLocalLoading(false))
  }, [])

  useEffect(() => {
    // Dashboard-specific fetches — the shared counts (eventCount,
    // scopeObservations, scopeConfigured) come from useAppCounts.
    loadConfig()

    // Anchor age poll — same non-blocking pattern as capture health.
    const loadAnchor = (): Promise<void> => window.redlog.chain.anchors().then((list) => {
      const first = list[0]
      setLastAnchor(first ? { createdAt: first.createdAt, status: first.status } : null)
      setAnchorUnknown(false)
    }).catch(() => setAnchorUnknown(true))
    void loadAnchor()
    // An amendment is its own row; the list names markers, not edits to them.
    const loadMarkers = (): Promise<void> => window.redlog.events.queryPage({ agentType: 'marker', limit: RECENT_MARKERS * 3 }).then((page) => {
      setMarkers(page.items.filter((e) => !isMarkerAmendment(e)).slice(0, RECENT_MARKERS))
      setMarkersFailed(false)
    }).catch(() => setMarkersFailed(true))
    void loadMarkers()
    // The shared counts (eventCount, chainLen, scopeObservations) are refreshed
    // by useAppCounts's own onNew subscription. Capture health and the anchor
    // follow live batches at most once a second: per batch, a burst re-read
    // them a few times a second for a card nobody reads that fast.
    const live = createThrottledRead({ read: () => { refreshCapture(); return Promise.all([loadAnchor(), loadMarkers()]).then(() => undefined) }, minIntervalMs: 1000 })
    const unsub = window.redlog.events.onNewBatch(() => live.request())
    const stopAnchorTimer = visibleInterval(() => void loadAnchor(), 60_000)
    return () => { unsub(); live.dispose(); stopAnchorTimer() }
  }, [refreshCapture, loadConfig])

  if (loading) {
    return (
      <div role="status" aria-label={t('common.loading')} data-testid="dashboard-loading" className="p-pad overflow-auto scroll-p-1 h-full"><div className={`${PAGE_BODY} space-y-section`}>
        {[40, 32, 20].map((height) => (
          <div key={height} aria-hidden="true" className="rounded-lg bg-redlog-surface border border-redlog-border p-pad animate-pulse" style={{ minHeight: `${height / 4}rem` }}>
            <div className="h-3 w-32 max-w-full bg-redlog-elevated rounded mb-3" />
            <div className="h-5 w-1/2 bg-redlog-elevated rounded" />
          </div>
        ))}
      </div></div>
    )
  }

  // §22 / turn 9a. Nothing has been captured yet, so the dashboard's three
  // empty stat cards and ten-source checklist have nothing to describe. Same
  // view id, so every route and every spec that says `dashboard` still works.
  if (firstRun) {
    return (
      <FirstRunView
        onNavigate={onNavigate}
        renderCaptureCard={() => (
          capture
            ? <CaptureHealthCard
                capture={capture}
                unknown={unknown}
                projectId={projectId}
                onNavigate={onNavigate}
                onRefresh={refreshCapture}
              />
            : <></>
        )}
      />
    )
  }

  return (
    <div className="p-pad overflow-auto scroll-p-1 h-full"><div className={`${PAGE_BODY} space-y-section`}>
      <div data-testid="dashboard-header">
        <h1 className="text-lg font-semibold text-redlog-text">{t('sidebar.dashboard')}</h1>
      </div>
      {/* First, and above the capture card: what is wrong now outranks what is
          merely true now. Renders nothing when nothing is wrong. */}
      <DashboardIssues onNavigate={onNavigate} />

      {readOnly && <p data-testid="capture-read-only" className="text-sm text-redlog-text-dim">{t('capture.readOnly')}</p>}
      {!readOnly && capture && (
        <CaptureHealthCard
          capture={capture}
          unknown={unknown}
          projectId={projectId}
          onNavigate={onNavigate}
          onRefresh={refreshCapture}
          onSetup={(page) => onNavigate(settingsTarget(page))}
        />
      )}
      {!readOnly && !capture && (
        <>
          {/* The first read failed: there is no card to put the line in. */}
          {unknown && <p data-testid="capture-unknown" className="text-xs text-redlog-text-dim">{unknown}</p>}
          <Button level="secondary" data-testid="capture-open-setup" onClick={() => onNavigate(settingsTarget('hooks'))}>
            {t('capture.openSetup')}
          </Button>
        </>
      )}

      <section>
        <SectionLabel className="tracking-[0.15em] mb-3">
          {t('dashboard.sessionStats')}
        </SectionLabel>
        {/* No loot tile: the sidebar badge and the status bar already count
            it, and on the Dashboard it was a third box that read 0 for most
            of an engagement.

            No scope tile either, for the same reason and one more. Its four
            states were three different kinds of thing wearing one shape: a
            observation count, which the sidebar badge carries next to the page
            that opens it; a failed read and an undeclared scope, which are
            conditions and now sit in the panel above with somewhere to go and
            something to press; and "configured", a green box whose whole
            content was that there was nothing to say. A tile is for a number
            that moves. */}
        <RecordSummary
          total={eventCount + loggedCount}
          countsUnknown={countsUnknown}
          markers={markers}
          markersFailed={markersFailed}
          onOpenActivity={() => onNavigate('search')}
          onOpenMarker={(m) => onOpenEvent?.(m.id, m.timestamp)}
          {...(countsUnknown ? { tone: 'amber' as const, sub: undefined } : withAnchorRead(eventTileStatus({
            // The drift check compares the chain length with the *chained* count; the
            // total shown above it is every recorded row.
            eventCount, chainLen, lastAnchor, sampleBroken: captureStatus === 'ok' ? capture?.lastSampleBroken : undefined, now: Date.now()
          }, t), anchorUnknown ? t('dashboard.anchorReadFailed') : undefined))}
        />
      </section>

      {/* Wide windows (#136): the record overview spans the page; the
          network card and the project summary sit side by side under it
          instead of each taking a full-width row of its own. */}
      <div className="grid gap-[var(--section-gap)] lg:grid-cols-2 lg:items-start">
        <section>
          <SectionLabel className="tracking-[0.15em] mb-3">
            {t('dashboard.networkStatus')}
          </SectionLabel>
          <IPStatusCard />
        </section>
        {(config || configFailed) && (
          <section>
            <SectionLabel className="tracking-[0.15em] mb-3">
              {t('dashboard.engagement')}
            </SectionLabel>
            <div className="rounded-lg bg-redlog-surface border border-redlog-border px-pad py-1 shadow-card">
              {!config ? (
                <div data-testid="dashboard-summary-failed" role="alert" className="flex flex-wrap items-center gap-3 py-2 text-xs text-redlog-danger">
                  <span>{t('settings.loadFailedTitle')}</span>
                  <Button size="compact" onClick={loadConfig}>{t('common.retry')}</Button>
                </div>
              ) : (
              <dl className="divide-y divide-redlog-border-subtle text-sm [overflow-wrap:anywhere]">
                <SummaryRow label={t('dashboard.id')}><span className="font-mono text-redlog-text">{config.engagement?.id as string}</span></SummaryRow>
                <SummaryRow label={t('dashboard.operator')}><span className="text-redlog-text">{config.operator?.name as string}</span>
                  {(config.operator?.id as string | undefined) ? <span className="ml-1.5 font-mono text-xs text-redlog-text-dim">({config.operator?.id as string})</span> : null}</SummaryRow>
                <SummaryRow label={t('dashboard.scopeLabel')}>
                  <span data-testid="dashboard-scope-state" className={scopeSet ? 'text-redlog-safe' : 'text-redlog-warn'}>
                    {!scopeSet
                      ? t('dashboard.scopeNotSet')
                      : t(excludeCount > 0 ? 'dashboard.targetsExcluding' : 'dashboard.targets', { count: scopeCount, excluded: excludeCount })}
                  </span>
                  <Button size="compact" className="ml-3" data-testid="dashboard-view-scope" onClick={() => onNavigate('scope')}>{t('dashboard.viewScope')}</Button>
                </SummaryRow>
              </dl>
              )}
            </div>
          </section>
        )}
      </div>

      <details data-testid="dashboard-shortcuts" className="group">
        <summary className={`${FIELD_FOCUS_RING} cursor-pointer select-none text-xs text-redlog-text-dim hover:text-redlog-text`}>
          {t('dashboard.shortcuts')}
        </summary>
        <div className="mt-3 rounded-lg bg-redlog-surface border border-redlog-border p-pad shadow-card">
          <div className="grid grid-cols-2 gap-2.5 text-sm">
            {appShortcuts(shortcutOrder, isMac).map((row) => (
              <div key={row.keys} className="flex items-center gap-2.5">
                <kbd className="bg-redlog-elevated/80 text-redlog-text-dim px-2 py-0.5 rounded text-xs font-mono border border-redlog-border/50">{row.keys}</kbd>
                <span className="text-redlog-text-dim text-xs">{t(row.label)}</span>
              </div>
            ))}
          </div>
        </div>
      </details>
    </div></div>
  )
}
