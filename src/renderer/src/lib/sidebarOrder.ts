// The navigation order (docs/UIUX-STANDARD.md §5.3, §28.2).
//
// The order is fixed: ⌘1..3 are the top bar's three views, left to right, so
// the number can be read off the screen. Every other page is reached from
// inside a view or from the palette and carries no number. Settings is ⌘, and
// the terminal drawer ⌃` (lib/shortcuts.ts).

export type SidebarViewId =
  | 'dashboard' | 'timeline' | 'transcript' | 'terminal' | 'evidence' | 'screenshots'
  | 'targets' | 'scope' | 'loot' | 'search' | 'http_history'

/** The three views on the top bar (UI v2 §28.2), in the order drawn. */
export const TOP_VIEWS: SidebarViewId[] = ['search', 'targets', 'timeline']

/** The palette's page order: the three views first. The first NUMBERED_SLOTS
 *  are ⌘1..3. */
export const DEFAULT_ORDER: SidebarViewId[] = [...TOP_VIEWS, 'http_history', 'evidence', 'dashboard', 'terminal']
export const NUMBERED_SLOTS = TOP_VIEWS.length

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

export function primaryLabelKey(view: string): string {
  if(view==='search')return 'shell.feed'
  if(view==='targets')return 'shell.targets'
  return view==='evidence'?'sidebar.evidence':view==='screenshots'?'sidebar.screens':view==='http_history'?'sidebar.httpHistory':`sidebar.${view}`
}

export function shortcutNumberFor(id: SidebarViewId): number | null {
  const i = DEFAULT_ORDER.indexOf(id)
  return i >= 0 && i < NUMBERED_SLOTS ? i + 1 : null
}
