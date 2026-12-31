import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { CaretDown, Info, Pause, Play, Warning } from '@phosphor-icons/react'
import type { CaptureHealthInfo, CaptureSourceInfo } from '../../../../preload/api-contract'
import { useI18n } from '../../i18n'
import { useCaptureHealthState } from '../../lib/useCaptureHealth'
import { toggleRecordingWithFeedback } from '../../lib/recordingToggle'
import { captureScreenshotWithFeedback } from '../../lib/captureScreenshot'
import { formatSeen } from '../../lib/seenTime'
import { useDisplayZone, zoneLabel } from '../../lib/time'
import { useAppCounts } from '../../lib/useAppCounts'
import { useEscapeLayer } from '../../lib/escapeStack'
import { OPEN_RECORDING_STATUS, openTerminalDrawer } from '../../lib/shellStore'
import { settingsTarget } from '../../lib/navigation'
import { Button, FIELD_FOCUS_RING } from '../Button'
import { LaunchBrowserButton } from '../DashboardView'
import { isMac } from '../../lib/platform'
import { DashboardIssues } from '../DashboardIssues'
import { useIssues } from '../../lib/issues'
import IPStatusCard from '../IPStatusCard'
import { IP_LABEL, ipShown, useIpStatus } from './IpStatus'

// The recording status on the top bar and what it opens (UI v2,
// docs/UIUX-STANDARD.md §28.4): the three core sources — commands, browser,
// AI — one row each, and the actions an operator takes on capture without
// leaving the page they are reading. The overview (DashboardView) stays one
// click away from here.

type Translate = (key: string, vars?: Record<string, string | number>) => string
type CoreId = 'commands' | 'browser' | 'ai'
type CoreState = 'ready' | 'unset' | 'off' | 'error'

interface CoreRow {
  id: CoreId
  state: CoreState
  lastEventAt: number | null
  detail?: string
  /** Browser only: the proxy listening is not HTTPS verified (spec §8.4). */
  https?: 'verified' | 'unverified'
}

const CORE_LABEL: Record<CoreId, string> = { commands: 'shell.coreCommands', browser: 'shell.coreBrowser', ai: 'shell.coreAi' }

/** The three core sources, read from the capture-health rows. AI is ready when
 *  any one tool is; it failed when one is set up and its capture failed. */
const CORE_SOURCE = (id: string): boolean => id === 'terminal' || id === 'mitmproxy' || id.startsWith('agent-')

/** Sources outside the three core rows that report a failure. A green core
 *  count must not hide one of them (UI v2 P1-9). */
export function otherFailing(health: CaptureHealthInfo): number {
  return health.sources.filter((s) => !CORE_SOURCE(s.id) && s.state === 'error').length
}

export function coreRows(health: CaptureHealthInfo, t: Translate): CoreRow[] {
  const by = (id: string): CaptureSourceInfo | undefined => health.sources.find((s) => s.id === id)
  const terminal = by('terminal')
  const http = by('mitmproxy')
  const agents = health.sources.filter((s) => s.id.startsWith('agent-'))
  const latest = (rows: CaptureSourceInfo[]): number | null => rows.reduce<number | null>((m, s) => (s.lastEventAt && (!m || s.lastEventAt > m) ? s.lastEventAt : m), null)
  const aiState: CoreState = agents.some((s) => s.state === 'error') ? 'error'
    : agents.some((s) => s.state === 'ready') ? 'ready'
      : agents.some((s) => s.state === 'off') ? 'off' : 'unset'
  const enrolled = terminal?.enrolled
  return [
    { id: 'commands', state: terminal?.state ?? 'unset', lastEventAt: terminal?.lastEventAt ?? null,
      detail: enrolled ? t('shell.terminalsRecording', { recording: enrolled.recording, total: enrolled.total }) : undefined },
    { id: 'browser', state: http?.state ?? 'unset', lastEventAt: http?.lastEventAt ?? null,
      https: http?.state === 'ready' ? (health.managedHttpProxy?.httpsVerification ? 'verified' : 'unverified') : undefined },
    { id: 'ai', state: aiState, lastEventAt: latest(agents) }
  ]
}

