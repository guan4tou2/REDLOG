// The two things on the Timeline that change with the wall clock rather than
// with the rows: the follow badge's "Xm behind" and the current-time line.
// Each keeps its own one-second tick. The tick used to live in the panel, which
// re-rendered all of it (every dot, card and strip) once a second to move one
// label and one line.

import { useEffect, useRef, useState } from 'react'
import { formatFreshness } from '../../lib/time'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** Ticks once a second while `running`; a Timeline kept mounted behind another
 *  page stops it and takes the time again when it is shown. */
function useSecondClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  const stopped = useRef(false)
  useEffect(() => {
    if (!running) { stopped.current = true; return }
    if (stopped.current) { stopped.current = false; setNow(Date.now()) }
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [running])
  return now
}

/** LIVE while following at the right edge; otherwise how far behind the
 *  newest loaded row the operator is, and a click takes follow back. */
export function FollowBadge({ latestTs, isLive, onPause, onResume, t, running = true }: {
  latestTs: number | null
  isLive: boolean
  onPause: () => void
  onResume: () => void
  t: Translate
  running?: boolean
}): JSX.Element {
  const now = useSecondClock(running)
  const age = !isLive && latestTs !== null ? formatFreshness(latestTs, t, now) : ''
  return (
    <button
      data-testid="timeline-follow-badge"
      onClick={() => { if (isLive) onPause(); else onResume() }}
      title={isLive ? t('timeline.follow.pauseHint') : t('timeline.follow.resumeHint')}
      // Live and following is the normal state, so it is the quiet one: a dot
      // and a word. Falling behind keeps its warning tint.
      className={`whitespace-nowrap text-xs font-mono px-1.5 py-0.5 min-h-7 rounded transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500 ${
        isLive
          ? 'inline-flex items-center gap-1.5 text-redlog-text-dim hover:text-redlog-text'
          : 'text-amber-300 bg-amber-500/10 hover:bg-amber-500/20'
      }`}
    >
      {isLive && <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
      {isLive ? t('timeline.follow.live') : age ? t('timeline.follow.behindFmt', { time: age }) : t('timeline.follow.paused')}
    </button>
  )
}

/** The current-time line, while the present is inside the drawn domain. */
export function NowLine({ timeStart, timeEnd, toX, height, running = true }: {
  timeStart: number
  timeEnd: number
  toX: (ts: number) => number
  height: number
  running?: boolean
}): JSX.Element | null {
  const now = useSecondClock(running)
  if (now < timeStart || now > timeEnd) return null
  return <div className="absolute top-0 w-px bg-red-500/70" style={{ left: toX(now), height }} />
}
