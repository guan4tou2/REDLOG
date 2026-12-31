import type { ContentAnchor } from '../../core/content-contract'
import { useState, useEffect, useLayoutEffect, useRef, useCallback, lazy, Suspense } from 'react'
import { flushSync } from 'react-dom'
import { ShellStatus, TopBar } from './components/shell/TopBar'
import { ProjectSwitcher } from './components/shell/ProjectSwitcher'
import { ContextRow } from './components/shell/ViewNav'
import { ShellBanner } from './components/shell/IpStatus'
import { InspectorColumn } from './components/shell/Inspector'
import { BottomDock } from './components/shell/BottomDock'
import { isProjectReadOnly, openTerminalDrawer, setProjectReadOnly, useShell } from './lib/shellStore'
import { Wordmark } from './components/Wordmark'
import StatusBar from './components/StatusBar'
import TimelinePanel, { type TimelineFilterRequest } from './components/Timeline'
import EventMarker, { type MarkerDraft } from './components/EventMarker'
import type { MarkEventAnchor } from './lib/markAnchor'
import ProjectPicker, { type PickerPosition } from './components/ProjectPicker'
import { ProjectStorageStatus } from './components/ProjectStorageStatus'
import { TargetsView } from './components/targets/TargetsView'
import { TARGETS_VIEW_IDS, isTargetsView } from './lib/targetsRoute'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ToastContainer } from './components/Toast'
import { CommandPalette } from './components/CommandPalette'
import { EvidenceDropOverlay, draggedFileCount } from './components/EvidenceDropOverlay'
import { ShortcutsHelpModal, pageShortcutGroups } from './components/ShortcutsHelpModal'
import RecordingWorkspace from './components/RecordingWorkspace'
import { Day0Feed } from './components/Day0Feed'
import { reopenDay0, useDay0Choices } from './lib/day0Store'
import { ConfirmDialogContainer } from './components/ConfirmDialog'
import { toast } from './components/Toast'
import { installRejectionToast } from './lib/unhandledRejection'
import { BundleViewProvider, InBundleView } from './lib/bundleView'
import { BundleViewBanner, GateBreachedBanner, TargetsNotInView } from './components/BundleViewBanner'

// Heavy views loaded lazily — keeps the initial bundle small.
// These are lazy so the first paint does not carry xterm and the settings
// tree. The fallback used to be `null` on the premise that "Electron-local
// loads are instant" — true of a packaged build reading a bundled chunk, and
// false in dev, where Vite transforms each module on demand. `null` means the
// pane renders nothing while it waits, which against a #121214 window is a
// black screen with no explanation.
const TerminalView = lazy(() => import('./components/TerminalView'))
const HttpHistoryPanel = lazy(() => import('./components/HttpHistoryPanel').then(m => ({ default: m.HttpHistoryPanel })))
// How long an open waits for visibility.signals() before it lands on the dashboard.
const LANDING_HOLD_MS = 2000

import { useI18n } from './i18n'
import type { SidebarViewId } from './lib/sidebarOrder'
import { parseTarget, settingsTarget } from './lib/navigation'
import { useDisplayZone } from './lib/time'
import { noteOpenProject } from './lib/verifyResultCache'
import type { SettingsPage } from './components/Settings'
import { SettingsSheet } from './components/settings/SettingsSheet'
import { isMac } from './lib/platform'
import { FilterProvider } from './lib/FilterContext'
import { onRunInTerminal, onNewTerminalTab } from './lib/terminalRunner'
import { leaveProject } from './lib/pendingSaves'
import { confirmLeaveProject } from './lib/leaveProject'
import { addDroppedWithFeedback } from './lib/addArtifacts'
import { ScopeBurstBar } from './components/ScopeBurstBar'
import { keepOnJump, keptView, restoreScroll, type KeptOrigin } from './lib/keptOrigin'
import { currentTrail, trailTo, trailToActivity, trailToTimeline, type Trail } from './lib/returnTrail'
import { ReturnTrail } from './components/ReturnTrail'

// Extracted components
import { DashboardView } from './components/DashboardView'

// Extracted hooks
import { useVisibility } from './hooks/useVisibility'
import { useAppShortcuts } from './hooks/useAppShortcuts'
import { loadPins, resetPins } from './lib/pinBasket'

type View = SidebarViewId | 'settings'


/** What a pane shows while its chunk arrives. Deliberately dim and still: it
 *  is a few hundred milliseconds in a packaged build, and a spinner that
 *  flashes is worse than a surface that is simply not filled in yet. */
function PaneLoading(): JSX.Element {
  return <div className="h-full w-full bg-redlog-surface/30" aria-hidden />
}

/** ⌘7, ⌃` and a page's link to the terminal. An archived project spawns no
 *  shell (UI v2 §10.2): it says why rather than doing nothing. */
