import { lazy, Suspense, useEffect, useRef } from 'react'
import { useReplaySession } from '../lib/replayStore'
import { useI18n } from '../i18n'
import { useShell } from '../lib/shellStore'

// Loaded only when a session replay is opened so @xterm/xterm stays out of the
// initial renderer bundle alongside TerminalView.
const SessionReplayPlayer = lazy(() =>
  import('./SessionReplayPlayer').then((m) => ({ default: m.SessionReplayPlayer }))
)

// §14, UI v2 P1-6: the session replayer, the bottom dock's Replay tab
// (shell/BottomDock.tsx), present only while a replay is loaded. The dock
// lives at the app level (outside the view-root), so switching views never
// unmounts the player and never interrupts playback. Escape does not close
// it: the replay closes with its tab's close button, so a stray Escape
// cannot throw away its place.
export function ReplayPanel({ hidden, labelledBy, id }: { hidden: boolean; labelledBy: string; id: string }): JSX.Element | null {
  const session = useReplaySession()
  const { t } = useI18n()
  const panel = useRef<HTMLDivElement | null>(null)
  // Opening a replay moves focus to it; choosing its tab leaves focus on the tab.
  const focusAsk = useShell((s) => s.drawerFocus)
  const shown = useRef(!hidden)
  shown.current = !hidden
  useEffect(() => { if (shown.current) panel.current?.focus() }, [focusAsk, session?.id])
  if (!session) return null
  return (
    <div ref={panel} id={id} role="tabpanel" aria-labelledby={labelledBy} tabIndex={-1} hidden={hidden}
      aria-label={t('replay.drawerLabel')} data-testid="replay-panel" className="flex min-h-0 flex-1 flex-col px-3 pb-2 focus:outline-none">
      {/* Key on the open id: a new replay is a fresh terminal, not the last
          session's frames left on screen. */}
      <Suspense fallback={<div className="min-h-0 flex-1 rounded bg-redlog-elevated/30" aria-hidden />}>
        <SessionReplayPlayer key={session.id} events={session.events} truncated={session.truncated} initialSeekMs={session.initialSeekMs} />
      </Suspense>
    </div>
  )
}
