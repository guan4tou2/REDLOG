import { useLayoutBelow } from '../hooks/useNarrowViewport'
import { PAGE_BODY } from '../lib/pageLayout'
// The first screen of a new engagement (docs/UIUX-STANDARD.md §22, design turn
// 9a).
//
// What it replaced was a checklist of ten capture sources above three empty
// stat cards — an accurate description of everything RedLog can do, shown to
// someone who has not yet done anything, and therefore a screen that asks the
// operator to make ten decisions before making one. This asks for the two
// things that actually need proving on day one — that commands are recorded
// and that HTTP(S) is — each proved by a row that arrived.
//
// The ten sources are not deleted, only demoted: the same CaptureHealthCard,
// unchanged, sits behind a disclosure below.
//
// Spec 037: once the built-in terminal has recorded, the terminal the operator
// actually works in is the next thing to connect (RecordTerminalFlow, verified
// by a nonce command). When the built-in terminal is silent, preflight says
// which dependency is missing instead of a timer guessing at it.
//
// #217: Commands and HTTP(S) are the two core captures, and this screen shows
// both from the first frame, side by side, each with its own verification.
// It used to show HTTP only after a command had landed and then ask whether
// the engagement was "web", "hosts" or "both" — which made a web operator
// prove a shell first, and turned two core capabilities into a choice between
// modes that the product does not have. Neither step waits on the other now,
// and a missing shell dependency blocks only the Commands step.

import { lazy, Suspense, useState, useEffect, useRef, useCallback } from 'react'
import { useI18n } from '../i18n'
import { formatTime } from '../lib/time'
import { isEvidence } from '../lib/housekeeping'
import { eventTitle } from '../lib/eventTitle'
import { Button } from './Button'
import { RecordTerminalFlow, ExecutionPolicyBlocker, type RecordTarget } from './RecordTerminalFlow'
import { HttpCaptureStep, type HttpStepProgress } from './HttpCaptureStep'
import { aiState, browserState, commandsState, day0Done, COMMANDS_TIMEOUT_MS, DAY0_CARDS, type Day0Card, type Day0State } from '../lib/day0'
import { useDay0Choices } from '../lib/day0Store'
import { sourceHoldsAgentType, type EventSource } from '../../../core/event-source'
import { CapturePreparation, preparationChecks } from './CapturePreparation'
import { commandCaptureBlockers, missingDependencies, shellLabel } from '../lib/terminalActivation'
import { useRevalidateOnFocus } from '../hooks/useRevalidateOnFocus'
import { ScreenRecordingNotice } from './ScreenRecordingNotice'
import { commandsVerification, coreCaptureReady, type CommandsVerification } from '../lib/coreCapture'
import { CaretRight } from '@phosphor-icons/react'
import { settingsTarget } from '../lib/navigation'
import type { RedLogEvent } from '../../../core/db/events'
import { visibleInterval } from '../lib/visibleInterval'
import type { RuntimePreflight, WslDistro } from '../../../preload/api-contract'
import { WslNetworkNotice, type WslNetworkMode } from './WslNetworkNotice'
import { EnvironmentScanList } from './EnvironmentScanList'

const TerminalView = lazy(() => import('./TerminalView'))

/** The progress strip reaches the scroller's edges and sticks at its top edge,
 *  over the page padding, so nothing scrolls past above it. */
const PROGRESS_BLEED = { top: 'calc(var(--pad) * -1)', marginInline: 'calc(var(--pad) * -1)', marginTop: 'calc(var(--pad) * -1)' } as const
/** The same bleed under a short window's 0.5rem top padding. */
const PROGRESS_BLEED_SHORT = { ...PROGRESS_BLEED, top: '-0.5rem', marginTop: '-0.5rem' } as const

/** How long to wait after the operator starts typing before admitting that
 *  nothing is arriving — used only once preflight has found every dependency,
 *  so the message can no longer be "python3 or curl" by guesswork. UI v2 §11
 *  sets it at 60 s, the reason the card gives; it was 10 s before. */
const STUCK_AFTER_MS = COMMANDS_TIMEOUT_MS

