// The way back from a jump, as the steps the operator took: at most three
// pages, the last one on screen. Only the app's own jumps build it (open in
// Timeline, open in Activity, a link inside a page to another page); any other
// move — sidebar, palette's page moves, shortcut — ends it.
// This is not a history stack: a jump that does not continue the trail starts
// a new one, and nothing is ever longer than three steps.
//
// The last step is the page on screen. A trail whose last step is not the
// current view is over (the view moved by some route that did not end it
// explicitly), and reads as no trail at all.

const MAX_TRAIL = 3

export type Trail = readonly string[]

const NONE: Trail = Object.freeze([])

/** The trail in force on `view`, or empty. */
export function currentTrail(trail: Trail, view: string): Trail {
  return trail.length > 1 && trail[trail.length - 1] === view ? trail : NONE
}

/** A jump to the Timeline from `view`. From the Timeline itself it is a new
 *  focus, not a step: the way back ends, as it always has. */
export function trailToTimeline(view: string): Trail {
  return view === 'timeline' ? [] : [view, 'timeline']
}

/** A jump to `destination` from `view`. It continues the trail that brought
 *  the operator to `view`, or starts one there. A trail that already passed
 *  through `destination` is not a way back to it, and one that would pass three
 *  steps starts again at `view`: no page is a step twice. A jump to the page
 *  already on screen is not a step. */
export function trailTo(trail: Trail, view: string, destination: string): Trail {
  if (view === destination) return currentTrail(trail, view)
  const base = currentTrail(trail, view)
  const next = [...(base.length > 0 ? base : [view]), destination]
  return next.length > MAX_TRAIL || base.includes(destination) ? [view, destination] : next
}

/** A jump to the Activity page from `view`. */
export function trailToActivity(trail: Trail, view: string): Trail {
  return trailTo(trail, view, 'search')
}

/** The sidebar key that names a step. */
export function trailLabelKey(view: string): string {
  return `sidebar.${view === 'screenshots' ? 'screens' : view === 'http_history' ? 'httpHistory' : view}`
}
