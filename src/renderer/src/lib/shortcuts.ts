import { primaryLabelKey } from './sidebarOrder'
// Shared source of truth for the keyboard-shortcut cheatsheet, in the same
// spirit as sidebarOrder.ts. The Dashboard used to hand-write its own list of
// key/label pairs, so every shortcut added to App.tsx's keydown handler after
// that list was written stayed invisible: ⌘K (fuzzy palette), ⌘. (pause and
// resume recording), ⌘⇧⌥+Arrow (snap the HUD to a corner) and the Terminal's
// four tab bindings were all live and undocumented. Anything the app binds
// belongs in the table below; a surface that wants to show shortcuts renders
// from it rather than restating them.
//
// Behaviour still lives with the handlers — this table describes, it does not
// dispatch. That is a deliberate limit: wiring dispatch through here would
// mean routing Timeline's and Terminal's view-scoped handlers through a global
// registry for the sake of a help panel. Keeping it descriptive costs one
// discipline, which the header comment above states: bind a key, add a row.

/** Electron accelerator for quick-mark. Mirrors `QUICK_MARK_ACCELERATOR` in
 *  `src/core/shortcuts.ts` — the main and renderer bundles share no module
 *  graph (see ARCHITECTURE.md; renderer types are hand-mirrored too), so this
 *  is restated rather than imported. `test/shortcuts.test.ts` imports both and
 *  fails if they drift apart. */
export const QUICK_MARK_ACCELERATOR = 'CommandOrControl+Shift+M'

/** Mirrors `HUD_PASSTHROUGH_ACCELERATOR` in `src/core/shortcuts.ts`, checked
 *  by `test/shortcuts.test.ts` for the same reason as the marker chord. */
export const HUD_PASSTHROUGH_ACCELERATOR = 'CommandOrControl+Shift+P'

/** Mirrors `QUICK_SHOT_ACCELERATOR` in `src/core/shortcuts.ts`. */
export const QUICK_SHOT_ACCELERATOR = 'CommandOrControl+Shift+2'

export const ACTIVITY_DELIVERY_SHORTCUT = 'p'

export type ShortcutScope = 'nav' | 'app' | 'terminal' | 'timeline'

export interface ShortcutRow {
  /** Stable identity. The handler dispatches on it; the table describes it. */
  id: string
  /** Keys drawn the way the current platform writes them. */
  keys: string
  /** i18n key of the description. */
  label: string
  scope: ShortcutScope
  /**
   * True when this keyboard event is this shortcut. Present on rows the app
   * binds itself; absent on mouse gestures and on rows whose handler lives
   * somewhere this module cannot see (the Terminal's tab keys are scoped to a
   * mounted view). A row without a matcher is documentation only — which is
   * still the point, since an undocumented binding is the failure this table
   * exists to prevent.
   */
  match?: (e: KeyboardEvent) => boolean
  /**
   * Whether a focused text field should swallow this shortcut.
   *
   * Not a blanket rule, and getting it wrong is invisible until someone is in
   * the Terminal: xterm keeps a hidden textarea focused at all times, so a
   * global "am I typing?" guard silently disables every shortcut for as long
   * as that view is open — which is how ⌘1..9 stopped working, caught by
   * `e2e/app-shell.spec.ts`.
   *
   * A ⌘ chord over a digit cannot be mistaken for typing, so navigation is
   * never guarded. ⌘K and ⌘/ are, because a text field may reasonably want
   * them; arrow chords are, because arrows still have to move a caret.
   */
  guardTyping?: boolean
}

const mod = (e: KeyboardEvent): boolean => e.metaKey || e.ctrlKey
/** Plain ⌘/Ctrl — no Shift, no Alt. Keeps ⌘K from also firing on ⌘⇧K. */
const plainMod = (e: KeyboardEvent): boolean => mod(e) && !e.shiftKey && !e.altKey

const MAC_GLYPH: Record<string, string> = {
  CommandOrControl: '⌘',
  Command: '⌘',
  Control: '⌃',
  Shift: '⇧',
  Alt: '⌥'
}

/** Draw an Electron accelerator the way each platform writes it: glyphs run
 *  together on macOS (`⌘⇧M`), spelled-out and plus-joined elsewhere
 *  (`Ctrl+Shift+M`). */
export function formatAccelerator(accelerator: string, isMac: boolean): string {
  const parts = accelerator.split('+')
  return isMac
    ? parts.map((p) => MAC_GLYPH[p] ?? p).join('')
    : parts.map((p) => (p === 'CommandOrControl' ? 'Ctrl' : p)).join('+')
}

