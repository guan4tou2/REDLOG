import { useEffect } from 'react'
import { appShortcuts } from '../lib/shortcuts'
import { DEFAULT_ORDER, type SidebarViewId, NUMBERED_SLOTS } from '../lib/sidebarOrder'
import { OPEN_RECORDING_STATUS } from '../lib/shellStore'
import { isMac } from '../lib/platform'
import { toggleRecordingWithFeedback } from '../lib/recordingToggle'
import { readNavigateRequest } from '../lib/navigation'
import { toggleTerminalDrawer } from '../lib/shellStore'

type View = SidebarViewId | 'settings'

// ---- Navigation-order helpers (shared with DashboardView) ---- //


/** A listbox that pops up from a control (a session picker, a suggestion
 *  list), where letters choose an option. A page's own list is marked
 *  `data-list-keyboard` (lib/useListKeyboard) and is not one. */
function isPopupListbox(el: HTMLElement | null | undefined): boolean {
  const box = el?.closest?.('[role="listbox"]')
  return !!box && !box.hasAttribute('data-list-keyboard')
}

export function currentShortcutOrder(): View[] {
  return DEFAULT_ORDER.slice(0, NUMBERED_SLOTS) as View[]
}

export function viewForShortcut(num: number): View | null {
  const order = currentShortcutOrder()
  return num >= 1 && num <= order.length ? order[num - 1] : null
}

/**
 * xterm's hidden helper textarea is focused whenever the Terminal is, so as a
 * "text field" it would swallow ⌘K for as long as that view is open. It is not
 * one for a modifier chord: every chord xterm turns into terminal input (Ctrl+K
 * is kill-line) it cancels and stops before the window sees it, and the ones
 * the Terminal binds itself — ⌘C/⌘V/⌘F in its key handler, ⌘T/⌘W/⌘=/⌘-/⌘0/⌘⇧[ ]
 * on the window — overlap the app table only at ⌘F, which stays the
 * Terminal's search. A chord already handled (defaultPrevented) is left alone.
 */
function terminalPassesChord(el: HTMLElement | null, e: KeyboardEvent, id: string): boolean {
  return !!el?.classList?.contains('xterm-helper-textarea') &&
    (e.metaKey || e.ctrlKey) && !e.defaultPrevented && id !== 'app:findInPage'
}

// ---- Hook ---- //

