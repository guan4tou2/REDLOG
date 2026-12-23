import { useRef, useCallback, useState, useEffect } from 'react'
import { SIDEBAR_COLLAPSED_EVENT, setSidebarCollapsed, storedSidebarCollapsed } from '../lib/sidebarCollapsed'
import {
  Gauge, ChevronRight, Files, Crosshair,
  Search, Rows3, ArrowLeftRight, Settings as SettingsIcon, type LucideIcon, PanelLeft } from 'lucide-react'
import { FIELD_FOCUS_RING } from './Button'
import { useI18n } from '../i18n'
import { useNarrowViewport } from '../hooks/useNarrowViewport'

interface SidebarProps {
  active: string
  onNavigate: (view: string) => void
  /** Only for the per-project counts on the badges. */
  projectId?: string
}

interface NavItem {
  id: string
  label: string
  icon: LucideIcon
  badge?: number | null
  badgeColor?: string
  badgeLabel?: string
  /** The badge count is a lower bound. */
  badgeAtLeast?: boolean
}

// Lucide, 1.5px stroke, 16px (UIUX-STANDARD §4). These used to be the Unicode
// geometry `◉ ▸ ═ ☰ ◻ ⊕ ⊘ ◆ ⚑`, which is a glyph lookup rather than an icon:
// each one lands in a different fallback font per platform, so the row heights
// and optical weights disagreed between macOS and Windows, and a screen reader
// announced them by their Unicode names.
const NAV_ICON_SIZE = 16
const NAV_ICON_STROKE = 1.5

// Shared with App.tsx's ⌘1..9 shortcut handler so the printed number and the
// key that works can never disagree. See src/renderer/src/lib/sidebarOrder.ts.
import { DEFAULT_ORDER, primaryViewFor, primaryLabelKey, shortcutNumberFor, type SidebarViewId } from '../lib/sidebarOrder'
import { isMac } from '../lib/platform'
import { useAppCounts } from '../lib/useAppCounts'

