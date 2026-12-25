import { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import { openTerminalDrawer } from '../../lib/shellStore'
import { Button } from '../Button'
import ProjectPicker from '../ProjectPicker'
import { switchProject } from '../CommandPalette'

// "Switch project…" from the project menu (UI-V2-REDESIGN-SPEC §10.3, audit
// P0-7): the picker opens over the body while the project stays open and
// recording. The top bar and the terminal drawer stay reachable. Only choosing
// another project, or "Close project", runs the original leave flow
// (confirmLeaveProject, then pending saves first): until then nothing stops.

export function ProjectSwitcher({ project, recording, onDismiss, onCloseProject, onProjectClosed }: {
  project: { id: string; name: string; readOnly?: boolean }
  recording: boolean | null
  onDismiss: () => void
  onCloseProject: () => void
  /** The switch failed after main closed the old project. */
  onProjectClosed: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [panes, setPanes] = useState<number | null>(null)
  useEffect(() => {
    let alive = true
    void window.redlog.terminal.list()
      .then((list: unknown) => { if (alive) setPanes(Array.isArray(list) ? list.length : 0) })
      .catch(() => { if (alive) setPanes(null) })
    return () => { alive = false }
  }, [])
  const state = project.readOnly ? t('statusBar.readOnly') : recording === null ? t('overlay.recUnknown') : recording ? t('shell.recording') : t('statusBar.paused')
  return (
    <div
      role="dialog"
      aria-label={t('shell.switchProject')}
      data-testid="project-switcher"
      className="absolute inset-0 z-30 flex flex-col bg-redlog-bg"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        onDismiss()
      }}
    >
      <div className="flex h-[34px] shrink-0 items-center gap-3 border-b border-redlog-border-subtle px-pad">
        <span className="shrink-0 text-sm text-redlog-text">{t('shell.switchProject')}</span>
        {panes !== null && panes > 0 && (
          <span data-testid="project-switcher-terminals" className="truncate text-xs text-redlog-warn" title={t('shell.switcherTerminals', { count: panes })}>{t('shell.switcherTerminals', { count: panes })}</span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {!project.readOnly && panes !== null && panes > 0 && (
            <Button size="compact" level="quiet" data-testid="project-switcher-terminal" onClick={openTerminalDrawer}>{t('sidebar.terminal')}</Button>
          )}
          <Button size="compact" level="quiet" data-testid="project-switcher-close-project" onClick={onCloseProject}>{t('app.closeProject')}</Button>
          <Button size="compact" data-testid="project-switcher-dismiss" onClick={onDismiss}>{t('shell.switcherBack')}</Button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <ProjectPicker
          onProjectOpen={onDismiss}
          switching={{
            currentId: project.id,
            currentState: state,
            onSwitch: (target) => {
              if (target.id === project.id) { onDismiss(); return }
              void switchProject(target, t, onProjectClosed)
            }
          }}
        />
      </div>
    </div>
  )
}
