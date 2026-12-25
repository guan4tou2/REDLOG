import { lazy, Suspense, useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { closeTerminalDrawer, useShell } from '../../lib/shellStore'
import { usePanelHeight } from '../../hooks/usePanelHeight'
import { isMac } from '../../lib/platform'
import { IconButton } from '../IconButton'

// The built-in terminal as a drawer under the views (UI v2, docs/UIUX-STANDARD.md
// §28.5). It is TerminalView whole — tabs (⌘T), the shell picker, search with
// previous and next, close-tab undo — only its place changed. The panes live
// in main, and TerminalView adopts the running ones when it mounts, so closing
// the drawer leaves every shell running and opening it shows the same tabs.

const TerminalView = lazy(() => import('../TerminalView'))

function DrawerLoading(): JSX.Element {
  return <div className="h-full w-full bg-redlog-surface/30" aria-hidden />
}

export function TerminalDrawer(): JSX.Element | null {
  const { t } = useI18n()
  const open = useShell((s) => s.drawerOpen)
  const panel = usePanelHeight('redlog-terminal-drawer-h', { min: 160, maxRatio: 0.7 })
  const section = useRef<HTMLElement | null>(null)
  // Opening the drawer moves focus into it, so its keys (⌘F, ⌘T, ⌘W) are the
  // terminal's until focus leaves (§12: the focused terminal takes keys first).
  const focusAsk = useShell((s) => s.drawerFocus)
  useEffect(() => { if (open) section.current?.focus() }, [open, focusAsk])
  if (!open) return null
  const chord = isMac ? '⌃`' : 'Ctrl+`'
  return (
    <section
      ref={section}
      tabIndex={-1}
      data-testid="terminal-drawer"
      aria-label={t('sidebar.terminal')}
      className={`relative flex shrink-0 flex-col border-t border-redlog-border bg-redlog-bg focus:outline-none ${panel.px == null ? 'h-[40vh]' : ''}`}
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
        <h2 className="text-sm font-semibold text-redlog-text">{t('sidebar.terminal')}</h2>
        <kbd aria-hidden className="font-mono text-xs text-redlog-text-faint">{chord}</kbd>
        <IconButton label={t('shell.closeTerminal')} aria-keyshortcuts="Control+`" className="ml-auto" data-testid="terminal-drawer-close" onClick={closeTerminalDrawer}>
          <X size={16} strokeWidth={1.5} aria-hidden />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1">
        <Suspense fallback={<DrawerLoading />}><TerminalView keyScope={section} /></Suspense>
      </div>
    </section>
  )
}
