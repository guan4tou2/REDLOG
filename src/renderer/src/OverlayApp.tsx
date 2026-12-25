import { useEffect, useState, useRef, useLayoutEffect } from 'react'
import { ArrowLeftRight, Wifi } from 'lucide-react'
import { useI18n } from './i18n'
import { HUD, HUD_FONT, hexA } from './lib/hud'
import { usePivotRead } from './lib/usePivots'
import { formatTime, formatFreshness, useDisplayZone } from './lib/time'
import { useTick } from './lib/useTick'
import { hudWindowWidth, hudWindowHeight } from '../../core/overlay-layout'
import { shownIpSafety } from '../../core/alert/ip-safety'
import { linkLabel } from './lib/linkLabel'
import type { IPStatus } from '../../preload/api-contract'

// The simple-1112 HUD (docs/UIUX-STANDARD.md §8; design 10-hud): a near-black
// panel inside a hairline frame, four corner marks in the state colour (dashed
// while click-through is on), vertical ticks for recording and IP state. Colours
// are in lib/hud — the overlay window loads no app stylesheet.

/** The four corner marks: 10px L-shapes sitting on the 1px frame. */
const CORNERS: React.CSSProperties[] = [
  { left: -1, top: -1, borderWidth: '2px 0 0 2px' },
  { right: -1, top: -1, borderWidth: '2px 2px 0 0' },
  { left: -1, bottom: -1, borderWidth: '0 0 2px 2px' },
  { right: -1, bottom: -1, borderWidth: '0 2px 2px 0' }
]

/** The compact bar's minimum height at scale 1 (design 10-hud draws 52 with the
 *  window chrome; hudWindowHeight adds 18, of which 10 lands inside the frame). */
const BAR_MIN_H = 42

/** Text for assistive tech only: in the accessibility tree, not on screen. */
/** A control that is held by the state the HUD is in: there, and not available. */
const BLOCKED: React.CSSProperties = { opacity: 0.45, cursor: 'default' }
const SR_ONLY: React.CSSProperties = {
  position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden',
  clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0
}

/** Key caps shown beside the form's verbs. Not translated: both locales name
 *  these keys the same way (zh-TW strings already say "Esc"). */
const KEYCAP = { enter: '⏎', esc: 'Esc' } as const

/** Everything on the HUD that blinks changes on one clock, every 550 ms.
 *
 *  Each change is a frame the window has to draw. With a clock apiece (the
 *  recording bar at 550 ms, the exposed bar at 700, the alarm at 450) an
 *  exposed HUD drew about three times the frames of a recording one, and its
 *  GPU cost was three times as high for as long as the address stayed exposed
 *  (#37, docs/records/2026-12-24/WINDOWS-NATIVE-CHECKS.md §8). On one clock
 *  the three change in the same frame, so an exposed HUD draws no more frames
 *  than a recording one.
 *
 *  `lit` is the phase: the bars are solid while it is true and the alarm is
 *  at its peak while it is false. `null` is rest: nothing is blinking, because
 *  the window is hidden or the system asks for reduced motion. The timer runs
 *  only while something is subscribed and the HUD can be seen. */
const HUD_BLINK_MS = 550
type BlinkStep = (lit: boolean | null) => void
interface BlinkClock { subscribe: (step: BlinkStep) => () => void }

function createBlinkClock(): BlinkClock {
  const steps = new Set<BlinkStep>()
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let interval: number | undefined
  let lit = true

  const rest = (): void => {
    if (interval !== undefined) window.clearInterval(interval)
    interval = undefined
    lit = true
    for (const step of steps) step(null)
  }
  const sync = (): void => {
    if (steps.size === 0 || document.hidden || motion?.matches) {
      rest()
    } else if (interval === undefined) {
      // Discrete DOM updates: no continuous animation and no React render.
      interval = window.setInterval(() => {
        lit = !lit
        for (const step of steps) step(lit)
      }, HUD_BLINK_MS)
    }
  }
  return {
    subscribe(step) {
      if (steps.size === 0) {
        document.addEventListener('visibilitychange', sync)
        motion?.addEventListener('change', sync)
      }
      steps.add(step)
      step(null)
      sync()
      return () => {
        steps.delete(step)
        step(null)
        sync()
        if (steps.size === 0) {
          document.removeEventListener('visibilitychange', sync)
          motion?.removeEventListener('change', sync)
        }
      }
    }
  }
}

function HudTick({ clock, active, dimOpacity, style }: {
  clock: BlinkClock
  active: boolean
  dimOpacity: number
  style: React.CSSProperties
}): JSX.Element {
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const tick = ref.current
    if (!active || !tick) return
    return clock.subscribe((lit) => { tick.style.opacity = lit === false ? String(dimOpacity) : '1' })
  }, [clock, active, dimOpacity])

  // A layer of its own while it blinks: the change of opacity is then put
  // together from what is already drawn, with nothing painted again. Measured
  // on Windows 11, the HUD's renderer used a quarter less with it (#37).
  return <span ref={ref} aria-hidden="true" style={{ ...style, opacity: 1, willChange: active ? 'opacity' : undefined }} />
}

/** The exposed alarm: while `active`, `data-alarm` on the frame is "peak" and
 *  "dim" in turn, on the HUD's blink clock. The inline <style> turns the two
 *  into the opacity of layers that are already drawn: the tint for the peak,
 *  the corner marks for the dim half. While hidden or under reduced motion the
 *  frame is at "rest", which has no rule: the steady exposed panel. */
function useAlarmStep(clock: BlinkClock, ref: React.RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const frame = ref.current
    if (!active || !frame) return
    const stop = clock.subscribe((lit) => { frame.setAttribute('data-alarm', lit === null ? 'rest' : lit ? 'dim' : 'peak') })
    return () => {
      stop()
      // No alarm: the frame carries no state, which draws as rest.
      frame.removeAttribute('data-alarm')
    }
  }, [clock, ref, active])
}

