import { useSyncExternalStore } from 'react'

// UI v2 shell state (docs/UIUX-STANDARD.md §28): the shared right-hand
// Inspector and the bottom Terminal drawer. Both are opened from places that
// are not their parents — a view claims the Inspector, the recording popover,
// a shortcut or a setup command opens the drawer — so they live in a small
// external store rather than in App state passed down through every view.
//
// Readers subscribe with a selector (`useShell(s => s.drawerOpen)`), so a
// component re-renders only when the value it reads changes.

/** Where the Inspector's row sits in the claimant's list: drawn as ‹ N/M ›.
 *  `onStep` selects the row at that index; the list highlights and scrolls
 *  to it. The ends stop, they do not wrap. */
export interface InspectorStep {
  index: number
  total: number
  onStep: (index: number) => void
}

/** The view that has put content in the Inspector. One at a time: a second
 *  claim replaces the first, which is then told to close. */
export interface InspectorClaim {
  /** Stable per claimant, e.g. `timeline`. */
  owner: string
  /** Accessible name of the panel while this claim holds it. */
  label: string
  /** Called when the shell closes the Inspector (Esc, a view change). */
  onClose: () => void
  step?: InspectorStep
}

export interface ShellState {
  /** The open project is read-only (archived or an imported bundle). App
   *  keeps it current; pages offering a write hide or disable it (§10.2). */
  readOnly: boolean
  inspector: InspectorClaim | null
  /** The element the Inspector's content is portalled into. */
  inspectorSlot: HTMLElement | null
  drawerOpen: boolean
  /** Bumped on every request to open the drawer, so an already-open drawer
   *  still takes focus when asked again. */
  drawerFocus: number
  /** How far the main row has given way (TopBar): 1 tight (no IP address,
   *  no recording word), 2 compact (views to the context row, mark and the
   *  terminal into More), 3 the IP and recording status to the context row. */
  barSqueeze: 0 | 1 | 2 | 3
  /** The context row's place for the Feed's reading controls (UI v2 §9.2):
   *  the Feed portals them in, so they sit beside the filter. */
  feedSlot: HTMLElement | null
}

let state: ShellState = { readOnly: false, inspector: null, inspectorSlot: null, drawerOpen: false, drawerFocus: 0, barSqueeze: 0, feedSlot: null }
const listeners = new Set<() => void>()

function set(patch: Partial<ShellState>): void {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

export function _getShellState(): ShellState { return state }

/** One value of the shell state. Re-renders only when that value changes. */
export function useShell<T>(select: (s: ShellState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state), () => select(state))
}

/** Put content in the Inspector. Returns the release, which is a no-op once
 *  another claim has replaced this one. */
export function claimInspector(claim: InspectorClaim): () => void {
  const previous = state.inspector
  set({ inspector: claim })
  if (previous && previous !== claim) previous.onClose()
  return () => { if (state.inspector === claim) set({ inspector: null }) }
}

/** Close whatever the Inspector shows. The claimant decides what closing
 *  means for it; its release then empties the panel. */
export function closeInspector(): void {
  const claim = state.inspector
  if (!claim) return
  set({ inspector: null })
  claim.onClose()
}

export function setFeedSlot(slot: HTMLElement | null): void {
  if (state.feedSlot !== slot) set({ feedSlot: slot })
}

export function setInspectorSlot(slot: HTMLElement | null): void {
  if (state.inspectorSlot !== slot) set({ inspectorSlot: slot })
}

// Whether the open project is read-only: a path that writes and is not inside
// a component that knows the project (a paste handler, a module-level action)
// asks here, and a page reads it with useProjectReadOnly().
export function setProjectReadOnly(value: boolean): void { if (state.readOnly !== value) set({ readOnly: value }) }
export function isProjectReadOnly(): boolean { return state.readOnly }
export function useProjectReadOnly(): boolean { return useShell((s) => s.readOnly) }

/** Read-only spawns no shell (spec §10.2): every way in ends here. */
export function openTerminalDrawer(): void {
  if (state.readOnly) return
  set({ drawerOpen: true, drawerFocus: state.drawerFocus + 1 })
}
export function closeTerminalDrawer(): void { if (state.drawerOpen) set({ drawerOpen: false }) }
export function toggleTerminalDrawer(): void { if (state.drawerOpen) closeTerminalDrawer(); else openTerminalDrawer() }

/** Tests only. */
export function setBarSqueeze(level: ShellState['barSqueeze']): void { if (state.barSqueeze !== level) set({ barSqueeze: level }) }

export function _resetShellState(): void {
  state = { readOnly: false, inspector: null, inspectorSlot: null, drawerOpen: false, drawerFocus: 0, barSqueeze: 0, feedSlot: null }
  for (const listener of listeners) listener()
}

/** Window event that opens the recording status popover (⌘1, the palette). */
export const OPEN_RECORDING_STATUS = 'redlog:open-recording-status'
