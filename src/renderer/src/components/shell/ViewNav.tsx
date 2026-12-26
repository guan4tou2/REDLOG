import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../../i18n'
import { isMac } from '../../lib/platform'
import { TOP_VIEWS, primaryLabelKey, primaryViewFor, shellViewFor, shortcutNumberFor } from '../../lib/sidebarOrder'
import { useAppCounts } from '../../lib/useAppCounts'
import { TabBar } from '../TabBar'
import { FilterBar } from '../FilterBar'
import { FIELD_FOCUS_RING } from '../Button'
import { useCompactShell, useShortViewport } from '../../hooks/useNarrowViewport'
import { watchFocusInRow } from '../../lib/rowScroll'
import { setFeedSlot, setShellCompact, setTimelineSlot } from '../../lib/shellStore'

// The three views of UI v2 (docs/UIUX-STANDARD.md §28.2): Feed, Targets and
// Timeline in the top bar's main row, ⌘1..3, and the context row under it.

/** The pages Targets holds until PR 3 turns it into one master-detail view.
 *  Each keeps its own header and tabs (scope; screenshots and loot). */
const TARGETS_PAGES = ['targets', 'http_history', 'evidence'] as const
type TargetsPage = typeof TARGETS_PAGES[number]

const TARGETS_LABEL: Record<TargetsPage, string> = {
  targets: 'sidebar.targetsScope',
  http_history: 'sidebar.httpHistory',
  evidence: 'sidebar.evidence'
}

/** Feed | Targets | Timeline, in the top bar's main row. */
export function ViewTabs({ view, projectId, onNavigate, compact = false }: {
  view: string
  projectId: string
  onNavigate: (view: string) => void
  /** Drawn in the 34px context row rather than the 44px main row. */
  compact?: boolean
}): JSX.Element {
  const { t } = useI18n()
  const { scopeObservations, lootCount, lootPartial, countsUnknown } = useAppCounts()
  const shell = shellViewFor(view)
  const fresh = useFreshEvents(shell === 'timeline', projectId)
  return (
    <nav data-testid="view-nav" aria-label={t('shell.views')} className={`flex shrink-0 items-center gap-4 ${compact ? 'h-[34px]' : 'h-11'}`}>
      {TOP_VIEWS.map((id) => {
        const current = shell === id
        const chord = shortcutNumberFor(id)
        const label = t(primaryLabelKey(id))
        const keys = chord ? `${isMac ? '⌘' : 'Ctrl+'}${chord}` : ''
        const observations = id === 'targets' && scopeObservations > 0 ? scopeObservations : 0
        const loot = id === 'targets' && !countsUnknown && lootCount > 0 ? lootCount : 0
        const lootLabel = t(lootPartial ? 'sidebar.lootBadgeAtLeast' : 'sidebar.lootBadge', { count: lootCount })
        const freshDot = id === 'timeline' && fresh
        return (
          <button
            key={id}
            type="button"
            // Stable hook for e2e (e2e/helpers.ts openView).
            data-view-btn={id}
            aria-current={current ? 'page' : undefined}
            aria-keyshortcuts={chord ? `${isMac ? 'Meta' : 'Control'}+${chord}` : undefined}
            title={keys ? `${label} ${keys}` : label}
            onClick={() => onNavigate(id)}
            className={`relative flex items-center gap-1.5 self-center rounded-t ${compact ? 'h-7' : 'h-8'} border-b-2 px-0.5 text-sm transition-colors duration-150 ease-out ${FIELD_FOCUS_RING} ${current ? 'border-redlog-accent text-redlog-text' : 'border-transparent text-redlog-text-dim hover:text-redlog-text'}`}
          >
            <span>{label}</span>
            {/* An exception, so it has colour: observations outside scope. A number is never danger red (§21 rule 6). */}
            {observations > 0 && (
              <span data-testid="view-nav-observations" className="font-mono text-xs tabular-nums text-redlog-warn"
                aria-label={t('sidebar.observationsBadge', { count: observations })} title={t('sidebar.observationsBadge', { count: observations })}>
                {observations > 99 ? '99+' : observations}
              </span>
            )}
            {/* Loot found: a number, so warn rather than danger (§1). */}
            {loot > 0 && (
              <span data-testid="view-nav-loot" className="font-mono text-xs tabular-nums text-redlog-warn" aria-label={lootLabel} title={lootLabel}>
                {loot > 99 ? '99+' : lootPartial ? `${loot}+` : loot}
              </span>
            )}
            {id === 'targets' && countsUnknown && (
              <span data-testid="view-nav-loot" className="font-mono text-xs text-redlog-text-faint" aria-label={t('evidence.readFailed')} title={t('evidence.readFailed')}>—</span>
            )}
            {/* New events since the Timeline was last open: a still dot, no
                count. The name carries it for assistive technology. */}
            {freshDot && <span data-testid="view-nav-fresh-dot" aria-hidden className="h-1.5 w-1.5 rounded-full bg-redlog-accent" />}
            {freshDot && <span className="sr-only">{t('sidebar.newEvents')}</span>}
          </button>
        )
      })}
    </nav>
  )
}

/** The views whose content reads the shared filter (FilterContext): the
 *  context row carries its button and chips there (spec §9.1). */