function stateTone(state: CoreState): string {
  return state === 'error' ? 'text-redlog-danger' : 'text-redlog-text-dim'
}

export function RecordingStatus({ recording, readOnly, compact = false, onNavigate }: {
  /** null until the first read answers. */
  recording: boolean | null
  readOnly: boolean
  /** Narrow layout: the word goes to assistive technology only. */
  compact?: boolean
  onNavigate: (target: string) => void
}): JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  // The IP section (IPStatusCard whole) opens from the top bar's IP status.
  const [ipOpen, setIpOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const { health, status, lastOkAt, refresh } = useCaptureHealthState(open ? 5000 : 0)
  // An archived project captures nothing and main answers no health at all
  // (capture:health is null): that is the read-only state, not a failed read.
  const rows = health && !readOnly ? coreRows(health, t) : null
  const ready = rows ? rows.filter((r) => r.state === 'ready').length : null
  const others = health && !readOnly ? otherFailing(health) : 0
  const failing = (rows?.some((r) => r.state === 'error') ?? false) || others > 0
  // The attention and pending queue (DashboardIssues) heads the popover; its
  // count is on the pill so a problem is not one click away (UI v2 P0-2).
  const issues = useIssues()
  const issueCount = issues.length
  // The pill names the tier as the popover does: attention
  // when any condition needs it, otherwise pending.
  const attention = issues.filter((i) => i.tier === 'attention').length
  const issueText = attention > 0 ? t('issues.attention', { count: attention }) : t('issues.pending', { count: issueCount })

  useEffect(() => {
    const show = (e: Event): void => {
      setIpOpen((e as CustomEvent<{ section?: string }>).detail?.section === 'ip')
      setOpen(true)
    }
    window.addEventListener(OPEN_RECORDING_STATUS, show)
    return () => window.removeEventListener(OPEN_RECORDING_STATUS, show)
  }, [])

  const close = (): void => { setOpen(false); button.current?.focus() }

  // Focus moves into the panel in the commit that opens it, before the next
  // key can arrive. And Escape closes it wherever focus is (the Escape stack
  // listens on the window): the palette opens it, and an Escape that
  // lands before focus has moved (a busy renderer) was once lost (app-shell
  // e2e, "the number shortcuts keep their meaning").
  useEscapeLayer(3, open, close)
  useLayoutEffect(() => {
    if (!open) return
    panel.current?.focus()
    const onDown = (e: MouseEvent): void => { if (!wrap.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const paused = !readOnly && recording === false
  const act = (fn: () => void): void => { setOpen(false); fn() }

  // An archived project records nothing: it says so rather than "paused".
  const label = readOnly ? t('statusBar.readOnly') : recording === null ? t('overlay.recUnknown') : recording ? t('shell.recording') : t('statusBar.paused')
  const dot = readOnly || recording === null ? 'bg-redlog-muted' : recording ? 'bg-redlog-accent' : 'bg-redlog-warn'

  return (
    <div
      ref={wrap}
      className="relative flex shrink-0 items-center gap-1"
    >
      {/* Pausing takes two steps: the popover, then its pause button. A
          first-time operator who only wanted to see the state once stopped
          capture with one click (UI v2 P0-6). Paused, the
          status word becomes this button: resuming is one click, because
          nothing is lost by it. ⌘. does either. */}
      {paused && (
        <Button
          size="compact"
          data-testid="titlebar-resume"
          aria-keyshortcuts={isMac ? 'Meta+.' : 'Control+.'}
          onClick={() => { void toggleRecordingWithFeedback(t) }}
          className="border-redlog-warn/60 text-redlog-warn"
        >
          <Play size={14} aria-hidden />
          {/* The word stays at every width: it is the state. */}
          <span>{t('titlebar.resume')}</span>
        </Button>
      )}
      <button
        ref={button}
        type="button"
        data-testid="recording-status"
        data-recording={readOnly ? 'readonly' : recording === null ? 'unknown' : recording ? 'on' : 'paused'}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        onClick={() => { setIpOpen(false); setOpen((v) => !v) }}
        title={compact ? label : undefined}
        // Compact, the words live in the name only: visually hidden text still
        // has a box, and in a full row it lands under the OS window buttons.
        aria-label={compact ? [label, issueCount > 0 ? t('shell.issuesLabel', { count: issueCount }) : null, ready !== null ? t('shell.coreReadyLabel', { ready, total: 3 }) : null].filter(Boolean).join(', ') : undefined}
        className={`inline-flex h-7 items-center gap-1.5 rounded border border-redlog-border px-2 text-xs text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text ${FIELD_FOCUS_RING}`}
      >
        {/* Still, not pulsing. The mark's shape says the state too, for when
            the word gives way to the issue count: a filled dot records, a bar
            pair is paused, a ring is unknown or read-only. */}
        <span data-testid="recording-status-mark" data-mark={readOnly || recording === null ? 'ring' : recording ? 'dot' : 'paused'} aria-hidden className="inline-flex shrink-0">
          {paused
            ? <Pause size={12} className="text-redlog-warn" />
            : <span className={`h-2 w-2 rounded-full ${readOnly || recording === null ? 'border border-redlog-muted' : dot}`} />}
        </span>
        {/* Read-only is said in words at every width, ahead of any count
            (§10.2): nothing else on the row says capture is off. Otherwise,
            with conditions open, their count is the first word (spec §8.2:
            "需要注意 2"); the recording word stays for assistive technology.
            Paused, the resume button beside this says the state. */}
        {readOnly
          ? <span data-testid="recording-status-readonly">{label}</span>
          : !compact && <span className={issueCount > 0 || paused ? 'sr-only' : undefined}>{label}</span>}
        {issueCount > 0 && (
          <span data-testid="recording-status-issues" data-tier={attention > 0 ? 'attention' : 'pending'}
            className="inline-flex items-center gap-1 tabular-nums text-redlog-warn"
            title={compact ? t('shell.issuesLabel', { count: issueCount }) : undefined}>
            {/* Compact, the tier is the icon beside the number. */}
            {compact && (attention > 0
              ? <Warning size={12} aria-hidden />
              : <Info size={12} aria-hidden />)}
            {compact ? issueCount : issueText}
          </span>
        )}
        {ready !== null && (
          <span data-testid="recording-status-core" className={`font-mono tabular-nums ${failing ? 'text-redlog-warn' : 'text-redlog-text-faint'}`}
            aria-label={t('shell.coreReadyLabel', { ready, total: 3 })}>{ready}/3</span>
        )}
        <CaretDown size={16} aria-hidden />
      </button>
      {open && (
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label={t('shell.captureStatus')}
          tabIndex={-1}
          data-testid="recording-popover"
          className="absolute right-0 top-full z-40 mt-1 max-h-[calc(100vh-4rem)] w-[360px] max-w-[calc(100vw-1rem)] whitespace-normal overflow-y-auto rounded border border-redlog-border bg-redlog-surface shadow-card focus:outline-none"
        >
          {/* First: what needs attention, with its fixes (spec §8.2). */}
          {issueCount > 0 && (
            <div data-testid="recording-popover-issues" className="max-h-72 overflow-y-auto border-b border-redlog-border-subtle p-3 text-sm">
              <DashboardIssues stacked onNavigate={(target) => act(() => onNavigate(target))} />
            </div>
          )}
          <IpSection open={ipOpen} onToggle={() => setIpOpen((v) => !v)} t={t} />
          {!readOnly && <CoreList rows={rows} unknown={status === 'unknown'} loading={!health && status === 'ok'} lastOkAt={lastOkAt} onRetry={refresh} t={t} />}
          {others > 0 && (
            <div className="flex h-9 items-center gap-3 border-t border-redlog-border-subtle px-3">
              <span className="text-sm text-redlog-text">{t('shell.otherSources')}</span>
              <span data-testid="recording-popover-others" className="text-xs text-redlog-danger">{t('shell.otherFailing', { count: others })}</span>
              {/* The overview lists every source (CaptureHealth). */}
              <Button size="compact" level="quiet" className="ml-auto" onClick={() => act(() => onNavigate('dashboard'))}>{t('shell.overview')}</Button>
            </div>
          )}
          {readOnly && <p data-testid="recording-popover-readonly" className="border-t border-redlog-border-subtle px-3 py-2 text-xs text-redlog-text-dim">{t('capture.readOnly')}</p>}
          <RecordFacts t={t} />
          <div className="flex flex-wrap gap-2 border-t border-redlog-border-subtle p-3">
            {!readOnly && recording === true && (
              <Button size="compact" data-testid="titlebar-pause" aria-keyshortcuts={isMac ? 'Meta+.' : 'Control+.'}
                onClick={() => act(() => { void toggleRecordingWithFeedback(t) })}>{t('shell.pause')}</Button>
            )}
            {!readOnly && <Button size="compact" data-testid="recording-popover-screenshot" onClick={() => act(() => { void captureScreenshotWithFeedback(t) })}>{t('shell.screenshot')}</Button>}
            <HudToggle t={t} />
            {/* UI v2 §10.2: read-only, the terminal is disabled in place, not
                hidden; it never tries to start a shell. */}
            <Button size="compact" data-testid="recording-popover-terminal" disabled={readOnly} title={readOnly ? t('shell.readOnlyBlocked') : undefined}
              onClick={() => act(openTerminalDrawer)}>{t('sidebar.terminal')}</Button>
            {!readOnly && <LaunchBrowserButton onNavigate={(target) => act(() => onNavigate(target))} />}
          </div>
          <div className="flex flex-wrap gap-2 border-t border-redlog-border-subtle p-3">
            <Button size="compact" level="quiet" data-view-btn="dashboard" onClick={() => act(() => onNavigate('dashboard'))}>{t('shell.overview')}</Button>
            <Button size="compact" level="quiet" data-testid="recording-popover-settings" onClick={() => act(() => onNavigate(settingsTarget('hooks')))}>{t('shell.captureSettings')}</Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** The outward IP: one row with its state, and IPStatusCard whole below it
 *  when opened (spec §8.1). */
function IpSection({ open, onToggle, t }: { open: boolean; onToggle: () => void; t: Translate }): JSX.Element {
  const { status, failed } = useIpStatus()
  const shown = ipShown(status, failed)
  return (
    <div data-testid="recording-popover-ip" className="border-b border-redlog-border-subtle">
      <div className="flex h-9 items-center gap-3 px-3">
        <span className="text-sm text-redlog-text">{t('shell.ipSection')}</span>
        <span className={`text-xs ${shown === 'exposed' ? 'text-redlog-danger' : shown === 'unknown' ? 'text-redlog-warn' : 'text-redlog-text-dim'}`}>{t(IP_LABEL[shown])}</span>
        <Button size="compact" level="quiet" className="ml-auto" aria-expanded={open} data-testid="recording-popover-ip-toggle" onClick={onToggle}>
          {open ? t('shell.hideDetails') : t('shell.showDetails')}
        </Button>
      </div>
      {open && <div className="px-3 pb-3"><IPStatusCard /></div>}
    </div>
  )
}

/** How much the project has recorded, and the zone every time in the app is
 *  printed in. */
function RecordFacts({ t }: { t: Translate }): JSX.Element {
  const zone = useDisplayZone()
  const { eventCount, loggedCount, countsUnknown } = useAppCounts()
  return (
    <div className="flex flex-wrap justify-between gap-x-3 border-t border-redlog-border-subtle px-3 py-2 text-xs text-redlog-text-dim">
      <span data-testid="recording-popover-count" className="tabular-nums">{countsUnknown ? t('evidence.readFailed') : t('statusBar.events', { count: eventCount + loggedCount })}</span>
      <span data-testid="recording-popover-zone">{t('shell.timesShownIn', { zone: zoneLabel(zone, t) })}</span>
    </div>
  )
}

/** One row per core source, or the state of the read when there are none. */
function CoreList({ rows, unknown, loading, lastOkAt, onRetry, t }: {
  rows: CoreRow[] | null
  unknown: boolean
  loading: boolean
  /** When the last read succeeded: a stale or failed read says it (§14). */
  lastOkAt: number | null
  onRetry: () => void
  t: Translate
}): JSX.Element {
  // The rows keep their place while a read is in flight or has failed, so
  // the popover does not change height under the pointer.
  if (!rows) {
    return (
      <div className="flex h-[108px] items-center gap-3 px-3" role="status">
        {loading
          ? <span className="text-sm text-redlog-text-dim">{t('common.loading')}</span>
          : <>
              <span className="text-sm text-redlog-warn">{t('shell.captureUnknown')}</span>
              {lastOkAt !== null && <span data-testid="recording-core-last-ok" className="text-xs text-redlog-text-faint">{t('shell.lastRead', { time: formatSeen(lastOkAt) })}</span>}
              <Button size="compact" className="ml-auto" onClick={onRetry}>{t('common.retry')}</Button>
            </>}
      </div>
    )
  }
  return (
    <div>
      {unknown && (
        <div role="status" className="flex items-center gap-3 border-b border-redlog-border-subtle px-3 py-1.5">
          <span className="text-xs text-redlog-warn">{t('shell.captureStale')}</span>
          {lastOkAt !== null && <span data-testid="recording-core-last-ok" className="text-xs text-redlog-text-faint">{t('shell.lastRead', { time: formatSeen(lastOkAt) })}</span>}
          <Button size="compact" className="ml-auto" onClick={onRetry}>{t('common.retry')}</Button>
        </div>
      )}
      <ul data-testid="recording-core" className="divide-y divide-redlog-border-subtle">
        {rows.map((row) => (
          <li key={row.id} data-core={row.id} data-state={row.state} className="flex h-9 items-center gap-3 px-3">
            <span className="min-w-20 shrink-0 text-sm text-redlog-text">{t(CORE_LABEL[row.id])}</span>
            <span className={`text-xs ${stateTone(row.state)}`}>{row.https ? t('shell.listening') : t(`capture.state.${row.state}`)}</span>
            {row.https && (
              <span data-testid="recording-core-https" data-https={row.https} className={`text-xs ${row.https === 'verified' ? 'text-redlog-text-dim' : 'text-redlog-warn'}`}>
                {t(row.https === 'verified' ? 'shell.httpsVerified' : 'shell.httpsUnverified')}
              </span>
            )}
            {row.detail && <span className="truncate text-xs text-redlog-text-faint" title={row.detail}>{row.detail}</span>}
            <span className="ml-auto shrink-0 font-mono text-xs tabular-nums text-redlog-text-faint">
              {row.lastEventAt ? formatSeen(row.lastEventAt) : '—'}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Shows or hides the floating HUD (`overlay.toggle()`). The HUD itself is
 *  unchanged; it is also in Settings. */
function HudToggle({ t }: { t: Translate }): JSX.Element {
  const [visible, setVisible] = useState<boolean | null>(null)
  useEffect(() => {
    void window.redlog.overlay.isVisible().then(setVisible).catch(() => {})
    return window.redlog.overlay.onVisibilityChanged(setVisible)
  }, [])
  return (
    <Button size="compact" data-testid="recording-popover-hud" aria-pressed={visible ?? undefined} onClick={() => window.redlog.overlay.toggle()}>
      {visible ? t('shell.hideHud') : t('shell.showHud')}
    </Button>
  )
}
