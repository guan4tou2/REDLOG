import { useLayoutBelow } from '../hooks/useNarrowViewport'
import { PAGE_BODY } from '../lib/pageLayout'
// The first screen of a new engagement (docs/UIUX-STANDARD.md §22, §28).
//
// Two things to press: open the terminal, launch the capture browser. Neither
// needs anything set up first, neither waits on the other (#217), and the
// first row that arrives is the proof. Every other way in is one line below,
// opened on request, with the flow it always had (Spec 037, 039, #135).
//
// A tile never says more than what arrived: a command recorded is not its
// output recorded, and browser traffic recorded is not HTTPS verified. Each is
// said on its own. When the terminal is silent, preflight says which
// dependency is missing instead of a timer guessing at it.

import { useState, useEffect, useRef, useCallback, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { formatTime } from '../lib/time'
import { isEvidence } from '../lib/housekeeping'
import { eventTitle } from '../lib/eventTitle'
import { Button } from './Button'
import { RecordTerminalFlow, ExecutionPolicyBlocker, type RecordTarget } from './RecordTerminalFlow'
import { HttpCaptureStep, type HttpStepProgress } from './HttpCaptureStep'
import { aiState, browserState, carriesOutput, commandsState, COMMANDS_TIMEOUT_MS, type Day0Card, type Day0State } from '../lib/day0'
import { launchCaptureBrowser } from './DashboardView'
import { openTerminalDrawer, useShell } from '../lib/shellStore'
import { sourceHoldsAgentType, type EventSource } from '../../../core/event-source'
import { CapturePreparation, preparationChecks } from './CapturePreparation'
import { commandCaptureBlockers, missingDependencies, shellLabel } from '../lib/terminalActivation'
import { useRevalidateOnFocus } from '../hooks/useRevalidateOnFocus'
import { ScreenRecordingNotice } from './ScreenRecordingNotice'
import { commandsVerification, coreCaptureReady, type CommandsVerification } from '../lib/coreCapture'
import { CaretRight, GlobeSimple, TerminalWindow } from '@phosphor-icons/react'
import { settingsTarget } from '../lib/navigation'
import type { RedLogEvent } from '../../../core/db/events'
import { visibleInterval } from '../lib/visibleInterval'
import type { RuntimePreflight, WslDistro } from '../../../preload/api-contract'
import { WslNetworkNotice, type WslNetworkMode } from './WslNetworkNotice'
import { EnvironmentScanList } from './EnvironmentScanList'

/** How long to wait after the operator starts typing before admitting that
 *  nothing is arriving — used only once preflight has found every dependency,
 *  so the message can no longer be "python3 or curl" by guesswork. UI v2 §11
 *  sets it at 60 s, the reason the card gives; it was 10 s before. */
const STUCK_AFTER_MS = COMMANDS_TIMEOUT_MS

/** Which source chip's types prove each card (UI v2 §9.1 sources). */
const CARD_SOURCE: Record<Day0Card, EventSource> = { commands: 'command', browser: 'browser', ai: 'ai' }

/** Below this many layout px of height the page tightens its spacing. */
const SHORT_BELOW_PX = 360

type SetupRowId = 'terminal' | 'browser' | 'environment' | 'sources'

/** One other way in: a line that opens to its flow. A flow that listens or
 *  polls (`keep`) stays mounted while closed, so closing it loses nothing. */
function SetupRow({ id, title, note, open, onToggle, keep = false, testId, children }: {
  id: SetupRowId
  title: string
  note?: string
  open: boolean
  onToggle: () => void
  keep?: boolean
  testId?: string
  children: ReactNode
}): JSX.Element {
  return (
    <li>
      <button type="button" data-testid={testId ?? `day0-row-${id}`} aria-expanded={open} aria-controls={`day0-row-panel-${id}`} onClick={onToggle}
        className="flex min-h-10 w-full items-center gap-2 px-3 text-left text-sm text-redlog-text hover:bg-redlog-elevated focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-redlog-accent">
        <CaretRight size={14} aria-hidden className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="shrink-0">{title}</span>
        {note && <span title={note} className="ms-auto min-w-0 truncate text-xs text-redlog-text-dim">{note}</span>}
      </button>
      <div id={`day0-row-panel-${id}`} hidden={!open} className="space-y-2 px-3 pb-3 text-xs">{(open || keep) && children}</div>
    </li>
  )
}

/** One thing a tile can say arrived, and whether it did. */
function Fact({ label, value, ok, testId }: { label: string; value: string; ok: boolean; testId: string }): JSX.Element {
  return <span data-testid={testId} data-ok={ok ? 'true' : 'false'} className="text-redlog-text-dim">{label} <span className={ok ? 'text-redlog-safe' : 'text-redlog-text'}>{value}</span></span>
}

export function FirstRunView({ onNavigate, renderCaptureCard, onDone, aiConfigured = false }: {
  onNavigate: (view: string) => void
  /** The operator leaves the setup: the Feed shows its live list. */
  onDone?: () => void
  /** An AI agent's capture is set up (its source reports ready): the AI card
   *  waits for data rather than saying it is not set up (§11). */
  aiConfigured?: boolean
  /** The existing capture card, injected so this file does not have to know how
   *  the dashboard builds it — and so it stays exactly the component the
   *  capture tests already cover. */
  renderCaptureCard: () => JSX.Element
}): JSX.Element {
  const { t } = useI18n()
  const [rows, setRows] = useState<RedLogEvent[]>([])
  const [commands, setCommands] = useState<CommandsVerification>('none')
  // Verified earlier is history; whether capture is on now is a separate fact.
  // `null` until main answers, so a slow answer is not drawn as "paused".
  const [recordingOn, setRecordingOn] = useState<boolean | null>(null)
  useEffect(() => {
    const rec = window.redlog.recording
    if (!rec) return
    let live = true
    rec.get().then((on) => { if (live) setRecordingOn(on) }).catch(() => { /* unknown stays unknown */ })
    const off = rec.onChange((on) => setRecordingOn(on))
    return () => { live = false; off() }
  }, [])
  const readGeneration = useRef(0)
  const [openRow, setOpenRow] = useState<SetupRowId | null>(null)
  const toggleRow = (id: SetupRowId) => (): void => setOpenRow((now) => (now === id ? null : id))
  const short = useLayoutBelow(SHORT_BELOW_PX, 'height')
  const [stuck, setStuck] = useState(false)
  const waitingSince = useRef<number | null>(null)
  const [preflight, setPreflight] = useState<RuntimePreflight | null>(null)
  const [wsl, setWsl] = useState<WslDistro | null>(null)
  const [wslNetwork, setWslNetwork] = useState<WslNetworkMode | null>(null)
  const [recording, setRecording] = useState<RecordTarget | null>(null)
  // Which shell the host flow last resolved to. Starts null (= the detected
  // shell preflight named) and follows the picker inside the flow; the entry
  // button reads it so its label matches the install actually running below.
  const [hostShellLabel, setHostShellLabel] = useState<string | null>(null)
  const [httpVerified, setHttpVerified] = useState(false)
  // Opened from a tile that says what is missing, never by itself.
  const [preparing, setPreparing] = useState(false)
  const [preparationSource, setPreparationSource] = useState<'commands' | 'web'>('commands')
  const activeDependencyInstalls = useRef(new Set<string>())
  const terminalOpen = useShell((s) => s.drawerOpen && s.dockTab === 'terminal')
  const [launching, setLaunching] = useState(false)
  const onHttpVerified = useCallback((verified: boolean) => setHttpVerified(verified), [])
  const [httpProgress, setHttpProgress] = useState<HttpStepProgress | null>(null)
  const [typed, setTyped] = useState(false)
  // Once seen, kept: the read below holds only the newest rows, and a busy
  // browser pushes the one that proved it out of them.
  const [outputSeen, setOutputSeen] = useState(false)
  const [trafficSeen, setTrafficSeen] = useState(false)

  // "The check failed" is not "everything is fine". Swallowing the rejection
  // left `preflight` null, and a null preflight reports no missing
  // dependencies — so a failed environment check looked exactly like a clean
  // one, on the screen whose whole job is to tell the operator whether RedLog
  // can record.
  const [preflightFailed, setPreflightFailed] = useState(false)
  // Only the latest check may answer, and it alone decides whether the
  // preparation panel has anything left to show. This used to be an effect on
  // [preflight, preparationSource], which judged a newly opened panel by
  // whatever preflight the page held — older than the click, sometimes older
  // than the HTTP card's own check that offered the button — and closed it.
  // An effect still pending from the previous answer did the same, carrying the
  // source from before the click. Either way the fresh answer arrived to a
  // closed panel and nothing reopened it.
  const preflightRequest = useRef(0)
  const preparationSourceNow = useRef<'commands' | 'web'>('commands')
  const checkRuntime = (): void => {
    const request = ++preflightRequest.current
    setPreflightFailed(false)
    window.redlog.runtime.preflight()
      .then((p) => {
        if (request !== preflightRequest.current) return
        setPreflight(p); setPreflightFailed(false)
        if (preparationChecks(p, preparationSourceNow.current).length === 0) setPreparing(false)
      })
      .catch(() => { if (request === preflightRequest.current) setPreflightFailed(true) })
  }
  useEffect(checkRuntime, [])
  // Coming back to the window is the re-check. The operator left to install
  // something; there is nothing for them to press on the way back.
  useRevalidateOnFocus(() => { if (activeDependencyInstalls.current.size === 0) checkRuntime() })
  // Opened from this page, the page stays mounted behind the preparation panel
  // so coming back finds it as it was. Only the proof the preparation can
  // invalidate is thrown away: reinstalling HTTP tools resets the HTTP check,
  // installing a shell dependency restarts the shell attempt. The other card,
  // the built-in terminal and what is open on the page are untouched.
  const openPreparation = (source: 'commands' | 'web'): void => {
    setPreparationSource(source); preparationSourceNow.current = source
    if (source === 'web') setHttpVerified(false)
    setPreparing(true); checkRuntime()
  }
  const preparingFor = (source: 'commands' | 'web'): boolean => preparing && preparationSource === source

  // WSL is its own terminal with its own install path (the one Settings'
  // WslPanel uses); offer it beside the host shell, never instead of it.
  useEffect(() => {
    if (preflight?.platform !== 'win32') return
    window.redlog.wsl.listDistros()
      .then((ds) => setWsl(ds.find((d) => d.isDefault) ?? ds[0] ?? null))
      .catch(() => setWsl(null))
    // #101: the same network reminder Settings shows, at the moment the
    // operator connects WSL. A failed read is "unknown" and shows nothing.
    void Promise.resolve(window.redlog.wsl.getNetworkMode?.())
      .then((mode) => setWslNetwork(mode ?? null))
      .catch(() => setWslNetwork(null))
  }, [preflight?.platform])

  // A failed read must never be shown as "nothing has been recorded". That is
  // the one claim this screen cannot get wrong: an operator who is told
  // capture is silent will go looking for a capture problem that does not
  // exist, or worse, conclude the opposite once events appear later.
  const [rowsFailed, setRowsFailed] = useState(false)
  const loadRows = useCallback((): void => {
    const generation = ++readGeneration.current
    void Promise.all([
      window.redlog.events.query({ limit: 20, excludeHousekeeping: true }),
      window.redlog.events.commandEvidence()
    ])
      // `isEvidence`, not `!isHousekeeping`: an IP verdict lands within
      // seconds of opening any project and would light this strip before the
      // operator had done anything.
      .then(([r, evidence]) => {
        if (generation !== readGeneration.current) return
        const kept = (r ?? []).filter(isEvidence)
        setRows(kept)
        if (kept.some(carriesOutput)) setOutputSeen(true)
        if (kept.some((e) => sourceHoldsAgentType('browser', e.agentType))) setTrafficSeen(true)
        setCommands(commandsVerification(evidence))
        setRowsFailed(false)
      })
      .catch(() => {
        if (generation !== readGeneration.current) return
        setCommands('none')
        setRowsFailed(true)
      })
  }, [])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const load = loadRows
    load()
    const unsub = window.redlog.events.onNewBatch(() => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(load, 300)
    })
    return () => { readGeneration.current++; if (timer) clearTimeout(timer); unsub() }
  }, [loadRows])

  // "Nothing has arrived" and "capture is broken" look identical for the first
  // few seconds and completely different after ten. A missing dependency is
  // known up front from preflight and shown without waiting; this timer only
  // covers what preflight cannot see.
  //
  // The clock starts on the first key typed into the built-in terminal, and
  // nowhere else: a Tab, a ⌘K or a word typed in the palette is not an attempt
  // to record a command, and once started the clock gave a warn-coloured
  // 逾時 to someone who had never opened a terminal (#397 review).
  useEffect(() => {
    if (commands !== 'none') { setStuck(false); return }
    const stop = visibleInterval(() => {
      if (waitingSince.current !== null && Date.now() - waitingSince.current > STUCK_AFTER_MS) setStuck(true)
    }, 1000)
    return stop
  }, [commands])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (waitingSince.current !== null || !(e.target as Element | null)?.closest?.('[data-testid="terminal-drawer"]')) return
      waitingSince.current = Date.now(); setTyped(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  // An outside terminal (the recording target or the host shell) sends no key
  // to this window, so its clock starts when that terminal is chosen: without
  // this the card could wait for data with nothing to say it never came.
  useEffect(() => {
    if (recording !== null && commands === 'none' && waitingSince.current === null) waitingSince.current = Date.now()
  }, [recording, commands])
  /** 逾時's retry: an outside terminal's clock starts again now; the built-in
   *  terminal's on its next key. */
  const retryCommands = (): void => { waitingSince.current = recording !== null ? Date.now() : null; setStuck(false); setTyped(false) }

  const ready = coreCaptureReady({ commands, http: httpVerified })
  const missing = missingDependencies(preflight)
  // What is actually stopping capture, per platform. On Windows that is never
  // a missing command — it is the execution policy (F6).
  const blockers = commandCaptureBlockers(preflight)
  const policyBlocker = blockers.find((b) => b.kind === 'execution-policy')
  const hostTarget: RecordTarget | null = preflight
    ? { kind: 'host', hookId: preflight.shell?.hookId ?? '', label: preflight.shell ? shellLabel(preflight.shell.name) : t('firstRun.record.externalTerminal') }
    : null
  const wslTarget: RecordTarget | null = wsl
    ? { kind: 'wsl', distro: wsl.name, shell: wsl.hookStatus.zsh !== 'no-shell' ? 'zsh' : 'bash', label: `WSL ${wsl.name}` }
    : null

  // Each source's state, and the event that proved it.
  // The terminal the commands tile is waiting on, by name.
  const commandsTerminal = recording ? recording.label : t('firstRun.paths.builtin')
  const firstOf = (card: Day0Card): RedLogEvent | undefined =>
    [...rows].reverse().find((e) => sourceHoldsAgentType(CARD_SOURCE[card], e.agentType))
  const states: Record<Day0Card, Day0State> = {
    commands: commandsState({
      verified: commands !== 'none', readFailed: rowsFailed, preflightFailed, blocked: blockers.length > 0,
      working: preparingFor('commands'), attempted: typed || terminalOpen || recording !== null, timedOut: stuck
    }),
    browser: browserState(httpProgress, trafficSeen),
    ai: aiState({ verified: rows.some((e) => sourceHoldsAgentType('ai', e.agentType)), readFailed: rowsFailed, configured: aiConfigured })
  }
  const arrived = (card: Day0Card): boolean => states[card] === 'verified' || states[card] === 'recorded'
  const recorded = arrived('commands') || trafficSeen || arrived('browser') || arrived('ai')
  const mitmMissing = httpProgress?.missing === true
  const launchBrowser = async (): Promise<void> => {
    setLaunching(true)
    await launchCaptureBrowser(t, onNavigate)
    setLaunching(false)
  }
  /** The state in words, unless the tile's facts say it: what arrived. */
  const stateLine = (card: Day0Card): JSX.Element => {
    const state = states[card]
    const proof = arrived(card) ? firstOf(card) : undefined
    const tone = state === 'failed' || state === 'timeout' ? 'text-redlog-warn' : arrived(card) ? 'text-redlog-safe' : 'text-redlog-text-dim'
    // The browser's pass says whether the CA trust was proven too (§11).
    const trustUnproven = card === 'browser' && state === 'verified' && httpProgress?.trustVerified === false
    return (
      <div data-testid={`day0-${card}`} data-state={state}
        data-ca-trust={card === 'browser' && state === 'verified' ? (trustUnproven ? 'unproven' : 'proven') : undefined}
        className="space-y-1 text-xs">
        {/* One live region, the text only: the buttons are not read out each
            time the state changes. */}
        <p role="status" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {card === 'commands' && arrived(card) ? <>
            <Fact testId="first-run-commands-status" label={t('day0.fact.command')} value={t('day0.fact.recorded')} ok />
            <Fact testId="day0-commands-output" label={t('day0.fact.output')} value={t(outputSeen ? 'day0.fact.recorded' : 'day0.fact.notYet')} ok={outputSeen} />
          </> : card === 'browser' && arrived(card) ? <>
            <Fact testId="day0-browser-status" label={t('day0.fact.browser')} value={t('day0.fact.recorded')} ok />
            <Fact testId="day0-browser-https" label={t('day0.fact.https')} value={t(state !== 'verified' ? 'day0.fact.unverified' : trustUnproven ? 'day0.verifiedTrustUnproven' : 'day0.fact.verified')} ok={state === 'verified' && !trustUnproven} />
          </> : state !== 'unset' && <span data-testid={card === 'commands' ? 'first-run-commands-status' : `day0-${card}-status`} className={tone}>{t(`day0.state.${state}`)}</span>}
          {state === 'timeout' && card === 'commands' && <span className="text-redlog-text-dim">{recording === null ? t('day0.timeout.commands') : t('day0.timeout.commandsChosen', { terminal: commandsTerminal })}</span>}
          {state === 'waiting' && <span className="text-redlog-text-dim">{t(`day0.waiting.${card}`, { terminal: commandsTerminal })}</span>}
          {proof && (() => {
            // Cut to the line, with the whole sentence on hover.
            const said = t('day0.verifiedBy', { time: formatTime(proof.timestamp, { seconds: true }), title: eventTitle(proof, t) })
            return <span data-testid={`day0-${card}-proof`} title={said} className="min-w-0 basis-full truncate text-redlog-text-dim">{said}</span>
          })()}
        </p>
        {state === 'timeout' && card === 'commands' && <div className="flex flex-wrap gap-2">
          <Button size="compact" level="secondary" data-testid="day0-commands-retry" onClick={retryCommands}>{t('common.retry')}</Button>
          <Button size="compact" level="quiet" data-testid="day0-commands-sources" onClick={() => setOpenRow('sources')}>{t('firstRun.stuckAction')}</Button>
          <Button size="compact" level="quiet" data-testid="day0-commands-help" onClick={() => onNavigate(settingsTarget('hooks'))}>{t('day0.timeout.help')}</Button>
        </div>}
      </div>
    )
  }
  const tile = `flex min-w-0 flex-col items-start gap-2 rounded-lg border border-redlog-border bg-redlog-surface ${short ? 'p-3' : 'p-pad'} text-xs`

  const preparation = preparing ? (
    <div className="h-full overflow-auto p-pad"><div className={`${PAGE_BODY} space-y-4`}>
      <div>
        <h1 className="text-lg font-semibold text-redlog-text">{t('firstRun.title')}</h1>
      </div>
      <CapturePreparation onInstalling={(id, pending) => {
        if (pending) activeDependencyInstalls.current.add(id); else activeDependencyInstalls.current.delete(id)
      }} source={preparationSource} preflight={preflight} failed={preflightFailed} onRecheck={checkRuntime}
        onSkip={() => setPreparing(false)} />
    </div></div>
  ) : null

  return (
    <>
    {preparation}
    {/* A short window (the 800 x 500 floor at 200% zoom, spec §8.5) leaves the
        page about 145px under the shell: the spacing tightens and the lead goes,
        so the first tile starts on the first screen. */}
    <div hidden={preparing} className={`h-full overflow-auto ${short ? 'px-pad pb-pad pt-2' : 'p-pad'}`}><div className={`${PAGE_BODY} flex flex-col ${short ? 'gap-2' : 'gap-gap'}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h1 className={`${short ? 'text-sm' : 'text-lg'} font-semibold text-redlog-text`}>{t('firstRun.title')}</h1>
          {!short && <p className="text-sm text-redlog-text-dim">{t('firstRun.lead')}</p>}
        </div>
        {/* Leaving is one press at any time; once something arrived it is the
            next step rather than a way out. */}
        {recorded
          ? <Button level="primary" size={short ? 'compact' : undefined} data-testid="first-run-start-work" onClick={() => onDone?.()}>{t('firstRun.core.viewRecord')}</Button>
          : <Button level="quiet" size="compact" data-testid="first-run-later" onClick={() => onDone?.()}>{t('day0.skip')}</Button>}
      </div>

      <ScreenRecordingNotice preflight={preflight} />

      <div data-testid="first-run-strip" data-first-run-lit={rows.length > 0 ? 'true' : 'false'} data-core-ready={ready ? 'true' : 'false'}
        className="grid gap-gap [grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
        <section data-testid="first-run-commands" className={tile}>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-redlog-text"><TerminalWindow size={18} aria-hidden />{t('firstRun.paths.builtin')}</h2>
          <p className="text-redlog-text-dim">{t('firstRun.paths.builtinWhy')}</p>
          <Button level={recorded ? 'secondary' : 'primary'} data-testid="day0-open-terminal" aria-expanded={terminalOpen} onClick={openTerminalDrawer}>{t('firstRun.builtin.show')}</Button>
          {stateLine('commands')}
          {rowsFailed ? (
            // Read failure, not silence. Saying "nothing recorded" here would
            // send the operator hunting a capture problem that does not exist.
            <div data-testid="first-run-read-failed" role="status" className="space-y-2">
              <p className="text-redlog-text">{t('firstRun.readFailedTitle')}</p>
              <p className="text-redlog-text-dim">{t('firstRun.readFailedWhy')}</p>
              <Button level="secondary" onClick={loadRows}>{t('common.retry')}</Button>
            </div>
          ) : commands !== 'none' ? (
            recordingOn === false && (
              <p data-testid="first-run-commands-paused" role="status" className="text-redlog-warn">{t('firstRun.commands.pausedNow')}</p>
            )
          ) : preflightFailed ? (
            <div data-testid="first-run-preflight-failed" role="status" className="space-y-2">
              <p className="text-redlog-text">{t('firstRun.preflightFailedTitle')}</p>
              <p className="text-redlog-text-dim">{t('firstRun.preflightFailedWhy')}</p>
              <Button level="secondary" onClick={checkRuntime}>{t('common.retry')}</Button>
            </div>
          ) : blockers.length > 0 ? (
            <div data-testid="first-run-blocked" className="space-y-2">
              {policyBlocker ? (
                <ExecutionPolicyBlocker blocker={policyBlocker} />
              ) : (
                <div data-testid="first-run-missing-deps" className="space-y-2">
                  <p className="text-redlog-text">{t('firstRun.missingTitle')}</p>
                  <p className="text-redlog-text-dim">{t('firstRun.missingWhy', { names: missing.map((c) => c.id).join(', ') })}</p>
                  <Button level="secondary" onClick={() => openPreparation('commands')}>{t('captureSetup.openPreparation')}</Button>
                </div>
              )}
            </div>
          ) : null}
        </section>

        <section data-testid="day0-browser-card" className={tile}>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-redlog-text"><GlobeSimple size={18} aria-hidden />{t('firstRun.http.captureBrowser')}</h2>
          <p className="text-redlog-text-dim">{t('firstRun.browser.why')}</p>
          {mitmMissing ? <>
            <p className="text-redlog-text">{t('firstRun.http.missing')}</p>
            <Button level="secondary" data-testid="day0-browser-prepare" onClick={() => openPreparation('web')}>{t('captureSetup.openPreparation')}</Button>
          </> : <Button level="secondary" data-testid="day0-launch-browser" disabled={launching} onClick={() => void launchBrowser()}>{t('browser.launch')}</Button>}
          {stateLine('browser')}
          {!mitmMissing && states.browser === 'failed' && httpProgress?.error && <p className="break-all text-redlog-text-dim">{httpProgress.error}</p>}
        </section>
      </div>

      {rows.length > 0 && (
        <div data-testid="first-run-recent">
          <h2 className="mb-2 text-sm font-semibold text-redlog-text">{t('firstRun.recording')}</h2>
          <ul className="space-y-1">
            {rows.slice(0, 8).map((e) => (
              <li key={e.id} className="flex items-baseline gap-2 text-xs">
                <span className="shrink-0 font-mono tabular-nums text-redlog-text-faint">{formatTime(e.timestamp, { seconds: true })}</span>
                <span className="truncate text-redlog-text-dim" title={eventTitle(e, t)}>{eventTitle(e, t)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <section aria-labelledby="day0-other-title" className="space-y-2">
        <h2 id="day0-other-title" className="text-sm font-semibold text-redlog-text">{t('day0.other')}</h2>
        <ul data-testid="day0-other" className="divide-y divide-redlog-border-subtle rounded-lg border border-redlog-border">
          {(hostTarget || wslTarget) && (
            <SetupRow id="terminal" keep title={t('firstRun.paths.external')} open={openRow === 'terminal'} onToggle={toggleRow('terminal')}
              note={commands === 'external' ? t('day0.fact.recorded') : undefined}>
              <div data-testid="first-run-path-external" className="space-y-2">
                <p className="text-redlog-text-dim">{t(preflight?.platform === 'win32' ? 'firstRun.paths.externalWhyWindows' : 'firstRun.paths.externalWhy')}</p>
                {/* The coverage boundary an operator finds out about after
                    the engagement otherwise (#135). */}
                <p data-testid="first-run-remote-boundary" className="text-redlog-text-faint">{t('firstRun.paths.remoteBoundary')}</p>
                <div className="flex flex-wrap gap-2">
                  {hostTarget && (
                    <Button level="secondary" onClick={() => setRecording(hostTarget)} data-testid="first-run-record-terminal">
                      {preflight?.shell ? t('firstRun.recordMyTerminal', { shell: hostShellLabel ?? hostTarget.label }) : t('firstRun.record.chooseTerminal')}
                    </Button>
                  )}
                  {wslTarget && (
                    <Button level="secondary" onClick={() => setRecording(wslTarget)} data-testid="first-run-record-wsl">
                      {t('firstRun.recordMyWsl', { distro: wsl?.name ?? '' })}
                    </Button>
                  )}
                </div>
                {recording?.kind === 'wsl' && <WslNetworkNotice mode={wslNetwork} />}
                {recording && !preparingFor('commands') && <RecordTerminalFlow key={recording.kind === 'host' ? 'host' : recording.label} target={recording} onPrepare={() => openPreparation('commands')}
                  onSelectedLabel={recording.kind === 'host' ? setHostShellLabel : undefined} />}
              </div>
            </SetupRow>
          )}
          <SetupRow id="browser" keep title={t('day0.row.browser')} open={openRow === 'browser'} onToggle={toggleRow('browser')}
            note={states.browser === 'verified' ? t('day0.fact.verified') : undefined}>
            {!preparingFor('web') && <HttpCaptureStep plain onVerified={onHttpVerified} onProgress={setHttpProgress} onPrepare={() => openPreparation('web')} paused={recordingOn === false} />}
          </SetupRow>
          {/* An agent is set up on its own Settings page; nothing waits on it (#135). */}
          <li data-testid="first-run-ai" className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
            <span className="ps-[22px] text-sm text-redlog-text">{t('firstRun.ai.title')}</span>
            <div className="min-w-0">{stateLine('ai')}</div>
            <Button level="secondary" size="compact" className="ms-auto" data-testid="first-run-ai-connect" onClick={() => onNavigate(settingsTarget('agents'))}>{t('firstRun.ai.connect')}</Button>
          </li>
          {/* C2.1: what this machine already has. Read-only, scanned when opened. */}
          <SetupRow id="environment" title={t('day0.row.environment')} open={openRow === 'environment'} onToggle={toggleRow('environment')}>
            <div data-testid="first-run-environment"><EnvironmentScanList t={t} onOpen={onNavigate} /></div>
          </SetupRow>
          <SetupRow id="sources" testId="first-run-more-sources" title={t('firstRun.moreSources')} open={openRow === 'sources'} onToggle={toggleRow('sources')}>
            {renderCaptureCard()}
          </SetupRow>
        </ul>
      </section>
      {/* #175: the one sentence that says the setup can be undone, and where. */}
      <p data-testid="first-run-footprint-note" className="text-xs text-redlog-text-faint">{t('firstRun.footprintNote')}</p>
    </div></div>
    </>
  )
}

export default FirstRunView
