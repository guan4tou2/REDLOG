import { ChevronLeft } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import { useSharedFilter } from '../../lib/FilterContext'
import { useLayoutBelow } from '../../hooks/useNarrowViewport'
import { SCROLL_GUTTER } from '../../lib/pageLayout'
import { useEscapeLayer } from '../../lib/escapeStack'
import { useShell } from '../../lib/shellStore'
import { tabsFor, targetsPlaceFor, type FactsSection, type TargetsTab, type TargetsViewId } from '../../lib/targetsRoute'
import { INSPECTOR_OVERLAY_BELOW_PX } from '../shell/Inspector'
import { Button } from '../Button'
import { TabBar } from '../TabBar'
import { TargetView } from '../TargetView'
import { TargetsRulesStrip, rulesStanding, useScopeRules } from '../TargetsScopeHeader'
import { EvidenceHeader, type EvidencePage as EvidenceSection } from '../EvidenceHeader'
import { EvidencePage } from '../EvidencePage'
import { ScreenshotsView } from '../ScreenshotsView'
import { LootPanel } from '../LootPanel'
import { ScopeStatus } from '../ScopeStatus'
import { TargetsFixedRows } from './TargetsMaster'

// UI v2 spec PR 3a: Targets is one master-detail view. The left column holds
// the two fixed rows and the targets; the right one shows what the selected
// row has. The old pages are places in it (lib/targetsRoute.ts): the view id
// App holds says which, and choosing a fixed row or a tab moves App to that
// id, so the palette, ⌘4 to ⌘6 and a kept origin go on naming them. A target
// is chosen here and named by no id: choosing one moves App to `targets`.

const TAB_LABEL: Record<TargetsTab, string> = { activity: 'targetsView.tabActivity', http: 'sidebar.httpHistory', facts: 'targetsView.tabFacts' }
const SECTION_VIEW: Record<FactsSection, EvidenceSection> = { files: 'evidence', screenshots: 'screenshots', loot: 'loot' }
const VIEW_SECTION: Record<EvidenceSection, FactsSection> = { evidence: 'files', screenshots: 'screenshots', loot: 'loot' }

type Pane = 'list' | 'detail'

export interface TargetsViewProps {
  /** The view id App holds; one of the old Targets pages. */
  view: TargetsViewId
  /** False while the view is kept hidden behind a return trail. */
  active: boolean
  projectId: string
  onNavigate: (view: string) => void
  onOpenInTimeline: (eventId: string, ts: number) => void
  onOpenActivity: () => void
  onOpenActivityKind: (agentType: string) => void
  onOpenEvent: (eventId: string, ts: number) => void
  onOpenScopeSettings: (candidate?: string) => void
  /** HTTP history, which App loads lazily. */
  renderHttp: (active: boolean) => JSX.Element
}