function openTerminalOrSayWhy(t: (key: string) => string): void {
  if (isProjectReadOnly()) { toast(t('shell.readOnlyBlocked'), 'info'); return }
  openTerminalDrawer()
}

export default function App(): JSX.Element {
  const [project, setProject] = useState<{ id: string; name: string; readOnly?: boolean } | null>(null)
  const pickerPosition = useRef<PickerPosition | null>(null)
  // `project.active()` is an IPC round trip. Until it answers, `project` is
  // null, which used to render the picker and then replace it with the restored
  // project — a flash of the project list on every launch for anyone who had
  // one open. Hold the mark until the answer is in (#542 startup).
  const [restoring, setRestoring] = useState(true)
  const [view, setView] = useState<View>('dashboard')
  // Before any page reads the verification cache: whose record is open now.
  noteOpenProject(project?.id ?? null)

  // A setup command sent from Settings needs the terminal on screen to
  // receive it. The command itself is held by lib/terminalRunner until the
  // view mounts, so this only has to do the navigating.
  // UI v2: the terminal is a drawer under the views, not a view (§28.5).
  useEffect(() => onRunInTerminal(openTerminalDrawer), [])
  useEffect(() => onNewTerminalTab(openTerminalDrawer), [])
  // Event to focus when the Timeline opens (set by a jump); cleared by every
  // page move (`navigate`) so a normal Timeline visit scrolls to "now".
  const [focusEvent, setFocusEvent] = useState<{ id: string; ts: number } | null>(null)
  // The steps a jump took — origin › Timeline › Activity at most — so the
  // operator can go back to the target, finding or search they were reading
  // (UI/UX audit F19, §7). Built only by the jumps below; see lib/returnTrail.ts.
  const [trail, setTrail] = useState<Trail>([])
  // The page the trail started from, kept mounted and hidden for as long as the
  // trail lasts (#692; lib/keptOrigin.ts).
  const [kept, setKept] = useState<KeptOrigin | null>(null)
  const originRoots = useRef<Partial<Record<View, HTMLDivElement | null>>>({})
  const returning = useRef<KeptOrigin | null>(null)
  // A target picked on the Targets page is the shared filter's (spec 038),
  // set there and shown as the FilterBar chip on every view that honours it.
  const [showMarker, setShowMarker] = useState(false)
  // Typed into the mark dialog and left with Escape; lasts for the open project.
  const [markerDraft, setMarkerDraft] = useState<MarkerDraft | null>(null)
  useEffect(() => { setMarkerDraft(null) }, [project?.id])
  // The row selected on the page shown, reported by that page: the mark row
  // cites it. Each page reports null when its selection goes.
  const [activitySelection, setActivitySelection] = useState<MarkEventAnchor | null>(null)
  const [timelineSelection, setTimelineSelection] = useState<MarkEventAnchor | null>(null)
  const [contentAnchor,setContentAnchor]=useState<ContentAnchor|undefined>()
  const [workspaceProject,setWorkspaceProject]=useState<string|null>(null)
  useEffect(()=>{
    setWorkspaceProject(previous=>view==='search' ? project?.id??null : previous===project?.id ? previous : null)
  },[view,project?.id])
  // The Timeline, once visited in a project, stays mounted and hidden: coming
  // back is the same rows, scroll, zoom, filter and selection, with no reload.
  // A jump into it from another page (below) opens a new one, as it always did.
  const [timelineProject,setTimelineProject]=useState<string|null>(null)
  useEffect(()=>{
    setTimelineProject(previous=>view==='timeline' ? project?.id??null : previous===project?.id ? previous : null)
  },[view,project?.id])
  const [timelineArrival,setTimelineArrival]=useState(0)
  // Settings is where the zone is chosen; the Timeline prints its times when it
  // renders, so a zone changed while it was hidden opens it again.
  const displayZone=useDisplayZone()
  useEffect(()=>{
    const open=(event:Event):void=>{setContentAnchor((event as CustomEvent<ContentAnchor>).detail);setShowMarker(true)}
    // The palette's "Add marker" (B5): the same dialog, with nothing preselected.
    const plain=():void=>{setContentAnchor(undefined);setShowMarker(true)}
    window.addEventListener('redlog:mark-content',open)
    window.addEventListener('redlog:open-marker',plain)
    return ()=>{window.removeEventListener('redlog:mark-content',open);window.removeEventListener('redlog:open-marker',plain)}
  },[])
  // Feeds the export menu's "N events · about X" line. Refreshed on view
  // changes rather than per event — the preview exists to catch "I meant the
  // slice, not all 28,000", and that answer does not move by one.
  const [exportableCount, setExportableCount] = useState(0)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const toggleShortcuts = useCallback(() => setShortcutsOpen((v) => !v), [])
  const [recordingOn, setRecordingOn] = useState<boolean | null>(null)
  const [markerAtTs, setMarkerAtTs] = useState<number | undefined>(undefined)
  const [markerHeldFrame, setMarkerHeldFrame] = useState<string | undefined>(undefined)
  // Files over the window: how many, when the drag says (Chromium lists the
  // items during dragover, not their names); 0 when it does not. False when
  // nothing is being dragged.
  const [dropping, setDropping] = useState<number | false>(false)
  // The Settings group a link asked for; see lib/navigation.ts. Settings is a
  // sheet over the view (UI v2 spec §3.3f): opening it moves no view.
  const [settingsRequest, setSettingsRequest] = useState<{ page: SettingsPage; scopeCandidate?: string; sourceId?: string } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const openSettings = useCallback((page?: SettingsPage, scopeCandidate?: string, sourceId?: string): void => {
    setSettingsRequest(page ? { page, scopeCandidate, sourceId } : null)
    setSettingsOpen(true)
  }, [])
  // A sheet left open belongs to the project it was opened in.
  useEffect(() => { setSettingsOpen(false) }, [project?.id])
  const { t } = useI18n()
  // Read by the stable callbacks below, which keep no deps.
  const tRef = useRef(t)
  tRef.current = t
  // Installed here rather than in main.tsx: the toast needs `t` and this
  // component's ToastContainer. The overlay has no toast surface, so there an
  // unhandled rejection stays a devtools log.
  useEffect(() => installRejectionToast(() => t('common.unexpectedError'), () => t('bundleView.notInView')), [t])

  // What the first launch after an update found, said once. It is taken (and so
  // cleared) in main; asked at mount for an outcome that was ready before this
  // window was, and again when main says one just became ready.
  useEffect(() => {
    const say = (): void => {
      void window.redlog.app.takeUpdateOutcome().then((outcome) => {
        if (!outcome) return
        if (outcome.kind === 'completed') toast(t('update.outcome.completed', { version: outcome.actualVersion }), 'success')
        else toast(t('update.outcome.notApplied', { version: outcome.actualVersion }), { type: 'warning', why: t('update.outcome.notAppliedWhy', { expected: outcome.toVersion }) })
      }).catch(() => {})
    }
    say()
    return window.redlog.app.onUpdateOutcomeReady(say)
  }, [])

  // Every page move — the top bar's views, ⌘-number, the palette's pages — goes through
  // here, so a target that names a Settings page opens that page. It ends the
  // way back; a link inside a page goes through `jump` below instead.
  const [readingRequest, setReadingRequest] = useState<{ mode: 'io' | 'ai'; at: number } | null>(null)
  const [kindRequest, setKindRequest] = useState<{ agentType: string; at: number } | null>(null)
  const navigate = useCallback((target: string): void => {
    const { view: next, settingsPage, scopeCandidate, sourceId } = parseTarget(target)
    // The terminal and Settings open over the page on screen; nothing else moves.
    if (next === 'terminal') { openTerminalOrSayWhy(tRef.current); return }
    if (next === 'settings') { openSettings(settingsPage, scopeCandidate, sourceId); return }
    // A page move names no event: one left over from an earlier jump would be an
    // arrival for a Timeline opened or re-created later.
    setFocusEvent(null)
    setTrail([])
    setKept(null)
    setReadingRequest(next === 'transcript' ? { mode: 'io', at: Date.now() } : null)
    setKindRequest(null)
    setView((next === 'transcript' ? 'search' : next) as View)
  }, [openSettings])
  // A count on the Evidence page opens Activity with that source chosen. The
  // filter lives below FilterProvider, so RecordingWorkspace applies the request.
  const openActivityKind = useCallback((agentType: string): void => {
    navigate('search')
    setKindRequest({ agentType, at: Date.now() })
  }, [navigate])

  // ⌘K → an operator or a host. Held here until a Timeline has applied it: on
  // the first visit the Timeline mounts a render after the page move (#153).
  const [timelineFilterRequest, setTimelineFilterRequest] = useState<TimelineFilterRequest | null>(null)
  const filterTimeline = useCallback((request: TimelineFilterRequest): void => {
    navigate('timeline')
    setTimelineFilterRequest(request)
  }, [navigate])
  const timelineFilterApplied = useCallback((): void => setTimelineFilterRequest(null), [])

  const projectId = project?.id
  const openInTimeline = useCallback((id: string, ts: number): void => {
    setTrail(trailToTimeline(view))
    setKept(keepOnJump(view, projectId, originRoots.current[view]))
    setFocusEvent({ id, ts })
    if (view !== 'timeline') setTimelineArrival((n) => n + 1)
    setView('timeline')
  }, [view, projectId])
  // A toast's action and a file picker's answer come after the operator may have
  // moved: they take the jump of the page on screen when they are pressed, not
  // of the page they were made on.
  const openInTimelineRef = useRef(openInTimeline)
  useLayoutEffect(() => { openInTimelineRef.current = openInTimeline })
  const openInTimelineNow = useCallback((id: string, ts: number): void => openInTimelineRef.current(id, ts), [])
  // The title bar's project button and the scope question's "switch project".
  // C3.2(a): a bundle view closes through bundleView:close. It writes nothing
  // and stops no recording (the live project stopped when the view opened),
  // so the live project's leave question is not asked.
  /** Closes the view; false (with an error toast) when it stayed open, so
   *  the banner can offer Close view again. */
  const closeView = async (): Promise<boolean> => {
    const closed = await window.redlog.bundleView.close().catch(() => null)
    if (closed?.ok || (await window.redlog.project.active().catch(() => undefined)) === null) { flushSync(() => setProject(null)); return true }
    toast(t('app.closeFailed'), 'error')
    return false
  }

  const closeProject = async (): Promise<void> => {
    if (!project) return
    if (project.readOnly && await window.redlog.bundleView?.info?.().catch(() => null)) { await closeView(); return }
    // Asked before anything is written or stopped: the dialog has to
    // be cancellable without having already flushed settings to a
    // project the operator is staying in. See lib/leaveProject.ts
    // for what closing actually costs.
    if (!(await confirmLeaveProject(t, { projectName: project.name }))) return
    // Pending settings go to THIS project before it closes (#223).
    // Closing first let the flush arrive with no project open, where
    // it was refused and nothing said so. A failed save keeps the
    // project open, with the change still on screen to retry.
    await leaveProject(t, () => flushSync(() => setProject(null)))
  }

  // A link inside the page on screen to another page (Targets → Activity, a
  // page's link to a Settings page, the status bar): the way back is kept, as
  // for the jumps to the Timeline, and so is the page it was made from.
  const jump = useCallback((target: string): void => {
    const { view: next, settingsPage, scopeCandidate, sourceId } = parseTarget(target)
    if (next === 'terminal') { openTerminalOrSayWhy(tRef.current); return }
    if (next === 'settings') { openSettings(settingsPage, scopeCandidate, sourceId); return }
    const destination = next === 'transcript' ? 'search' : next
    if (destination === view) return
    const base = currentTrail(trail, view)
    const nextTrail = trailTo(trail, view, destination)
    setTrail(nextTrail)
    // Continuing a trail keeps its origin; a new one keeps this page.
    if (base.length > 0 && nextTrail[0] === base[0]) setKept((k) => (k && nextTrail[0] === k.view ? k : null))
    else setKept(keepOnJump(view, projectId, originRoots.current[view]))
    setFocusEvent(null)
    setReadingRequest(next === 'transcript' ? { mode: 'io', at: Date.now() } : null)
    setView(destination as View)
  }, [view, trail, projectId, openSettings])
  // The Dashboard mixes page moves with links to Settings: only the links keep
  // the way back.
  const link = useCallback((target: string): void => (parseTarget(target).settingsPage ? jump(target) : navigate(target)), [jump, navigate])
  // An 800px window at 200%: the IP and recording status leave the main row for the context row.
  const tinyShell = useShell((s) => s.barSqueeze >= 3)
  // The project picker over the open project (§10.3); a project change ends it.
  const [switching, setSwitching] = useState(false)
  // Paths outside a component that knows the project ask the shell store.
  // Before paint: a page's write controls never flash on for an archived project.
  useLayoutEffect(() => { setProjectReadOnly(!!project?.readOnly) }, [project?.readOnly])
  // A marker asked for by the global shortcut or a page lands here; read-only
  // writes none and says why rather than opening a dialog that cannot save.
  useEffect(() => {
    if (!showMarker || !project?.readOnly) return
    setShowMarker(false)
    toast(t('shell.readOnlyBlocked'), 'info')
  }, [showMarker, project?.readOnly, t])
  useEffect(() => { setSwitching(false) }, [project?.id])

  // Stitch 05: from an event on the Timeline to the activity that holds it.
  // The Activity workspace already answers `event:<id>` (the condition
  // resolves against the stored id), so this is that query, typed for the
  // operator; the Reader there is the one Reader (06). The activity holding the
  // event opens on arrival and the operator's own query comes back when they
  // leave it (RecordingWorkspace), so the id travels with the text.
  const [activityQuery, setActivityQuery] = useState<{ text: string; at: number; eventId: string } | null>(null)
  // Stitch 06: the way back is part of the route: "back" re-focuses the event
  // the operator left from.
  const [timelineReturn, setTimelineReturn] = useState<{ id: string; ts: number } | null>(null)
  // The trail goes on to Activity, and the page it started from stays kept.
  const stepToActivity = useCallback((): void => {
    const next = trailToActivity(trail, view)
    setTrail(next)
    setKept((k) => (k && next[0] === k.view ? k : null))
    setView('search')
  }, [trail, view])
  const openInActivity = useCallback((id: string, ts: number): void => {
    setActivityQuery({ text: `event:${id}`, at: Date.now(), eventId: id })
    setTimelineReturn({ id, ts })
    stepToActivity()
  }, [stepToActivity])

  // The Activity workspace and the Timeline are two readings of the same
  // material, but only the Timeline had no way in except the palette. This is
  // the "open it" half of `openInTimeline`: no event to focus, back arrow on.
  const openTimeline = useCallback((): void => {
    setTrail(trailToTimeline(view))
    setKept(keepOnJump(view, projectId, originRoots.current[view]))
    // Names no event, so it is a way back: a Timeline already open for this
    // project is shown as it is (a focus change would send it to "now").
    if (timelineProject !== projectId) setFocusEvent(null)
    setView('timeline')
  }, [view, projectId, timelineProject])

  // Back to step `index` of the trail; the steps after it are dropped. Arriving
  // at the origin ends the trail, and the kept page is shown again as it was.
  const steps = currentTrail(trail, view)
  const goTo = useCallback((index: number): void => {
    const target = steps[index]
    if (!target || index >= steps.length - 1) return
    returning.current = kept?.view === target ? kept : null
    if (index === 0) setKept(null)
    setFocusEvent(target === 'timeline' ? timelineReturn : null)
    if (target === 'timeline') setTimelineReturn(null)
    setTrail(index > 0 ? steps.slice(0, index + 1) : [])
    setView(target as View)
  }, [steps, timelineReturn, kept])
  const goBack = useCallback((): void => goTo(steps.length - 2), [goTo, steps.length])
  const backFrom = steps.length > 1 ? steps[steps.length - 2] : null

  // Back on the kept page: it is on screen again, so its scrollers have a box
  // to take their offsets back into.
  useLayoutEffect(() => {
    const back = returning.current
    if (!back || back.view !== view) return
    returning.current = null
    return restoreScroll(back.scroll)
  }, [view])

  // ⌘[ / ⌘] (Alt+← / Alt+→ elsewhere) go back and forward, as in a browser:
  // through the way back a jump made first, then through the views visited.
  // Never while the operator is typing.
  const visited = useRef<{ back: View[]; forward: View[]; last: View; travelling: boolean }>({ back: [], forward: [], last: view, travelling: false })
  useEffect(() => {
    const h = visited.current
    if (h.last === view) return
    if (!h.travelling) { h.back = [...h.back.slice(-49), h.last]; h.forward = [] }
    h.travelling = false
    h.last = view
  }, [view])
  useEffect(() => { visited.current = { back: [], forward: [], last: view, travelling: false } }, [project?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return
      const back = isMac ? (e.metaKey && !e.shiftKey && e.key === '[') : (e.altKey && e.key === 'ArrowLeft')
      const forward = isMac ? (e.metaKey && !e.shiftKey && e.key === ']') : (e.altKey && e.key === 'ArrowRight')
      if (!back && !forward) return
      const h = visited.current
      if (back && backFrom) { e.preventDefault(); goBack(); return }
      const from = back ? h.back : h.forward
      const to = from[from.length - 1]
      if (!to) return
      e.preventDefault()
      if (back) { h.back = h.back.slice(0, -1); h.forward = [...h.forward, view] }
      else { h.forward = h.forward.slice(0, -1); h.back = [...h.back, view] }
      h.travelling = true
      navigate(to)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [backFrom, view, goBack, navigate])

  // Visibility / first-run state is fully managed by the extracted hook.
  const { visibility, firstRunActive, visSignals } = useVisibility(project, view)
  // UI v2 §11: an empty project's Feed shows the Day-0 cards until every card
  // is verified or put off. A project with data shows them only when the
  // operator asks to see the setup again; an archived one records nothing.
  const [day0Choices] = useDay0Choices(project?.id ?? null)
  const day0Active = !!project && !project.readOnly && (firstRunActive || day0Choices.reopened) && !day0Choices.done
  // Lands there once per project open; the dashboard stays reachable after.
  const day0LandedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!project) { day0LandedFor.current = null; return }
    if (day0LandedFor.current === project.id) return
    if (day0Active && view === 'dashboard') { day0LandedFor.current = project.id; setView('search') }
  }, [day0Active, view, project])
  // The landing is decided before the dashboard paints: an empty project's
  // dashboard used to show until visibility.signals() answered, then jump to
  // the Feed. The body keeps its height while held. A probe that fails lands
  // on the dashboard (useVisibility reads a rejection as "seen"), and so does
  // one that has not answered within LANDING_HOLD_MS, so its loading and
  // error states stay visible (§14) instead of a blank page.
  const [landingTimedOutFor, setLandingTimedOutFor] = useState<string | null>(null)
  const landingCandidate = !!project && !project.readOnly && !day0Choices.done && !day0Choices.reopened
    && view === 'dashboard' && day0LandedFor.current !== project.id && landingTimedOutFor !== project.id
  // Waiting for the answer, or holding it: the latch and the landing run in
  // effects, after the render that brought the signals.
  const landingHeld = landingCandidate && (visSignals === null || visibility.firstRun || day0Active)
  const landingWaiting = landingCandidate && visSignals === null
  // Keyed by the id, so a rename during the hold does not restart the bound.
  useEffect(() => {
    if (!landingWaiting || !projectId) return
    const id = projectId
    const timer = setTimeout(() => { day0LandedFor.current = id; setLandingTimedOutFor(id) }, LANDING_HOLD_MS)
    return () => clearTimeout(timer)
  }, [landingWaiting, projectId])
  // The last card put off (or verified) swaps the cards for the list; the
  // control that had the focus is gone, so it goes to the Feed's search
  // rather than to <body> (#397 review). After the list has mounted.
  const wasDay0 = useRef(day0Active)
  useEffect(() => {
    const ended = wasDay0.current && !day0Active
    wasDay0.current = day0Active
    if (!ended || view !== 'search') return
    const frame = requestAnimationFrame(() => {
      const lost = document.activeElement === null || document.activeElement === document.body
      if (lost) document.querySelector<HTMLElement>('[data-testid="search-input"]')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [day0Active, view])

  // The evidence basket belongs to the open project: read on open, and
  // forgotten when no project is open, so another project never shows it.
  useEffect(() => {
    if (projectId) void loadPins(projectId)
    else resetPins()
  }, [projectId])

  useEffect(() => {
    let alive = true
    window.redlog.project.active()
      .then((p) => { if (alive && p) setProject(p) })
      .catch(() => { /* no restorable project: fall through to the picker */ })
      .finally(() => { if (alive) setRestoring(false) })
    return () => { alive = false }
  }, [])

  // Rulings 96 and 97: look for an update at every launch, once the restore
  // has answered so a restored project's offline mode is already in force, and
  // again each time the project picker comes up. Main decides whether to ask
  // the release server and whether to say anything; a running window whose
  // preload predates this method skips it.
  const pickerShown = !restoring && !project
  useEffect(() => {
    if (!restoring) void window.redlog.app.autoCheckForUpdates?.().catch(() => {})
  }, [restoring])
  useEffect(() => {
    if (pickerShown) void window.redlog.app.autoCheckForUpdates?.().catch(() => {})
  }, [pickerShown])

  // Settings renames the project; the title bar reads this state.
  useEffect(() => {
    const onRenamed = (e: Event): void => {
      const name = (e as CustomEvent<string>).detail
      setProject((p) => (p ? { ...p, name } : p))
    }
    window.addEventListener('redlog:project-renamed', onRenamed)
    return () => window.removeEventListener('redlog:project-renamed', onRenamed)
  }, [])

  useEffect(() => {
    if (!project) return
    window.redlog.events.getCount('all').then(setExportableCount).catch(() => {})
  }, [project, view])

  // Global marker shortcut (Cmd/Ctrl+Shift+M) is registered in the main process
  // via Electron globalShortcut so it fires whether the window has focus or
  // not. Do NOT also listen for it in the renderer — audit finding P0 #5
  // pointed out the dialog would open twice when the RedLog window was in
  // front (both handlers ran). Renderer only handles Cmd/ and Cmd+1..N which
  // must be scoped to the app window.
  useEffect(() => {
    return window.redlog.marker.onShortcut((info) => { setMarkerHeldFrame(info?.heldFrame); setShowMarker(true) })
  }, [])
  // The global screenshot chord fires while RedLog is in the background; its
  // result waits here as a toast for when the operator comes back.
  useEffect(() => {
    return window.redlog.screenshot.onShortcutResult?.((r) => r.ok
      ? toast(t('palette.screenshotTaken'), 'success')
      // An archived project takes none (UI v2 §10.2): say that, not a failure.
      : isProjectReadOnly() ? toast(t('shell.readOnlyBlocked'), 'info')
      : toast(t('palette.screenshotNotSaved'), { type: 'error', why: t('palette.screenshotNotSavedWhy') }))
  },[t])

  // The palette shows "pause" or "resume" depending on the current state, so
  // it has to know it.
  useEffect(() => {
    window.redlog.recording.get().then(setRecordingOn).catch(() => {})
    return window.redlog.recording.onChange(setRecordingOn)
  }, [])

  // Cmd/Ctrl+1..3 open the top bar's three views, Cmd/Ctrl+, Settings.
  // Also handles app-wide shortcuts (palette, find-in-page, recording toggle,
  // HUD corner). Extracted to hooks/useAppShortcuts.ts.
  useAppShortcuts(project, view, navigate, setPaletteOpen, t, jump, toggleShortcuts)

  if (restoring) {
    return (
      <div className="h-full flex items-center justify-center">
        <div role="status" aria-live="polite">
          <Wordmark className="text-4xl" />
          <span className="sr-only">{t('common.loading')}</span>
        </div>
      </div>
    )
  }

  if (!project) {
    return (
      <>
        <div className="h-full flex flex-col">
          <div className="flex-1 min-h-0 overflow-auto"><ProjectPicker position={pickerPosition} onProjectOpen={(p) => { setProject({ id: p.id, name: p.name, readOnly: p.readOnly }); setView(p.bundleView ? 'timeline' : 'dashboard') }} /></div>
          <PickerTerminals />
        </div>
        <ToastContainer />
        <ConfirmDialogContainer />
      </>
    )
  }

  const keep = keptView({ view, trail: steps, projectId: project.id, kept })
  // Each page that can be kept sits in the same place whether it is shown or
  // hidden behind the trail, so the switch is not a remount. It has its own
  // boundary: a throw while it is hidden must not take the page on screen with
  // it. A hidden page still takes live batches — for one trail, that is the price.
  const origin = (id: View, page: JSX.Element, mounted = false): JSX.Element | null => (view === id || keep === id || mounted)
    ? <div key={`${id}:${project.id}`} ref={(el) => { originRoots.current[id] = el }} data-origin={id} hidden={view !== id} inert={view !== id} className="h-full min-h-0">
        <ErrorBoundary label={id} onGoHome={() => setView('dashboard')}>{page}</ErrorBoundary>
      </div>
    : null
  const targetsShown = isTargetsView(view) ? view : keep && isTargetsView(keep) ? keep : null

  return (
    <FilterProvider>
    <BundleViewProvider projectId={project.id}>
    <div
      className="h-full flex flex-col relative"
      // Files dropped anywhere on the window are offered as evidence; the
      // main process lists them and asks before anything is copied.
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        const count = draggedFileCount(e.dataTransfer)
        if (dropping !== count) setDropping(count)
      }}
      onDragLeave={(e) => { if (e.currentTarget === e.target || !e.relatedTarget) setDropping(false) }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        setDropping(false)
        // Read-only adds no evidence (spec §10.2): the drop says why.
        if (project.readOnly) { toast(t('shell.readOnlyBlocked'), 'info'); return }
        void addDroppedWithFeedback([...e.dataTransfer.files], t, openInTimelineNow)
      }}
    >
      {dropping !== false && !project.readOnly && <EvidenceDropOverlay project={project.name} count={dropping} t={t} />}
      {/* UI v2 (§28): one 44px main row and the view's 34px context row. */}
      <TopBar
        project={project}
        view={view}
        settingsOpen={settingsOpen}
        recording={recordingOn}
        exportableCount={exportableCount}
        onCloseProject={() => { void closeProject() }}
        onSwitchProject={() => setSwitching(true)}
        onNavigate={link}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenScopeSettings={() => jump(settingsTarget('scope'))}
      />
      <GateBreachedBanner />
      <BundleViewBanner onClose={closeView} />
      <ShellBanner onOpenNetwork={() => jump(settingsTarget('network'))} onNavigate={link} />
      <ContextRow view={view} projectId={project.id} onNavigate={navigate}
        status={tinyShell ? <ShellStatus recording={recordingOn} readOnly={!!project.readOnly} compact onNavigate={link} /> : undefined} />

      <ScopeBurstBar key={project.id} projectName={project.name} recording={recordingOn} onSwitchProject={() => { void closeProject() }} />

      {/* Spec 036: re-checked each time a project opens (key), since an
          operator may have edited their profile while the picker was up. */}

      {/* Body: the view, and the shared Inspector beside it (§28.3). */}
      <div className="relative flex flex-1 min-h-0">
        {switching && <ProjectSwitcher project={project} recording={recordingOn} onDismiss={() => setSwitching(false)}
          onCloseProject={() => { void closeProject() }} onProjectClosed={() => setProject(null)} />}
        <div className="flex-1 min-w-0 select-text flex flex-col" data-testid="view-root" data-view={view}>
          {showMarker && !project.readOnly && <EventMarker onClose={() => { setShowMarker(false); setContentAnchor(undefined); setMarkerAtTs(undefined); setMarkerHeldFrame(undefined) }} anchor={view === 'timeline' ? timelineSelection : view === 'search' ? activitySelection : null} atTimestamp={markerAtTs} heldFrame={markerHeldFrame} contentAnchor={contentAnchor} draft={markerDraft} onDraftChange={setMarkerDraft} />}
          <div className="flex-1 min-h-0">
          <ErrorBoundary label={view} onGoHome={() => setView('dashboard')}>
            {view === 'dashboard' && (landingHeld
              ? <div data-testid="landing-held" aria-busy="true" className="h-full" />
              : <DashboardView onNavigate={link} onOpenEvent={openInTimelineNow} projectName={project.name} />)}
            {backFrom && <ReturnTrail testId={view === 'search' ? 'activity-return' : `${view}-return`} steps={steps} onGoTo={goTo} />}
            {view === 'search' && day0Active && <Day0Feed projectId={project.id} onNavigate={link} />}
            {/* Not mounted under the Day-0 cards: the list mounts when they go, so it reads what arrived meanwhile. */}
            {!day0Active && (view === 'search' || workspaceProject === project.id) && <div hidden={view !== 'search'} className={view === 'search' ? 'h-full min-h-0' : undefined}><RecordingWorkspace key={project.id} externalQuery={activityQuery} requestedReading={readingRequest} requestedKind={kindRequest} active={view === 'search'} onOpenInTimeline={openInTimeline} onOpenTimeline={openTimeline} onSelectEvent={setActivitySelection} /></div>}
          </ErrorBoundary>
          {/* key on project.id: a project switch (e.g. project:open) must
              remount TimelinePanel — otherwise eventsMapRef keeps the prior
              project's rows and the initial useEffect doesn't re-fire.
              Latent today (no in-app switcher yet); guards the flow when one lands.
              The arrival counter: a jump in from another page opens a new Timeline
              on what it names. The display zone: see above. */}
          {origin('timeline', <TimelinePanel key={`${project.id}:${timelineArrival}:${displayZone}`} active={view === 'timeline'} onOpenInActivity={openInActivity} focusEventId={focusEvent?.id} focusTs={focusEvent?.ts} filterRequest={timelineFilterRequest} onFilterRequestApplied={timelineFilterApplied} tierChip={visibility.tierChip} onDropMarker={(ts) => { setMarkerAtTs(ts); setShowMarker(true) }} onSelectEvent={setTimelineSelection} />, timelineProject === project.id)}
          {/* UI v2 PR 3a: the six old Targets pages are places in one view,
              so it is one origin whichever of their ids is on screen or kept. */}
          {targetsShown && <div key={`targets:${project.id}`} ref={(el) => { for (const id of TARGETS_VIEW_IDS) originRoots.current[id] = el }} data-origin="targets" hidden={!isTargetsView(view)} inert={!isTargetsView(view)} className="h-full min-h-0">
            <ErrorBoundary label={targetsShown} onGoHome={() => setView('dashboard')}>
              <InBundleView view={<TargetsNotInView />}>
              <TargetsView view={targetsShown} active={isTargetsView(view)} projectId={project.id} onNavigate={navigate}
                onOpenInTimeline={openInTimeline} onOpenActivity={() => jump('search')} onOpenActivityKind={openActivityKind} onOpenEvent={openInTimelineNow}
                onOpenScopeSettings={(candidate) => jump(settingsTarget('scope', { candidate }))}
                renderHttp={(on, targetId) => <Suspense fallback={<PaneLoading />}><HttpHistoryPanel active={on} targetId={targetId} onOpenInTimeline={openInTimeline} onOpenSettings={() => jump(settingsTarget('browser'))} /></Suspense>} />
              </InBundleView>
            </ErrorBoundary>
          </div>}
          </div>
        </div>
        <InspectorColumn />
      </div>

      {/* Above the status bar and outside the view-root: the terminal and a
          session replay keep running here when the operator switches views
          (§14, UI v2 P1-6). An archived project spawns no shell (P0-5): the
          dock draws its Terminal tab disabled and opens only for a replay. */}
      <BottomDock />
      <ProjectStorageStatus />
      <StatusBar onDashboard={view === 'dashboard'} dashboardIssuesVisible={view === 'dashboard'} />
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={navigate}
        onFilterTimeline={filterTimeline}
        onJump={jump}
        onOpenEvent={openInTimelineNow}
        onShowSetup={project ? () => { reopenDay0(project.id); setView('search') } : undefined}
        recording={recordingOn}
        readOnly={!!project?.readOnly}
        onProjectClosed={() => setProject(null)}
      />
      {project && <SettingsSheet open={settingsOpen} projectId={project.id} request={settingsRequest} onClose={() => setSettingsOpen(false)} />}
      <ShortcutsHelpModal open={shortcutsOpen && view !== 'timeline'} onClose={() => setShortcutsOpen(false)} isMac={isMac} t={t} page={pageShortcutGroups(view, isMac)} />
      <ToastContainer />
      <ConfirmDialogContainer />
    </div>
    </BundleViewProvider>
    </FilterProvider>
  )
}

// Surviving shells remain reachable while no project is open. This is a
// persistent capture condition, not a notification that can disappear.
function PickerTerminals(): JSX.Element | null {
  const [hasPanes, setHasPanes] = useState(false)
  useEffect(() => { void window.redlog.terminal.list().then(panes => setHasPanes(panes.length > 0)).catch(() => {}) }, [])
  if (!hasPanes) return null
  // Each pane says it is not recorded in its own line; no second heading here.
  return <section data-testid="picker-terminals" className="shrink-0 h-[40vh] min-h-[200px] border-t border-redlog-warn/30 flex flex-col">
    <div className="flex-1 min-h-0"><Suspense fallback={<PaneLoading />}><TerminalView allowNew={false} /></Suspense></div>
  </section>
}