/** Which source chip's types prove each card (UI v2 §9.1 sources). */
const CARD_SOURCE: Record<Day0Card, EventSource> = { commands: 'command', browser: 'browser', ai: 'ai' }

/** Below this many layout px of height the header gives its room to the cards. */
const SHORT_BELOW_PX = 360

export function FirstRunView({ onNavigate, renderCaptureCard, projectId, onDone, aiConfigured = false }: {
  onNavigate: (view: string) => void
  /** Keys the operator's 稍後處理 choices (lib/day0Store). */
  projectId: string
  /** Every card is verified or put off: the Feed shows its live list. */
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
  const [showSources, setShowSources] = useState(false)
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
  const [preparing, setPreparing] = useState(true)
  const [preparationSource, setPreparationSource] = useState<'commands' | 'web'>('commands')
  const preparationRequested = useRef(false)
  const activeDependencyInstalls = useRef(new Set<string>())
  const [showBuiltin, setShowBuiltin] = useState(false)
  // The terminal opens under both steps. In a window where that is below the
  // fold the click showed the operator nothing, and xterm draws no row while
  // its screen is outside the viewport. Opening it is asking to see it.
  const builtinPane = useRef<HTMLDivElement>(null)
  useEffect(() => { if (showBuiltin) builtinPane.current?.scrollIntoView?.({ block: 'nearest' }) }, [showBuiltin])
  const onHttpVerified = useCallback((verified: boolean) => setHttpVerified(verified), [])
  const [httpProgress, setHttpProgress] = useState<HttpStepProgress | null>(null)
  const [typed, setTyped] = useState(false)
  const [choices, setChoices] = useDay0Choices(projectId)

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
        if (preparationChecks(p, preparationSourceNow.current).length === 0 || (!preparationRequested.current && commandCaptureBlockers(p).length === 0)) setPreparing(false)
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
  const [keepPage, setKeepPage] = useState(false)
  const openPreparation = (source: 'commands' | 'web'): void => {
    setPreparationSource(source); preparationSourceNow.current = source; preparationRequested.current = true
    if (source === 'web') setHttpVerified(false)
    setKeepPage(true); setPreparing(true); checkRuntime()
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
        setRows((r ?? []).filter(isEvidence))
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
  const onTerminalKey = (): void => { if (waitingSince.current === null) { waitingSince.current = Date.now(); setTyped(true) } }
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

  // UI v2 §11: each card's state, and the event that verified it.
  // The terminal the commands card is waiting on, by name (§11: the command to run, and where).
  const commandsTerminal = showBuiltin ? t('firstRun.paths.builtin')
    : recording ? recording.label : hostShellLabel ?? hostTarget?.label ?? t('firstRun.record.externalTerminal')
  const firstOf = (card: Day0Card): RedLogEvent | undefined =>
    [...rows].reverse().find((e) => sourceHoldsAgentType(CARD_SOURCE[card], e.agentType))
  const states: Record<Day0Card, Day0State> = {
    commands: commandsState({
      verified: commands !== 'none', readFailed: rowsFailed, preflightFailed, blocked: blockers.length > 0,
      working: preparingFor('commands'), attempted: typed || showBuiltin || recording !== null, timedOut: stuck
    }),
    browser: browserState(httpProgress),
    ai: aiState({ verified: rows.some((e) => sourceHoldsAgentType('ai', e.agentType)), readFailed: rowsFailed, configured: aiConfigured })
  }
  const done = day0Done(states, choices.later)
  useEffect(() => { if (done) onDone?.() }, [done, onDone])
  const putOff = (card: Day0Card, off: boolean): void => {
    const later = off ? [...new Set([...choices.later, card])] : choices.later.filter((c) => c !== card)
    setChoices({ ...choices, later })
  }
  const cardStatus = (card: Day0Card, http: HttpStepProgress | null = httpProgress): JSX.Element => {
    const state = card === 'browser' ? browserState(http) : states[card]
    const later = choices.later.includes(card) && state !== 'verified'
    const proof = state === 'verified' ? firstOf(card) : undefined
    // The browser card's pass says whether the CA trust was proven too (§11:
    // 已擷取但 CA 未驗證), in the one status line rather than a second badge.
    const trustUnproven = card === 'browser' && state === 'verified' && http?.trustVerified === false
    const word = later ? t('day0.laterSet') : trustUnproven ? t('day0.verifiedTrustUnproven') : t(`day0.state.${state}`)
    const tone = trustUnproven || state === 'failed' || state === 'timeout' ? 'text-redlog-warn' : state === 'verified' ? 'text-redlog-safe' : 'text-redlog-text-dim'
    return (
      <div data-testid={`day0-${card}`} data-state={state} data-later={later ? 'true' : 'false'}
        data-ca-trust={card === 'browser' && state === 'verified' ? (trustUnproven ? 'unproven' : 'proven') : undefined}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {/* One live region, the status text only: the buttons beside it are
            not read out each time the state changes. */}
        <p role="status" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span data-testid={card === 'commands' ? 'first-run-commands-status' : `day0-${card}-status`} className={tone}>{word}</span>
          {proof && (() => {
            // Cut to the line, with the whole sentence on hover.
            const said = t('day0.verifiedBy', { time: formatTime(proof.timestamp, { seconds: true }), title: eventTitle(proof, t) })
            return <span data-testid={`day0-${card}-proof`} title={said} className="min-w-0 truncate text-redlog-text-dim">{said}</span>
          })()}
          {!later && state === 'timeout' && card === 'commands' && <span className="text-redlog-text-dim">{showBuiltin || recording === null ? t('day0.timeout.commands') : t('day0.timeout.commandsChosen', { terminal: commandsTerminal })}</span>}
          {!later && state === 'waiting' && <span className="text-redlog-text-faint">{card === 'commands' ? t('day0.waiting.commands', { terminal: commandsTerminal }) : t(`day0.waiting.${card}`)}</span>}
        </p>
        {!later && state === 'timeout' && card === 'commands' && <>
          <Button size="compact" level="secondary" data-testid="day0-commands-retry" onClick={retryCommands}>{t('common.retry')}</Button>
          <Button size="compact" level="quiet" data-testid="day0-commands-sources" onClick={() => setShowSources(true)}>{t('firstRun.stuckAction')}</Button>
          <Button size="compact" level="quiet" data-testid="day0-commands-help" onClick={() => onNavigate(settingsTarget('hooks'))}>{t('day0.timeout.help')}</Button>
        </>}
        {state !== 'verified' && (
          <Button size="compact" level="quiet" data-testid={`day0-${card}-later`} className="ms-auto" onClick={() => putOff(card, !later)}>
            {t(later ? 'day0.undoLater' : 'day0.later')}
          </Button>
        )}
      </div>
    )
  }

  // The header's sentence and its 全部稍後處理: under the title, or, in a
  // short window (800 x 500 at 200%), after the cards, so the first card is
  // on the first screen (#397 review: en's longer copy put it at 284 of 250).
  const coreFooter = (
        <div data-testid="first-run-core-footer" className="flex flex-col items-start gap-1.5 text-xs sm:items-end sm:max-w-sm">
          {commands !== 'none' && (
            <Button level="primary" onClick={() => onNavigate('timeline')} data-testid="first-run-start-work">
              {t('firstRun.core.viewRecord')}
            </Button>
          )}
          {ready ? (
            <>
              <p data-testid="first-run-core-ready" className="text-redlog-safe font-medium">{t('firstRun.core.ready')}</p>
            </>
          ) : (
            <>
              <p className="text-redlog-text-faint">{t('firstRun.core.laterWhy')}</p>
              {/* While hidden behind the preparation panel, that panel has the exit. */}
              {commands === 'none' && !preparing && <button
                onClick={() => setChoices({ ...choices, later: [...DAY0_CARDS] })}
                data-testid="first-run-later"
                className="inline-flex items-center min-h-8 text-redlog-text-dim hover:text-redlog-text underline"
              >
                {t('day0.laterAll')}
              </button>}
            </>
          )}
        </div>
  )
  const preparation = preparing ? (
    <div className="h-full overflow-auto p-pad"><div className={`${PAGE_BODY} space-y-4`}>
      <div>
        <h1 className="text-lg font-semibold text-redlog-text">{t('firstRun.title')}</h1>
      </div>
      <CapturePreparation onInstalling={(id, pending) => {
        if (pending) activeDependencyInstalls.current.add(id); else activeDependencyInstalls.current.delete(id)
      }} source={preparationSource} preflight={preflight} failed={preflightFailed} onRecheck={checkRuntime}
        onSkip={() => setPreparing(false)} onLeave={() => onNavigate('timeline')} />
    </div></div>
  ) : null
  if (preparation && !keepPage) return preparation

  return (
    <>
    {preparation}
    {/* A short window (the 800 x 500 floor at 200% zoom, spec §8.5) leaves the
        page about 145px under the shell: the title takes one line and the
        spacing tightens, so the first card's status starts on the first
        screen with room to spare, not by a rounding margin. */}
    <div hidden={preparing} className={`h-full overflow-auto ${short ? 'px-pad pb-pad pt-2' : 'p-pad'}`}><div className={`${PAGE_BODY} flex flex-col ${short ? 'gap-2' : 'gap-gap'}`}>
      {/* The built-in terminal opens below both steps and is scrolled to, which
          took the two verification states out of view while the operator
          typed the command meant to light one of them (#135). This keeps both
          at the top for as long as the terminal is open. */}
      {showBuiltin && (
        <div data-testid="first-run-progress" role="status" style={short ? PROGRESS_BLEED_SHORT : PROGRESS_BLEED} className="sticky z-10 flex flex-wrap gap-x-6 gap-y-1 border-b border-redlog-border-subtle bg-redlog-bg px-pad py-2 text-xs">
          <span className="text-redlog-text-dim">{t('firstRun.commands.title')} <span className={states.commands === 'verified' ? 'text-redlog-safe' : 'text-redlog-text-faint'}>{t(`day0.state.${states.commands}`)}</span></span>
          <span className="text-redlog-text-dim">{t('firstRun.http.title')} <span className={states.browser === 'verified' ? 'text-redlog-safe' : 'text-redlog-text-faint'}>{t(`day0.state.${states.browser}`)}</span></span>
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 title={short ? t('firstRun.title') : undefined} className={`${short ? 'truncate text-sm' : 'text-lg'} font-semibold text-redlog-text`}>{t('firstRun.title')}</h1>
        </div>
        {!short && coreFooter}

      </div>

      <ScreenRecordingNotice preflight={preflight} />


      <div className="space-y-3">
        <div
          className="w-full space-y-3"
          data-testid="first-run-strip"
          data-first-run-lit={rows.length > 0 ? 'true' : 'false'}
          data-core-ready={ready ? 'true' : 'false'}
        >
          <div className="grid grid-cols-1 items-start gap-gap [&>*]:min-w-0">
            <div className="min-w-0 space-y-4">
              <section data-testid="first-run-commands" className={`bg-redlog-surface border border-redlog-border rounded-lg ${short ? 'p-3' : 'p-pad'} text-xs space-y-2 shadow-card`}>
                <p className="font-semibold text-redlog-text"><span className="mr-2 font-mono text-redlog-text-faint">01</span>{t('firstRun.commands.title')}</p>
                {cardStatus('commands')}

                {rowsFailed ? (
                  // Read failure, not silence. Saying "nothing recorded" here would
                  // send the operator hunting a capture problem that does not exist.
                  <div data-testid="first-run-read-failed" role="status" className="space-y-2">
                    <p className="font-semibold text-redlog-text">{t('firstRun.readFailedTitle')}</p>
                    <p className="text-redlog-text-dim">{t('firstRun.readFailedWhy')}</p>
                    <Button level="secondary" onClick={loadRows}>{t('common.retry')}</Button>
                  </div>
                ) : commands !== 'none' ? (
                  <div data-testid="first-run-commands-verified" className="space-y-1">
                    <p className="text-redlog-text">
                      {commands === 'external' ? t('firstRun.commands.verifiedExternal') : t('firstRun.commands.verifiedBuiltin')}
                    </p>
                    {recordingOn === false && (
                      <p data-testid="first-run-commands-paused" role="status" className="text-redlog-warn">
                        {t('firstRun.commands.pausedNow')}
                      </p>
                    )}
                    {/* Command capture works; the operator's own terminal being
                        unconnected is a separate fact, so it is said separately
                        rather than holding the checkmark back. */}
                    {commands === 'builtin' && (
                      <p data-testid="first-run-external-pending" className="text-redlog-text-faint">
                        {hostTarget
                          ? t('firstRun.commands.externalPending', { shell: hostTarget.label })
                          : t('firstRun.commands.externalPendingGeneric')}
                      </p>
                    )}
                  </div>
                ) : preflightFailed ? (
                  <div data-testid="first-run-preflight-failed" role="status" className="space-y-2">
                    <p className="font-semibold text-redlog-text">{t('firstRun.preflightFailedTitle')}</p>
                    <p className="text-redlog-text-dim">{t('firstRun.preflightFailedWhy')}</p>
                    <Button level="secondary" onClick={checkRuntime}>{t('common.retry')}</Button>
                  </div>
                ) : blockers.length > 0 ? (
                  <div data-testid="first-run-blocked" className="space-y-2">
                    {policyBlocker ? (
                      <ExecutionPolicyBlocker blocker={policyBlocker} />
                    ) : (
                      <div data-testid="first-run-missing-deps" className="space-y-2">
                        <p className="font-semibold text-redlog-text">{t('firstRun.missingTitle')}</p>
                        <p className="text-redlog-text-dim">{t('firstRun.missingWhy', { names: missing.map((c) => c.id).join(', ') })}</p>
                        <Button level="secondary" onClick={() => openPreparation('commands')}>{t('captureSetup.openPreparation')}</Button>
                      </div>
                    )}
                  </div>
                ) : null}
                {/* A timeout is said once, on the card's status line, with its
                    retry and the way to the settings. */}

                {/* Two independent ways to record commands, side by side: RedLog's
                    own terminal needs nothing installed; the operator's own
                    terminal needs the hook. Either one proves command capture. */}
                <div data-testid="first-run-paths" className="space-y-2">
                  <div data-testid="first-run-path-builtin" className="flex flex-wrap items-center justify-between gap-2 rounded border border-redlog-border-subtle bg-redlog-bg px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-1.5 font-medium text-redlog-text">{t('firstRun.paths.builtin')}
                        <span className="rounded border border-redlog-safe/40 bg-redlog-safe/12 px-1.5 font-mono text-xs text-redlog-safe">{t('firstRun.paths.builtinTag')}</span></p>
                      <p className="mt-0.5 text-redlog-text-dim">{t('firstRun.paths.builtinWhy')}</p>
                    </div>
                    <Button size="compact" data-testid="first-run-builtin-toggle" aria-expanded={showBuiltin} onClick={() => setShowBuiltin((v) => !v)}>
                      {t(showBuiltin ? 'firstRun.builtin.hide' : 'firstRun.builtin.show')}
                    </Button>
                  </div>
                  {(hostTarget || wslTarget) && (
                  <div data-testid="first-run-path-external" className="space-y-1.5 rounded border border-redlog-border-subtle bg-redlog-bg px-3 py-2">
                    <p className="flex flex-wrap items-center gap-1.5 font-medium text-redlog-text">{t('firstRun.paths.external')}
                      <span className="rounded border border-redlog-border bg-redlog-elevated px-1.5 font-mono text-xs text-redlog-text-dim">{t('firstRun.paths.externalTag')}</span></p>
                    <p className="text-redlog-text-dim">{t(preflight?.platform === 'win32' ? 'firstRun.paths.externalWhyWindows' : 'firstRun.paths.externalWhy')}</p>
                    {/* The coverage boundary an operator finds out about after
                        the engagement otherwise (#135). */}
                    <p data-testid="first-run-remote-boundary" className="text-redlog-text-faint">{t('firstRun.paths.remoteBoundary')}</p>
                    <div className="flex flex-wrap gap-2">
                      {hostTarget && (
                        <Button
                          level={commands === 'none' ? 'primary' : 'secondary'}
                          onClick={() => setRecording(hostTarget)}
                          data-testid="first-run-record-terminal"
                        >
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
                  )}
                </div>
              </section>
            </div>
            <div data-testid="day0-browser-card" className="space-y-2">
              {preparingFor('web')
                ? cardStatus('browser')
                : <HttpCaptureStep onVerified={onHttpVerified} onProgress={setHttpProgress} onPrepare={() => openPreparation('web')} paused={recordingOn === false} status={(p) => cardStatus('browser', p)} />}
            </div>
            {/* An AI agent operator's way in, on the first screen rather than
                inside the collapsed list of sources below (#135). Not a core
                step: nothing waits on it. */}
            <section data-testid="first-run-ai" className="flex flex-wrap items-center justify-between gap-2 bg-redlog-surface border border-redlog-border rounded-lg p-pad text-xs shadow-card">
              <p className="font-semibold text-redlog-text">{t('firstRun.ai.title')}</p>
              <Button level="secondary" size="compact" data-testid="first-run-ai-connect" onClick={() => onNavigate(settingsTarget('agents'))}>{t('firstRun.ai.connect')}</Button>
              <div className="w-full">{cardStatus('ai')}</div>
            </section>
            {/* After both steps: in one column, rows between 01 and 02 split the setup in two. */}
            {rows.length > 0 && (
              <div data-testid="first-run-recent">
                <p className="text-xs font-semibold text-redlog-accent uppercase tracking-[0.14em] mb-2">
                  {t('firstRun.recording')}
                </p>
                <ul className="space-y-1">
                  {rows.slice(0, 8).map((e) => (
                    <li key={e.id} className="flex items-baseline gap-2 text-xs">
                      <span className="text-redlog-text-faint font-mono tabular-nums shrink-0">
                        {formatTime(e.timestamp, { seconds: true })}
                      </span>
                      <span className="text-redlog-text-dim truncate" title={eventTitle(e, t)}>{eventTitle(e, t)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
        <div className="w-full space-y-2">
          {showBuiltin && (
            <div ref={builtinPane} onKeyDownCapture={onTerminalKey} className="h-[420px] min-h-[240px] border border-redlog-border rounded-lg overflow-hidden">
              <Suspense fallback={<div className="h-full bg-redlog-surface" aria-hidden />}><TerminalView /></Suspense>
            </div>
          )}
        </div>
      </div>

      {short && coreFooter}

      {/* C2.1: what this machine already has, each with the flow below or in
          Settings that sets it up. Read-only, scanned once on open. After the
          cards: at 800 x 500 and 200% it came first and no card was on the
          first screen (#397 review). */}
      <section data-testid="first-run-environment" aria-labelledby="first-run-environment-title" className="bg-redlog-surface border border-redlog-border rounded-lg p-pad space-y-2 shadow-card">
        <h2 id="first-run-environment-title" className="text-xs font-semibold text-redlog-text">{t('environmentScan.title')}</h2>
        <EnvironmentScanList t={t} onOpen={onNavigate} />
      </section>

      <div>
        <button
          onClick={() => setShowSources((v) => !v)}
          data-testid="first-run-more-sources"
          aria-expanded={showSources}
          className="flex items-center gap-1 min-h-8 text-xs text-redlog-text-dim hover:text-redlog-text"
        >
          <CaretRight
            size={14}
            aria-hidden
            className={`transition-transform ${showSources ? 'rotate-90' : ''}`}
          />
          {t('firstRun.moreSources')}
        </button>
        {showSources && <div className="mt-2">{renderCaptureCard()}</div>}
      </div>
      {/* #175: the one sentence that says the setup can be undone, and where. */}
      <p data-testid="first-run-footprint-note" className="text-xs text-redlog-text-faint">{t('firstRun.footprintNote')}</p>
    </div></div>
    </>
  )
}

export default FirstRunView
