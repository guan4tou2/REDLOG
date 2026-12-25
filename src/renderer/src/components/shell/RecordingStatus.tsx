import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Play } from 'lucide-react'
import type { CaptureHealthInfo, CaptureSourceInfo } from '../../../../preload/api-contract'
import { useI18n } from '../../i18n'
import { useCaptureHealthState } from '../../lib/useCaptureHealth'
import { toggleRecordingWithFeedback } from '../../lib/recordingToggle'
import { captureScreenshotWithFeedback } from '../../lib/captureScreenshot'
import { formatSeen } from '../../lib/seenTime'
import { OPEN_RECORDING_STATUS, openTerminalDrawer } from '../../lib/shellStore'
import { settingsTarget } from '../../lib/navigation'
import { Button, FIELD_FOCUS_RING } from '../Button'
import { IconButton } from '../IconButton'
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

interface CoreRow { id: CoreId; state: CoreState; lastEventAt: number | null; detail?: string }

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
    { id: 'browser', state: http?.state ?? 'unset', lastEventAt: http?.lastEventAt ?? null },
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
  const { health, status, refresh } = useCaptureHealthState(open ? 5000 : 0)
  const rows = health ? coreRows(health, t) : null
  const ready = rows ? rows.filter((r) => r.state === 'ready').length : null
  const others = health ? otherFailing(health) : 0
  const failing = (rows?.some((r) => r.state === 'error') ?? false) || others > 0
  // The attention and pending queue (DashboardIssues) heads the popover; its
  // count is on the pill so a problem is not one click away (UI v2 P0-2).
  const issueCount = useIssues().length

  useEffect(() => {
    const show = (e: Event): void => {
      setIpOpen((e as CustomEvent<{ section?: string }>).detail?.section === 'ip')
      setOpen(true)
    }
    window.addEventListener(OPEN_RECORDING_STATUS, show)
    return () => window.removeEventListener(OPEN_RECORDING_STATUS, show)
  }, [])

  useEffect(() => {
    if (!open) return
    panel.current?.focus()
    const onDown = (e: MouseEvent): void => { if (!wrap.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const close = (): void => { setOpen(false); button.current?.focus() }
  const act = (fn: () => void): void => { setOpen(false); fn() }

  // An archived project records nothing: it says so rather than "paused".
  const label = readOnly ? t('statusBar.readOnly') : recording === null ? t('overlay.recUnknown') : recording ? t('shell.recording') : t('statusBar.paused')
  const dot = readOnly || recording === null ? 'bg-redlog-muted' : recording ? 'bg-redlog-accent' : 'bg-redlog-warn'

  return (
    <div
      ref={wrap}
      className="relative flex shrink-0 items-center gap-1"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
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
        className={`inline-flex h-7 items-center gap-1.5 rounded border border-redlog-border px-2 text-xs text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text ${FIELD_FOCUS_RING}`}
      >
        {/* Still, not pulsing: the state is the word beside it. */}
        <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className={compact ? 'sr-only' : recording === false && !readOnly ? 'text-redlog-warn' : undefined}>{label}</span>
        {issueCount > 0 && (
          <span data-testid="recording-status-issues" className="font-mono tabular-nums text-redlog-warn"
            aria-label={t('shell.issuesLabel', { count: issueCount })} title={t('shell.issuesLabel', { count: issueCount })}>{compact ? issueCount : t('shell.issuesShort', { count: issueCount })}</span>
        )}
        {ready !== null && (
          <span data-testid="recording-status-core" className={`font-mono tabular-nums ${failing ? 'text-redlog-warn' : 'text-redlog-text-faint'}`}
            aria-label={t('shell.coreReadyLabel', { ready, total: 3 })}>{ready}/3</span>
        )}
        <ChevronDown size={16} strokeWidth={1.5} aria-hidden />
      </button>
      {/* Pausing takes two steps: the popover, then its pause button. A
          first-time operator who only wanted to see the state once stopped
          capture with one click (StatusBar.tsx, UI v2 P0-6). Resuming is one
          click, because nothing is lost by it. ⌘. does either. */}
      {!readOnly && recording === false && (
        <IconButton
          label={t('titlebar.resume')}
          data-testid="titlebar-resume"
          aria-keyshortcuts={isMac ? 'Meta+.' : 'Control+.'}
          className="h-7 w-7 border border-redlog-border text-redlog-warn hover:bg-redlog-elevated"
          onClick={() => { void toggleRecordingWithFeedback(t) }}
        >
          <Play size={16} strokeWidth={1.5} aria-hidden />
        </IconButton>
      )}
      {open && (
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label={t('shell.captureStatus')}
          tabIndex={-1}
          data-testid="recording-popover"
          className="absolute right-0 top-full z-40 mt-1 max-h-[calc(100vh-4rem)] w-[360px] max-w-[calc(100vw-1rem)] overflow-y-auto rounded border border-redlog-border bg-redlog-surface shadow-card focus:outline-none"
        >
          <IpSection open={ipOpen} onToggle={() => setIpOpen((v) => !v)} t={t} />
          {issueCount > 0 && (
            <div data-testid="recording-popover-issues" className="max-h-64 overflow-y-auto border-b border-redlog-border-subtle p-3 text-sm">
              <DashboardIssues onNavigate={(target) => act(() => onNavigate(target))} />
            </div>
          )}
          <CoreList rows={rows} unknown={status === 'unknown'} loading={!health && status === 'ok'} onRetry={refresh} t={t} />
          {others > 0 && (
            <div className="flex h-9 items-center gap-3 border-t border-redlog-border-subtle px-3">
              <span className="text-sm text-redlog-text">{t('shell.otherSources')}</span>
              <span data-testid="recording-popover-others" className="text-xs text-redlog-danger">{t('shell.otherFailing', { count: others })}</span>
              {/* The overview lists every source (CaptureHealth). */}
              <Button size="compact" level="quiet" className="ml-auto" onClick={() => act(() => onNavigate('dashboard'))}>{t('shell.overview')}</Button>
            </div>
          )}
          {readOnly && <p data-testid="recording-popover-readonly" className="border-t border-redlog-border-subtle px-3 py-2 text-xs text-redlog-text-dim">{t('capture.readOnly')}</p>}
          <div className="flex flex-wrap gap-2 border-t border-redlog-border-subtle p-3">
            {!readOnly && recording === true && (
              <Button size="compact" data-testid="titlebar-pause" aria-keyshortcuts={isMac ? 'Meta+.' : 'Control+.'}
                onClick={() => act(() => { void toggleRecordingWithFeedback(t) })}>{t('shell.pause')}</Button>
            )}
            {!readOnly && <Button size="compact" data-testid="recording-popover-screenshot" onClick={() => act(() => { void captureScreenshotWithFeedback(t) })}>{t('shell.screenshot')}</Button>}
            <HudToggle t={t} />
            {!readOnly && <Button size="compact" data-testid="recording-popover-terminal" onClick={() => act(openTerminalDrawer)}>{t('sidebar.terminal')}</Button>}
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

/** One row per core source, or the state of the read when there are none. */
function CoreList({ rows, unknown, loading, onRetry, t }: {
  rows: CoreRow[] | null
  unknown: boolean
  loading: boolean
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
          <Button size="compact" className="ml-auto" onClick={onRetry}>{t('common.retry')}</Button>
        </div>
      )}
      <ul data-testid="recording-core" className="divide-y divide-redlog-border-subtle">
        {rows.map((row) => (
          <li key={row.id} data-core={row.id} data-state={row.state} className="flex h-9 items-center gap-3 px-3">
            <span className="w-14 shrink-0 text-sm text-redlog-text">{t(CORE_LABEL[row.id])}</span>
            <span className={`text-xs ${stateTone(row.state)}`}>{t(`capture.state.${row.state}`)}</span>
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
 *  unchanged; this is the same switch the status bar has. */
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