export function useAppShortcuts(
  project: { id: string; name: string; readOnly?: boolean } | null,
  view: View,
  setView: (v: View) => void,
  setPaletteOpen: (open: boolean) => void,
  t: (key: string, params?: Record<string, string | number>) => string,
  jump: (target: string) => void,
  toggleShortcuts: () => void = () => {}
): void {
  // Cmd/Ctrl+1..3 open the three top-bar views (lib/sidebarOrder.ts).
  //
  // Also handles a few app-wide shortcuts that don't fit the numeric-nav bucket.
  // Audit finding #78 batched here; per-view shortcuts (Cmd+T new tab, Cmd+W close
  // tab) are handled inside the terminal view where they can hit the right
  // handler without conflicting with system shortcuts elsewhere.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!project) return
      // Dispatch off the one table (lib/shortcuts.ts) rather than a ladder of
      // hand-written conditions. The table is what the Dashboard cheatsheet
      // and the Timeline's `?` panel render, so a binding that works and a
      // binding that is documented are now the same fact — the cheatsheet had
      // drifted four bindings behind before this.
      const rows = appShortcuts(currentShortcutOrder(), isMac)
      const hit = rows.find((r) => r.match?.(e))
      if (!hit) return

      // Only the rows that ask for it yield to a focused text field. A blanket
      // guard here is what broke Cmd+1..9 while the Terminal was open — xterm
      // keeps a hidden textarea focused for as long as that view is mounted.
      if (hit.guardTyping) {
        const el = e.target as HTMLElement | null
        const tag = el?.tagName?.toLowerCase()
        // A <select> and a combobox take a bare letter too (type-ahead), so
        // `m` and `?` stay theirs; a chord such as ⌘K still works. A page's
        // list (the Feed's rows are a listbox) is not typing: `m` marks there.
        const chord = e.metaKey || e.ctrlKey
        const typing = tag === 'input' || tag === 'textarea' || el?.isContentEditable
          || (!chord && (tag === 'select' || el?.getAttribute?.('role') === 'combobox' || isPopupListbox(el)))
        if (typing && !terminalPassesChord(el, e, hit.id)) return
      }

      if (hit.scope === 'nav') {
        const target = hit.id === 'nav:settings' ? ('settings' as View) : viewForShortcut(parseInt(hit.keys.slice(-1)))
        if (!target) return
        e.preventDefault()
        // UI v2 §12.2: ⌘1 opens the recording status, ⌘7 toggles the drawer.
        if (target === 'dashboard') { window.dispatchEvent(new Event(OPEN_RECORDING_STATUS)); return }
        if (target === 'terminal') { if (!project?.readOnly) toggleTerminalDrawer(); return }
        setView(target)
        return
      }

      switch (hit.id) {
        case 'app:palette': {
          // §10: Cmd+K is the same palette on every view. It used to mean two
          // different things — the Timeline's local fuzzy search there, the
          // Search sidebar page everywhere else — so an operator had to know
          // which surface they were on to know what the key did.
          e.preventDefault()
          setPaletteOpen(true)
          return
        }
        case 'app:shortcuts': {
          // The Timeline's own `?` handler opens the same panel with the
          // Timeline's keys first; answering here too would open it twice.
          if (view === 'timeline') return
          e.preventDefault()
          toggleShortcuts()
          return
        }
        case 'app:findInPage': {
          // Inside a terminal (the drawer, or a pane on its own: the picker's,
          // first run's), ⌘F is that terminal's buffer search. The key is left
          // uncancelled for TerminalView's own listener: had this cancelled it,
          // the search opened only when that listener happened to run first,
          // which is the order the effects last ran in (Linux package smoke of
          // e2e/terminal-session-rotation.spec.ts, #295 at 10bf69bf).
          if ((e.target as HTMLElement | null)?.closest?.('[data-testid="terminal-drawer"], [data-terminal-scope]')) return
          // §5.7 / §10: in-page filtering is Cmd+F, which every other desktop
          // app has already taught. The view that has a filter takes it; the
          // ones that do not simply ignore the event.
          e.preventDefault()
          window.dispatchEvent(new CustomEvent('redlog:find-in-page'))
          return
        }
        case 'app:terminalDrawer': {
          e.preventDefault()
          // An archived project spawns no shell (spec §10.2).
          if (!project?.readOnly) toggleTerminalDrawer()
          return
        }
        case 'app:quickMark': {
          const at = e.target as HTMLElement | null
          if (e.repeat || at?.closest?.('[role="dialog"], [role="alertdialog"], [role="menu"]') || isPopupListbox(at)) return
          // An archived project writes nothing (spec §10.2).
          if (project?.readOnly) return
          e.preventDefault()
          window.dispatchEvent(new Event('redlog:open-marker'))
          return
        }
        case 'app:toggleRecording': {
          e.preventDefault()
          // Read-only records nothing: ⌘. has nothing to switch (spec §10.2).
          if (project?.readOnly) return
          void toggleRecordingWithFeedback(t)
          return
        }
        case 'app:hudCorner': {
          // Clockwise around the four corners: up = TL, right = TR, down = BR, left = BL.
          // Reads as "pick the corner in that direction on a compass rose."
          // Cmd+Shift+Alt rather than Cmd+Alt because macOS Sequoia's window tiling grabs
          // the latter before the app sees it (audit finding #53).
          const corner: 'tl' | 'tr' | 'bl' | 'br' =
            e.key === 'ArrowUp' ? 'tl'
              : e.key === 'ArrowRight' ? 'tr'
                : e.key === 'ArrowDown' ? 'br'
                  : 'bl'
          e.preventDefault()
          window.redlog.overlay.moveToCorner(corner)
        }
      }
    }
    // The status bar's fault counters live below the view switcher and cannot
    // reach `setView` directly, so they ask by event (§9 — an issue names the
    // view where it can be dealt with).
    const onNavigate = (e: Event): void => {
      const request = readNavigateRequest((e as CustomEvent<unknown>).detail)
      if (!request) return
      if (request.jump) jump(request.target)
      else setView(request.target as View)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('redlog:navigate', onNavigate)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('redlog:navigate', onNavigate)
    }
    // `view` is read inside the handler to route Cmd+K in Timeline to the local
    // palette rather than the Search sidebar (v0.6.91 W3).
  }, [project, t, view, setView, setPaletteOpen, jump, toggleShortcuts])
}
