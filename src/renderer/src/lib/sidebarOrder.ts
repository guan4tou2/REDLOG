// The navigation order (docs/UIUX-STANDARD.md §5.3).
//
// This used to be a user-reorderable list persisted to localStorage, with
// load/save/subscribe machinery and a drag gesture in the sidebar. §5.3 fixes
// it instead: ⌘1..7 and ⌘9 always mean the same view, and the number is printed on
// the row.
//
// Those two facts depend on each other. While rows could be dragged, the
// number was a property of the operator's current arrangement rather than of
// the view, so printing it would have taught the wrong thing — and ⌘2 had in
// fact already drifted off the sidebar once, which is why the shared order
// module was created in the first place. Fixing the order is what lets the
// number be shown, and showing the number is what makes the shortcut
// learnable without the ? panel.
//
// Settings is not in this list: it is ⌘, and ⌘9, and not part of the
// numbered run.

export type SidebarViewId =
  | 'dashboard' | 'timeline' | 'transcript' | 'terminal' | 'evidence' | 'screenshots'
  | 'targets' | 'scope' | 'loot' | 'search' | 'http_history'

// The numbered run. UI v2 keeps what each number meant (UI-V2-REDESIGN-SPEC
// §12.2), so a key already learned still reaches the same content; this is
// the one table, and the spec says it may still change:
//   ⌘1 dashboard     opens the recording status popover (the overview's job)
//   ⌘2 search        Feed
//   ⌘3 timeline      Timeline
//   ⌘4 http_history  Targets, HTTP page
//   ⌘5 targets       Targets
//   ⌘6 evidence      Targets, Evidence page
//   ⌘7 terminal      opens or closes the terminal drawer
// ⌘9 and ⌘, are Settings (lib/shortcuts.ts).
export const DEFAULT_ORDER: SidebarViewId[] = [
  'dashboard', 'search', 'timeline', 'http_history', 'targets', 'evidence', 'terminal'
]
export const NUMBERED_SLOTS = 7

/** The three views on the top bar (UI v2 §28.2), in the order drawn. Their
 *  chords come from DEFAULT_ORDER: Feed ⌘2, Targets ⌘5, Timeline ⌘3. */
export const TOP_VIEWS: SidebarViewId[] = ['search', 'targets', 'timeline']

/** Pages reached from inside a view, the palette or a link, not from the top
 *  bar: the palette lists them after the three views. */
export const SECONDARY_VIEWS: SidebarViewId[] = ['transcript', 'scope', 'screenshots', 'loot']

/** The top-bar view a page sits in, or null for the pages that sit in none
 *  (the overview and Settings). */
export function shellViewFor(view: string): 'search' | 'targets' | 'timeline' | null {
  if (view === 'search' || view === 'transcript') return 'search'
  if (view === 'timeline') return 'timeline'
  if (['targets', 'scope', 'http_history', 'evidence', 'screenshots', 'loot'].includes(view)) return 'targets'
  return null
}

export function primaryViewFor(view: string): string {
  if(view==='transcript')return 'search'
  if(view==='scope')return 'targets'
  if(view==='screenshots'||view==='loot')return 'evidence'
  return view
}

export function primaryLabelKey(view: string): string {
  if(view==='search')return 'shell.feed'
  if(view==='targets')return 'shell.targets'
  return view==='evidence'?'sidebar.evidence':view==='screenshots'?'sidebar.screens':view==='http_history'?'sidebar.httpHistory':`sidebar.${view}`
}

export function shortcutNumberFor(id: SidebarViewId): number | null {
  const i = DEFAULT_ORDER.indexOf(id)
  return i >= 0 && i < NUMBERED_SLOTS ? i + 1 : null
}
