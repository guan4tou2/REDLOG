import type { CSSProperties } from 'react'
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

// The UI v2 main row (docs/UIUX-STANDARD.md §28.1), 44px: the project, the
// three views, the omnibar, the recording status, then mark, export and
// settings. The window is dragged by this strip, so every control in it opts
// out of the drag region. It is one row at every width: the project name and
// the omnibar's words give way first.

const NO_DRAG = { WebkitAppRegion: 'no-drag' } as CSSProperties

export function TopBar({ project, view, recording, exportableCount, onCloseProject, onNavigate, onOpenPalette, onOpenScopeSettings }: {
  project: { id: string; name: string; readOnly?: boolean }
  view: string
  recording: boolean | null
  exportableCount: number
  onCloseProject: () => void
  /** A page move (ends the way back). */
  onNavigate: (target: string) => void
  onOpenPalette: () => void
  onOpenScopeSettings: () => void
}): JSX.Element {
  const { t } = useI18n()
  const mod = isMac ? '⌘' : 'Ctrl+'
  // A narrow layout (a large UI scale, a half-screen window) has no room for
  // the views in this row: they move to the context row (ContextRow).
  const narrow = useNarrowViewport()
  // Tight (the 800px window floor is 889 layout px): the IP address and the
  // recording word go to the tooltip and assistive technology, so the row
  // stays one row without cutting Export or Settings off (spec §8.5).
  const tight = useLayoutBelow(1100) || narrow
  // Below 480 layout px (an 800px window at 200%) even that is too much: the
  // IP and recording status go to the context row (ShellStatus).
  const tiny = useLayoutBelow(TOP_BAR_TINY_PX)
  return (
    <div
      data-testid="titlebar"
      data-recording={recording === null ? 'unknown' : recording ? 'on' : 'paused'}
      className={`relative flex h-11 shrink-0 select-none items-center ${tight ? 'gap-2' : 'gap-3'} whitespace-nowrap border-b border-redlog-border bg-redlog-bg px-pad`}
      style={{ WebkitAppRegion: 'drag' } as CSSProperties}
    >
      {/* A pause is on the strip the eye returns to: a 2px warn line along
          its top edge, beside the word on the recording status. */}
      {recording === false && <span aria-hidden="true" data-testid="titlebar-paused-line" className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-redlog-warn" />}
      <div className="flex shrink items-center gap-2 pl-caption">
        {/* The mark gives its room to the project name when the row is tight. */}
        {!tight && <Wordmark className="text-xs" dotOnly />}
        <ControlBoundary name={t('app.closeProject')}>
          <div style={NO_DRAG} className="min-w-[3rem]">
            <ProjectMenu name={project.name} recording={recording} readOnly={!!project.readOnly} onSwitch={onOpenPalette} onClose={onCloseProject} />
          </div>
        </ControlBoundary>
      </div>
      {!narrow && <div style={NO_DRAG} className="shrink-0"><ViewTabs view={view} projectId={project.id} onNavigate={onNavigate} /></div>}
      <button
        type="button"
        data-testid="omnibar"
        style={NO_DRAG}
        onClick={onOpenPalette}
        aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
        className={`flex h-7 min-w-[2.25rem] max-w-[28rem] ${narrow ? 'shrink-0' : 'flex-1'} items-center gap-2 rounded border border-redlog-border bg-redlog-elevated px-2 text-sm text-redlog-muted hover:text-redlog-text-dim ${FIELD_FOCUS_RING}`}
      >
        <Search size={16} strokeWidth={1.5} aria-hidden className="shrink-0" />
        <span className={narrow ? 'sr-only' : 'min-w-0 flex-1 truncate text-left max-[1000px]:sr-only'}>{t('shell.omnibar')}</span>
        {!narrow && <kbd aria-hidden className="shrink-0 font-mono text-xs text-redlog-text-faint">{mod}K</kbd>}
      </button>
      <div className={`ml-auto flex shrink-0 items-center ${tight ? 'gap-1.5' : 'gap-2'} pr-caption`} style={NO_DRAG}>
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
          aria-current={view === 'settings' ? 'page' : undefined}
          aria-keyshortcuts={isMac ? 'Meta+,' : 'Control+,'}
          className={`h-7 w-7 border ${view === 'settings' ? 'border-redlog-text-dim bg-redlog-elevated text-redlog-text' : 'border-redlog-border text-redlog-text-dim hover:bg-redlog-elevated hover:text-redlog-text'}`}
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
