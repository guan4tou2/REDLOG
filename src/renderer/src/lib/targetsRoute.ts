// UI v2 spec PR 3a: Targets is one master-detail view. The pages it replaces
// keep their view ids, so a return trail, a kept origin, the command palette
// and ⌘4–⌘6 still reach the same content; each id now names a place in the
// one view: which left-column row is chosen, which tab of the detail, and
// for Facts & Loot which section.

/** The left column's rows: the two fixed rows, then one per target. */
export type TargetsRow = 'all' | 'observations' | 'target'
/** The detail's tabs. "All targets" has HTTP and Facts & Loot; a target has
 *  Activity as well; the observations row has no tabs. */
export type TargetsTab = 'activity' | 'http' | 'facts'
/** Facts & Loot's sections that a page used to be. */
export type FactsSection = 'files' | 'screenshots' | 'loot'

export interface TargetsPlace {
  row: TargetsRow
  tab?: TargetsTab
  section?: FactsSection
}

/** Every view id that opens Targets. */
export const TARGETS_VIEW_IDS = ['targets', 'scope', 'http_history', 'evidence', 'screenshots', 'loot'] as const
export type TargetsViewId = typeof TARGETS_VIEW_IDS[number]

const PLACES: Record<TargetsViewId, TargetsPlace> = {
  // A fresh arrival on Targets: everything, by its traffic.
  targets: { row: 'all', tab: 'http' },
  // §10.1: the fixed row holds what the Scope page was.
  scope: { row: 'observations' },
  http_history: { row: 'all', tab: 'http' },
  evidence: { row: 'all', tab: 'facts', section: 'files' },
  screenshots: { row: 'all', tab: 'facts', section: 'screenshots' },
  loot: { row: 'all', tab: 'facts', section: 'loot' }
}

export function isTargetsView(view: string): view is TargetsViewId {
  return (TARGETS_VIEW_IDS as readonly string[]).includes(view)
}

/** Where an old page's id lands in Targets, or null for a view that is not
 *  one of them. */
export function targetsPlaceFor(view: string): TargetsPlace | null {
  return isTargetsView(view) ? PLACES[view] : null
}

/** The tabs a row has, in the order drawn. */
export function tabsFor(row: TargetsRow): TargetsTab[] {
  if (row === 'observations') return []
  return row === 'all' ? ['http', 'facts'] : ['activity', 'http', 'facts']
}
