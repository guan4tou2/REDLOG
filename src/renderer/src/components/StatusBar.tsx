import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { toast } from './Toast'
import { Button, HIT_AREA } from './Button'
import { toggleRecordingWithFeedback, recordingChord } from '../lib/recordingToggle'
import { useIssues, raiseIssue, clearIssue, snapshotIssues } from '../lib/issues'
import { formatTime, formatDateTime, formatDuration, useDisplayZone, zoneLabel, zoneOffset } from '../lib/time'
import { useAppCounts } from '../lib/useAppCounts'
import { integrityFault } from '../lib/integrityPulse'
import { scopeIssue } from '../lib/scopeIssue'
import { captureIssueView, dashboardCaptureFailure } from '../lib/captureIssue'
import { settingsTarget, requestJump } from '../lib/navigation'
import { useNarrowViewport } from '../hooks/useNarrowViewport'
import { useCaptureHealthState } from '../lib/useCaptureHealth'
import { captureUnknownLine } from '../lib/captureUnknown'
import { shownIpSafety } from '../../../core/alert/ip-safety'
import { visibleInterval } from '../lib/visibleInterval'
import type { CaptureHealthInfo, IPStatus } from '../../../preload/api-contract'

// What the first click on a recording item shows. It states what is true and
// holds the one action that changes it: the click that used to pause stopped
// capture for a first-time operator who only meant to read the item. Rendered
// fixed so the bar's overflow-hidden cannot clip it; with no left/top set it
// stays where the item is. Module scope: a component declared inside
// StatusBar would remount on every tick of the uptime counter and drop focus.
function RecordingPopover({ project, uptime, onPause, t }: {
  project: string | null
  uptime: string
  onPause: () => void
  t: (key: string, vars?: Record<string, string | number>) => string
}): JSX.Element {
  const action = useRef<HTMLButtonElement>(null)
  useEffect(() => { action.current?.focus() }, [])
  return (
    <div
      role="dialog"
      aria-label={t('statusBar.recordingNow')}
      data-testid="status-bar-recording-popover"
      className="fixed bottom-8 z-40 min-w-56 rounded border border-redlog-border bg-redlog-surface/95 shadow-xl pt-1 text-xs font-mono"
    >
      <div className="px-3 py-1.5 text-redlog-text">
        <div>{project ? t('statusBar.recordingInto', { project }) : t('statusBar.recordingNow')}</div>
        <div className="text-redlog-text-dim tabular-nums">{t('statusBar.recordingFor', { time: uptime })}</div>
      </div>
      <div className="border-t border-redlog-border/50 my-0.5" />
      <div className="px-2 py-1">
        <Button
          ref={action}
          level="quiet"
          size="compact"
          data-testid="status-bar-pause"
          onClick={onPause}
          className="w-full justify-between gap-3"
        >
          <span>{t('statusBar.pauseRecording')}</span>
          <kbd aria-hidden="true" className="font-mono text-redlog-text-faint">{recordingChord}</kbd>
        </Button>
      </div>
    </div>
  )
}

function Sep({ narrow }: { narrow: boolean }): JSX.Element | null {
  return narrow ? null : <span className="text-redlog-text-faint select-none">|</span>
}

const SECONDS_PER_DAY = 24 * 60 * 60

