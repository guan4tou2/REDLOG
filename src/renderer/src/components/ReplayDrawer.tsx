import { X } from 'lucide-react'
import { lazy, Suspense, useEffect } from 'react'
import { useReplaySession, replayStore } from '../lib/replayStore'
import { useI18n } from '../i18n'
import { escapeBelongsAbove } from '../lib/escapeLayer'
import { SectionLabel } from './SectionLabel'
import { FIELD_FOCUS_RING } from './Button'

// Loaded only when a session replay is opened so @xterm/xterm stays out of the
// initial renderer bundle alongside TerminalView.
const SessionReplayPlayer = lazy(() =>
  import('./SessionReplayPlayer').then((m) => ({ default: m.SessionReplayPlayer }))
)

// §14: the session replayer as a drawer above the status bar, present only
// while a replay is open. It lives at the app level (outside the view-root),
// so switching views — dashboard, settings, back to timeline — never unmounts
// the player and never interrupts playback.
//
// §14 sketched this as a 56px transport strip; a real asciinema player needs
// its terminal on screen, so the drawer is the player's height. The value §14
// wanted — playback that survives navigation — is what this delivers.
export function ReplayDrawer(): JSX.Element | null {
  const session = useReplaySession()
  const { t } = useI18n()

  useEffect(() => {
    if (!session) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !escapeBelongsAbove(e)) replayStore.close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [session])

  if (!session) return null
  return (
    <div className="shrink-0 border-t border-redlog-border bg-redlog-surface" role="region" aria-label={t('replay.drawerLabel')}>
      <div className="flex items-center justify-between px-3 h-9 border-b border-redlog-border">
        <SectionLabel>{t('replay.title')}</SectionLabel>
        <button
          onClick={() => replayStore.close()}
          aria-label={t('replay.close')}
          title={t('replay.close')}
          className={`text-redlog-text-dim hover:text-redlog-text hover:bg-redlog-elevated-hover text-lg leading-none rounded px-1 ${FIELD_FOCUS_RING}`}
        ><X size={20} strokeWidth={1.5} aria-hidden /></button>
      </div>
      <div className="px-3 pb-2">
        {/* Key on the open id: a new replay is a fresh terminal, not the last
            session's frames left on screen. */}
        <Suspense fallback={<div className="h-32 animate-pulse rounded bg-redlog-elevated/30" aria-hidden />}>
          <SessionReplayPlayer key={session.id} events={session.events} truncated={session.truncated} initialSeekMs={session.initialSeekMs} />
        </Suspense>
      </div>
    </div>
  )
}