export default function OverlayApp(): JSX.Element {
  // Another window: the display zone reaches it through `storage` (spec 038).
  useDisplayZone()
  const [status, setStatus] = useState<IPStatus | null>(null)
  const [expanded, setExpanded] = useState(false)
  // null until the main process has answered, and again if it cannot: the HUD
  // must not say "recording" before it knows.
  const [recording, setRecording] = useState<boolean | null>(null)
  const [interactive, setInteractive] = useState(false)
  const [showMark, setShowMark] = useState(true)
  const [flashExposed, setFlashExposed] = useState(true)
  const [scale, setScale] = useState(1.0)
  const [emphasizeIp, setEmphasizeIp] = useState(false)
  // Pin: when true, the expanded HUD never auto-collapses. Session-local (not
  // persisted). Toggled by "Keep expanded" in the action row. Audit finding #52.
  const [pinned, setPinned] = useState(false)
  // Pass-through visual state — dims non-critical HUD chrome while keeping the
  // external IP fully readable (user asked for exactly that: "外部IP可以保持
  // 透明度嗎"). Applied per child (`dimStyle`), never on a parent, so the IP
  // row is untouched — window opacity stays at 1 so the ip's colour isn't
  // washed out by the compositor.
  const [passThrough, setPassThrough] = useState(false)
  const [passThroughOpacity, setPassThroughOpacity] = useState(0.4)
  const pivotRead = usePivotRead()
  useTick()   // keeps "last seen" current
  const pivots = pivotRead.status === 'ready' ? pivotRead.pivots : []
  // The last list read, current or not; the expanded panel marks which.
  const listedPivots = pivotRead.pivots
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Inline confirmation for the instant mark. Without it the button gives no
  // sign anything happened — there is no dialog and no window change, which is
  // the entire point of it.
  const [justMarked, setJustMarked] = useState(false)
  const [markFailed, setMarkFailed] = useState<false | 'failed' | 'project-changed'>(false)
  // The "Add marker" form lives inside the HUD. `markAt` is taken at the click
  // that opened it, so the marker is timed at that moment, not at save.
  const [markOpen, setMarkOpen] = useState(false)
  const [markMore, setMarkMore] = useState(false)
  const [markTitle, setMarkTitle] = useState('')
  const [markNotes, setMarkNotes] = useState('')
  const markAtRef = useRef(0)
  const markBindRef = useRef<Promise<string | null>>(Promise.resolve(null))
  const markedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const { t } = useI18n()

  // Report the exact content height so the window fits it — no clipping, no
  // empty gap. Runs after every layout-affecting change.
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const h = el.offsetHeight
    // Width tracks the clamped scale (the panel renders at the clamped scale,
    // not the raw config value) and stays inside the same band main enforces —
    // see hudWindowWidth. Height is measured; hudWindowHeight adds the chrome.
    if (h) window.redlog.overlay.autosize!(hudWindowHeight(h), hudWindowWidth(scale, emphasizeIp))
  })

  useEffect(() => {
    const cfg = window.redlog.config as {
      getPrefs?: () => Promise<unknown>
      onShowMark?: (cb: (show: boolean) => void) => () => void
      onFlashExposed?: (cb: (on: boolean) => void) => () => void
      onScale?: (cb: (s: number) => void) => () => void
      onEmphasizeIp?: (cb: (on: boolean) => void) => () => void
      onPassThrough?: (cb: (on: boolean, opacity: number) => void) => () => void
    } | undefined
    // The HUD's settings are machine-wide (main/ipc/overlay.ts), not the
    // project's: read once here, then kept current by the channels below.
    cfg?.getPrefs?.().then((p) => {
      const ov = p as { showMarkButton?: boolean; flashOnExposed?: boolean; scale?: number; emphasizeExternalIp?: boolean; passThrough?: boolean; passThroughOpacity?: number } | null
      setShowMark(ov?.showMarkButton !== false)
      setFlashExposed(ov?.flashOnExposed !== false)
      if (typeof ov?.scale === 'number' && ov.scale > 0) setScale(ov.scale)
      setEmphasizeIp(ov?.emphasizeExternalIp === true)
      setPassThrough(ov?.passThrough === true)
      if (typeof ov?.passThroughOpacity === 'number' && ov.passThroughOpacity > 0) setPassThroughOpacity(ov.passThroughOpacity)
    }).catch(() => {})
    // live-update on every change, from Settings or the HUD's own controls
    const off1 = cfg?.onShowMark?.(setShowMark)
    const off2 = cfg?.onFlashExposed?.(setFlashExposed)
    const off3 = cfg?.onScale?.(setScale)
    const off4 = cfg?.onEmphasizeIp?.(setEmphasizeIp)
    const off5 = cfg?.onPassThrough?.((on, op) => { setPassThrough(on); if (op > 0) setPassThroughOpacity(op) })
    return () => { off1?.(); off2?.(); off3?.(); off4?.(); off5?.() }
  }, [])

  useEffect(() => {
    const overlay = window.redlog.overlay as { onInteractive?: (cb: (v: boolean) => void) => () => void }
    if (overlay.onInteractive) return overlay.onInteractive(setInteractive)
  }, [])

  useEffect(() => {
    window.redlog.ip.getStatus().then(setStatus)
    return window.redlog.ip.onStatus(setStatus)
  }, [])

  useEffect(() => {
    window.redlog.recording.get().then(setRecording).catch(() => setRecording(null))
    return window.redlog.recording.onChange(setRecording)
  }, [])


  // §8: an exposed external IP forces the HUD open and holds it — the topology
  // and last-check must be on screen for the one condition allowed to override
  // the operator's own preferences. The auto-collapse guard below keeps it open.
  useEffect(() => {
    if (status?.ipSafety === 'exposed' && !expanded) {
      setExpanded(true)
    }
  }, [status?.ipSafety])

  // §8: a 3-second hint the instant pass-through turns on, so the operator who
  // just ghosted the HUD sees the click-free way back out (⌘⇧P / menu bar)
  // before the chrome they would otherwise click is gone.
  const [ptHint, setPtHint] = useState(false)
  // The click-through explanation under the action row: only while its button
  // is hovered or focused, and never while click-through is on (main forwards
  // mouse moves to a click-through window, so a hover would still arrive).
  // Two flags, so leaving with focus still there does not hide it and blurring
  // with the pointer still there does not either.
  const [ptHover, setPtHover] = useState(false)
  const [ptFocus, setPtFocus] = useState(false)
  const ptHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const ptWas = useRef(passThrough)
  useEffect(() => {
    if (passThrough && !ptWas.current) {
      setPtHint(true)
      if (ptHintTimer.current) clearTimeout(ptHintTimer.current)
      ptHintTimer.current = setTimeout(() => setPtHint(false), 3000)
    }
    ptWas.current = passThrough
  }, [passThrough])
  // The button unmounts on collapse and goes inert in click-through; neither
  // sends a mouseleave or blur (Linux sends no mouseleave at all), so reset here.
  useEffect(() => {
    if (!expanded || passThrough) { setPtHover(false); setPtFocus(false) }
  }, [expanded, passThrough])
  const ptExplain = expanded && !passThrough && (ptHover || ptFocus)

  // Auto-collapse the expanded HUD after 8s of inactivity — but reset the
  // timer while the pointer is on the overlay so a reviewer reading the
  // topology chain / Reveal button doesn't get it yanked out from under
  // them (audit finding P1 #15). `interactive` flips true when the mouse
  // enters the overlay window (main-process tracker). An exposed IP holds it
  // open (§8) — never auto-collapse while the address is out.
  useEffect(() => {
    if (!expanded || interactive || pinned || markOpen || status?.ipSafety === 'exposed') return
    timerRef.current = setTimeout(() => collapse(), 8000)
    return () => { if (timerRef.current) clearTimeout(timerRef.current) }
  }, [expanded, interactive, pinned, markOpen, status?.ipSafety])

  // The window height follows the content through overlay:autosize, so expanding
  // is renderer state only.
  const collapse = (): void => setExpanded(false)
  // §8: while the address is exposed the details stay on screen, so the
  // collapse control does nothing then (and says why).
  const exposedNow = status?.ipSafety === 'exposed'
  const collapseBlocked = expanded && exposedNow
  const toggleExpand = (): void => { if (expanded && exposedNow) return; setExpanded(!expanded) }

  const openMarkForm = (): void => {
    markAtRef.current = Date.now()
    markBindRef.current = (window.redlog.overlay.beginMarker?.() ?? Promise.resolve(null)).catch(() => null)
    setMarkTitle(''); setMarkNotes(''); setMarkMore(false); setMarkFailed(false)
    setMarkOpen(true)
  }
  const closeMarkForm = (): void => {
    setMarkOpen(false)
    window.redlog.overlay.releaseFocus?.()
  }
  // A save in flight. The ref answers a second Enter in the same tick; the state
  // disables the button for the eye.
  const markSavingRef = useRef(false)
  const [markSaving, setMarkSaving] = useState(false)
  const saveMark = async (): Promise<void> => {
    if (markSavingRef.current) return
    markSavingRef.current = true
    setMarkSaving(true)
    try {
      await saveMarkOnce()
    } finally {
      markSavingRef.current = false
      setMarkSaving(false)
    }
  }
  const saveMarkOnce = async (): Promise<void> => {
    // A failed save keeps the form open with what was typed, and says so: it
    // must not look like a recorded marker.
    // The draft belongs to the project that was open when it was started.
    const bind = await markBindRef.current
    const r = await window.redlog.overlay.addMarker!({ title: markTitle, notes: markNotes, at: markAtRef.current, ...(bind ? { bind } : {}) }).catch(() => null)
    if (!r?.ok) { setMarkFailed(r?.reason === 'project-changed' ? 'project-changed' : 'failed'); return }
    setMarkFailed(false)
    setMarkOpen(false)
    setJustMarked(true)
    window.redlog.overlay.releaseFocus?.()
    if (markedTimerRef.current) clearTimeout(markedTimerRef.current)
    markedTimerRef.current = setTimeout(() => setJustMarked(false), 1400)
  }

  // Clamp scale to a sane band so a rogue config can't blow the HUD up beyond
  // useful. `autosize` picks up the new content height on every render so the
  // window still fits without clipping.
  const s = Math.max(0.75, Math.min(1.75, scale))
  // 11px is the HUD's text floor (UIUX-STANDARD §2 — the HUD is the one
  // exception to the app's 13px floor, because it has its own scale setting
  // and sits at arm's length). Sizes under the floor collapse onto it; the
  // hierarchy is carried by weight and colour instead.
  const HUD_MIN_PX = 11
  // fs = font-size scaler; fsIp = the external IP, with its optional emphasis.
  const fs = (n: number): number => Math.round(Math.max(n, HUD_MIN_PX) * s * 10) / 10
  const fsIp = (n: number): number => Math.round(n * s * (emphasizeIp ? 1.4 : 1) * 10) / 10
  // px() scales layout dimensions (padding, gap, separator sizes) with the
  // same factor. Without this the middle gap stays fixed while text shrinks —
  // small scale looks loose, large scale looks cramped.
  const px = (n: number): number => Math.round(n * s)

  const safety = shownIpSafety(status)
  const link = status?.link
  const linkText = linkLabel(link, t)
  const STATE = { safe: HUD.green, exposed: HUD.danger, unknown: HUD.amber }[safety]
  const LABEL = { safe: t('overlay.safeIp'), exposed: t('overlay.exposedIp'), unknown: t('overlay.ipUnknown') }[safety]
  const STATUS_TXT = { safe: t('ip.safeIp'), exposed: t('ip.exposedIp'), unknown: t('ip.unknownIp') }[safety]
  const exposed = safety === 'exposed'
  // The state colour of the corner marks and the relay accents.
  const FRAME = exposed ? HUD.danger : HUD.cyan
  // When EXPOSED, flash the frame as an unmissable alarm (opt-out in Settings).
  const alarm = exposed && flashExposed
  const frameRef = useRef<HTMLDivElement>(null)
  const [blink] = useState(createBlinkClock)
  useAlarmStep(blink, frameRef, alarm)
  const noDrag = { WebkitAppRegion: 'no-drag' } as React.CSSProperties
  const isMac = navigator.platform?.includes('Mac')
  const ptChord = isMac ? '⌘⇧P' : 'Ctrl+Shift+P'
  const markChord = isMac ? '⌘⇧M' : 'Ctrl+Shift+M'
  // RedLog lives in the menu bar on macOS and in the tray elsewhere.
  const placeKey = (key: string): string => isMac ? key : `${key}Tray`
  // What hovering or focusing the click-through button says: how to get out of
  // it, or, while the IP is exposed, that it is not to be had.
  const ptSays = status?.ipSafety === 'exposed' ? t('overlay.passThroughBlocked') : t(placeKey('overlay.passThroughHint'), { chord: ptChord })

  // The newest by time, not by position: nothing promises the list is ordered.
  const latestPivot = pivots.reduce<(typeof pivots)[number] | undefined>((a, p) => (!a || p.ts > a.ts ? p : a), undefined)
  // A state is a 3px vertical tick beside its word — the word carries it, the
  // tick only repeats it in colour.
  const tick = (c: string): React.CSSProperties => ({ width: px(3), height: px(14), background: c, flexShrink: 0 })
  const label: React.CSSProperties = { color: HUD.muted, marginRight: px(6), flexShrink: 0 }
  // Text-styled controls: no box, a hit area as tall as the old boxed buttons.
  const textBtn: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: px(6), minHeight: px(26), padding: 0,
    fontSize: fs(13), fontFamily: 'inherit', color: 'inherit', background: 'none', border: 0, cursor: 'pointer'
  }
  const on: React.CSSProperties = { color: HUD.text, textDecoration: 'underline', textDecorationColor: FRAME, textUnderlineOffset: px(4) }
  const kbd: React.CSSProperties = { fontFamily: HUD_FONT.mono, fontSize: fs(13), color: HUD.muted }
  // The expand / hide glyphs: never smaller than the 18×16 boxes they replace.
  const iconBtn: React.CSSProperties = {
    ...textBtn, justifyContent: 'center', width: Math.max(18, px(22)), height: Math.max(18, px(24)), minHeight: 0,
    color: HUD.muted
  }
  const note: React.CSSProperties = { fontFamily: HUD_FONT.ui, fontSize: fs(13), margin: `${px(4)}px 0 0` }
  // The relay read-failure line, with its retry. A render helper, not a component.
  const pivotError = (text: string): JSX.Element => (
    <p data-testid="hud-pivot-error" style={{ ...note, color: HUD.amber, marginTop: px(10), display: 'flex', alignItems: 'center', gap: px(8) }}>
      <span>⚠ {text}</span>
      <button type="button" className="hudBtn" data-testid="hud-pivot-retry" onClick={pivotRead.retry} aria-label={t('common.retry')} title={t('common.retry')} style={{ ...noDrag, ...iconBtn, color: HUD.amber, flex: 'none' }}>↻</button>
    </p>
  )

  // Pass-through dimming — applied to individual "chrome" children instead
  // of the outer wrapper. CSS opacity on a parent forces every descendant
  // to composite at the reduced alpha, so children can never opt back to
  // opacity 1. Instead we sprinkle `...dimStyle` on non-critical rows and
  // leave the external IP row untouched, so the whole point of the HUD
  // (the IP) stays fully readable regardless of pass-through state.
  const dimStyle: React.CSSProperties = passThrough ? { opacity: passThroughOpacity } : {}
  return (
    <div
      onMouseEnter={() => window.redlog.overlay.mouseEnter!()}
      onMouseLeave={() => window.redlog.overlay.mouseLeave!()}
      style={{ width: '100%', height: '100%', padding: 3, WebkitAppRegion: 'drag', cursor: interactive ? 'grab' : 'default' } as React.CSSProperties}
    >
      {/* frame: the hairline border; the corner marks sit on it */}
      <div
        ref={frameRef}
        data-testid="hud-frame"
        data-state={safety}
        data-pass-through={passThrough || undefined}
        data-alarm={alarm ? 'rest' : undefined}
        style={{
          // Its own stacking context: the alarm's tint sits at z-index -1,
          // over this background and border and under everything else.
          position: 'relative', height: '100%', isolation: 'isolate',
          background: exposed ? HUD.panelExposed : HUD.panel,
          border: `1px solid ${exposed ? HUD.borderExposed : HUD.border}`,
          opacity: interactive ? 1 : 0.94, transition: 'opacity 0.15s',
          color: HUD.text, fontFamily: HUD_FONT.mono, fontVariantNumeric: 'tabular-nums', lineHeight: 1.4
        }}
      >
        {/* The alarm's peak, drawn once on a layer of its own: the tinted panel
            and the frame in the danger colour. A step of the alarm changes
            this layer's opacity and nothing is painted again. Changing the
            frame's own colours rasterised the whole panel, text included, on
            every step (#37). */}
        {alarm && <span aria-hidden="true" data-testid="hud-alarm-tint" className="hudAlarmTint" style={{ position: 'absolute', inset: -1, zIndex: -1, background: HUD.alarm, border: `1px solid ${HUD.danger}`, willChange: 'opacity', pointerEvents: 'none' }} />}
        {/* panel */}
        <div
          style={{
            position: 'relative', height: '100%', overflow: 'hidden',
            // Vertically centre the measured content: the window autosizes to
            // content + fixed chrome, and with the content anchored to the top
            // that chrome all fell below it (the HUD read "偏上"). Centring
            // splits it evenly.
            //
            // Expanded, the content is pinned to the same 5px top offset
            // instead (hudWindowHeight's chrome less the 3px root padding and
            // 1px frame, halved — where centring puts it at rest). A line that
            // appears under the pointer (the click-through explanation) makes
            // the content taller than the window until main resizes it;
            // centred, everything would move up by half the difference, the
            // button would leave the pointer, the line would go, and it would
            // loop. Top-aligned, a height change moves nothing above it.
            display: 'flex', flexDirection: 'column',
            justifyContent: expanded ? 'flex-start' : 'center', paddingTop: expanded ? 5 : 0
          }}
        >
          {/* measured content — window auto-sizes to this */}
          <div ref={contentRef} data-testid="hud-content">
          {/* compact bar: recording → hairline → IP state → external IP
              (largest; any relay capsule beneath it) → internal IP and network
              right-aligned. The expand / hide pair sits over the reserved right
              padding (see the cluster at the end of the panel). */}
          <div data-testid="hud-bar" style={{ display: 'flex', alignItems: 'center', gap: px(10), padding: `${px(8)}px ${px(58)}px ${px(8)}px ${px(12)}px`, minHeight: px(BAR_MIN_H), fontSize: fs(13), lineHeight: 1.2, overflow: 'hidden' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: px(6), flexShrink: 0, ...dimStyle }}>
              <HudTick clock={blink} active={recording === true} dimOpacity={0.15} style={tick(recording ? HUD.red : HUD.rule)} />
              <span data-testid="hud-rec" style={{ fontWeight: 600, color: recording ? HUD.recText : HUD.muted }}>{recording === null ? t('overlay.recUnknown') : recording ? t('overlay.rec') : t('overlay.paused')}</span>
            </span>
            <span aria-hidden="true" style={{ width: 1, height: px(20), background: HUD.rule, flexShrink: 0, ...dimStyle }} />
            <span style={{ display: 'flex', alignItems: 'center', gap: px(6), flexShrink: 0, ...dimStyle }}>
              <HudTick clock={blink} active={exposed} dimOpacity={0.35} style={tick(STATE)} />
              <span data-testid="hud-ip-state" style={{ color: STATE, fontWeight: 600 }}>{status ? LABEL : '···'}</span>
            </span>
            {/* external IP + relay capsule (left column). The two columns split
                the room by flex basis, not by shrink weights: weights are scaled
                by basis, so any weight on this column takes a sliver of the
                overflow and a sliver is enough to ellipsize the IP. Instead this
                column asks for its full width (`0 1 auto`) and the internal one
                asks for none (`1 1 0`) and grows into what is left — so the
                internal column gives way entirely first, and when even this
                column does not fit, it is the only one that shrinks and it
                ellipsizes inside the bar rather than sliding under ▼ ✕. */}
            <span data-testid="hud-ext" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: px(3), flex: '0 1 auto', minWidth: 0, overflow: 'hidden' }}>
              <span style={{ display: 'flex', alignItems: 'baseline', maxWidth: '100%' }}>
                <span style={label}>{t('overlay.ext')}</span>
                <span data-testid="hud-ext-ip" title={status?.externalIP ?? undefined} style={{ color: HUD.ip, fontWeight: 600, letterSpacing: '0.02em', whiteSpace: 'nowrap', fontSize: fsIp(20), overflow: 'hidden', textOverflow: 'ellipsis' }}>{status?.externalIP ?? '—'}</span>
              </span>
              {latestPivot && (
                <span
                  data-testid="hud-pivot-latest"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: px(6), padding: `1px ${px(8)}px`, maxWidth: '100%', fontSize: fs(13), color: HUD.pivot, border: `1px solid ${FRAME}`, clipPath: 'polygon(5px 0,100% 0,100% calc(100% - 5px),calc(100% - 5px) 100%,0 100%,0 5px)' }}
                  title={pivots.map((p) => `${p.tool} ${p.via}${p.route ? ` (${p.route})` : ''}`).join('\n')}
                >
                  <ArrowLeftRight aria-hidden size={fs(13)} strokeWidth={1.5} style={{ color: FRAME, flexShrink: 0 }} />
                  <span style={{ maxWidth: px(120), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{latestPivot.via}</span>
                  {pivots.length > 1 && <span style={{ color: FRAME, fontWeight: 700 }}>+{pivots.length - 1}</span>}
                </span>
              )}
            </span>
            {/* internal IP + network name (right column) */}
            {/* Full values are on hover (title) — the expanded block no longer
                repeats them (owner, 2026-11-18). */}
            <span data-testid="hud-int" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: px(3), flex: '1 1 0', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', ...dimStyle }}>
              <span style={{ display: 'flex', alignItems: 'baseline', maxWidth: '100%' }}>
                <span style={label}>{t('overlay.int')}</span>
                <span data-testid="hud-int-ip" title={status?.internalIP ?? undefined} style={{ color: HUD.internal, overflow: 'hidden', textOverflow: 'ellipsis' }}>{status?.internalIP ?? '—'}</span>
              </span>
              {linkText && (
                <span style={{ display: 'flex', alignItems: 'baseline', maxWidth: '100%', minWidth: 0, color: HUD.link }}>
                  {link?.type === 'wifi'
                    ? <Wifi aria-hidden size={fs(13)} strokeWidth={1.5} style={{ marginRight: px(6), flexShrink: 0, alignSelf: 'center' }} />
                    : <span style={label}>{t('overlay.net')}</span>}
                  <span data-testid="hud-link" title={linkText} style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{linkText}</span>
                </span>
              )}
            </span>
          </div>

          {/* expanded — fixed order: key/value → relay nodes → warning →
              marker form → actions (§8) */}
          {expanded && (
            <div style={{ padding: `${px(2)}px ${px(14)}px ${px(14)}px`, fontSize: fs(13), ...dimStyle }}>
              {/* Status and last check only. The addresses and the network are in
                  the bar directly above, each with its full value on hover
                  (owner, 2026-11-18: 「兩列都拿掉，滑過看完整值」). The label column
                  scales with the text (v0.11.1: a fixed column wrapped "Last
                  check" at scale 1.25+). */}
              <div data-testid="hud-kv" style={{ display: 'grid', gridTemplateColumns: `${px(96)}px 1fr`, rowGap: px(4), alignItems: 'baseline' }}>
                <span style={{ color: HUD.muted }}>{t('overlay.status')}</span>
                <span style={{ color: STATE, fontWeight: 600 }}>{STATUS_TXT}</span>
                <span style={{ color: HUD.muted }}>{t('overlay.lastCheck')}</span>
                <span style={{ color: HUD.value }}>{status?.lastCheck ? formatTime(status.lastCheck, { seconds: true }) : '—'}</span>
              </div>

              {/* Relay nodes seen in commands, listed — not drawn as a route. The
                  heading names the source; the list draws no arrows, no chain and
                  no tunnel health, which is what keeps it from claiming more
                  (UX-005). A failed read says so instead of looking like "none":
                  with no list it stands alone; with the last list kept it sits
                  under the heading, so "could not read" has its object, and only
                  the rows dim. */}
              {pivotRead.status === 'error' && listedPivots.length === 0 && pivotError(t('pivot.readFailed'))}
              {listedPivots.length > 0 && (
                <div data-testid="hud-pivot-nodes" data-stale={pivotRead.status === 'error' || undefined}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: px(8), margin: `${px(12)}px 0 ${px(6)}px`, color: HUD.section }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: px(6) }}><ArrowLeftRight aria-hidden size={fs(13)} strokeWidth={1.5} />{t('pivot.detected', { count: listedPivots.length })}</span>
                    <span aria-hidden="true" style={{ flex: 1, height: 1, background: HUD.sectionRule }} />
                  </div>
                  {pivotRead.status === 'error' && pivotError(t('overlay.relayReadFailedStale', { count: listedPivots.length }))}
                  <div style={pivotRead.status === 'error' ? { opacity: 0.55, marginTop: px(6) } : undefined}>
                    {listedPivots.map((p) => {
                      // Read the clock once: two reads can fall either side of a second,
                      // and the tooltip then says a different age from the one on screen.
                      const age = formatFreshness(p.ts, t)
                      const seen = t('pivot.lastSeen', { when: age })
                      return (
                        <div key={p.via + p.tool + p.ts} style={{ display: 'grid', gridTemplateColumns: `${px(80)}px minmax(0, 1fr) auto`, columnGap: px(10), padding: `${px(4)}px ${px(8)}px`, marginBottom: px(4), borderLeft: `2px solid ${FRAME}`, background: HUD.nodeBg }}>
                          <span style={{ color: HUD.muted, overflowWrap: 'anywhere' }}>{p.tool}</span>
                          <span style={{ color: HUD.value, fontWeight: 600, overflowWrap: 'anywhere' }}>{p.via}</span>
                          {/* The age alone on screen; "last seen" is read out
                              (an aria-label on a role-less span is not) and is
                              the pointer's tooltip. */}
                          <span style={{ color: HUD.muted }} title={seen}>
                            <span style={SR_ONLY}>{seen}</span>
                            <span aria-hidden="true">{age}</span>
                          </span>
                          {p.route && (
                            <span style={{ gridColumn: '2 / -1', overflowWrap: 'anywhere' }}>
                              <span style={label}>{t('overlay.relayRoute')}</span>
                              <span style={{ color: HUD.internal }}>{p.route}</span>
                            </span>
                          )}
                          {p.end === 'background' && (
                            <span data-testid="hud-pivot-end-background" style={{ gridColumn: '2 / -1', color: HUD.muted, overflowWrap: 'anywhere' }}>{t('timeline.tunnel.endBackground')}</span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* warning line: an unclassified IP, or the IP read's own error */}
              {safety === 'unknown' && (
                <p style={{ ...note, color: HUD.amber, marginTop: px(10) }}>ⓘ {t('overlay.unknownHint', { page: t('settings.pageNetwork') })}</p>
              )}
              {status?.error && <p style={{ ...note, color: HUD.amber, marginTop: px(10) }}>{status.error}</p>}

              {/* One way to add a marker. The click opens a small form here in
                  the HUD: the time is the click's, the title is optional, Enter
                  or "Save marker" finishes, Esc cancels, and "More" adds notes.
                  The global shortcut opens the full dialog. */}
              {showMark && markOpen && (
                <form
                  data-testid="hud-marker-form"
                  className="hudForm"
                  style={{ ...noDrag, marginTop: px(10), padding: `${px(4)}px ${px(10)}px`, border: `1px solid ${HUD.border}` }}
                  onSubmit={(e) => { e.preventDefault(); void saveMark() }}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); closeMarkForm() } }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: px(8) }}>
                    <span aria-hidden="true" style={{ color: HUD.red }}>⚑</span>
                    <input
                      data-testid="hud-marker-title"
                      autoFocus
                      value={markTitle}
                      onChange={(e) => setMarkTitle(e.target.value)}
                      placeholder={t('overlay.markTitlePlaceholder')}
                      aria-label={t('overlay.markTitlePlaceholder')}
                      style={{ flex: 1, minWidth: 0, height: px(26), padding: 0, fontSize: fs(12), color: HUD.text, caretColor: HUD.red, background: 'transparent', border: 0, outline: 'none', fontFamily: 'inherit' }}
                    />
                  </div>
                  {markMore && (
                    <textarea
                      data-testid="hud-marker-notes"
                      value={markNotes}
                      onChange={(e) => setMarkNotes(e.target.value)}
                      placeholder={t('overlay.markNotesPlaceholder')}
                      aria-label={t('overlay.markNotesPlaceholder')}
                      rows={3}
                      style={{ display: 'block', width: '100%', padding: `${px(4)}px 0`, fontSize: fs(12), color: HUD.text, caretColor: HUD.red, background: 'transparent', border: 0, borderTop: `1px solid ${HUD.border}`, outline: 'none', resize: 'none', fontFamily: 'inherit' }}
                    />
                  )}
                  {markFailed && (
                    <p role="alert" data-testid="hud-marker-failed" style={{ ...note, color: HUD.red }}>{`✕ ${markFailed === 'project-changed' ? t('overlay.markProjectChanged') : t('overlay.markFailed')}`}</p>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: px(8), color: HUD.muted }}>
                    {!markMore && (
                      <button type="button" className="hudBtn" data-testid="hud-marker-more" onClick={() => setMarkMore(true)} style={textBtn}>
                        {t('overlay.markMore')} <span aria-hidden="true">›</span>
                      </button>
                    )}
                    <span style={{ flex: 1 }} />
                    <button type="submit" className="hudBtn" data-testid="hud-marker-save" disabled={markSaving} style={{ ...textBtn, color: HUD.action, opacity: markSaving ? 0.5 : 1, cursor: markSaving ? 'default' : 'pointer' }}>
                      {t('overlay.markSave')} <kbd style={kbd}>{KEYCAP.enter}</kbd>
                    </button>
                    <span aria-hidden="true">·</span>
                    <button type="button" className="hudBtn" data-testid="hud-marker-cancel" onClick={closeMarkForm} style={textBtn}>
                      {t('common.cancel')} <kbd style={kbd}>{KEYCAP.esc}</kbd>
                    </button>
                  </div>
                </form>
              )}

              {/* The action row: a quiet line of words, not boxes. */}
              <div style={{ ...noDrag, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: `0 ${px(16)}px`, marginTop: px(12), paddingTop: px(4), borderTop: `1px solid ${HUD.border}`, color: HUD.action }}>
                {showMark && !markOpen && (
                  <button
                    type="button"
                    className="hudBtn"
                    data-testid="hud-add-marker"
                    onClick={openMarkForm}
                    style={{ ...textBtn, ...(justMarked ? { color: HUD.green } : {}) }}
                    title={t('overlay.addMarkerHint')}
                  >
                    {justMarked ? `✓ ${t('overlay.marked')}` : t('overlay.addMarker')}
                    {!justMarked && <kbd style={kbd}>{markChord}</kbd>}
                  </button>
                )}
                {/* Pass-through (§8): the way IN to ghost mode. Once on, the HUD
                    is click-through so this button cannot turn it off; the way
                    back is the shortcut or the menu bar (both wired in main),
                    so the tooltip and the line below name it BEFORE it is
                    pressed — the line appears under the row while the button is
                    hovered or focused (owner, 2026-11-18: not always on). The
                    chord only releases, so it is not shown as this button's
                    shortcut. */}
                <button
                  type="button"
                  className="hudBtn"
                  data-testid="hud-pass-through"
                  // Main refuses click-through while the IP is exposed (§8). The
                  // button used to look as it always does and do nothing; it
                  // says so instead, as the collapse button beside it does.
                  aria-disabled={exposedNow ? true : undefined}
                  onClick={() => { if (!exposedNow) void window.redlog.overlay.setPassThrough!(true) }}
                  onMouseEnter={() => { if (!passThrough) setPtHover(true) }}
                  onMouseLeave={() => setPtHover(false)}
                  onFocus={() => { if (!passThrough) setPtFocus(true) }}
                  onBlur={() => setPtFocus(false)}
                  aria-describedby={ptExplain ? 'hud-pt-explain' : 'hud-pt-desc'}
                  style={{ ...textBtn, ...(exposedNow ? BLOCKED : {}) }}
                >
                  {t('overlay.passThrough')}
                </button>
                {/* The same explanation for assistive tech while the line is not
                    on screen; no `title`, which would say it a second time. */}
                {!ptExplain && <span id="hud-pt-desc" style={SR_ONLY}>{ptSays}</span>}
                {/* Keep expanded: controls the 8s auto-collapse. The box glyph
                    carries the state in words, not only the underline. */}
                <button
                  type="button"
                  className="hudBtn"
                  data-testid="hud-keep-open"
                  // Exposure holds the details open whatever this says.
                  aria-disabled={exposedNow ? true : undefined}
                  onClick={() => { if (!exposedNow) setPinned((p) => !p) }}
                  style={{ ...textBtn, ...(pinned ? on : {}), ...(exposedNow ? BLOCKED : {}) }}
                  title={exposedNow ? t('overlay.collapseBlocked') : pinned ? t('overlay.keepOpenOnHint') : t('overlay.keepOpenOffHint')}
                  aria-pressed={pinned}
                >
                  {pinned ? '☑' : '☐'} {t('overlay.keepOpen')}
                </button>
              </div>
              {ptExplain && (
                <p id="hud-pt-explain" data-testid="hud-pass-through-hint" style={{ ...noDrag, ...note, color: HUD.muted }}>
                  {ptSays}
                </p>
              )}
            </div>
          )}
          </div>

          {/* buttons (bar, right end): expand + hide only.

              Rendered LAST inside the panel, and it has to stay last. Chromium
              inherits `-webkit-app-region`, so every descendant of the dragging
              root declares `drag` too, and Electron replays those rects in tree
              order — union for drag, difference for no-drag. A `drag` rect that
              comes after this cluster and overlaps it hands the area back to the
              window, and the compact bar (full width, the button row's own row)
              did exactly that: WM_NCHITTEST over ✕ answered HTCAPTION, so every
              click started a window drag and the HUD could only be moved.
              Playwright cannot see this — CDP clicks are delivered straight to
              the renderer, below the hit test — so the guard is the region-order
              test in renderer-smoke.

              Placed over the bar's reserved right padding, centred on its
              minimum height (the content starts 5px down: hudWindowHeight's
              chrome less the 3px root padding and 1px frame, split in two). */}
          <div style={{ position: 'absolute', top: 5 + Math.round((px(BAR_MIN_H) - Math.max(18, px(24))) / 2), right: px(8), display: 'flex', alignItems: 'center', gap: px(2), ...noDrag, ...dimStyle }}>
            {/* Real <button>s, not onClick divs: keyboard-reachable and
                announced as controls (§21 — icon-only controls must be
                focusable; the focus ring is the .hudBtn rule below). */}
            <button data-testid="hud-expand" type="button" aria-disabled={collapseBlocked ? true : undefined} className="hudBtn" onClick={toggleExpand} style={{ ...iconBtn, ...(collapseBlocked ? { opacity: 0.45, cursor: 'default' } : {}) }} title={expanded ? (exposedNow ? t('overlay.collapseBlocked') : t('overlay.collapse')) : t('overlay.expand')} aria-label={expanded ? t('overlay.collapse') : t('overlay.expand')}>{expanded ? '▲' : '▼'}</button>
            <button data-testid="hud-hide" type="button" className="hudBtn" onClick={() => window.redlog.overlay.hide()} style={iconBtn} title={t(placeKey('overlay.hide'))} aria-label={t(placeKey('overlay.hide'))}>✕</button>
          </div>
        </div>

        {/* §8 pass-through hint — opaque and outside the dimmed chrome so it
            stays readable exactly when everything else has just gone ghost.
            Auto-hides after 3s (ptHint effect). */}
        {ptHint && (
          <div style={{ position: 'absolute', left: 0, right: 0, bottom: px(6), display: 'flex', justifyContent: 'center', pointerEvents: 'none', zIndex: 30, ...noDrag }}>
            <span data-testid="hud-pass-through-active" style={{ padding: `${px(2)}px ${px(10)}px`, fontFamily: HUD_FONT.ui, fontSize: fs(11), color: HUD.text, background: HUD.panelSolid, border: `1px solid ${HUD.cyan}` }}>
              {t(placeKey('overlay.passThroughActive'), { chord: ptChord })}
            </span>
          </div>
        )}

        {/* What the alarm's dim half shows where the corner marks are: the
            same marks in the exposed frame's colour, under the real ones. */}
        {alarm && CORNERS.map((pos, i) => (
          <span key={`dim-${i}`} aria-hidden="true" data-testid="hud-corner-dim" style={{ position: 'absolute', width: 10, height: 10, borderStyle: passThrough ? 'dashed' : 'solid', borderColor: HUD.borderExposed, pointerEvents: 'none', ...noDrag, ...pos }} />
        ))}
        {/* corner marks: the state colour; dashed while click-through is on.
            Under the alarm each is a layer, hidden for the dim half. */}
        {CORNERS.map((pos, i) => (
          <span key={i} aria-hidden="true" data-testid="hud-corner" className="hudMark" style={{ position: 'absolute', width: 10, height: 10, borderStyle: passThrough ? 'dashed' : 'solid', borderColor: FRAME, pointerEvents: 'none', willChange: alarm ? 'opacity' : undefined, ...noDrag, ...pos }} />
        ))}

        <style>{`
          /* §21: every HUD control shows a focus ring. The controls are bare
             text, so the ring is an outline in the frame colour. */
          .hudBtn:focus-visible { outline: 2px solid ${hexA(HUD.cyan, 0.8)}; outline-offset: 1px; }
          .hudBtn:not([aria-disabled]):not(:disabled):hover { color: ${HUD.text} !important; }
          .hudForm:focus-within { border-color: ${hexA(HUD.cyan, 0.6)} !important; }
          .hudForm input::placeholder, .hudForm textarea::placeholder { color: ${HUD.muted}; }
          /* Exposed + "flash" pref: the blink clock sets data-alarm to "peak"
             and "dim" in turn. Peak shows the tint layer: the tinted panel and
             the frame in the danger colour. Dim hides the corner marks, which
             leaves the marks in the frame's own colour under them, so the
             marks flash with it. Both are opacity on layers that are already
             drawn. "rest" (the clock off) has no rule: the tint stays hidden
             and the marks stay shown, which is the steady exposed panel. */
          .hudAlarmTint { opacity: 0; }
          [data-alarm="peak"] > .hudAlarmTint { opacity: 1; }
          [data-alarm="dim"] > .hudMark { opacity: 0; }
        `}</style>
      </div>
    </div>
  )
}