export function TargetsView({ view, active, projectId, onNavigate, onOpenInTimeline, onOpenActivity, onOpenActivityKind, onOpenEvent, onOpenScopeSettings, renderHttp }: TargetsViewProps): JSX.Element {
  const { t } = useI18n()
  const { filter, setTargetId } = useSharedFilter()
  const rules = useScopeRules()
  const { failed: rulesFailed, configured } = rulesStanding(rules)
  // Below the Inspector's overlay width, one pane at a time (design note answer 3).
  const narrow = useLayoutBelow(INSPECTOR_OVERLAY_BELOW_PX)
  const arrived = targetsPlaceFor(view) ?? { row: 'all' as const, tab: 'http' as const }

  const [target, setTarget] = useState<string | null>(null)
  const [targetTab, setTargetTab] = useState<TargetsTab>('activity')
  const [targetSection, setTargetSection] = useState<FactsSection>('files')
  // A fresh arrival on Targets shows the list; a deep link shows what it names.
  const [pane, setPane] = useState<Pane>(view === 'targets' ? 'list' : 'detail')
  const [summaryEl, setSummaryEl] = useState<HTMLDivElement | null>(null)
  const [activityEl, setActivityEl] = useState<HTMLDivElement | null>(null)
  const masterRef = useRef<HTMLDivElement>(null)
  const masterScroll = useRef(0)
  // What a choice here asked for, applied once App's view id has followed it.
  const pending = useRef<{ target: string | null; pane: Pane } | null>(null)
  const lastView = useRef(view)
  // The shared target this view set for a target's HTTP or Facts & Loot tab.
  const setByUs = useRef<string | null>(null)

  useLayoutEffect(() => {
    if (lastView.current === view) return
    lastView.current = view
    const p = pending.current
    pending.current = null
    setTarget(p ? p.target : null)
    setPane(p ? p.pane : view === 'targets' ? 'list' : 'detail')
  }, [view])

  const go = (next: TargetsViewId, nextTarget: string | null, nextPane: Pane): void => {
    if (pane === 'list') masterScroll.current = masterRef.current?.scrollTop ?? 0
    if (next === view) { setTarget(nextTarget); setPane(nextPane); return }
    pending.current = { target: nextTarget, pane: nextPane }
    onNavigate(next)
  }

  // Leaving a target for a fixed row gives back the shared target it set.
  const releaseTarget = (): void => {
    if (setByUs.current && filter.targetId === setByUs.current) setTargetId(null)
    setByUs.current = null
  }
  const chooseAll = (): void => { releaseTarget(); go('targets', null, 'detail') }
  const chooseObservations = (): void => { releaseTarget(); go('scope', null, 'detail') }
  const chooseTarget = (name: string | null): void => {
    if (name === null) { releaseTarget(); go('targets', null, pane); return }
    if (name !== target) { setTargetTab('activity'); setTargetSection('files') }
    go('targets', name, 'detail')
  }

  const row = target ? 'target' : arrived.row
  const tabs = tabsFor(row)
  const tab: TargetsTab | undefined = row === 'target' ? targetTab : arrived.tab
  const section: FactsSection = row === 'target' ? targetSection : arrived.section ?? 'files'

  // A target's HTTP and Facts & Loot read the shared target (3b gives them
  // their own reads): the context row's chip says which target they show.
  useEffect(() => {
    if (row !== 'target' || !target || tab === 'activity') return
    if (filter.targetId !== target) { setTargetId(target); setByUs.current = target }
  }, [row, target, tab]) // eslint-disable-line react-hooks/exhaustive-deps

  const chooseTab = (next: TargetsTab): void => {
    if (row === 'target') { setTargetTab(next); return }
    go(next === 'http' ? 'http_history' : SECTION_VIEW[section], null, 'detail')
  }
  const chooseSection = (next: EvidenceSection): void => {
    if (row === 'target') { setTargetSection(VIEW_SECTION[next]); return }
    go(next, null, 'detail')
  }
  // The overview's links to its sections stay in the view.
  const evidenceNavigate = (to: string): void => {
    if (to === 'evidence' || to === 'screenshots' || to === 'loot') chooseSection(to)
    else onNavigate(to)
  }

  // Back to the list: the row chosen is focused, where it was.
  const back = (): void => setPane('list')
  const showMaster = !narrow || pane === 'list'
  const showDetail = !narrow || pane === 'detail'
  // Narrow, Escape on the detail goes back to the list: one layer of the
  // Escape stack (spec §12.3) at step 6, the right-hand pane's step. Menus,
  // dialogs and the popover (1-3), a focused field (4) and a selection (5)
  // answer first. It is not on the stack while the Inspector is open, so the
  // Inspector, also step 6, always closes before the detail does, whichever
  // of the two opened last.
  const inspectorOpen = useShell((s) => s.inspector !== null)
  useEscapeLayer(6, active && narrow && pane === 'detail' && !inspectorOpen, back)
  useLayoutEffect(() => {
    if (!narrow || pane !== 'list' || !masterRef.current) return
    masterRef.current.scrollTop = masterScroll.current
    const chosen = target
      ? masterRef.current.querySelector<HTMLElement>(`[data-target-row="${CSS.escape(target)}"]`)
      : masterRef.current.querySelector<HTMLElement>(`[data-targets-row="${row}"]`)
    chosen?.focus({ preventScroll: true })
  }, [pane, narrow]) // eslint-disable-line react-hooks/exhaustive-deps

  const detailActive = active && showDetail
  /** The least height a page under the detail's headers keeps (spec §8.5's
   *  800 x 500 floor, at 200% zoom): below it the detail scrolls. */
  const PAGE_FLOOR = 'min-h-[12rem]'
  const backButton = (
    <Button level="quiet" size="compact" data-testid="targets-back" onClick={back} aria-keyshortcuts="Escape" className="mb-1 shrink-0 gap-1">
      <ChevronLeft size={16} strokeWidth={1.5} aria-hidden />{t('targetsView.back')}
    </Button>
  )

  const facts = (
    <div className="flex h-full min-h-0 flex-col">
      <EvidenceHeader page={SECTION_VIEW[section]} onNavigate={chooseSection} />
      {/* A floor, not min-h-0: on a short window (200% zoom) the header would
          squeeze the page to nothing; with a floor, the detail scrolls instead. */}
      <div className={`${PAGE_FLOOR} flex-1`}>
        {section === 'files' && <EvidencePage onNavigate={evidenceNavigate} onOpenActivityKind={onOpenActivityKind} onOpenEvent={onOpenEvent} />}
        {section === 'screenshots' && <ScreenshotsView />}
        {section === 'loot' && <LootPanel projectId={projectId} active={detailActive} onOpenInTimeline={onOpenInTimeline} />}
      </div>
    </div>
  )

  return (
    <div data-testid="targets-view" data-row={row} data-tab={tab ?? ''} data-pane={narrow ? pane : 'both'} className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1">
        {/* Kept mounted while the detail fills a narrow view: its search, filter
            and the open target's reads are its state. The rules strip heads this
            column, above the targets (spec §10.1), not the whole view: HTTP and
            Facts & Loot keep the height they had as pages. */}
        <div data-testid="targets-master-column" hidden={!showMaster}
          className={`flex min-h-0 flex-col ${narrow ? 'min-w-0 flex-1' : 'w-[320px] shrink-0 border-r border-redlog-border'}`}>
        <TargetsRulesStrip rules={rules} onOpenSettings={() => onOpenScopeSettings()} />
        <div ref={masterRef} data-testid="targets-master"
          className={`min-h-0 flex-1 overflow-auto p-pad ${SCROLL_GUTTER}`}>
          <TargetsFixedRows row={row} rulesKnown={!rulesFailed && configured} onAll={chooseAll} onObservations={chooseObservations} />
          <TargetView embedded selected={target} onSelect={chooseTarget} slots={{ summary: summaryEl, activity: activityEl }}
            onOpenInTimeline={(ts, id?: string) => onOpenInTimeline(id ?? '', ts)} onOpenActivity={onOpenActivity} />
        </div>
        </div>
        <section data-testid="targets-detail" hidden={!showDetail} aria-label={t('targetsView.detail', { name: row === 'target' && target ? target : t(row === 'all' ? 'targetsView.all' : 'scope.observationsTitle') })}
          className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* The tablist fills the row (its tabs stay at the start), so the
              detail's header reaches the pane's right padding like every
              page's body (e2e/page-width).
              Narrow, the back button shares the tabs' row (one row, not two,
              at the 800 x 500 floor, spec §8.5); a target's summary sits
              between them, so there the back button keeps its own row. */}
          {narrow && row === 'target' && <div className="shrink-0 border-b border-redlog-border px-pad">{backButton}</div>}
          {row === 'target' && <div ref={setSummaryEl} className="shrink-0 px-pad pt-3" />}
          {(tab || (narrow && row !== 'target')) && <div className="flex shrink-0 flex-wrap items-end gap-x-4 border-b border-redlog-border px-pad pt-2">
            {narrow && row !== 'target' && backButton}
            {tab && <TabBar<TargetsTab> label={t('shell.targets')} idPrefix="targets-detail-tab" className="min-w-0 flex-1"
              selected={tab} onSelect={chooseTab} tabs={tabs.map((id) => ({ id, label: t(TAB_LABEL[id]) }))} />}
          </div>}
          {/* Scrolls when a short window leaves the content less room than its
              headers need (800x500 with the terminal drawer open; 200% zoom):
              the evidence tabs and the HTTP empty state stay reachable. */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {row === 'observations' && <ScopeStatus onOpenInTimeline={onOpenInTimeline} onOpenSettings={onOpenScopeSettings} />}
            {row === 'target' && <div ref={setActivityEl} hidden={tab !== 'activity'} className={`h-full overflow-auto p-pad ${SCROLL_GUTTER}`} />}
            {tab === 'http' && <div className={`h-full ${PAGE_FLOOR}`}>{renderHttp(detailActive)}</div>}
            {tab === 'facts' && facts}
          </div>
        </section>
      </div>
    </div>
  )
}