/** Every shortcut the app binds, in the order the cheatsheet shows them.
 *  `order` is the navigation order — fixed since §5.3, though this still takes
 *  it as a parameter rather than importing it, so a test can pass a short list
 *  and assert the numbering without standing up the shell. Settings is
 *  ⌘, and is not part of it. */
export function appShortcuts(order: readonly string[], isMac: boolean): ShortcutRow[] {
  const m = isMac ? '⌘' : 'Ctrl+'
  const nav: ShortcutRow[] = order.map((view, i) => ({
    id: `nav:${view}`,
    keys: `${m}${i + 1}`,
    // UI v2 §12.2: ⌘1 opens the recording status (the overview's job), ⌘7
    // the terminal drawer; the rest name the view they open.
    label: view === 'dashboard' ? 'shell.captureStatus' : view === 'terminal' ? 'shell.toggleTerminal' : primaryLabelKey(view),
    scope: 'nav',
    match: (e) => plainMod(e) && e.key === String(i + 1)
  }))
  nav.push({
    // Settings is ⌘, as in every macOS app (Ctrl+, elsewhere), and still ⌘9.
    id: 'nav:settings',
    keys: isMac ? '⌘, ⌘9' : 'Ctrl+, Ctrl+9',
    label: 'sidebar.settings',
    scope: 'nav',
    match: (e) => plainMod(e) && (e.key === ',' || e.key === '9')
  }, {
    // Handled in App.tsx: the way back through the trail first, then the
    // views visited. Documentation only here.
    id: 'nav:back',
    keys: isMac ? '⌘[' : 'Alt+←',
    label: 'shell.navBack',
    scope: 'nav'
  }, {
    id: 'nav:forward',
    keys: isMac ? '⌘]' : 'Alt+→',
    label: 'shell.navForward',
    scope: 'nav'
  })

  return [
    ...nav,
    {
      // One palette, every view — ⌘K is the jumper. ⌘/ is bound to it as an
      // alias, and the Search *view* is the explorer: a dropdown cannot
      // filter, sort, or let you read forty results one by one, and "find the
      // evidence afterwards" is a core use, not a jump.
      id: 'app:palette', keys: `${m}K`, label: 'dashboard.palette', scope: 'app',
      guardTyping: true,
      // macOS sends `Unidentified` as `key` for ⌘/ (the system Help-menu
      // grab), so `code` is what actually matches for that alias.
      match: (e) => mod(e) && (e.key === 'k' || e.key === 'K' || e.key === '/' || e.code === 'Slash')
    },
    {
      // t16j polish: `?` opens the key list on every page, not only the
      // Timeline. The Timeline answers it itself, with its own keys first.
      id: 'app:shortcuts', keys: '?', label: 'dashboard.shortcutsHelp', scope: 'app',
      guardTyping: true,
      match: (e) => e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey
    },
    {
      // The built-in terminal is a drawer under the views (UI v2). Ctrl on
      // every platform: ⌘` is the macOS window switcher.
      id: 'app:terminalDrawer', keys: isMac ? '⌃`' : 'Ctrl+`', label: 'shell.toggleTerminal', scope: 'app',
      match: (e) => e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.code === 'Backquote' || e.key === '`')
    },
    {
      id: 'app:findInPage', keys: `${m}F`, label: 'dashboard.findInPage', scope: 'app',
      guardTyping: true,
      match: (e) => mod(e) && (e.key === 'f' || e.key === 'F')
    },
    {
      id: 'app:toggleRecording', keys: `${m}.`, label: 'dashboard.toggleRecording', scope: 'app',
      match: (e) => mod(e) && e.key === '.'
    },
    {
      id: 'app:addMarker',
      keys: formatAccelerator(QUICK_MARK_ACCELERATOR, isMac),
      label: 'dashboard.addMarker',
      scope: 'app'
      // Registered by the main process as a global accelerator, so the
      // renderer never sees the key — documentation only, deliberately.
    },
    {
      // UI v2 §13.6: `m` opens the same marker form, from inside the app. A
      // text field, the terminal (its hidden textarea) and an open dialog
      // keep the letter.
      id: 'app:quickMark', keys: 'M', label: 'dashboard.quickMark', scope: 'app',
      guardTyping: true,
      match: (e) => (e.key === 'm' || e.key === 'M') && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey
    },
    {
      id: 'app:screenshot',
      keys: formatAccelerator(QUICK_SHOT_ACCELERATOR, isMac),
      label: 'dashboard.screenshotNow',
      scope: 'app'
      // Global accelerator — documentation only, like the marker chord.
    },
    {
      id: 'app:hudCorner',
      keys: isMac ? '⌘⇧⌥↑↓←→' : 'Ctrl+Shift+Alt+↑↓←→',
      label: 'dashboard.hudCorner',
      scope: 'app',
      guardTyping: true,
      match: (e) => mod(e) && e.altKey && e.shiftKey && HUD_ARROWS.includes(e.key)
    },
    {
      id: 'app:hudPassThrough',
      keys: formatAccelerator(HUD_PASSTHROUGH_ACCELERATOR, isMac),
      label: 'dashboard.hudPassThrough',
      scope: 'app'
      // Global accelerator, like the marker chord — deliberately no matcher.
    },
    {
      // #102: Ctrl+Q is a terminal key, so Windows and Linux quit on
      // Ctrl+Shift+Q. Read by the main process ahead of the page (a focused
      // terminal would otherwise swallow it), so documentation only here.
      id: 'app:quit',
      keys: isMac ? '⌘Q' : 'Ctrl+Shift+Q',
      label: 'palette.quit',
      scope: 'app'
    },
    { id: 'term:new', keys: `${m}T`, label: 'dashboard.terminalNewTab', scope: 'terminal' },
    { id: 'term:close', keys: `${m}W`, label: 'dashboard.terminalCloseTab', scope: 'terminal' },
    { id: 'term:cycle', keys: isMac ? '⌘⇧[ ]' : 'Ctrl+Shift+[ ]', label: 'dashboard.terminalCycleTab', scope: 'terminal' },
    { id: 'term:font', keys: isMac ? '⌘= ⌘- ⌘0' : 'Ctrl+= Ctrl+- Ctrl+0', label: 'dashboard.terminalFontSize', scope: 'terminal' }
  ]
}