export default function Sidebar({ active, onNavigate, projectId }: SidebarProps): JSX.Element {
  const { lootCount, lootPartial, countsUnknown, scopeObservations } = useAppCounts()
  const { t } = useI18n()
  const fresh = useFreshEvents(primaryViewFor(active) === 'timeline', projectId)

  // §4: 12% tint + same-colour text, the same vocabulary the badges elsewhere
  // use. Only danger fills, and a count is not danger — two solid blocks on
  // one sidebar is exactly the competition "one solid red per screen" exists
  // to prevent.
  // `label` names what the count counts, so a screen reader (and the tooltip)
  // says "1 violation" rather than a bare digit that could be a shortcut.
  // `atLeast`: the count is a lower bound, shown as "N+".
  const badge = (count: number | null, tone: string, label: string, atLeast = false): JSX.Element | null =>
    count === null || count > 0 ? (
      <span
        className={`min-w-[18px] h-[18px] rounded-full ${tone} text-xs font-semibold tabular-nums flex items-center justify-center px-1`}
        title={label}
        aria-label={label}
      >
        {count === null ? '—' : count > 99 ? '99+' : atLeast ? `${count}+` : count}
      </span>
    ) : null

  const itemMap: Record<string, NavItem> = {
    dashboard: { id: 'dashboard', label: t('sidebar.dashboard'), icon: Gauge },
    terminal: { id: 'terminal', label: t('sidebar.terminal'), icon: ChevronRight },
    evidence: { id: 'evidence', label: t(primaryLabelKey('evidence')), icon: Files, badge: countsUnknown ? null : lootCount, badgeColor: 'bg-redlog-warn/12 text-redlog-warn', badgeAtLeast: lootPartial, badgeLabel: countsUnknown ? t('evidence.readFailed') : t(lootPartial ? 'sidebar.lootBadgeAtLeast' : 'sidebar.lootBadge', {count:lootCount}) },
    targets: { id: 'targets', label: t(primaryLabelKey('targets')), icon: Crosshair, badge: scopeObservations, badgeColor: 'bg-redlog-danger/12 text-redlog-danger', badgeLabel:t('sidebar.observationsBadge',{count:scopeObservations}) },
    search: { id: 'search', label: t('sidebar.search'), icon: Search },
    timeline: { id: 'timeline', label: t('sidebar.timeline'), icon: Rows3 },
    http_history: { id: 'http_history', label: t('sidebar.httpHistory'), icon: ArrowLeftRight }
  }

  // Secondary views remain inside their workspace; primary rows never depend on data volume.
  const items = DEFAULT_ORDER.map((id) => itemMap[id]).filter(Boolean)

  // Collapsed, the sidebar is an icon rail. §3.5 allows icon-only here and
  // almost nowhere else: navigation is the highest-frequency thing in the app,
  // every row keeps its ⌘N chord, and the tooltip names it. The labels are the
  // default, because a rail has to be learned first.
  const [preferCollapsed, setPreferCollapsed] = useState(storedSidebarCollapsed)
  // A narrow layout takes the rail whatever the preference says, and gives it
  // back when there is room again — the stored choice is not overwritten, so a
  // window dragged narrow for a moment does not leave the operator with a rail
  // they never asked for (#298).
  const narrow = useNarrowViewport()
  const collapsed = preferCollapsed || narrow
  useEffect(() => {
    const onChange = (): void => setPreferCollapsed(storedSidebarCollapsed())
    window.addEventListener(SIDEBAR_COLLAPSED_EVENT, onChange)
    return () => window.removeEventListener(SIDEBAR_COLLAPSED_EVENT, onChange)
  }, [])

  // The Targets & Scope row always lands on Targets. Observations persist, so
  // landing on Scope while any stood left Targets unreachable in one click;
  // the Scope tab carries its own count in the tab strip.
  const onItemClick = useCallback((id: string) => onNavigate(id), [onNavigate])

  // Both widths are arithmetic, not round numbers.
  //
  // 48 = the nav's own 8px padding, the row's 8px, and a 16px icon, twice
  // over. Centring the icon in a wider rail moved it four pixels sideways on
  // every collapse, so the thing the eye tracks jumped while the panel
  // animated. It does not move now; only the right edge does.
  //
  // 240 = the Stitch prototype's w-60 (#590 follow-up: layout follows the
  // prototype, colour and type stay the app's). Room for the longest label, a
  // count badge and the chord in its box ("⌘1", "Ctrl+1").
  return (
    <nav aria-label={t('sidebar.workspaces')} className={`${collapsed ? 'w-[48px]' : 'w-[240px]'} bg-redlog-bg border-r border-redlog-border flex flex-col py-3 px-2 shrink-0 select-none overflow-hidden transition-[width] duration-150`}>
      {/* The rows scroll; the footer does not. With `overflow-hidden` on the
          nav and the footer pushed by `mt-auto`, turning every page on clipped
          Settings and the collapse toggle straight off the bottom — and which
          of the two carried `mt-auto` changed with the row count, so the
          footer moved as pages appeared. Three fixed bands instead: rows that
          scroll, then the hint, then the footer. */}
      <div className="flex-1 min-h-0 overflow-y-auto rl-thin-scroll space-y-0.5 -m-1 p-1 scroll-p-1">
        {items.map((item) => {
          const isActive = primaryViewFor(active) === item.id
          // The view's own number, never its position in what happens to be
          // rendered — a hidden row must not renumber the ones below it.
          const chord = shortcutNumberFor(item.id as SidebarViewId)
          const chordLabel = chord ? ` · ${isMac ? '⌘' : 'Ctrl+'}${chord}` : ''
          const freshDot = item.id === 'timeline' && fresh
          const freshLabel = freshDot ? `, ${t('sidebar.newEvents')}` : ''
          return (
            <button
              key={item.id}
              // Stable hook for e2e — see e2e/helpers.ts openView().
              data-view-btn={item.id}
              onClick={() => onItemClick(item.id)}
              title={`${item.label}${freshLabel}${chordLabel}`}
              aria-label={`${item.label}${freshLabel}${chordLabel.replace(' · ', ' — ')}`}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full h-[var(--row-h)] rounded flex items-center gap-2 transition-colors duration-150 text-left ${FIELD_FOCUS_RING} relative px-2 ${
                isActive
                  ? 'text-redlog-accent'
                  : 'text-redlog-text-dim hover:text-redlog-text hover:bg-white/[0.03]'
              }`}
            >
              {isActive && (
                <span className="absolute left-0 top-1 bottom-1 w-[2px] rounded-full bg-redlog-accent" />
              )}
              <item.icon
                size={NAV_ICON_SIZE}
                strokeWidth={NAV_ICON_STROKE}
                aria-hidden
                className={`shrink-0 transition-colors ${isActive ? 'text-redlog-accent' : ''}`}
              />
              {!collapsed && (
                <span className={`text-xs leading-none truncate font-medium ${isActive ? 'text-redlog-accent' : ''}`}>
                  {item.label}
                </span>
              )}
              {/* B9: new events since the timeline was last open. A still dot,
                  no count and no pulse: it says "something arrived" and leaves
                  the operator to decide when to look. On the rail it sits on
                  the icon's corner. */}
              {freshDot && (
                <span data-testid="sidebar-fresh-dot" aria-hidden
                  className={`w-1.5 h-1.5 rounded-full bg-redlog-accent shrink-0 ${collapsed ? 'absolute left-[22px] top-1.5' : ''}`} />
              )}
              <span className={`ml-auto flex items-center gap-2 shrink-0 ${collapsed ? 'hidden' : ''}`}>
                {'badge' in item && item.badge !== undefined && badge(item.badge, item.badgeColor || 'bg-redlog-elevated text-redlog-text-dim', item.badgeLabel ?? String(item.badge), item.badgeAtLeast)}
              {/* §5.3: the number is printed, not hidden in a tooltip. It can
                  be, now that the order is fixed — while rows could be dragged
                  the number was a property of the current arrangement rather
                  than of the view, so showing it would have taught the wrong
                  thing.

                  The column is reserved even on a row with no chord. Without
                  the placeholder, a count badge on such a row slid into the
                  number column, and a red "1" beside 範圍 read as ⌘1. */}
                <kbd
                  className={`inline-block min-w-[2.25rem] text-center text-xs font-mono tabular-nums rounded border px-1 ${chord ? (isActive ? 'border-redlog-accent/40 text-redlog-accent/80' : 'border-redlog-border-subtle text-redlog-text-faint') : 'border-transparent'}`}
                  aria-hidden
                >
                  {chord ? `${isMac ? '⌘' : 'Ctrl+'}${chord}` : ''}
                </kbd>
              </span>
            </button>
          )
        })}
      </div>

      <div className="shrink-0 mt-3 pt-3 border-t border-redlog-border/40 space-y-0.5">
        {/* Not offered while the layout forces the rail: a control that
            says "expand" and then does not would be worse than no control. */}
        {!narrow && (
          <button
            data-testid="sidebar-collapse"
            onClick={() => setSidebarCollapsed(!collapsed)}
            title={collapsed ? t('sidebar.expand') : t('sidebar.collapse')}
            aria-label={collapsed ? t('sidebar.expand') : t('sidebar.collapse')}
            aria-expanded={!collapsed}
            className={`w-full h-[var(--row-h)] rounded flex items-center gap-2 transition-colors duration-150 text-left ${FIELD_FOCUS_RING} text-redlog-text-dim hover:text-redlog-text hover:bg-white/[0.03] px-2`}
          >
            <PanelLeft size={NAV_ICON_SIZE} strokeWidth={NAV_ICON_STROKE} aria-hidden className="shrink-0" />
            {!collapsed && <span className="text-xs leading-none truncate font-medium">{t('sidebar.collapse')}</span>}
          </button>
        )}
        <button
          data-view-btn="settings"
          onClick={() => onNavigate('settings')}
          title={`${t('sidebar.config')} · ${isMac ? '⌘' : 'Ctrl+'}9`}
          aria-label={`${t('sidebar.config')} — ${isMac ? '⌘' : 'Ctrl+'}9`}
          aria-current={active === 'settings' ? 'page' : undefined}
          className={`w-full h-[var(--row-h)] rounded flex items-center gap-2 transition-colors duration-150 text-left ${FIELD_FOCUS_RING} relative px-2 ${
            active === 'settings'
              ? 'text-redlog-accent'
              : 'text-redlog-text-dim hover:text-redlog-text hover:bg-white/[0.03]'
          }`}
        >
          {active === 'settings' && (
            <span className="absolute left-0 top-1 bottom-1 w-[2px] rounded-full bg-redlog-accent" />
          )}
          <SettingsIcon
            size={NAV_ICON_SIZE}
            strokeWidth={NAV_ICON_STROKE}
            aria-hidden
            className={`shrink-0 ${active === 'settings' ? 'text-redlog-accent' : ''}`}
          />
          {!collapsed && (
            <span className={`text-xs leading-none truncate font-medium ${active === 'settings' ? 'text-redlog-accent' : ''}`}>{t('sidebar.config')}</span>
          )}
          <kbd
            className={`ml-auto shrink-0 min-w-[2.25rem] text-center text-xs font-mono tabular-nums rounded border px-1 ${collapsed ? 'hidden' : ''} ${active === 'settings' ? 'border-redlog-accent/40 text-redlog-accent/80' : 'border-redlog-border-subtle text-redlog-text-faint'}`}
            aria-hidden
          >{isMac ? '⌘' : 'Ctrl+'}9</kbd>
        </button>
      </div>
    </nav>
  )
}

/** True once an event arrives while the timeline is not the view on screen,
 *  until the timeline is opened. A project switch starts it over. */
function useFreshEvents(onTimeline: boolean, projectId: string | undefined): boolean {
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
