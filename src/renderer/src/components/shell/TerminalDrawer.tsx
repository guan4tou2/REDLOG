import { lazy, Suspense, useEffect, useRef } from 'react'
import { useI18n } from '../../i18n'
import { useShell } from '../../lib/shellStore'

// The built-in terminal, the bottom dock's Terminal tab (UI v2,
// docs/UIUX-STANDARD.md §28.5; shell/BottomDock.tsx draws the dock). It is
// TerminalView whole — tabs (⌘T), the shell picker, search with previous and
// next, close-tab undo — only its place changed. The panes live in main, and
// TerminalView adopts the running ones when it mounts, so closing the dock
// leaves every shell running and opening it shows the same tabs.

const TerminalView = lazy(() => import('../TerminalView'))

function DrawerLoading(): JSX.Element {
  return <div className="h-full w-full bg-redlog-surface/30" aria-hidden />
}

/** The Terminal tab's panel. Hidden rather than unmounted while the Replay
 *  tab is on screen, so the tabs and their scrollback stay as they were. */
export function TerminalDrawer({ hidden, labelledBy, id }: { hidden: boolean; labelledBy: string; id: string }): JSX.Element {
  const { t } = useI18n()
  const section = useRef<HTMLElement | null>(null)
  // Opening the terminal moves focus into it, so its keys (⌘F, ⌘T, ⌘W) are
  // the terminal's until focus leaves (§12: the focused terminal takes keys
  // first). Choosing its tab does not: focus stays on the tab.
  const focusAsk = useShell((s) => s.drawerFocus)
  const shown = useRef(!hidden)
  shown.current = !hidden
  useEffect(() => { if (shown.current) section.current?.focus() }, [focusAsk])
  return (
    <section
      ref={section}
      id={id}
      role="tabpanel"
      aria-labelledby={labelledBy}
      tabIndex={-1}
      hidden={hidden}
      data-testid="terminal-drawer"
      aria-label={t('sidebar.terminal')}
      className="min-h-0 flex-1 focus:outline-none"
    >
      <Suspense fallback={<DrawerLoading />}><TerminalView keyScope={section} /></Suspense>
    </section>
  )
}
