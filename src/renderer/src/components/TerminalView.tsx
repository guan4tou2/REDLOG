import { ChevronDown, RotateCw, TriangleAlert } from 'lucide-react'
import { useState, useEffect, useRef, useCallback } from 'react'
import { Terminal, type IDisposable } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import '@xterm/xterm/css/xterm.css'
import { useI18n } from '../i18n'
import { takePendingCommand, onRunInTerminal, readyTerminalTarget, takePendingShell, onNewTerminalTab } from '../lib/terminalRunner'
import { readClipboard, writeClipboard } from '../lib/clipboard'
import { toast, UNDO_MS } from './Toast'
import { castHistory, endedRecording, type CastHistory, type EndedRecording } from '../lib/terminalRecordingSummary'
import { usePersistentState } from '../lib/usePersistentState'
import { DEFAULT_FONT_SIZE, FONT_MIN, FONT_MAX, TERMINAL_BACKGROUND, TERMINAL_FONT_FAMILY, clampFontSize } from '../lib/terminalFont'
import { createAckBatcher, createFitScheduler } from '../lib/terminalFlow'
import { createSetupHold, type SetupHold } from '../lib/terminalSetupHold'
import { Button, FIELD_FOCUS_RING, HIT_AREA } from './Button'
import { confirmGraded } from './ConfirmDialog'
import { isMac, isWindows } from '../lib/platform'
import { isComposing } from '../lib/ime'
import { isFailedExit } from '../lib/commandStatus'
import type { TerminalCastState } from '../../../preload/api-contract'

interface Tab {
  id: string
  pid: number
  /** The shell's name as the main process reports it ("zsh", "PowerShell 7"). */
  shellLabel?: string
  /** This tab's number among tabs of the same shell, kept when others close. */
  seq?: number
  alive: boolean
  /** Catalog id the pane was opened with, or undefined for "whatever the
   *  old inherited-$SHELL rule picks". Kept per tab so a remount respawns
   *  the same shell rather than silently switching under the operator. */
  shellId?: string
  // cwd basename + last-command exit code — audit #16. Both come from the
  // shell hook via `redlog:` OSC 6 escapes that xterm.js dispatches; we set
  // them from TerminalPane so the tab bar shows where a shell is + whether
  // the last thing that ran failed.
  cwd?: string
  /** The directory as the shell reported it; `cwd` is only its last segment. */
  cwdFull?: string
  lastExit?: number
  /** The command running in this shell right now, as the hook reported it, or
   *  undefined when none is known to be. Cleared by command_end, by
   *  command_boundary and when the shell exits. */
  running?: string
  /** The shell this pane runs when it takes no hook (its commands are not
   *  recorded), else null. Undefined until the pane has been spawned. */
  unhooked?: string | null
  castRecording?: boolean
  castTruncated?: boolean
  castPaused?: boolean
  recordingReason?: 'no-project' | 'recording-failed'
  recordingError?: string
  castHistory?: CastHistory
}

interface PaneRuntime {
  term: Terminal
  fit: FitAddon
  search: SearchAddon
  alive: boolean
  pid: number
  castState: TerminalCastState | null
  unhookedShell: string | null
  shellLabel?: string
  /** Holds back the setup line of a freshly spawned pane; null for an adopted one. */
  setupHold: SetupHold | null
  handlers: { pid: (pid: number, shellLabel?: string) => void; state: (state: TerminalCastState) => void; exit: () => void; unhooked: (shell: string | null) => void; spawnFailed: (error: string) => void } | null
  dispose: () => void
}

// Xterm owns its bounded 5,000-line screen/scrollback. Navigation can detach
// its DOM without destroying that model, or replacing it with a short IPC tail.
const paneRuntimes = new Map<string, PaneRuntime>()
// [badge, tooltip] for an ended pane, by what its recording went through.
const ENDED_LABELS: Record<NonNullable<ReturnType<typeof endedRecording>>, [string, string]> = {
  'failed': ['terminal.ended.failedShort', 'terminal.ended.failed'],
  'not-recorded': ['terminal.castNotRecordingShort', 'terminal.castNotRecording'],
  'partly-unrecorded': ['terminal.ended.partlyUnrecordedShort', 'terminal.ended.partlyUnrecorded'],
  'partly-paused': ['terminal.ended.partlyPausedShort', 'terminal.ended.partlyPaused']
}

// Kept at module scope like the runtimes, so a remount after navigation does
// not forget a pause or failure the pane went through before it.
const castHistories = new Map<string, CastHistory>()
function recordCastState(id: string, state: TerminalCastState): CastHistory {
  const next = castHistory(castHistories.get(id) ?? {}, state)
  castHistories.set(id, next)
  return next
}

function disposePaneRuntime(id: string): void {
  castHistories.delete(id)
  const runtime = paneRuntimes.get(id)
  if (!runtime) return
  paneRuntimes.delete(id)
  runtime.dispose()
}

let tabCounter = 0
// The tab the operator was last in, kept across the unmount a page change
// causes, so coming back selects it rather than the first live shell.
let lastActiveTabId: string | null = null

// What a shell event does to "a command is running in this tab".
const RUN_EFFECT = new Map<string, 'start' | 'stop'>([['command_start', 'start'], ['command_end', 'stop'], ['command_boundary', 'stop']])

// A command for a dialog line: whitespace collapsed, cut at 80 characters.
function oneLine(command: string): string {
  const flat = command.replace(/\s+/g, ' ').trim()
  return flat.length > 80 ? `${flat.slice(0, 79)}…` : flat
}

/** The last segment of a directory the shell reported. Split on either
 *  separator so a Windows `C:\Users\foo\proj` doesn't render as one giant tab
 *  label (audit P1-3, WINDOWS_COMPAT_AUDIT.md). */
function lastSegment(dir: string): string | undefined {
  return dir.split(/[\\/]/).pop() || undefined
}

const FONT_SIZE_KEY = 'redlog-terminal-fontsize'
const SHELL_KEY = 'redlog-terminal-shell'
// Decorations make the addon report match counts. Colours must be #RRGGBB.
const SEARCH_OPTIONS = {
  decorations: {
    matchBackground: '#3f3f46', matchOverviewRuler: '#71717a',
    activeMatchBackground: '#ef4444', activeMatchColorOverviewRuler: '#ef4444'
  }
}
// The addon stops counting at its highlight limit (1000 by default).
const SEARCH_COUNT_CAP = 1000