export const HUD_ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']

/**
 * Timeline-scoped keys and gestures, for the `?` panel. Grouped the way the
 * panel renders them. These live here rather than inline in Timeline.tsx for
 * the same reason the app-level ones do: a binding and its documentation
 * drift the moment they are written in two places.
 */
export interface ShortcutGroup {
  label: string
  rows: Array<{ keys: string; label: string }>
}

export function timelineShortcuts(isMac: boolean): ShortcutGroup[] {
  const m = isMac ? '⌘' : 'Ctrl+'
  return [
    {
      label: 'timeline.help.group.filter',
      rows: [
        { keys: '/', label: 'timeline.help.slash' },
        { keys: `${m}F`, label: 'timeline.help.findInPage' },
        { keys: 'Alt-click', label: 'timeline.help.soloLane' },
        { keys: 'Esc', label: 'timeline.help.escFilter' }
      ]
    },
    {
      label: 'timeline.help.group.focus',
      rows: [
        { keys: 'f', label: 'timeline.help.focusChain' },
        { keys: 'click', label: 'timeline.help.selectDot' },
        { keys: '← →', label: 'timeline.help.walkTime' },
        { keys: '⌥← ⌥→', label: 'timeline.help.walkLane' },
        { keys: '↑ ↓', label: 'timeline.help.walkCrossLane' },
        { keys: '⇧← ⇧→', label: 'timeline.help.walkState' },
        { keys: 'Home / End', label: 'timeline.help.walkEnds' },
        { keys: 'Enter', label: 'timeline.help.toggleInspector' },
        { keys: 'a', label: 'timeline.help.openInActivity' }
      ]
    },
    {
      label: 'timeline.help.group.timeline',
      rows: [
        { keys: 'Right-click', label: 'timeline.help.dropMarker' },
        { keys: 'drag minimap', label: 'timeline.help.zoom' },
        { keys: 'drag window', label: 'timeline.help.focusWindow' },
        { keys: 'click cluster', label: 'timeline.help.expandCluster' },
        { keys: 'double-click', label: 'timeline.help.zoomHere' },
        { keys: '+ − 0', label: 'timeline.help.zoomKeys' }
      ]
    },
    {
      label: 'timeline.help.group.detail',
      rows: [
        { keys: 'click ▶', label: 'timeline.help.expandBody' },
        { keys: 'click cause chip', label: 'timeline.help.jumpCause' },
        { keys: 'Copy full', label: 'timeline.help.copyFull' }
      ]
    }
    // `?` itself is listed with the app's keys, which the panel shows below
    // these: it opens this panel on every page now.
  ]
}
