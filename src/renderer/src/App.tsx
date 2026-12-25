import type { ContentAnchor } from '../../core/content-contract'
import { useState, useEffect, useLayoutEffect, useRef, useCallback, lazy, Suspense } from 'react'
import { flushSync } from 'react-dom'
import { Button, TITLEBAR_CONTROL } from './components/Button'
import { ControlBoundary } from './components/ControlBoundary'
import Sidebar from './components/Sidebar'
import { Wordmark } from './components/Wordmark'
import StatusBar from './components/StatusBar'
import { ReplayDrawer } from './components/ReplayDrawer'
import TimelinePanel, { type TimelineFilterRequest } from './components/Timeline'
import EventMarker, { type MarkerDraft } from './components/EventMarker'
import type { MarkEventAnchor } from './lib/markAnchor'
import ProjectPicker, { type PickerPosition } from './components/ProjectPicker'
import { ProjectStorageStatus } from './components/ProjectStorageStatus'
import { TargetView } from './components/TargetView'
import { ScopeStatus } from './components/ScopeStatus'
import { LootPanel } from './components/LootPanel'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ToastContainer } from './components/Toast'
import { CommandPalette } from './components/CommandPalette'
import { EvidenceDropOverlay, draggedFileCount } from './components/EvidenceDropOverlay'
import { ShortcutsHelpModal, pageShortcutGroups } from './components/ShortcutsHelpModal'
import RecordingWorkspace from './components/RecordingWorkspace'
import { ExportMenu } from './components/ExportMenu'
import { ConfirmDialogContainer } from './components/ConfirmDialog'
import { toast } from './components/Toast'
import { installRejectionToast } from './lib/unhandledRejection'

// Heavy views loaded lazily — keeps the initial bundle small.
// These are lazy so the first paint does not carry xterm and the settings
// tree. The fallback used to be `null` on the premise that "Electron-local
// loads are instant" — true of a packaged build reading a bundled chunk, and
// false in dev, where Vite transforms each module on demand. `null` means the
// pane renders nothing while it waits, which against a #121214 window is a
// black screen with no explanation.
const TerminalView = lazy(() => import('./components/TerminalView'))
const Settings = lazy(() => import('./components/Settings'))
const HttpHistoryPanel = lazy(() => import('./components/HttpHistoryPanel').then(m => ({ default: m.HttpHistoryPanel })))

import { useI18n } from './i18n'
import type { SidebarViewId } from './lib/sidebarOrder'
import { parseTarget, settingsTarget } from './lib/navigation'
import { useDisplayZone } from './lib/time'
import { noteOpenProject } from './lib/verifyResultCache'
import { TargetsScopeHeader } from './components/TargetsScopeHeader'
import { EvidenceHeader } from './components/EvidenceHeader'
import { EvidencePage } from './components/EvidencePage'
import type { SettingsPage } from './components/Settings'
import { isMac } from './lib/platform'
import { FilterProvider } from './lib/FilterContext'
import { onRunInTerminal, onNewTerminalTab } from './lib/terminalRunner'
import { leaveProject } from './lib/pendingSaves'
import { confirmLeaveProject } from './lib/leaveProject'
import { addDroppedWithFeedback } from './lib/addArtifacts'
import { toggleRecordingWithFeedback } from './lib/recordingToggle'
import { ScopeBurstBar } from './components/ScopeBurstBar'
import { FilterBar } from './components/FilterBar'
import { keepOnJump, keptView, restoreScroll, type KeptOrigin } from './lib/keptOrigin'
import { currentTrail, trailTo, trailToActivity, trailToTimeline, type Trail } from './lib/returnTrail'
import { ReturnTrail } from './components/ReturnTrail'

// Extracted components
import { DashboardView, LaunchBrowserButton } from './components/DashboardView'
import { ScreenshotsView } from './components/ScreenshotsView'

// Extracted hooks
import { useVisibility } from './hooks/useVisibility'
import { useAppShortcuts } from './hooks/useAppShortcuts'
import { loadPins, resetPins } from './lib/pinBasket'

type View = SidebarViewId | 'settings'


/** What a pane shows while its chunk arrives. Deliberately dim and still: it
 *  is a few hundred milliseconds in a packaged build, and a spinner that
 *  flashes is worse than a surface that is simply not filled in yet. */