interface ShellOption {
  id: string
  label: string
  flavour: 'powershell' | 'posix' | 'none'
  /** The executable; shown when two shells share a name. */
  command?: string
}

export default function TerminalView({ allowNew = true, keyScope }: {
  allowNew?: boolean
  /** UI v2 drawer: the tab, find and font chords act only while focus is
   *  inside this element, so ⌘W on the Timeline does not close a shell. */
  keyScope?: { readonly current: HTMLElement | null }
}): JSX.Element {
  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeTab, setActiveTab] = useState<string | null>(null)
  // Persist font-size across sessions; ⌘+ / ⌘− step it and ⌘0 resets it.
  // These move xterm's fontSize, not the window's zoom.
  const [fontSize, setFontSize] = usePersistentState<number>(FONT_SIZE_KEY, DEFAULT_FONT_SIZE, {
    parse: (raw) => {
      const saved = parseInt(raw || '')
      return Number.isFinite(saved) && saved >= FONT_MIN && saved <= FONT_MAX ? saved : DEFAULT_FONT_SIZE
    }
  })
  // In-buffer search (per active pane): the input toggles + a small state
  // holds the current query. Enter → next match, Shift+Enter → previous.
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  // The shells this machine offers, and the one the operator last chose.
  // Discovery is async in the main process (it enumerates WSL), so the menu
  // fills in after mount rather than blocking anything.
  const [shells, setShells] = useState<ShellOption[]>([])
  const [shellMenuOpen, setShellMenuOpen] = useState(false)
  // WSL cannot reach RedLog live in NAT (or an unset) networking mode: its
  // commands are handed over within a minute instead.
  const [wslDelayed, setWslDelayed] = useState(false)
  const [preferredShell, setPreferredShell] = usePersistentState<string>(SHELL_KEY, '')
  const paneSearchRefs = useRef<Map<string, SearchAddon>>(new Map())
  // Match count for the current query, as reported by the addon. It only
  // reports while decorations are on, so every find passes SEARCH_OPTIONS.
  const [searchResult, setSearchResult] = useState<{ index: number; count: number } | null>(null)
  const queued = useRef<string | null>(null)
  const { t } = useI18n()

  const runSearch = useCallback((query: string, direction: 'next' | 'prev' | 'type'): void => {
    const addon = activeTab ? paneSearchRefs.current.get(activeTab) : null
    if (!addon) return
    if (!query) { addon.clearDecorations(); setSearchResult(null); return }
    const found = direction === 'prev'
      ? addon.findPrevious(query, SEARCH_OPTIONS)
      : addon.findNext(query, direction === 'type' ? { ...SEARCH_OPTIONS, incremental: true } : SEARCH_OPTIONS)
    // A failed find may not fire a change event; say 0 rather than keep an old count.
    if (!found) setSearchResult({ index: -1, count: 0 })
  }, [activeTab])

  const closeSearch = (): void => {
    const addon = activeTab ? paneSearchRefs.current.get(activeTab) : null
    addon?.clearDecorations()
    setSearchOpen(false); setSearchQuery(''); setSearchResult(null)
  }

  // Follow the active pane's result count; a different pane starts with none.
  useEffect(() => {
    setSearchResult(null)
    const addon = activeTab ? paneSearchRefs.current.get(activeTab) : null
    if (!addon || !searchOpen) return
    const sub = addon.onDidChangeResults((e) => setSearchResult({ index: e.resultIndex, count: e.resultCount }))
    return () => sub.dispose()
  }, [activeTab, searchOpen])

  // A setup command sent here from Settings. It is typed into the pane, not
  // executed: some of these start long-running processes and some kill them by
  // PID, so the operator reads the line and presses Enter. The shell hook then
  // records it like any other command — which is the point, since setting
  // capture up used to be the one part of an engagement that left no trace.
  const deliver = useCallback((command: string) => {
    const target = readyTerminalTarget(tabs, activeTab)
    if (!target) return false
    window.redlog.terminal.write(target, command)
    setActiveTab(target)
    return true
  }, [activeTab, tabs])

  useEffect(() => {
    const pendingCmd = takePendingCommand()
    if (pendingCmd && deliver(pendingCmd)) return
    // Arrived before a pane existed: hold it until one does.
    if (pendingCmd) queued.current = pendingCmd
  }, [deliver])

  useEffect(() => onRunInTerminal((command) => { if (!deliver(command)) queued.current = command }), [deliver])

  useEffect(() => {
    if (!queued.current) return
    if (deliver(queued.current)) queued.current = null
  }, [deliver, tabs, activeTab])

  const addTab = useCallback((shellId?: string) => {
    if (!allowNew) return
    const n = ++tabCounter
    const id = `term-${Date.now()}-${n}`
    // Monotonic counter, so an id is never reused after a close.
    const tab: Tab = { id, pid: 0, alive: true, shellId: shellId || preferredShell || undefined }
    setTabs((prev) => [...prev, tab])
    setActiveTab(id)
  }, [t, preferredShell, allowNew])

  // Until the shell reports its name: the one the picker chose, else "Shell".
  const fallbackName = (tab: Tab): string => shells.find((s) => s.id === tab.shellId)?.label ?? t('terminal.shell')

  // A tab with a command running asks before it closes; a second close while
  // that question is open is ignored rather than asked again.
  const confirming = useRef(false)

  const closeTab = useCallback(async (id: string) => {
    // Closing a pane kills its PTY. An idle shell is not worth a dialog (audit
    // P1 #17, §5.5): the tab reopens in the same cwd, so it closes, says so and
    // offers the way back for eight seconds. A command that is still running
    // is different — a killed scan does not come back — so only then does the
    // operator confirm (D13, #870). Without a hook, or while recording is
    // paused (a pause forgets what was running: main drops the end event),
    // no command is known and the tab closes at once.
    const running = tabs.find((t) => t.id === id)
    if (running?.alive && running.running !== undefined) {
      if (confirming.current) return
      confirming.current = true
      const ok = await confirmGraded({
        title: t('terminal.closeRunningTitle'),
        message: t('terminal.closeRunningBody', { command: oneLine(running.running) }),
        confirmLabel: t('terminal.closeRunningConfirm')
      }).finally(() => { confirming.current = false })
      if (!ok) return
    }
    const tab = tabs.find((t) => t.id === id)
    disposePaneRuntime(id)
    window.redlog.terminal.kill(id)
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id)
      if (activeTab === id) {
        setActiveTab(next.length > 0 ? next[next.length - 1].id : null)
      }
      return next
    })
    // The PTY is gone either way; undo opens a fresh shell in its place,
    // which is what "undo" can honestly mean here. Scrollback does not come
    // back, and the second line of the toast says so rather than letting the
    // operator find out.
    toast(t('terminal.tabClosed', { label: tab ? tabName(tab, tabs, fallbackName(tab)) : '' }), {
      why: t('terminal.tabClosedWhy'),
      ...(allowNew ? { action: { label: t('toast.undo'), onClick: () => addTab() } } : {}),
      duration: UNDO_MS
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, tabs, t, addTab, allowNew, shells])

  const didInit = useRef(false)
  useEffect(() => {
    if (didInit.current) return   // StrictMode runs this twice in dev
    didInit.current = true
    if (tabs.length > 0) return
    // A tab Settings asked for (#100): opened beside the adopted ones, or in
    // place of the default one.
    const wanted = takePendingShell() ?? undefined
    // Adopt the shells that are already running before starting a new one.
    // This component keeps its tab list in local state, so navigating away and
    // back used to mount with an empty list and spawn a second pty while the
    // first went on running with nothing attached to it — one orphaned shell
    // per visit. `terminal:spawn` is idempotent per id and replays the
    // scrollback, so re-attaching is exactly what the operator wants: the
    // session they left, with its history.
    void (window.redlog.terminal.list() ?? Promise.resolve([]))
      .then((live) => {
        if (!Array.isArray(live) || live.length === 0) { addTab(wanted); return }
        setTabs(live.map((s) => ({
          id: s.id, pid: s.pid, alive: true,
          // What the pane last did, as main remembers it: the tab has no event
          // handler of its own until the next command ends, so without this a
          // re-attached tab loses its badge and its directory (2026-12-02).
          ...(s.lastExit !== undefined ? { lastExit: s.lastExit } : {}),
          ...(s.cwdFull ? { cwdFull: s.cwdFull, cwd: lastSegment(s.cwdFull) } : {}),
          ...(s.running !== undefined ? { running: s.running } : {}),
          castRecording: s.recording, castTruncated: s.castTruncated, castPaused: s.paused,
          recordingReason: s.recordingReason, recordingError: s.recordingError, castHistory: recordCastState(s.id, s)
        })))
        setActiveTab(lastActiveTabId && live.some((s) => s.id === lastActiveTabId) ? lastActiveTabId : live[0].id)
        tabCounter = Math.max(tabCounter, live.length)
        if (wanted) addTab(wanted)
      })
      .catch(() => addTab(wanted))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => onNewTerminalTab(() => {
    const shellId = takePendingShell()
    if (shellId) addTab(shellId)
  }), [addTab])

  // Remember the tab the operator is in. A mount starts with none, and that
  // must not erase what the last mount left behind.
  useEffect(() => { if (activeTab) lastActiveTabId = activeTab }, [activeTab])

  // Ask the main process which shells this machine has. Cached there, so
  // reopening the view is free; the first call on Windows enumerates WSL.
  useEffect(() => {
    void (window.redlog.terminal.shells?.() ?? Promise.resolve([]))
      .then((list) => { if (Array.isArray(list)) setShells(list) })
      .catch(() => { /* picker falls back to the single + button */ })
  }, [])

  // Only asked when a WSL shell is listed. A failed read is "unknown" and
  // leaves the menu as it was.
  useEffect(() => {
    if (!shells.some((s) => s.id.startsWith('wsl:'))) return
    let live = true
    void Promise.resolve(window.redlog.wsl?.getNetworkMode?.())
      .then((mode) => { if (live) setWslDelayed(mode === 'nat' || mode === 'not-configured') })
      .catch(() => { /* unknown: keep "hook supported" */ })
    return () => { live = false }
  }, [shells])

  // Watch shell events → update tab cwd + last exit code (audit #16). Every
  // command_end from a builtin terminal carries source + terminalId + exit +
  // cwd; we match by terminalId and stamp the label. Cheap because command_end
  // is at most one per prompt.
  useEffect(() => {
    return window.redlog.events.onNewBatch((events) => {
      const shell = events.flatMap((evt) => {
        if (evt.agentType !== 'shell') return []
        const d = evt.data as { subtype?: string; source?: string; terminalId?: string; cwd?: string; exit_code?: number; command?: string }
        return d.source === 'builtin-terminal' && d.terminalId ? [d] : []
      })
      const updates = shell.filter((d) => d.subtype === 'command_end')
      // Whether a command is running: the last start / end / boundary for a
      // terminal in this batch decides, in batch order.
      const runState = shell.filter((d) => RUN_EFFECT.has(d.subtype ?? ''))
      if (!updates.length && !runState.length) return
      setTabs((prev) => prev.map((tab) => {
        const d = updates.slice().reverse().find((update) => update.terminalId === tab.id)
        const last = runState.slice().reverse().find((update) => update.terminalId === tab.id)
        // Nothing is known while recording is paused (main drops the shell
        // events then), and a start with no text has nothing to name.
        const started = last && RUN_EFFECT.get(last.subtype ?? '') === 'start' && !tab.castPaused ? String(last.command ?? '').trim() : ''
        const running = last ? (started || undefined) : tab.running
        if (!d && running === tab.running) return tab
        return d
        ? { ...tab, running, cwd: (d.cwd && lastSegment(d.cwd)) || tab.cwd, cwdFull: d.cwd || tab.cwdFull, lastExit: d.exit_code }
        : { ...tab, running }
      }))
    })
  }, [])

  // Tab-nav shortcuts scoped to the Terminal view. Audit finding #78: ⌘T new,
  // ⌘W close active, ⌘⇧] next, ⌘⇧[ prev. Bound at window scope but active
  // only while this component is mounted (view === 'terminal' in App.tsx).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const cmd = e.ctrlKey || e.metaKey
      if (!cmd || e.defaultPrevented || isComposing(e)) return
      if (keyScope && !(e.target instanceof Node && keyScope.current?.contains(e.target))) return
      // xterm's textarea owns terminal shortcuts; ordinary fields retain their
      // editing/browser commands (including the terminal search input).
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('input, select, textarea, [contenteditable="true"]') && !target.closest('.xterm')) return
      if (e.key === 't' && !e.shiftKey && !e.altKey) { e.preventDefault(); addTab() }
      else if (e.key === 'w' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        if (activeTab) closeTab(activeTab)
      }
      // Find works from anywhere on the page, not only while xterm has focus.
      else if (e.key === 'f' && !e.shiftKey && !e.altKey && activeTab) { e.preventDefault(); setSearchOpen(true) }
      else if (e.shiftKey && (e.key === ']' || e.key === '}')) {
        e.preventDefault()
        setTabs((prev) => { const i = prev.findIndex((t) => t.id === activeTab); if (i >= 0 && prev.length > 1) setActiveTab(prev[(i + 1) % prev.length].id); return prev })
      }
      else if (e.shiftKey && (e.key === '[' || e.key === '{')) {
        e.preventDefault()
        setTabs((prev) => { const i = prev.findIndex((t) => t.id === activeTab); if (i >= 0 && prev.length > 1) setActiveTab(prev[(i - 1 + prev.length) % prev.length].id); return prev })
      }
      // Terminal font size, not window zoom: this is xterm's fontSize option,
      // not Chromium's page zoom. `=` covers ⌘= on a US layout and `+` covers
      // layouts and keyboards that send the shifted character.
      else if (!e.altKey && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        setFontSize((size) => clampFontSize(size + 1))
      }
      else if (!e.altKey && e.key === '-') {
        e.preventDefault()
        setFontSize((size) => clampFontSize(size - 1))
      }
      else if (!e.altKey && e.key === '0') {
        e.preventDefault()
        setFontSize(DEFAULT_FONT_SIZE)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeTab, addTab, closeTab, keyScope])

  return (
    // data-terminal-scope: inside it ⌘F is this buffer's search, and the app's
    // shortcut table leaves the key alone (useAppShortcuts, app:findInPage).
    <div data-terminal-scope className="flex flex-col h-full bg-redlog-bg">
      {/* Tab bar */}
      <div data-testid="terminal-tabs" className="flex items-center h-9 bg-redlog-bg border-b border-redlog-border px-pad shrink-0 gap-1">
        {/* Many tabs scroll here, sideways, rather than pushing the new-tab
            control off the end of the strip. */}
        <div data-testid="terminal-tab-scroll" className="flex flex-1 min-w-0 items-center gap-0.5 overflow-x-auto">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            data-testid="terminal-tab"
            // Where the shell is and which process it is: one hover away, not
            // repeated on a second row.
            title={tabTitle(tab, tabName(tab, tabs, fallbackName(tab)))}
            onClick={() => setActiveTab(tab.id)}
            className={`group flex shrink-0 items-center gap-1.5 px-3 h-7 rounded text-xs cursor-pointer transition-colors ${
              activeTab === tab.id
                ? 'bg-redlog-elevated text-redlog-text'
                : 'text-redlog-text-dim hover:text-redlog-text hover:bg-white/[0.03]'
            }`}
          >
            <TabState tab={tab} />
            <span data-testid="terminal-tab-name" title={tabTitle(tab, tabName(tab, tabs, fallbackName(tab)))} className={`truncate max-w-[100px] ${tab.alive ? '' : 'italic text-redlog-text-faint'}`}>{tabName(tab, tabs, fallbackName(tab))}</span>
            {/* A warning mark, not a cross: a cross beside the tab's own close
                × read as a second close button, and closed a tab (#102). */}
            {tab.alive && tab.lastExit !== undefined && tab.lastExit !== 0 && (
              <span
                className="text-xs font-mono tabular-nums text-redlog-warn bg-redlog-warn/12 px-1 rounded"
                title={t('terminal.lastExit', { code: tab.lastExit })}
              >{isFailedExit(tab.lastExit) && <TriangleAlert size={12} strokeWidth={1.5} aria-hidden className="mr-0.5 inline-block align-[-1px]" />}{tab.lastExit}</span>
            )}
            {!tab.alive && allowNew && (
              <button
                onClick={(e) => {
                  // Restart in place: swap the tab's id for a fresh one — React
                  // unmounts the dead TerminalPane and mounts a new one at the
                  // same slot with a new pty session. Preserves name + tab
                  // order + active-tab focus. Audit finding #12.
                  e.stopPropagation()
                  const newId = `term-${Date.now()}-r${++tabCounter}`
                  // A new session starts with nothing of the old one: its recording
                  // history, hook state, directory and exit code belong to the
                  // shell that ended, and would otherwise be read as the new one's.
                  setTabs((prev) => prev.map((tb) => tb.id === tab.id
                    ? { id: newId, shellId: tb.shellId, shellLabel: tb.shellLabel, seq: tb.seq, pid: 0, alive: true }
                    : tb))
                  if (activeTab === tab.id) setActiveTab(newId)
                  // Clean up the dead pane's search-addon ref
                  paneSearchRefs.current.delete(tab.id)
                }}
                className={`ml-0.5 w-6 h-6 rounded flex items-center justify-center text-redlog-safe/70 hover:text-redlog-safe hover:bg-redlog-safe/12 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-redlog-safe/40 ${HIT_AREA}`}
                title={t('terminal.restart')}
                aria-label={t('terminal.restart')}
              ><RotateCw size={16} strokeWidth={1.5} aria-hidden /></button>
            )}
            <button
              onClick={(e) => { e.stopPropagation(); closeTab(tab.id) }}
              className={`ml-0.5 w-6 h-6 rounded flex items-center justify-center text-redlog-text-faint hover:text-redlog-text hover:bg-redlog-elevated-hover opacity-60 hover:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-redlog-text-dim transition-opacity ${HIT_AREA}`}
              title={t('terminal.closeTitle')}
              aria-label={t('terminal.closeTitle')}
            >
              ×
            </button>
          </div>
        ))}
        </div>

        {/* New tab at the right end: ＋ opens one with the preferred shell in
            one click, as ⌘T does; ▾ beside it picks the shell, drawn only when
            this machine offers more than one. */}
        {allowNew && (
          <div className="relative shrink-0 flex items-center rounded">
            <button
              onClick={() => addTab()}
              className="h-7 px-2 rounded flex items-center justify-center text-redlog-text-dim hover:text-redlog-text hover:bg-white/[0.03] transition-colors text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-redlog-text-dim"
              title={`${t('terminal.newTab')} (${isMac ? '⌘T' : 'Ctrl+T'})`}
              aria-label={t('terminal.newTab')}
            >
              <span aria-hidden>＋</span>
            </button>
            {shells.length > 1 && (
              <button
                onClick={() => setShellMenuOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={shellMenuOpen}
                className="h-7 w-5 -ml-1 rounded flex items-center justify-center text-redlog-text-dim hover:text-redlog-text hover:bg-white/[0.03] transition-colors text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-redlog-text-dim"
                title={t('terminal.pickShell')}
                aria-label={t('terminal.pickShell')}
              >
                <ChevronDown size={16} strokeWidth={1.5} aria-hidden />
              </button>
            )}
            {shellMenuOpen && shells.length > 1 && (
              <>
                <ShellMenuDismiss onDismiss={() => setShellMenuOpen(false)} />
                <div
                  role="menu"
                  aria-label={t('terminal.pickShell')}
                  className="absolute right-0 top-8 z-50 min-w-[210px] rounded border border-redlog-border bg-redlog-elevated py-1 shadow-lg"
                >
                  {shells.map((sh) => (
                    <button
                      key={sh.id}
                      role="menuitem"
                      title={wslDelayed && sh.id.startsWith('wsl:') ? t('settings.wsl.natFix') : undefined}
                      onClick={() => {
                        setPreferredShell(sh.id)
                        setShellMenuOpen(false)
                        addTab(sh.id)
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 text-redlog-text hover:bg-redlog-elevated-hover focus-visible:outline-none focus-visible:bg-redlog-elevated-hover"
                    >
                      <span className="w-3 shrink-0 text-redlog-accent">{preferredShell === sh.id ? '•' : ''}</span>
                      <span className="flex-1 truncate" title={sh.command ?? sh.label}>{sh.label}</span>
                      {/* Two shells with one name (zsh from /bin and from
                          Homebrew) are told apart by where they live. */}
                      {sh.command && shells.some((o) => o !== sh && o.label === sh.label) && (
                        <span className="max-w-[10rem] shrink truncate font-mono text-xs text-redlog-text-faint" title={sh.command}>{sh.command}</span>
                      )}
                      {/* The point of the picker: an unhookable shell is
                          labelled as such before it is chosen, not after. */}
                      {sh.flavour === 'none'
                        ? <span className="shrink-0 text-xs text-redlog-warn">{t('terminal.ptyOnly')} · {t('terminal.notRecorded')}</span>
                        : wslDelayed && sh.id.startsWith('wsl:')
                        ? <span data-testid="terminal-shell-wsl-delayed" className="shrink-0 text-xs text-redlog-warn">{t('terminal.wslDelayed')}</span>
                        : <span data-testid="terminal-shell-hooked" className="shrink-0 text-xs text-redlog-text-faint">{t('terminal.hookSupported')}</span>}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Search bar (visible when toggled) */}
      {searchOpen && (
        <div className="flex items-center gap-2 px-pad py-1 border-b border-redlog-border bg-redlog-surface">
          <input
            autoFocus
            value={searchQuery}
            onChange={(e) => { setSearchQuery(e.target.value); runSearch(e.target.value, 'type') }}
            onKeyDown={(e) => {
              if (isComposing(e)) return
              if (e.key === 'Enter') { e.preventDefault(); runSearch(searchQuery, e.shiftKey ? 'prev' : 'next') }
              if (e.key === 'Escape') { e.preventDefault(); closeSearch() }
            }}
            placeholder={t('terminal.searchPlaceholder')}
            className={`flex-1 bg-redlog-surface border border-redlog-border rounded px-2 py-1 text-xs text-redlog-text font-mono focus:border-redlog-accent ${FIELD_FOCUS_RING}`}
          />
          {searchQuery && searchResult && (
            <span data-testid="terminal-search-count" role="status" className="shrink-0 text-xs font-mono tabular-nums text-redlog-text-dim">
              {searchResult.count === 0
                ? t('terminal.searchNone')
                : searchResult.count >= SEARCH_COUNT_CAP
                  ? t('terminal.searchTotal', { total: `${SEARCH_COUNT_CAP}+` })
                  : searchResult.index >= 0
                    ? t('terminal.searchPosition', { index: searchResult.index + 1, total: searchResult.count })
                    : t('terminal.searchTotal', { total: searchResult.count })}
            </span>
          )}
          <span className="shrink-0 text-xs text-redlog-text-faint">{t('terminal.escToClose')}</span>
          <button
            onClick={() => runSearch(searchQuery, 'prev')}
            className={`w-6 h-6 rounded text-xs text-redlog-text-dim hover:text-redlog-text hover:bg-white/[0.05] ${HIT_AREA}`}
            title={t('terminal.searchPrev')}
            aria-label={t('terminal.searchPrev')}
          >↑</button>
          <button
            onClick={() => runSearch(searchQuery, 'next')}
            className={`w-6 h-6 rounded text-xs text-redlog-text-dim hover:text-redlog-text hover:bg-white/[0.05] ${HIT_AREA}`}
            title={t('terminal.searchNext')}
            aria-label={t('terminal.searchNext')}
          >↓</button>
          <button
            onClick={closeSearch}
            className={`w-6 h-6 rounded text-xs text-redlog-text-dim hover:text-redlog-text hover:bg-white/[0.05] ${HIT_AREA}`}
            title={t('terminal.searchClose')}
            aria-label={t('terminal.searchClose')}
          >×</button>
        </div>
      )}


      {/* Terminal panes */}
      <div className="flex-1 min-h-0 relative">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className="absolute inset-0"
            style={{ display: activeTab === tab.id ? 'block' : 'none' }}
          >
            <TerminalPane
              id={tab.id}
              active={activeTab === tab.id}
              fontSize={fontSize}
              onSearch={() => setSearchOpen(true)}
              shellId={tab.shellId}
              adopted={tab.pid > 0}
              ended={tab.alive ? undefined : endedRecording(tab.castHistory ?? {})}
              onPid={(pid, shellLabel) => setTabs((prev) => prev.map((t) => t.id === tab.id ? withShell({ ...t, pid }, shellLabel, prev) : t))}
              onCastState={(state) => setTabs((prev) => prev.map((t) => t.id === tab.id ? { ...t, castRecording: state.recording, castTruncated: state.castTruncated, castPaused: state.paused, ...(state.paused ? { running: undefined } : {}), recordingReason: state.recordingReason, recordingError: state.recordingError, castHistory: recordCastState(tab.id, state) } : t))}
              onExit={() => setTabs((prev) => prev.map((t) => t.id === tab.id ? { ...t, alive: false, running: undefined } : t))}
              onUnhooked={(shell) => setTabs((prev) => prev.map((t) => t.id === tab.id ? { ...t, unhooked: shell } : t))}
              onSearchAddon={(addon) => { paneSearchRefs.current.set(tab.id, addon) }}
            />
          </div>
        ))}
        {tabs.length === 0 && (
          <div data-testid="terminal-empty" className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
            <p className="text-sm font-medium text-redlog-text">{t('terminal.emptyTitle')}</p>
            {allowNew && (
              <Button level="primary" onClick={() => addTab()}>
                {(() => { const sh = shells.find((s) => s.id === preferredShell) ?? shells[0]; return sh ? t('terminal.newSessionWith', { shell: sh.label }) : t('terminal.newTab') })()}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** Stamp the shell's name on a tab, with the next number among open tabs of
 *  that shell. A tab that already has both keeps them (a restart, a remount). */
function withShell(tab: Tab, shellLabel: string | undefined, all: Tab[]): Tab {
  if (!shellLabel || (tab.shellLabel === shellLabel && tab.seq)) return tab
  const taken = all.filter((o) => o.id !== tab.id && o.shellLabel === shellLabel).map((o) => o.seq ?? 0)
  return { ...tab, shellLabel, seq: Math.max(0, ...taken) + 1 }
}

/** The shell's name, numbered only while another open tab runs the same shell. */
function tabName(tab: Tab, all: Tab[], fallback: string): string {
  const name = tab.shellLabel ?? fallback
  const twins = all.filter((o) => (o.shellLabel ?? '') === (tab.shellLabel ?? '') && o.shellLabel !== undefined)
  return twins.length > 1 && tab.seq ? `${name} ${tab.seq}` : name
}

/** The tab's name, the full directory its shell reported and its process. */
function tabTitle(tab: Tab, name: string): string {
  return [name, tab.cwdFull ?? tab.cwd, tab.alive && tab.pid > 0 ? `PID ${tab.pid}` : null].filter(Boolean).join(' · ')
}

const WORD = 'shrink-0 rounded border px-1 text-xs font-mono'
const WORD_TONE = {
  warn: 'border-redlog-warn/40 bg-redlog-warn/12 text-redlog-warn',
  bad: 'border-redlog-danger/40 bg-redlog-danger/12 text-redlog-danger',
  quiet: 'border-redlog-border bg-redlog-elevated text-redlog-text-dim'
} as const

/** What the tab says about its pane. A pane that is recording, with its hook
 *  connected, is a dot and nothing else; every other state is a word, so none
 *  of them is told apart by colour alone. The word's tooltip says what the
 *  state leaves out of the record, and the pane's own line says it again in
 *  full — the strip that used to repeat both is gone. */
function TabState({ tab }: { tab: Tab }): JSX.Element {
  const { t } = useI18n()
  if (!tab.alive) {
    const ended = endedRecording(tab.castHistory ?? {})
    return ended
      ? <span data-testid="terminal-ended-recording" data-state={ended} className={`${WORD} ${WORD_TONE[ended === 'failed' ? 'bad' : 'warn']}`} title={t(ENDED_LABELS[ended][1])}>{t(ENDED_LABELS[ended][0])}</span>
      : <span data-testid="terminal-ended" className={`${WORD} ${WORD_TONE.quiet}`}>{t('terminal.meta.ended')}</span>
  }
  let word: { state: string; tone: keyof typeof WORD_TONE; text: string; title: string } | null = null
  if (tab.recordingReason === 'recording-failed') word = { state: 'failed', tone: 'bad', text: t('terminal.ended.failedShort'), title: t('terminal.recordingFailed', { reason: tab.recordingError ?? '' }) }
  else if (tab.castPaused) word = { state: 'paused', tone: 'warn', text: t('terminal.castPausedShort'), title: t('terminal.castPaused') }
  else if (tab.castTruncated) word = { state: 'truncated', tone: 'warn', text: t('terminal.castTruncatedShort'), title: t('terminal.castTruncated') }
  else if (tab.castRecording === false) word = { state: 'not-recording', tone: 'warn', text: t('terminal.castNotRecordingShort'), title: tab.recordingReason === 'no-project' ? t('terminal.noProjectRecording') : t('terminal.castNotRecording') }
  // Known only once the pane has a process; before that, say nothing.
  const hook = tab.pid > 0 && tab.unhooked
    ? <span data-testid="terminal-tab-hook" className={`${WORD} ${WORD_TONE.warn}`} title={t('terminal.noHook', { shell: tab.unhooked.split(/[\\/]/).pop() ?? tab.unhooked })}>{t('terminal.meta.hookOff')}</span>
    : null
  return (
    <>
      {word
        ? <span data-testid="terminal-tab-state" data-state={word.state} className={`${WORD} ${WORD_TONE[word.tone]}`} title={word.title}>{word.text}</span>
        // Recording, or not known yet: a dot, filled only once recording is confirmed.
        : <span data-testid="terminal-tab-state" data-state={tab.castRecording ? 'recording' : 'unknown'}
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${tab.castRecording ? 'bg-redlog-safe' : 'border border-redlog-text-faint'}`}
            title={tab.castRecording ? t('terminal.castRecording') : undefined} />}
      {hook}
    </>
  )
}

/** The one line a pane shows when its record has a gap: what is missing, in
 *  full. Null when there is nothing to say. */
function gapLine(t: (key: string, vars?: Record<string, string | number>) => string, spawnError: string | null, ended: EndedRecording | undefined, state: TerminalCastState | null): string | null {
  if (spawnError !== null) return t('terminal.spawnFailed', { reason: spawnError })
  if (ended !== undefined) return ended ? `${t('terminal.meta.ended')} · ${t(ENDED_LABELS[ended][1])}` : null
  if (!state) return null
  if (state.recordingReason === 'no-project') return t('terminal.noProjectRecording')
  if (state.recordingReason === 'recording-failed') return t('terminal.recordingFailed', { reason: state.recordingError ?? '' })
  if (state.paused) return t('terminal.castPaused')
  if (state.castTruncated) return t('terminal.castTruncated')
  if (!state.recording) return t('terminal.castNotRecording')
  return null
}

function TerminalPane({ id, active, shellId, adopted, ended, onPid, onCastState, onExit, onUnhooked, fontSize, onSearch, onSearchAddon }: {
  id: string
  active: boolean
  shellId?: string
  /** The shell was already running when this view mounted (re-attached, not spawned). */
  adopted: boolean
  /** Undefined while the shell runs; once it has ended, what its recording went through. */
  ended: EndedRecording | undefined
  onPid: (pid: number, shellLabel?: string) => void
  onCastState: (state: TerminalCastState) => void
  onExit: () => void
  onUnhooked: (shell: string | null) => void
  fontSize: number
  onSearch: () => void
  onSearchAddon: (addon: SearchAddon) => void
}): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  // False while xterm has paused its renderer; see the effect that sets it.
  const visibleRef = useRef(true)
  const fitIfVisible = useCallback((): void => {
    if (!visibleRef.current) return
    try { fitRef.current?.fit() } catch {}
  }, [])
  const { t } = useI18n()
  // Set only when this pane's shell takes no hook, i.e. its commands are not
  // being recorded. A capture gap has to be visible where the operator is
  // working, not just inferable from an empty timeline later.
  const [unhookedShell, setUnhookedShell] = useState<string | null>(null)
  const [recordingState, setRecordingState] = useState<TerminalCastState | null>(null)
  // Set when the shell never started: then there is no pane to use, which is
  // not what a recording failure of a running shell says.
  const [spawnError, setSpawnError] = useState<string | null>(null)

  // Right-click menu. xterm keeps its selection in its own model rather than the
  // DOM, so Chromium's context-menu event fires with an empty selection here and
  // the main-process handler deliberately shows nothing — this pane asks for its
  // own menu instead. Same four actions the ⌘/Ctrl keybindings already expose,
  // now discoverable for operators who reach for the mouse.
  const showContextMenu = useCallback(async (e: React.MouseEvent): Promise<void> => {
    e.preventDefault()
    const term = termRef.current
    if (!term) return
    const hasSelection = term.hasSelection()
    const picked = await window.redlog.ui.contextMenu([
      { id: 'copy', label: t('terminal.ctxCopy'), enabled: hasSelection },
      { id: 'paste', label: t('terminal.ctxPaste') },
      { type: 'separator' },
      { id: 'selectAll', label: t('terminal.ctxSelectAll') },
      { id: 'clear', label: t('terminal.ctxClear') }
    ])
    if (picked === 'copy') {
      if (hasSelection) void writeClipboard(term.getSelection())
    } else if (picked === 'paste') {
      void readClipboard().then((txt) => { if (txt) term.paste(txt) })
    } else if (picked === 'selectAll') {
      term.selectAll()
    } else if (picked === 'clear') {
      // Drops the scrollback and keeps the current prompt line, matching
      // Terminal.app's ⌘K rather than sending `clear` down the pty (which would
      // land in the log as a command the operator never ran).
      term.clear()
    }
  }, [id, t])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const retained = paneRuntimes.get(id)
    const term = retained?.term ?? new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize,
      fontFamily: TERMINAL_FONT_FAMILY,
      lineHeight: 1.3,
      theme: {
        background: TERMINAL_BACKGROUND,
        foreground: '#d4d4d4',
        cursor: '#ef4444',
        cursorAccent: TERMINAL_BACKGROUND,
        selectionBackground: '#ef444430',
        black: '#171717',
        red: '#ef4444',
        green: '#22c55e',
        yellow: '#eab308',
        blue: '#3b82f6',
        magenta: '#a855f7',
        cyan: '#06b6d4',
        white: '#d4d4d4',
        brightBlack: '#525252',
        brightRed: '#f87171',
        brightGreen: '#4ade80',
        brightYellow: '#facc15',
        brightBlue: '#60a5fa',
        brightMagenta: '#c084fc',
        brightCyan: '#22d3ee',
        brightWhite: '#f5f5f5'
      },
      allowProposedApi: true,
      scrollback: 5000
    })

    const fitAddon = retained?.fit ?? new FitAddon()
    const searchAddon = retained?.search ?? new SearchAddon()
    if (!retained) { term.loadAddon(fitAddon); term.loadAddon(searchAddon) }

    // Native-feeling clipboard on macOS: ⌘C copies the selection when there
    // IS one, else falls through to xterm's default (which sends SIGINT).
    // ⌘V pastes clipboard text as if typed. Without this handler xterm on
    // macOS captures ⌘C as SIGINT unconditionally — audit finding #13.
    term.attachCustomKeyEventHandler((e) => {
      if (!(e.metaKey || e.ctrlKey) || e.type !== 'keydown') return true
      if (e.key === 'c' && term.hasSelection()) {
        void writeClipboard(term.getSelection())
        e.preventDefault()
        return false
      }
      if (e.key === 'v') {
        void readClipboard().then((txt) => { if (txt) term.paste(txt) })
        e.preventDefault()
        return false
      }
      if (e.key === 'f') {
        // Trigger the shared search input at the top of the pane.
        onSearch()
        e.preventDefault()
        return false
      }
      return true
    })

    if (term.element) el.appendChild(term.element)
    else term.open(el)

    termRef.current = term
    fitRef.current = fitAddon
    searchRef.current = searchAddon
    onSearchAddon(searchAddon)

    const updateCastState = (state: TerminalCastState): void => { setRecordingState(state); onCastState(state) }
    const runtime: PaneRuntime = retained ?? {
      term, fit: fitAddon, search: searchAddon, alive: true, pid: 0,
      castState: null, unhookedShell: null, setupHold: null, handlers: null, dispose: () => {}
    }
    runtime.handlers = { pid: onPid, state: updateCastState, exit: onExit, unhooked: (shell) => { setUnhookedShell(shell); onUnhooked(shell) }, spawnFailed: setSpawnError }
    if (!retained) {
      paneRuntimes.set(id, runtime)
      // Keep receiving output while detached. Only pane close/process exit
      // ends these subscriptions; remounting must not replay the IPC tail twice.
      // Flow control: main pauses the pty while too much output is unparsed
      // here, so each write reports back once xterm has parsed it.
      const ack = createAckBatcher((chars) => window.redlog.terminal.ack?.(id, chars))
      // A pane the app has just spawned gets RedLog's own setup line from the
      // pty; its display is held until that line's clear. An adopted pane
      // (replay of a running shell) and any pane on Windows, where the clear
      // sequences are not recorded, are drawn as they come.
      const hold = adopted || isWindows ? null : createSetupHold({ write: (d, done) => term.write(d, done), ack })
      runtime.setupHold = hold
      const unsubData = window.redlog.terminal.onData(id, data => {
        if (hold) hold.push(data)
        else term.write(data, () => ack(data.length))
      })
      const unsubExit = window.redlog.terminal.onExit(id, () => {
        runtime.alive = false
        hold?.release()
        term.write('\r\n\x1b[90m[process exited]\x1b[0m\r\n')
        if (runtime.handlers) runtime.handlers.exit()
        else disposePaneRuntime(id)
      })
      const unsubCast = window.redlog.terminal.onCastState(id, state => {
        runtime.castState = state
        runtime.handlers?.state(state)
      })
      const input = term.onData(data => window.redlog.terminal.write(id, data))
      const resize = term.onResize(({ cols, rows }) => window.redlog.terminal.resize(id, cols, rows))
      runtime.dispose = () => { hold?.dispose(); unsubData(); unsubExit(); unsubCast?.(); input.dispose(); resize.dispose(); term.dispose() }
    } else {
      onPid(runtime.pid, runtime.shellLabel)
      if (runtime.castState) updateCastState(runtime.castState)
      setUnhookedShell(runtime.unhookedShell)
      onUnhooked(runtime.unhookedShell)
      if (!runtime.alive) onExit()
    }

    // xterm 6 pauses its renderer while the screen is off-screen and applies a
    // resize only on resuming, yet its scrollbar already sizes the scroll range
    // from the new row count. Output that lands in between clamps the scroll
    // position and parks the pane in the middle of its scrollback. Hidden tabs
    // and a terminal just re-attached to a new container are both paused, so
    // refit only after xterm has painted again: that is the first moment its
    // dimensions are current, and it does not depend on which of the two
    // observers is told first.
    const screen = term.element?.querySelector('.xterm-screen')
    const observeVisibility = !!screen && typeof IntersectionObserver !== 'undefined'
    visibleRef.current = !retained || !observeVisibility
    let rendered: IDisposable | undefined
    const visibility = observeVisibility
      ? new IntersectionObserver((entries) => {
        rendered?.dispose()
        rendered = undefined
        if (!entries[entries.length - 1].isIntersecting) { visibleRef.current = false; return }
        rendered = term.onRender(() => {
          rendered?.dispose()
          visibleRef.current = true
          fitIfVisible()
        })
        term.refresh(0, term.rows - 1)
      }, { threshold: 0 })
      : null
    if (visibility && screen) visibility.observe(screen)

    // Refit once the pane has settled, not on every frame of a drag.
    const fits = createFitScheduler(fitIfVisible)
    const resizeObserver = new ResizeObserver(() => fits.schedule())
    resizeObserver.observe(el)

    requestAnimationFrame(() => {
      fitIfVisible()
      if (retained) return
      window.redlog.terminal.spawn(id, term.cols || 80, term.rows || 24, shellId)
        .then(r => {
          runtime.pid = r.pid
          runtime.shellLabel = r.shellLabel
          runtime.castState = r
          runtime.unhookedShell = r.hookSourced ? null : r.shell
          // No setup line was sent to a pane that takes no hook.
          if (!r.hookSourced) runtime.setupHold?.release()
          runtime.handlers?.pid(r.pid, r.shellLabel)
          runtime.handlers?.state(r)
          runtime.handlers?.unhooked(runtime.unhookedShell)
        })
        .catch(error => {
          runtime.alive = false
          runtime.setupHold?.release()
          runtime.castState = { recording: false, castTruncated: false, paused: false, recordingReason: 'recording-failed', recordingError: String(error) }
          runtime.handlers?.spawnFailed(String(error))
          runtime.handlers?.state(runtime.castState)
          runtime.handlers?.exit()
          if (!runtime.handlers) disposePaneRuntime(id)
        })
    })

    return () => {
      // A frame queued by this mount must not refit a terminal that the next
      // mount has already moved into its own container.
      visibleRef.current = false
      rendered?.dispose()
      visibility?.disconnect()
      resizeObserver.disconnect()
      fits.cancel()
      runtime.handlers = null
      if (!runtime.alive) disposePaneRuntime(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // Live-apply font-size changes without recreating the terminal.
  useEffect(() => {
    if (!termRef.current) return
    termRef.current.options.fontSize = fontSize
    fitIfVisible()
  }, [fontSize, fitIfVisible])

  useEffect(() => {
    if (active && fitRef.current) {
      requestAnimationFrame(() => {
        fitIfVisible()
        try { termRef.current?.focus() } catch {}
      })
    }
  }, [active, fitIfVisible])

  const gap = gapLine(t, spawnError, ended, recordingState)
  return (
    <div className="w-full h-full flex flex-col">
      {gap !== null && (
        <div role="status" data-testid="terminal-recording-gap" className="shrink-0 px-3 py-2 border-b border-redlog-warn/30 bg-redlog-warn/12 text-xs text-redlog-warn">
          {gap}
        </div>
      )}
      {unhookedShell && ended === undefined && (
        <div
          role="status"
          data-testid="terminal-no-hook"
          className="shrink-0 flex items-start gap-2 px-3 py-1.5 border-b border-redlog-border bg-redlog-warn/12 text-xs text-redlog-text-dim"
        >
          <TriangleAlert size={16} strokeWidth={1.5} aria-hidden className="text-redlog-warn shrink-0" />
          <span>{t('terminal.noHook', { shell: unhookedShell.split(/[\\/]/).pop() ?? unhookedShell })}</span>
        </div>
      )}
      <div ref={containerRef} className="flex-1 min-h-0" onContextMenu={showContextMenu} />
    </div>
  )
}

/** Closes the shell menu on Escape or a press outside it. It used to be a
 *  transparent full-window layer that ignored Escape and swallowed the first
 *  click anywhere else (UI v2 friction list). */
function ShellMenuDismiss({ onDismiss }: { onDismiss: () => void }): null {
  const latest = useRef(onDismiss)
  latest.current = onDismiss
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      latest.current()
    }
    const onDown = (e: MouseEvent): void => {
      if (!(e.target instanceof Element) || !e.target.closest('[role="menu"], [aria-haspopup]')) latest.current()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('mousedown', onDown)
    return () => { window.removeEventListener('keydown', onKey, true); document.removeEventListener('mousedown', onDown) }
  }, [])
  return null
}