const FILTER_VIEWS = new Set(['search', 'transcript', 'timeline', 'http_history', 'loot', 'targets'])

/** The 34px row under the main row: what the view on screen offers — the
 *  Targets pages, the shared filter and its chips, and narrow, the views.
 *  It grows a line when the chips wrap rather than hide one. Not drawn for a
 *  view with nothing to put in it, so no empty strip takes the reading space. */
export function ContextRow({ view, projectId, onNavigate, status }: {
  view: string
  projectId: string
  onNavigate: (view: string) => void
  /** Very narrow, the IP and recording status move here from the main row
   *  rather than fold away (spec §8.5: they never fold). */
  status?: ReactNode
}): JSX.Element | null {
  const { t } = useI18n()
  // Narrow, the main row has no room for the views: they lead this row.
  const narrow = useCompactShell()
  useEffect(() => { setShellCompact(narrow) }, [narrow])
  // Short (800x500 at 200%): one line that scrolls sideways (#360).
  const oneLine = useShortViewport()
  // The Feed's header is portalled in (#360), so this listens on the DOM node.
  const rowRef = useRef<HTMLDivElement>(null)
  useEffect(() => (oneLine && rowRef.current ? watchFocusInRow(rowRef.current) : undefined), [oneLine, view])
  const targets = shellViewFor(view) === 'targets'
  const filter = FILTER_VIEWS.has(view)
  if (!targets && !narrow && !filter && !status) return null
  const page = primaryViewFor(view)
  return (
    // The wrapper is the filter panel's containing block, so the row's own
    // scroll (a very small window) does not clip the panel that opens below it.
    // The IP and recording status sit beside the scrolling part, not in it: in
    // a short window at a large zoom the row scrolls, and the status is the one
    // thing on it that must stay whole (spec §8.5).
    <div className="relative flex shrink-0 items-start border-b border-redlog-border bg-redlog-bg">
    {/* Half the window at most: at 800x500 and 200% the status column beside
        the row narrows it, and 40% cut the filter's second line. */}
    <div ref={rowRef} data-testid="context-row" data-one-line={oneLine ? 'true' : undefined} className={oneLine
      ? 'rl-row-scroll flex min-w-0 flex-1 flex-nowrap items-center gap-x-4 whitespace-nowrap px-pad'
      : 'flex max-h-[50vh] min-h-[34px] min-w-0 flex-1 flex-wrap items-[safe_center] gap-x-4 gap-y-1 overflow-y-auto px-pad'}>
      {/* Grows rather than scrolls: a scroll box this short clipped the tabs'
          tops and drew a scrollbar over them. Sideways it clips (not a scroll
          container), and pr-3 holds the last tab's widened hit area. */}
      {(narrow || targets) && <div data-testid="context-tabs" className={`flex min-h-[34px] shrink-0 items-end gap-x-5 pe-3 ${oneLine ? 'flex-nowrap' : 'min-w-0 max-w-full flex-wrap overflow-x-clip'}`}>
        {narrow && <ViewTabs view={view} projectId={projectId} onNavigate={onNavigate} compact />}
        {targets && <TabBar<TargetsPage>
          label={t('shell.targets')}
          idPrefix="targets-page"
          viewButtons
          selected={(TARGETS_PAGES as readonly string[]).includes(page) ? page as TargetsPage : 'targets'}
          onSelect={onNavigate}
          tabs={TARGETS_PAGES.map((id) => ({ id, label: t(TARGETS_LABEL[id]) }))}
          wrap={!oneLine}
          className="[&>button]:py-1.5"
        />}
      </div>}
      {/* The Feed's reading controls (UI v2 §9.2) are portalled in here. */}
      {view === 'search' && <div ref={setFeedSlot} data-testid="context-row-feed" className={`flex items-center gap-x-3 gap-y-1 empty:hidden ${oneLine ? 'shrink-0 flex-nowrap' : 'min-w-0 flex-wrap'}`} />}
      {view === 'timeline' && <div ref={setTimelineSlot} data-testid="context-row-timeline" className={`flex items-center gap-x-3 gap-y-1 empty:hidden ${oneLine ? 'shrink-0 flex-nowrap' : 'min-w-0 flex-wrap'}`} />}
      {filter ? <FilterBar inline oneLine={oneLine} /> : <div className="flex-1" />}
    </div>
    {status && <div data-testid="context-row-status" className={`flex shrink-0 items-center justify-end gap-1.5 pe-pad ${oneLine ? 'h-[42px] flex-nowrap' : 'min-h-[34px] flex-wrap'}`}>{status}</div>}
    </div>
  )
}

/** True once an event arrives while the Timeline is not on screen, until it
 *  is opened. A project switch starts it over. */
function useFreshEvents(onTimeline: boolean, projectId: string): boolean {
  const [fresh, setFresh] = useState(false)
  const away = useRef(!onTimeline)
  away.current = !onTimeline
  useEffect(() => { if (onTimeline) setFresh(false) }, [onTimeline])
  useEffect(() => {
    setFresh(false)
    const unsub = window.redlog?.events?.onNewBatch?.((batch) => { if (away.current && batch.length > 0) setFresh(true) })
    return () => { unsub?.() }
  }, [projectId])
  return fresh
}
