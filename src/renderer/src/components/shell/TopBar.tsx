import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { PenLine, Search, Settings as SettingsIcon } from 'lucide-react'
import { useI18n } from '../../i18n'
import { isMac } from '../../lib/platform'
import { FIELD_FOCUS_RING } from '../Button'
import { ControlBoundary } from '../ControlBoundary'
import { ExportMenu } from '../ExportMenu'
import { IconButton } from '../IconButton'
import { Wordmark } from '../Wordmark'
import { RecordingStatus } from './RecordingStatus'
import { ViewTabs } from './ViewNav'
import { IpStatus } from './IpStatus'
import { MoreMenu } from './MoreMenu'
import { ProjectMenu } from './ProjectMenu'
import { useLayoutBelow, useNarrowViewport } from '../../hooks/useNarrowViewport'
import { setBarSqueeze } from '../../lib/shellStore'

// The UI v2 main row (docs/UIUX-STANDARD.md §28.1), 44px: the project, the
// three views, the omnibar, the recording status, then mark, export and
// settings. The window is dragged by this strip, so every control in it opts
// out of the drag region. It is one row at every width: the project name and
// the omnibar's words give way first.

const NO_DRAG = { WebkitAppRegion: 'no-drag' } as CSSProperties

export function TopBar({ project, view, settingsOpen = false, recording, exportableCount, onCloseProject, onSwitchProject, onNavigate, onOpenPalette, onOpenScopeSettings }: {
  project: { id: string; name: string; readOnly?: boolean }
  view: string
  /** The Settings sheet is open over the view (UI v2 spec §3.3f). */
  settingsOpen?: boolean
  recording: boolean | null
  exportableCount: number
  onCloseProject: () => void
  /** Opens the project picker over this project (spec §10.3). */
  onSwitchProject: () => void
  /** A page move (ends the way back). */
  onNavigate: (target: string) => void
  onOpenPalette: () => void
  onOpenScopeSettings: () => void
}): JSX.Element {
  const { t } = useI18n()
  const mod = isMac ? '⌘' : 'Ctrl+'
  // The row gives way in steps (spec §8.5): tight drops the IP address and
  // the recording word to the tooltip; compact moves the views to the context
  // row and folds mark and the terminal into More; at the last step the IP and
  // recording status move to the context row, which never folds them. Each
  // step comes from the width, or from the row overflowing anyway (the OS
  // window buttons on Windows and Linux, a long project name).
  // Every hook runs on every render: no short-circuit between them.
  const belowTiny = useLayoutBelow(TOP_BAR_TINY_PX)
  const narrowViewport = useNarrowViewport()
  const below1100 = useLayoutBelow(1100)
  const base: Squeeze = belowTiny ? 3 : narrowViewport ? 2 : below1100 ? 1 : 0
  const bar = useRef<HTMLDivElement>(null)
  const right = useRef<HTMLDivElement>(null)
  const level = useSqueeze(bar, right, base)
  useEffect(() => { setBarSqueeze(level) }, [level])
  useEffect(() => () => setBarSqueeze(0), [])
  const tight = level >= 1
  const narrow = level >= 2
  const tiny = level >= 3
  return (
    <div
      ref={bar}
      data-testid="titlebar"
      data-squeeze={level}
      data-recording={recording === null ? 'unknown' : recording ? 'on' : 'paused'}
      className={`relative flex h-11 shrink-0 select-none items-center ${tight ? 'gap-2' : 'gap-3'} whitespace-nowrap border-b border-redlog-border bg-redlog-bg px-pad overflow-x-clip`}
      style={{ WebkitAppRegion: 'drag' } as CSSProperties}
    >
      {/* A pause is on the strip the eye returns to: a 2px warn line along
          its top edge, beside the word on the recording status. */}
      {recording === false && <span aria-hidden="true" data-testid="titlebar-paused-line" className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-redlog-warn" />}
      {/* The project name keeps its width until the last step: a crowded row
          moves the views out first rather than cut the name to a stub. */}
      <div className={`flex ${tiny ? 'min-w-0 shrink' : 'shrink-0'} items-center gap-2 pl-caption`}>
        {/* The mark gives its room to the project name when the row is tight. */}
        {!tight && <Wordmark className="text-xs" dotOnly />}
        <ControlBoundary name={t('app.closeProject')}>
          <div style={NO_DRAG} className="flex min-w-[3rem] max-w-full">
            <ProjectMenu name={project.name} recording={recording} readOnly={!!project.readOnly} onSwitch={onSwitchProject} onClose={onCloseProject} />
          </div>
        </ControlBoundary>
      </div>
      {!narrow && <div style={NO_DRAG} className="shrink-0"><ViewTabs view={view} projectId={project.id} onNavigate={onNavigate} /></div>}
      {/* At its narrowest the omnibar clips its own contents (a long Ctrl+K
          hint) rather than draw them over its focus ring. */}
      <button
        type="button"
        data-testid="omnibar"
        style={NO_DRAG}
        onClick={onOpenPalette}
        aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
        className={`flex h-7 min-w-[2.25rem] max-w-[28rem] ${narrow ? 'shrink-0' : 'flex-1'} items-center gap-2 overflow-hidden rounded border border-redlog-border bg-redlog-elevated px-2 text-sm text-redlog-muted hover:text-redlog-text-dim ${FIELD_FOCUS_RING}`}
      >
        <Search size={16} strokeWidth={1.5} aria-hidden className="shrink-0" />
        <span className={narrow ? 'sr-only' : 'min-w-0 flex-1 truncate text-left max-[1000px]:sr-only'}>{t('shell.omnibar')}</span>
        {!narrow && <kbd aria-hidden className="shrink-0 font-mono text-xs text-redlog-text-faint">{mod}K</kbd>}
      </button>
      <div ref={right} className={`ml-auto flex shrink-0 items-center ${tight ? 'gap-1.5' : 'gap-2'} pr-caption`} style={NO_DRAG}>
        {!tiny && <ShellStatus recording={recording} readOnly={!!project.readOnly} compact={tight} onNavigate={onNavigate} />}
        {/* Narrow, mark and the terminal fold into "More" (spec §8.5). An
            archived project keeps mark in place, disabled, with the reason. */}
        {narrow ? <MoreMenu readOnly={!!project.readOnly} /> : (
          <IconButton label={project.readOnly ? `${t('shell.mark')}: ${t('shell.readOnlyBlocked')}` : t('shell.mark')} data-testid="titlebar-mark"
            disabled={!!project.readOnly}
            aria-keyshortcuts={isMac ? 'Meta+Shift+M' : 'Control+Shift+M'}
            className="h-7 w-7 border border-redlog-border text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text"
            onClick={() => window.dispatchEvent(new Event('redlog:open-marker'))}>
            <PenLine size={16} strokeWidth={1.5} aria-hidden />
          </IconButton>
        )}
        {/* §10: one export control, in the shell. Its scope is an option. */}
        <ControlBoundary name={t('export.title')}>
          <ExportMenu key={project.id} totalCount={exportableCount} onOpenScopeSettings={onOpenScopeSettings} />
        </ControlBoundary>
        <IconButton label={`${t('sidebar.settings')} ${mod},`} data-view-btn="settings"
          aria-haspopup="dialog" aria-expanded={settingsOpen}
          aria-keyshortcuts={isMac ? 'Meta+,' : 'Control+,'}
          className={`h-7 w-7 border ${settingsOpen ? 'border-redlog-text-dim bg-redlog-elevated text-redlog-text' : 'border-redlog-border text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text'}`}
          onClick={() => onNavigate('settings')}>
          <SettingsIcon size={16} strokeWidth={1.5} aria-hidden />
        </IconButton>
      </div>
    </div>
  )
}

/** Below this many layout px the status pair moves to the context row. */
export const TOP_BAR_TINY_PX = 480

/** The IP and recording status, wherever the width puts them. */
export function ShellStatus({ recording, readOnly, compact, onNavigate }: {
  recording: boolean | null
  readOnly: boolean
  compact: boolean
  onNavigate: (target: string) => void
}): JSX.Element {
  const { t } = useI18n()
  return <>
    <ControlBoundary name={t('shell.ipSection')}>
      <IpStatus compact={compact} />
    </ControlBoundary>
    <ControlBoundary name={t('shell.captureStatus')}>
      <RecordingStatus recording={recording} readOnly={readOnly} compact={compact} onNavigate={onNavigate} />
    </ControlBoundary>
  </>
}

type Squeeze = 0 | 1 | 2 | 3

/** The width's step, raised one step each time the row still overflows and
 *  lowered again only once the row is clearly wider than where it overflowed:
 *  the margin keeps it from flapping between two layouts. */
function useSqueeze(bar: RefObject<HTMLElement | null>, right: RefObject<HTMLElement | null>, base: Squeeze): Squeeze {
  const [extra, setExtra] = useState<Squeeze>(0)
  const level = useRef<Squeeze>(0)
  const baseRef = useRef(base)
  baseRef.current = base
  const at = useRef<number[]>([])
  const check = useRef<() => void>(() => {})
  check.current = (): void => {
    const el = bar.current
    if (!el) return
    const current = Math.max(baseRef.current, level.current) as Squeeze
    // The row clips sideways (overflow-x: clip), so a frame between a resize
    // and the next step never widens the page: the last group's edge past
    // the row's says it overflows.
    // Edges are content boxes': the right group's end padding is the OS
    // window buttons' room (pr-caption), so its last control past that
    // edge is under them, whatever the group's own box does.
    // Rects are in zoomed pixels and computed padding is not (the body is
    // zoomed): scale the padding by the box's own rect-to-layout ratio.
    const contentRight = (box: HTMLElement): number => {
      const r = box.getBoundingClientRect()
      const scale = box.offsetWidth > 0 ? r.width / box.offsetWidth : 1
      return r.right - (parseFloat(getComputedStyle(box).paddingRight) || 0) * scale
    }
    const group = right.current
    const last = group?.lastElementChild?.getBoundingClientRect().right ?? 0
    const over = (group !== null && (group.getBoundingClientRect().right > contentRight(el) + 1 || last > contentRight(group) + 1))
      || el.scrollWidth > el.clientWidth + 1
    if (over && current < 3) {
      at.current[current] = el.clientWidth
      level.current = (current + 1) as Squeeze
      setExtra(level.current)
    } else if (level.current > baseRef.current && el.clientWidth > (at.current[level.current - 1] ?? 0) + 160) {
      level.current = (level.current - 1) as Squeeze
      setExtra(level.current)
    }
  }
  // What is observed: the row, the right group's border box, and every item
  // of the row and of the group. An item that grows by itself (a project
  // name or a status that arrives later, a label that changes) moves the
  // group without resizing the row or the group's own box, so watching only
  // those two left the row a step short with Settings under the OS window
  // buttons (#387). Items come and go with the step, so the set is synced
  // after every render.
  const observer = useRef<ResizeObserver | null>(null)
  const watched = useRef(new Set<Element>())
  useLayoutEffect(() => {
    check.current()
    const ro = observer.current
    if (!ro) return
    const now = new Set<Element>([...(bar.current?.children ?? []), ...(right.current?.children ?? [])])
    for (const el of watched.current) if (!now.has(el)) ro.unobserve(el)
    for (const el of now) if (!watched.current.has(el)) ro.observe(el, { box: 'border-box' })
    watched.current = now
  })
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    // No flushSync here: with the step committed inside the observer, CI
    // (Linux, 800 wide) left the row one step short, most likely because the
    // observation after the step was not delivered. The frame between a
    // resize and the step is clipped instead.
    const ro = new ResizeObserver(() => check.current())
    observer.current = ro
    if (bar.current) ro.observe(bar.current)
    // The right group's border box: the OS window buttons' room is its end
    // padding (pr-caption), published a frame or two after a resize. Its
    // content box does not change when only that padding grows, so a
    // content-box observation missed it and the row kept a step too few,
    // with Settings under the buttons (caption-controls, Linux CI).
    if (right.current) ro.observe(right.current, { box: 'border-box' })
    const items = new Set<Element>([...(bar.current?.children ?? []), ...(right.current?.children ?? [])])
    for (const el of items) ro.observe(el, { box: 'border-box' })
    watched.current = items
    return () => { ro.disconnect(); observer.current = null; watched.current = new Set() }
  }, [bar, right])
  return Math.max(base, extra) as Squeeze
}
