import { useId, useRef, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { closeTerminalDrawer, selectDockTab, useShell, type DockTab } from '../../lib/shellStore'
import { replayStore, useReplaySession } from '../../lib/replayStore'
import { usePanelHeight } from '../../hooks/usePanelHeight'
import { isMac } from '../../lib/platform'
import { IconButton } from '../IconButton'
import { Button, SELECTED_CHIP } from '../Button'
import { TerminalDrawer } from './TerminalDrawer'
import { ReplayPanel } from '../ReplayDrawer'

// The bottom dock (UI v2 spec §6, P1-6): one place under the views for the
// built-in terminal and the session replay, as two tabs. It lives at the app
// level, outside the view-root, so switching views never unmounts either.
//
// - The Replay tab exists only while a replay is loaded; its close button is
//   the only way to unload it. Escape closes neither tab: the terminal's focus
//   owns Escape (§12.3), and a stray one must not lose a replay's place.
// - Both panels stay mounted while the dock is open; the one not on screen is
//   hidden. The terminal panel mounts only once the terminal is asked for, so
//   a dock opened for a replay spawns no shell.
// - Read-only (§10.2): the Terminal tab stays, disabled, and says why.


export function BottomDock(): JSX.Element | null {
  const { t } = useI18n()
  const open = useShell((s) => s.drawerOpen)
  const tab = useShell((s) => s.dockTab)
  const terminalLive = useShell((s) => s.terminalLive)
  const readOnly = useShell((s) => s.readOnly)
  const session = useReplaySession()
  const panel = usePanelHeight('redlog-terminal-drawer-h', { min: 160, maxRatio: 0.7 })
  const tabs = useRef<HTMLDivElement | null>(null)
  const base = useId()
  const ids = { terminalTab: `${base}-t`, terminalPanel: `${base}-tp`, replayTab: `${base}-r`, replayPanel: `${base}-rp` }

  // A loaded replay keeps its player mounted while the dock is closed, so its
  // place survives; nothing else is drawn then.
  if (!open && !session) return null
  const shown: DockTab = tab === 'replay' && session ? 'replay' : 'terminal'
  const chord = isMac ? '⌃`' : 'Ctrl+`'
  const select = selectDockTab
  // A roving tablist: the arrows and Home/End move between the tabs.
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    const all = [...(tabs.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([aria-disabled="true"])') ?? [])]
    if (all.length < 2) return
    e.preventDefault()
    const at = all.findIndex((b) => b === document.activeElement)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
      : (at + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length
    all[next].focus()
    all[next].click()
  }

  return (
    <section
      data-testid="bottom-dock"
      aria-label={t('dock.label')}
      hidden={!open}
      className={`relative flex shrink-0 flex-col border-t border-redlog-border bg-redlog-bg ${panel.px == null ? 'h-[40vh]' : ''}`}
      style={panel.px == null ? undefined : { height: panel.px }}
    >
      {/* Drag the top edge to resize; double-click for the default height. */}
      <div
        data-testid="terminal-drawer-resize"
        aria-hidden
        className="absolute inset-x-0 -top-0.5 z-10 h-1 cursor-row-resize hover:bg-redlog-accent/40"
        onMouseDown={(e) => panel.beginResize(e, (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().height)}
        onDoubleClick={panel.reset}
      />
      <div className="flex h-[34px] shrink-0 items-center gap-2 border-b border-redlog-border-subtle px-pad">
        <div ref={tabs} role="tablist" aria-label={t('dock.label')} className="flex min-w-0 items-center gap-1" onKeyDown={onTabKey}>
          <Button
            size="compact"
            level="quiet"
            role="tab"
            id={ids.terminalTab}
            data-testid="dock-tab-terminal"
            aria-selected={shown === 'terminal'}
            aria-controls={terminalLive ? ids.terminalPanel : undefined}
            aria-disabled={readOnly || undefined}
            title={readOnly ? t('shell.readOnlyBlocked') : undefined}
            tabIndex={shown === 'terminal' ? 0 : -1}
            onClick={() => { if (!readOnly) select('terminal') }}
            className={readOnly ? 'cursor-not-allowed text-redlog-text-faint' : shown === 'terminal' ? SELECTED_CHIP : ''}
          >{t('sidebar.terminal')}</Button>
          {session && <span className="inline-flex items-center">
            <Button
              size="compact"
              level="quiet"
              role="tab"
              id={ids.replayTab}
              data-testid="dock-tab-replay"
              aria-selected={shown === 'replay'}
              aria-controls={ids.replayPanel}
              tabIndex={shown === 'replay' ? 0 : -1}
              onClick={() => select('replay')}
              className={shown === 'replay' ? SELECTED_CHIP : ''}
            >{t('replay.title')}</Button>
            <IconButton label={t('replay.close')} data-testid="dock-replay-close" onClick={() => replayStore.close()}>
              <X size={14} strokeWidth={1.5} aria-hidden />
            </IconButton>
          </span>}
        </div>
        {shown === 'terminal' && <kbd aria-hidden className="font-mono text-xs text-redlog-text-faint">{chord}</kbd>}
        {/* Read-only, only a replay is here, and closing the dock would leave
            it loaded with no way back to it (no terminal to open): its own
            close button is the way out. */}
        {!readOnly && <IconButton label={t('dock.close')} aria-keyshortcuts={shown === 'terminal' ? 'Control+`' : undefined} className="ml-auto" data-testid="terminal-drawer-close" onClick={closeTerminalDrawer}>
          <X size={16} strokeWidth={1.5} aria-hidden />
        </IconButton>}
      </div>
      {open && terminalLive && !readOnly && <TerminalDrawer hidden={shown !== 'terminal'} id={ids.terminalPanel} labelledBy={ids.terminalTab} />}
      <ReplayPanel hidden={shown !== 'replay'} id={ids.replayPanel} labelledBy={ids.replayTab} />
    </section>
  )
}