export default function StatusBar({ onDashboard = false, dashboardIssuesVisible = onDashboard }: {
  onDashboard?: boolean
  dashboardIssuesVisible?: boolean
}): JSX.Element {
  // Narrow: one line, in this order of importance — the issue counters, whether
  // it is recording, whether the IP is safe, the scope. The event count, the IP
  // number and the overlay's label go first, and each stays reachable: the
  // count on the Dashboard, the IP in the tooltip, the overlay by its dot.
  const narrow = useNarrowViewport()
  // Mounted under Settings too, so it reprints the last-event time when the
  // display zone changes there (spec 038).
  const zone = useDisplayZone()
  const { eventCount, loggedCount, scopeObservations, scopeConfigured, scopeUnknown, countsUnknown, loading: countsLoading } = useAppCounts()
  const scopeQuiet = scopeConfigured && !scopeUnknown && scopeObservations === 0
  const [ipStatus, setIpStatus] = useState<IPStatus | null>(null)
  const [uptime, setUptime] = useState(0)
  // The counter runs from the project's creation (audit P1 #33), which a bare
  // number next to REC does not say — it reads as this session's recording time.
  const [since, setSince] = useState<number | null>(null)
  const [recording, setRecording] = useState<boolean | null>(null)
  const [projectName, setProjectName] = useState<string | null>(null)
  // Spec 073 FR-032: an archived project's session records nothing, and this
  // is the one place that says so.
  const [readOnly, setReadOnly] = useState(false)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const recordingItem = useRef<HTMLButtonElement>(null)
  const [pausedAt, setPausedAt] = useState<number | null>(null)
  const [pauseElapsed, setPauseElapsed] = useState(0)
  const [overlayVisible, setOverlayVisible] = useState(true)
  const { t } = useI18n()
  // 30 s: the bar is always mounted and only has to notice a change.
  const capture = useCaptureHealthState(30_000)
  const captureUnknown = capture.status === 'unknown'
  // Only a verdict that is current. After a failed read the last one is history
  // (captureUnknownLine names it) and must not colour the dot.
  const current = captureUnknown ? null : capture.health
  const captureVerdict = current?.verdict ?? null
  const lastEventAt = current?.lastEventAt ?? null
  const partialTitle = onDashboard && current && captureVerdict === 'partial'
    ? dashboardCaptureFailure(current, t)
    : t('statusBar.capturePartial')
  const issues = useIssues()
  const offline = ipStatus?.offline === true

  useEffect(() => {
    // Uptime is engagement-scoped: how long since the project was created,
    // NOT how long since this window opened. Audit finding P1 #33 — closing
    // and reopening the app used to reset the counter mid-engagement.
    window.redlog.project.active().then((p) => {
      if (p?.createdAt) setSince(p.createdAt)
      if (p?.name) setProjectName(p.name)
      setReadOnly(p?.readOnly === true)
    })
    window.redlog.ip.getStatus().then(setIpStatus)
    window.redlog.recording.get().then((r) => {
      setRecording(r)
      if (!r) setPausedAt(Date.now())
    }).catch(() => setRecording(null))

    const unsubIp = window.redlog.ip.onStatus(setIpStatus)
    const unsubRec = window.redlog.recording.onChange((r) => {
      setRecording(r)
      if (!r) setPausedAt(Date.now())
      else { setPausedAt(null); setPauseElapsed(0) }
    })
    window.redlog.overlay.isVisible().then(setOverlayVisible)
    const unsubOverlay = window.redlog.overlay.onVisibilityChanged(setOverlayVisible)
    return () => { unsubIp(); unsubRec(); unsubOverlay() }
  }, [])

  useEffect(() => {
    const start = since ?? Date.now()
    let timer: ReturnType<typeof setTimeout>
    const tick = (): void => {
      const elapsed = Math.max(0, Date.now() - start)
      const seconds = Math.floor(elapsed / 1000)
      setUptime(seconds)
      const step = seconds >= SECONDS_PER_DAY ? 60_000 : 1000
      timer = setTimeout(tick, step - elapsed % step)
    }
    tick()
    return () => clearTimeout(timer)
  }, [since])

  // Capture health — surfaces the "recording indicator says ON but capture is
  // broken" case (P1b from the v0.6.85 audit). Dashboard has its own richer
  // CaptureHealthCard; the StatusBar dot is the always-visible indicator so
  // operators on the Timeline view still see a change from healthy → partial
  // → dark.
  //
  // The snapshot is the store's, shared with every other reader. A failed read
  // is not a verdict: status goes 'unknown', the dot says so, and nothing below
  // runs — the issue is neither raised nor cleared and no toast fires, because
  // none of them can be decided from a read that did not happen.
  //
  // Fire a one-shot toast on healthy → partial/dark transitions so operators
  // get an active notification, not just a passive dot colour change. Held in a
  // ref (not state) so the previous verdict survives across re-renders and we
  // only toast on the transition itself.
  const prevVerdict = useRef<'healthy' | 'partial' | 'dark' | null>(null)
  useEffect(() => {
    // The chain gets the same tick. Until now it was checked only when the
    // operator pressed Verify on the Evidence page or happened to look at
    // the dashboard tile, so a drifted chain or a dead anchor loop could run
    // the length of an engagement in silence — and unlike a capture outage,
    // which costs the events it drops, a chain fault costs the defensibility
    // of everything already written.
    //
    // Three cheap reads: two counts and the newest anchor row. The broken
    // sample comes off the health payload, which was already carrying it and
    // being ignored.
    let live = true
    const loadIntegrity = (sampleBroken: boolean): void => {
      void Promise.all([
        window.redlog.chain.length(),
        window.redlog.events.getCount('chained'),
        window.redlog.chain.anchors()
      ]).then(([chainLen, eventCount, anchors]) => {
        if (!live) return
        const newest = offline ? undefined : anchors[0]
        const fault = integrityFault({
          chainLen,
          eventCount,
          lastAnchor: newest ? { createdAt: newest.createdAt, status: newest.status } : null,
          sampleBroken
        })
        if (!fault) { clearIssue('integrity'); return }
        raiseIssue({
          id: 'integrity',
          tier: 'attention',
          title: t(`issues.integrity.${fault.kind}`, fault.vars),
          detail: t(fault.kind === 'anchor-failed' ? 'evidence.anchorNeverAccepted' : 'issues.integrityDetail'),
          view: 'evidence', // the Evidence page, where verification lives
          // A dead or failed anchor loop is answered by submitting again, and
          // that is one call. A drifted chain or a broken row is not answered
          // by anything from here — the walk is what says how bad it is, so
          // that is what the button offers.
          fix: fault.kind === 'anchor-failed' || fault.kind === 'anchor-stale' ? 'anchor-now' : 'verify-chain'
        })
      }).catch(() => { /* a failed probe must not clear a real fault */ })
    }

    if (capture.status !== 'ok') return
    const h = capture.health
    if (!h || typeof h !== 'object' || !('verdict' in h)) return
    const verdict = (h as { verdict: 'healthy' | 'partial' | 'dark' }).verdict
    const dbErr = (h as { lastDbError?: { source: string; message: string } }).lastDbError
    // A dark or partial pipeline is a *condition*, not an event, so it
    // goes to the issue store rather than firing a toast every poll
    // (§9). The one-shot toast on the healthy → not-healthy transition
    // stays: that transition is an event, and it is the moment the
    // operator needs to look up.
    if (verdict === 'healthy') {
      clearIssue('capture')
    } else {
      raiseIssue({
        id: 'capture',
        tier: 'attention',
        title: verdict === 'dark' ? t('statusBar.captureDark') : partialTitle,
        detail: dbErr ? `${dbErr.source}: ${dbErr.message.slice(0, 120)}` : t('issues.captureDetail'),
        view: captureIssueView(h as CaptureHealthInfo)
      })
    }
    if (prevVerdict.current === 'healthy' && verdict !== 'healthy' && !(verdict === 'partial' && dashboardIssuesVisible)) {
      toast(
        verdict === 'dark' ? t('statusBar.captureDark') : partialTitle,
        { type: 'warning', why: t('issues.captureDetail'), detail: dbErr ? `${dbErr.source}: ${dbErr.message}` : undefined }
      )
    }
    prevVerdict.current = verdict
    // Same tick, and the sample state rides the payload this read already
    // fetched rather than costing a second round trip.
    loadIntegrity(!!(h as { lastSampleBroken?: unknown }).lastSampleBroken)
    return () => { live = false }
  }, [capture, dashboardIssuesVisible, offline, partialTitle, t])

  // Scope as a condition, raised here because this is the component that is
  // always mounted — the dashboard's panel reads the store, it does not fill
  // it. The segment further down still prints the state, the way the
  // recording dot prints capture health while `capture` is also an issue: one
  // says what is true, the other says what to do about it.
  //
  // Not while the first read is in flight. `scopeConfigured` starts false, so
  // raising on it unconditionally would put a pending counter on screen at
  // every launch and take it away again a moment later.
  useEffect(() => {
    const s = scopeIssue({ loading: countsLoading, configured: scopeConfigured, unknown: scopeUnknown })
    if (!s) { clearIssue('scope'); return }
    raiseIssue({
      id: 'scope', tier: s.tier,
      title: t(s.titleKey), detail: t(s.detailKey),
      view: settingsTarget('scope'), fix: s.fix
    })
  }, [countsLoading, scopeConfigured, scopeUnknown, t])

  // An external-IP lookup that errored is a condition too, and a different one
  // from "the address is exposed": it says the answer is unknown, not bad. It
  // stands on its own — relay nodes and the local address do not depend on it.
  const ipError = offline ? null : ipStatus?.error
  useEffect(() => {
    if (!offline) return
    clearIssue('anchor')
    if (snapshotIssues().some(({ id, fix }) => id === 'integrity' && fix === 'anchor-now')) clearIssue('integrity')
  }, [offline])
  useEffect(() => {
    if (!ipError) { clearIssue('ip'); return }
    raiseIssue({ id: 'ip', tier: 'pending', title: t('ip.lookupFailed'), detail: t('issues.ipLookupDetail'), view: settingsTarget('network') })
  }, [ipError, t])

  useEffect(() => {
    if (pausedAt == null) return
    return visibleInterval(() => setPauseElapsed(Math.floor((Date.now() - pausedAt) / 1000)), 1000)
  }, [pausedAt])

  const PAUSE_WARN_SECS = 300
  const pauseMins = Math.floor(pauseElapsed / 60)

  // Resuming loses nothing, so one click does it. Pausing stops capture, so
  // the first click only opens the popover that states what is recording; the
  // second step is its button. Anything but "recording" has no popover.
  useEffect(() => { if (recording !== true) setPopoverOpen(false) }, [recording])
  const closePopover = (): void => { setPopoverOpen(false); recordingItem.current?.focus() }
  const handleRecordingClick = (): void => {
    if (recording === true) setPopoverOpen((v) => !v)
    else if (recording === false) void toggleRecordingWithFeedback(t)
  }

  const safety = shownIpSafety(ipStatus)
  const safetyDot = offline ? 'bg-redlog-text-faint' : safety === 'safe' ? 'bg-redlog-safe' : safety === 'exposed' ? 'bg-redlog-danger' : 'bg-redlog-warn'
  const safetyLabel = offline ? t('statusBar.ipOffline') : safety === 'safe' ? t('statusBar.safeIp') : safety === 'exposed' ? t('statusBar.exposedIp') : t('statusBar.ipUnknown')
  const safetyText = offline ? 'text-redlog-text-dim' : safety === 'safe' ? 'text-redlog-safe' : safety === 'exposed' ? 'text-redlog-danger' : 'text-redlog-warn'

  const hours = Math.floor(uptime / 3600)
  const mins = Math.floor((uptime % 3600) / 60)
  const secs = uptime % 60
  const longRecording = uptime >= SECONDS_PER_DAY
  const uptimeStr = longRecording ? formatDuration(uptime * 1000, t) : hours > 0
    ? `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${mins}:${String(secs).padStart(2, '0')}`

  const attention = issues.filter((i) => i.tier === 'attention')
  const pending = issues.filter((i) => i.tier === 'pending')

  return (
    <div
      data-testid="status-bar"
      data-narrow={narrow ? 'true' : 'false'}
      className={`rl-status-bar bg-redlog-bg border-t border-redlog-border flex items-center px-3 text-xs font-mono shrink-0 select-none whitespace-nowrap ${narrow ? 'min-h-7 flex-wrap gap-x-2 gap-y-1' : 'h-7 gap-3 overflow-hidden'}`}
    >
      {/* §9: persistent faults pinned to the left, split by whether they
          affect the evidence. Attention cannot be dismissed — it clears when
          the condition clears and not before. */}
      {attention.length > 0 && (
        <button
          data-testid="status-bar-attention"
          onClick={() => { const v = attention[0]?.view; if (v) requestJump(v) }}
          title={attention.map((i) => `${i.title}${i.detail ? ` — ${i.detail}` : ''}`).join('\n')}
          className="flex items-center gap-1.5 px-1.5 py-0.5 rounded text-redlog-danger hover:bg-redlog-danger/10"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-redlog-danger ring-2 ring-redlog-danger/30 shrink-0" aria-hidden />
          {t('issues.attention', { count: attention.length })}
        </button>
      )}
      {pending.length > 0 && (
        <button
          data-testid="status-bar-pending"
          onClick={() => { const v = pending[0]?.view; if (v) requestJump(v) }}
          title={pending.map((i) => `${i.title}${i.detail ? ` — ${i.detail}` : ''}`).join('\n')}
          className="flex items-center gap-1.5 px-1.5 py-0.5 rounded text-redlog-text-dim hover:text-redlog-text"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-redlog-text-faint shrink-0" aria-hidden />
          {t('issues.pending', { count: pending.length })}
        </button>
      )}
      {issues.length > 0 && <Sep narrow={narrow} />}
      {readOnly ? (
        <span data-testid="status-bar-read-only" className={`flex min-w-0 items-center gap-1.5 px-1.5 py-0.5 text-redlog-text-dim ${narrow ? 'min-w-6 grow basis-16' : ''}`}>
          <span className="w-1.5 h-1.5 rounded-full bg-redlog-text-faint" aria-hidden />
          <span className="whitespace-nowrap">{t('statusBar.readOnly')}</span>
        </span>
      ) : (() => {
        // Recording OFF → grey. Recording ON + capture healthy (or unknown) → pulsing red.
        // Recording ON + capture partial → amber (a source is failing, or a
        // producer the operator is running has stopped delivering; quiet
        // sources have not meant anything since the state model lost `idle`).
        // Recording ON + capture dark → amber non-pulsing (nothing has fed events).
        const pauseWarn = !recording && pauseElapsed >= PAUSE_WARN_SECS
        const dotColor = recording === null ? 'bg-redlog-text-faint' : !recording
          ? pauseWarn ? 'bg-redlog-warn ring-2 ring-redlog-warn/30' : 'bg-redlog-text-dim'
          // Capture could not be read: neither the old colour nor a warning.
          : captureUnknown
            ? 'bg-redlog-text-faint'
          : captureVerdict === 'dark'
            ? 'bg-redlog-warn'
            : captureVerdict === 'partial'
              ? 'bg-redlog-warn ring-2 ring-redlog-warn/30'
              : 'bg-redlog-danger ring-2 ring-redlog-danger/30'
        const labelColor = recording === null ? 'text-redlog-text-dim' : !recording
          ? pauseWarn ? 'text-redlog-warn' : 'text-redlog-text-dim'
          : captureUnknown
            ? 'text-redlog-text-dim'
          : captureVerdict === 'dark' || captureVerdict === 'partial'
            ? 'text-redlog-warn'
            : 'text-redlog-danger'
        const lastEventLine = lastEventAt
          ? t('statusBar.lastEvent', { time: formatTime(lastEventAt, { seconds: true }) })
          : recording ? t('statusBar.lastEventNever') : ''
        const tooltip = recording === null ? t('overlay.recUnknown') : !recording
          ? t('statusBar.clickToResume')
          : captureUnknown
            ? `${captureUnknownLine(t, capture.health, capture.lastOkAt)}\n${t('statusBar.clickToPause')}`
          : captureVerdict === 'dark'
            ? `${t('statusBar.captureDark')}\n${lastEventLine}`
            : captureVerdict === 'partial'
              ? `${partialTitle}\n${lastEventLine}`
              : lastEventAt
                ? `${t('statusBar.clickToPause')}\n${lastEventLine}`
                : `${t('statusBar.captureWaiting')}\n${t('statusBar.lastEventNever')}`
        return (
          <div
            className={`relative flex ${narrow ? 'min-w-6 grow basis-16' : 'min-w-0'}`}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || !popoverOpen) return
              e.preventDefault()
              e.stopPropagation()
              closePopover()
            }}
          >
          <button
            ref={recordingItem}
            data-testid="status-bar-recording"
            data-recording={recording === null ? 'unknown' : recording ? 'on' : 'off'}
            disabled={recording === null}
            data-capture={captureVerdict ?? 'unknown'}
            onClick={handleRecordingClick}
            aria-haspopup={recording === true ? 'dialog' : undefined}
            aria-expanded={recording === true ? popoverOpen : undefined}
            className={`flex min-w-0 items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-white/[0.05] transition-colors overflow-hidden ${narrow ? 'flex-1' : ''}`}
            title={tooltip}
            aria-label={tooltip}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
            {/* The label gives way at every width, not only the narrow one.
                This item is the one the row squeezes, and a label that did
                not truncate was drawn over the IP state beside it: at
                800px, "Waiting for events…" is long enough to do it. */}
            <span className={`${labelColor} min-w-0 truncate`} title={tooltip}>{
              recording === null ? t('overlay.recUnknown') : !recording
                ? pauseWarn ? `${t('statusBar.paused')} ${pauseMins}m` : t('statusBar.paused')
              : !captureUnknown && (captureVerdict === 'dark' || (recording && !lastEventAt)) ? t('statusBar.captureWaiting')
              : t(longRecording && !narrow ? 'statusBar.recLong' : 'statusBar.rec')
            }</span>
            {!narrow && <span
              className="text-redlog-text-dim tabular-nums shrink-0"
              title={since ? t('statusBar.uptimeSince', { date: formatDateTime(since) }) : undefined}
              aria-label={since ? `${uptimeStr} — ${t('statusBar.uptimeSince', { date: formatDateTime(since) })}` : undefined}
              data-testid="statusbar-uptime"
            >{uptimeStr}</span>}
          </button>
          {popoverOpen && recording === true && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setPopoverOpen(false)} />
              <RecordingPopover
                project={projectName}
                uptime={uptimeStr}
                t={t}
                onPause={() => { closePopover(); void toggleRecordingWithFeedback(t) }}
              />
            </>
          )}
          </div>
        )
      })()}

      <Sep narrow={narrow} />

      {/* The IP and scope words stay at every width: they are the OPSEC state,
          and a bare dot is unreadable exactly when space is tight. Narrow, the
          bar sheds the lower-value items instead — the event count, the HUD
          label, the uptime and the IP address — and the recording label
          truncates. (At 800×600 with the shell at 200% the bar is 400px wide;
          three word labels there once pushed the HUD toggle past the right
          edge, where `overflow-hidden` made it unreachable.) */}
      <div className="flex items-center gap-1.5 shrink-0" title={offline ? t('ip.lookupOffline') : ipStatus?.externalIP ? `${safetyLabel} ${ipStatus.externalIP}` : safetyLabel}>
        <span className={`w-1.5 h-1.5 rounded-full ${safetyDot}`} />
        <span data-testid="status-bar-ip-state" className={safetyText}>
          {safetyLabel}
        </span>
        {!offline && !narrow && ipStatus?.externalIP && (
          <span className="text-redlog-text-dim tabular-nums">{ipStatus.externalIP}</span>
        )}
        {!offline && narrow && <span className="sr-only">{ipStatus?.externalIP ?? ''}</span>}
      </div>

      {/* A scope that is set and has nothing to report says nothing (B6): a
          green "set" on every screen was a standing line whose whole content
          was that all was well. The chip comes back for an observation, a
          failed read or an unset scope, each with somewhere to go. */}
      {!scopeQuiet && <Sep narrow={narrow} />}

      {/* Clickable like its fault-counter neighbours: an unfixed scope is a
          setup debt the chip can only point at, so it opens Settings ▸ 範圍規則,
          where the lists are edited. The 越界 count belongs here because the
          clash already happened, and it opens the observations it counts. */}
      {!scopeQuiet && <button
        type="button"
        data-testid="status-bar-scope"
        // Observations open the tab that lists them; every other state, the rules.
        onClick={() => requestJump(scopeObservations > 0 ? 'scope' : settingsTarget('scope'))}
        title={t(scopeObservations > 0 ? 'targetsScope.scopeTab' : 'statusBar.scopeOpen')}
        aria-label={t(scopeObservations > 0 ? 'targetsScope.scopeTab' : 'statusBar.scopeOpen')}
        // min-w/min-h: at 800×600/150% the bar squeezes labels away and this
        // chip shrinks to the dot alone — 18×10, below the 24×24 floor. Same
        // floor as the HUD toggle beside it (e2e/ui-closeout hit-area check).
        className={`flex items-center gap-1.5 shrink-0 min-w-6 min-h-6 px-1.5 py-0.5 rounded hover:bg-white/[0.05] transition-colors ${HIT_AREA}`}
      >
        {scopeObservations > 0 ? (
          <>
            <span className="w-1.5 h-1.5 rounded-full bg-redlog-danger" />
            <span data-testid="status-bar-scope-state" className="text-redlog-danger">{t('statusBar.scopeObservations', { count: scopeObservations })}</span>
          </>
        ) : scopeUnknown ? (
          <>
            <span className="w-1.5 h-1.5 rounded-full bg-redlog-warn" />
            <span data-testid="status-bar-scope-state" className="text-redlog-warn">{t('statusBar.scopeUnknown')}</span>
          </>
        ) : (
          <>
            <span className="w-1.5 h-1.5 rounded-full bg-redlog-text-faint" />
            <span data-testid="status-bar-scope-state" className="text-redlog-text-dim">{t('statusBar.scopeNotConfigured')}</span>
          </>
        )}
      </button>}

      {/* No loot count here. The Sidebar's 戰利品 item already carries it as a
       *  badge, next to the page it opens; a second copy on the status bar was
       *  the same number twice, and the one place it could not be clicked. */}

      <div className="ml-auto flex items-center gap-3 shrink-0">
        {/* One number: how much this project has recorded. The chained ·
         *  logged split used to be spelled out here, and it asked the operator
         *  to hold an audit concept they have no decision to make about —
         *  which tier a row landed in is the verifier's question, not theirs.
         *  The split is still available where it is actually acted on: the
         *  FilterBar's "Chained only" chip (spec 038) and the Dashboard.
         *  Narrow: left to the Dashboard, to keep the line on one row.
         */}
        {/* The zone every time on screen is printed in, once for all pages.
         *  Narrow, the offset alone, with the full label as its name. */}
        {narrow
          ? <span data-testid="statusbar-zone" role="img" title={zoneLabel(zone, t)} aria-label={zoneLabel(zone, t)} className="text-redlog-text-dim">{zoneOffset(zone)}</span>
          : <span data-testid="statusbar-zone" className="text-redlog-text-dim">{zoneLabel(zone, t)}</span>}
        {!narrow && (
          <span
            data-testid="statusbar-event-count"
            className="text-redlog-text-dim tabular-nums"
          >
            {countsUnknown ? t('evidence.readFailed') : t('statusBar.events', { count: eventCount + loggedCount })}
          </span>
        )}
        <button
          data-testid="status-bar-overlay"
          onClick={() => window.redlog.overlay.toggle()}
          // Narrow, the label is gone and only the dot is left — which made
          // this the smallest target in the bar (18x10 at 150% zoom). The box
          // keeps a 24px floor either way; the dot stays 6px.
          className={`${HIT_AREA} flex items-center justify-center gap-1.5 min-w-6 min-h-6 px-1.5 py-0.5 rounded hover:bg-white/[0.05] transition-colors ${overlayVisible ? 'text-redlog-safe hover:text-redlog-text' : 'text-redlog-text-dim hover:text-redlog-text'}`}
          title={t('statusBar.toggleOverlay')}
          aria-label={t('statusBar.toggleOverlay')}
        >
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${overlayVisible ? 'bg-redlog-safe' : 'border border-redlog-border'}`} />
          {!narrow && <span>{t('statusBar.overlay')}</span>}
        </button>
      </div>
    </div>
  )
}
