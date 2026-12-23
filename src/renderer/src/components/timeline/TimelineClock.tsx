// The two things on the Timeline that change with the wall clock rather than
// with the rows: the follow badge's "Xm behind" and the current-time line.
// Each keeps its own one-second tick. The tick used to live in the panel, which
// re-rendered all of it (every dot, card and strip) once a second to move one
// label and one line.

import { formatFreshness } from '../../lib/time'
import { useTick } from '../../lib/useTick'
import { FIELD_FOCUS_RING } from '../Button'

type Translate = (key: string, vars?: Record<string, string | number>) => string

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
  const now = useTick(1000, running)
  const age = !isLive && latestTs !== null ? formatFreshness(latestTs, t, now) : ''
  return (
    <button
      data-testid="timeline-follow-badge"
      onClick={() => { if (isLive) onPause(); else onResume() }}
      title={isLive ? t('timeline.follow.pauseHint') : t('timeline.follow.resumeHint')}
      // Live and following is the normal state, so it is the quiet one: a dot
      // and a word. Falling behind keeps its warning tint.
      className={`whitespace-nowrap text-xs font-mono px-1.5 py-0.5 min-h-7 rounded transition-colors ${FIELD_FOCUS_RING} ${
        isLive
          ? 'inline-flex items-center gap-1.5 text-redlog-text-dim hover:text-redlog-text hover:bg-redlog-elevated-hover'
          : 'text-redlog-warn bg-redlog-warn/12 hover:bg-redlog-warn/20'
      }`}
    >
      {isLive && <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-redlog-safe" />}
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
  const now = useTick(1000, running)
  if (now < timeStart || now > timeEnd) return null
  return <div className="absolute top-0 w-px bg-redlog-accent/70" style={{ left: toX(now), height }} />
}
