// A1: several targets outside the scope in a short time usually mean the
// operator is working on something else while this project records. The app
// asks once, quietly, whether to switch project or pause; it does not decide.

/** New scope observations within `WINDOW_MS` that make it ask. */
export const BURST_COUNT = 3
export const BURST_WINDOW_MS = 2 * 60_000
/** After "keep recording", the same project is not asked again for this long. */
export const SNOOZE_MS = 30 * 60_000

export interface BurstState {
  /** The count last seen, and when each observation since the baseline arrived. */
  last: number | null
  arrivals: number[]
  snoozedUntil: number
}

export const INITIAL_BURST: BurstState = { last: null, arrivals: [], snoozedUntil: 0 }

/** Feeds the project's observation count in; says whether to ask now. The
 *  first count is a baseline (what was there before this window opened is not
 *  a burst), and a count that goes down (a recompute) starts a new one. */
export function observe(state: BurstState, count: number, now: number): { state: BurstState; ask: boolean } {
  if (state.last === null || count < state.last) return { state: { ...state, last: count, arrivals: [] }, ask: false }
  const added = count - state.last
  const recent = [...state.arrivals.filter((at) => now - at < BURST_WINDOW_MS), ...Array.from({ length: Math.min(added, BURST_COUNT) }, () => now)]
  const next = { ...state, last: count, arrivals: recent }
  return { state: next, ask: now >= state.snoozedUntil && recent.length >= BURST_COUNT }
}

/** "Keep recording": quiet for `SNOOZE_MS`, and the arrivals so far are spent. */
export function snooze(state: BurstState, now: number): BurstState {
  return { ...state, arrivals: [], snoozedUntil: now + SNOOZE_MS }
}