function PaneLoading(): JSX.Element {
  return <div className="h-full w-full bg-redlog-surface/30 animate-pulse" aria-hidden />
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
  useEffect(() => onRunInTerminal(() => setView('terminal')), [])
  useEffect(() => onNewTerminalTab(() => setView('terminal')), [])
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
  // The Settings page a link asked for; see lib/navigation.ts.
  const [settingsRequest, setSettingsRequest] = useState<{ page: SettingsPage; scopeCandidate?: string; sourceId?: string } | null>(null)
  const { t } = useI18n()
  // Installed here rather than in main.tsx: the toast needs `t` and this
  // component's ToastContainer. The overlay has no toast surface, so there an
  // unhandled rejection stays a devtools log.
  useEffect(() => installRejectionToast(() => t('common.unexpectedError')), [t])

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

  // Every page move — the sidebar, ⌘-number, the palette's pages — goes through
  // here, so a target that names a Settings page opens that page. It ends the
  // way back; a link inside a page goes through `jump` below instead.
  const [readingRequest, setReadingRequest] = useState<{ mode: 'io' | 'ai'; at: number } | null>(null)
  const [kindRequest, setKindRequest] = useState<{ agentType: string; at: number } | null>(null)
  const navigate = useCallback((target: string): void => {
    const { view: next, settingsPage, scopeCandidate, sourceId } = parseTarget(target)
    setSettingsRequest(settingsPage ? { page: settingsPage, scopeCandidate, sourceId } : null)
    // A page move names no event: one left over from an earlier jump would be an
    // arrival for a Timeline opened or re-created later.
    setFocusEvent(null)
    setTrail([])
    setKept(null)
    setReadingRequest(next === 'transcript' ? { mode: 'io', at: Date.now() } : null)
    setKindRequest(null)
    setView((next === 'transcript' ? 'search' : next) as View)
  }, [])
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
  const closeProject = async (): Promise<void> => {
    if (!project) return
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
    const destination = next === 'transcript' ? 'search' : next
    setSettingsRequest(settingsPage ? { page: settingsPage, scopeCandidate, sourceId } : null)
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
  }, [view, trail, projectId])
  // The Dashboard mixes page moves with links to Settings: only the links keep
  // the way back.
  const link = useCallback((target: string): void => (parseTarget(target).settingsPage ? jump(target) : navigate(target)), [jump, navigate])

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

  // Cmd+[ / Alt+Left goes back, as in a browser: only while there is somewhere
  // to go back to, and never while the operator is typing.
  useEffect(() => {
    if (!backFrom) return
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return
      const back = isMac ? (e.metaKey && e.key === '[') : (e.altKey && e.key === 'ArrowLeft')
      if (!back) return
      e.preventDefault()
      goBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [backFrom, view, goBack])

  // Visibility / first-run state is fully managed by the extracted hook.
  const { visibility, firstRunActive } = useVisibility(project, view)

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
      : toast(t('palette.screenshotNotSaved'), { type: 'error', why: t('palette.screenshotNotSavedWhy') }))
  },[t])

  // The palette shows "pause" or "resume" depending on the current state, so
  // it has to know it.
  useEffect(() => {
    window.redlog.recording.get().then(setRecordingOn).catch(() => {})
    return window.redlog.recording.onChange(setRecordingOn)
  }, [])

  // Cmd/Ctrl+1..N follow the sidebar's current (possibly user-reordered) order.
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
          <div className="flex-1 min-h-0 overflow-auto"><ProjectPicker position={pickerPosition} onProjectOpen={(p) => { setProject(p); setView('dashboard') }} /></div>
          <PickerTerminals />
        </div>
        <ToastContainer />
        <ConfirmDialogContainer />
      </>
    )
  }

  const showFilterBar = ['search', 'http_history', 'timeline', 'loot'].includes(view)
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

  return (
    <FilterProvider>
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
        void addDroppedWithFeedback([...e.dataTransfer.files], t, openInTimelineNow)
      }}
    >
      {dropping !== false && <EvidenceDropOverlay project={project.name} count={dropping} t={t} />}
      {/* One row at every width (B5): the project name truncates first, and
          the two controls on the right keep their size. Leave overlays
          unclipped and OS caption controls free. */}
      <div
        data-testid="titlebar"
        data-recording={recordingOn === null ? 'unknown' : recordingOn ? 'on' : 'paused'}
        className="relative flex h-10 items-center gap-2 px-4 select-none shrink-0 border-b border-redlog-border bg-redlog-bg whitespace-nowrap"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {/* A1: a pause is on the strip the eye returns to, not only in the
            status bar: a 2px warn line along its top edge. */}
        {recordingOn === false && <span aria-hidden="true" data-testid="titlebar-paused-line" className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-redlog-warn" />}
        <div className="flex items-center gap-2 shrink-0 pl-caption">
          {/* Title-bar size is small, so the ring collapses to a solid dot
              (§4). Single wordmark — the old image + plain-text pair is gone. */}
          <Wordmark className="text-xs" dotOnly />
        </div>
        {/* The one control on this strip that had no outline — it leaned on a
            50% elevated tint, and `elevated` is 1.17:1 from `bg`, so there was
            nothing there to see. §3.5: every control has a visible boundary,
            and this one closes a project. */}
        <ControlBoundary name={t('app.closeProject')}>
          <button
            className={`${TITLEBAR_CONTROL} min-w-0 ml-2 bg-redlog-elevated/50 border-redlog-border font-semibold text-redlog-text hover:bg-redlog-elevated`}
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            data-testid="titlebar-leave-project"
            onClick={() => { void closeProject() }}
            title={t('app.closeProject')}
          >
            <span className="text-xs shrink-0">&#9664;</span>
            {/* The button's own title names the action; the name needs its own
                route to the full value once it can be cut short (§9). */}
            <span className="truncate" title={project.name}>{project.name}</span>
          </button>
        </ControlBoundary>
        {recordingOn === false && (
          <div data-testid="titlebar-paused" className="flex shrink-0 items-center gap-2 text-xs text-redlog-warn" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <span>{t('statusBar.paused')}</span>
            <Button level="secondary" size="compact" data-testid="titlebar-resume" onClick={() => { void toggleRecordingWithFeedback(t) }}>{t('titlebar.resume')}</Button>
          </div>
        )}
        {/* The outer net. Anything unforeseen in this strip costs the strip,
            not the window: the title bar sits outside the view's ErrorBoundary
            (below), so until now a throw here unmounted the app root and left
            a black window -- with the shortcuts still working and nothing on
            screen to say what had happened. */}
        <div className="flex gap-2 ml-auto shrink-0 pr-caption" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <ControlBoundary name={t('control.titlebar')}>
            {/* B5: the project name, export and the capture browser, nothing
                else, so the strip is one row at the 800px window floor. The
                evidence verbs are a shortcut and a palette action each
                (⌘⇧M marker, the quick-shot key, ⌘K) and a button on their own
                page (Evidence ▸ add file, Screenshots ▸ capture). Each stateful
                control gets its own barrier, so one failing leaves the other
                working. */}
            {/* §10: one export control, in the shell rather than six places.
                Its scope is an option, not a location. */}
            <ControlBoundary name={t('export.title')}>
              <ExportMenu key={project.id} totalCount={exportableCount} onOpenScopeSettings={() => jump(settingsTarget('scope'))} />
            </ControlBoundary>
            {/* Spec 073 FR-032: nothing captures in an archived project's session. */}
            {!project.readOnly && <ControlBoundary name={t('browser.launch')}>
              <LaunchBrowserButton onNavigate={link} />
            </ControlBoundary>}
          </ControlBoundary>
        </div>
      </div>

      <ScopeBurstBar key={project.id} projectName={project.name} recording={recordingOn} onSwitchProject={() => { void closeProject() }} />

      {/* Spec 036: re-checked each time a project opens (key), since an
          operator may have edited their profile while the picker was up. */}

      {/* Body */}
      <div className="flex flex-1 min-h-0">
        <Sidebar
          active={view}
          projectId={project.id}
          onNavigate={navigate}
        />

        <div className="flex-1 min-w-0 select-text flex flex-col" data-testid="view-root" data-view={view}>
          {showMarker && <EventMarker onClose={() => { setShowMarker(false); setContentAnchor(undefined); setMarkerAtTs(undefined); setMarkerHeldFrame(undefined) }} anchor={view === 'timeline' ? timelineSelection : view === 'search' ? activitySelection : null} atTimestamp={markerAtTs} heldFrame={markerHeldFrame} contentAnchor={contentAnchor} draft={markerDraft} onDraftChange={setMarkerDraft} />}
          {(view==='targets'||view==='scope') && <TargetsScopeHeader page={view} onNavigate={navigate} onOpenSettings={() => jump(settingsTarget('scope'))} />}
          {(view==='evidence'||view==='screenshots'||view==='loot') && <EvidenceHeader page={view} onNavigate={navigate} />}
          {showFilterBar && <FilterBar />}
          <div className="flex-1 min-h-0">
          <ErrorBoundary label={view} onGoHome={() => setView('dashboard')}>
            {view === 'dashboard' && <DashboardView onNavigate={link} onOpenEvent={openInTimelineNow} firstRun={firstRunActive} projectName={project.name} />}
            {view === 'terminal' && <Suspense fallback={<PaneLoading />}><TerminalView /></Suspense>}
            {backFrom && <ReturnTrail testId={view === 'search' ? 'activity-return' : `${view}-return`} steps={steps} onGoTo={goTo} />}
            {(view === 'search' || workspaceProject === project.id) && <div hidden={view !== 'search'} className={view === 'search' ? 'h-full min-h-0' : undefined}><RecordingWorkspace key={project.id} externalQuery={activityQuery} requestedReading={readingRequest} requestedKind={kindRequest} active={view === 'search'} onOpenInTimeline={openInTimeline} onOpenTimeline={openTimeline} onSelectEvent={setActivitySelection} /></div>}
            {view === 'settings' && <Suspense fallback={<PaneLoading />}><Settings key={project.id} request={settingsRequest} /></Suspense>}
          </ErrorBoundary>
          {/* key on project.id: a project switch (e.g. project:open) must
              remount TimelinePanel — otherwise eventsMapRef keeps the prior
              project's rows and the initial useEffect doesn't re-fire.
              Latent today (no in-app switcher yet); guards the flow when one lands.
              The arrival counter: a jump in from another page opens a new Timeline
              on what it names. The display zone: see above. */}
          {origin('timeline', <TimelinePanel key={`${project.id}:${timelineArrival}:${displayZone}`} active={view === 'timeline'} onOpenInActivity={openInActivity} focusEventId={focusEvent?.id} focusTs={focusEvent?.ts} filterRequest={timelineFilterRequest} onFilterRequestApplied={timelineFilterApplied} tierChip={visibility.tierChip} onDropMarker={(ts) => { setMarkerAtTs(ts); setShowMarker(true) }} onSelectEvent={setTimelineSelection} />, timelineProject === project.id)}
          {origin('http_history', <Suspense fallback={<PaneLoading />}><HttpHistoryPanel active={view === 'http_history'} onOpenInTimeline={openInTimeline} onOpenSettings={() => jump(settingsTarget('browser'))} /></Suspense>)}
          {view === 'evidence' && <EvidencePage onNavigate={navigate} onOpenActivityKind={openActivityKind} onOpenEvent={openInTimelineNow} />}
          {origin('screenshots', <ScreenshotsView />)}
          {origin('targets', <TargetView onOpenInTimeline={(ts, id?: string) => openInTimeline(id ?? '', ts)} onOpenActivity={() => jump('search')} />)}
          {origin('scope', <ScopeStatus onOpenInTimeline={openInTimeline} onOpenSettings={(candidate) => jump(settingsTarget('scope', { candidate }))} />)}
          {origin('loot', <LootPanel projectId={project.id} active={view === 'loot'} onOpenInTimeline={openInTimeline} />)}
          </div>
        </div>
      </div>

      {/* Above the status bar and outside the view-root: a session replay keeps
          playing here when the operator switches views (§14). */}
      <ReplayDrawer />
      <ProjectStorageStatus />
      <StatusBar onDashboard={view === 'dashboard'} dashboardIssuesVisible={view === 'dashboard' && !firstRunActive} />
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={navigate}
        onFilterTimeline={filterTimeline}
        onJump={jump}
        onOpenEvent={openInTimelineNow}
        recording={recordingOn}
        onProjectClosed={() => setProject(null)}
      />
      <ShortcutsHelpModal open={shortcutsOpen && view !== 'timeline'} onClose={() => setShortcutsOpen(false)} isMac={isMac} t={t} page={pageShortcutGroups(view, isMac)} />
      <ToastContainer />
      <ConfirmDialogContainer />
    </div>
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
