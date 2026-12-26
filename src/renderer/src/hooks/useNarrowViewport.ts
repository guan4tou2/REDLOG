import { useEffect, useState } from 'react'
import { BASE_ZOOM } from '../lib/uiScale'
import { useShell } from '../lib/shellStore'

// Is there room for two columns of chrome and a page?
//
// The window has a floor of 800px (windows.ts), and the interface is drawn at
// `body { zoom }` — 0.9 by default, up to ~1.26 at the largest UI scale — on
// top of whatever zoom the shell itself applies. All three divide the same
// width: at 800px, 150% shell zoom and the default scale the page has 592 CSS
// pixels, and the main sidebar plus Settings' 212px category column took two
// thirds of them, so the Scope editor was below the fold of a window that had
// no scrollbar to say so (#298).
//
// The number that matters is the one the layout sees, in the same units the
// `w-[150px]` and `212px` classes are written in: the viewport divided by the
// body zoom. `innerWidth` alone already includes the shell's zoom and not the
// body's, which is why a media query cannot answer this.

/** Below this many layout pixels the chrome gives way to the page. At the
 *  default scale a window at its 800px floor is 889 wide here, so this only
 *  triggers when something — the operator's UI scale, the shell's zoom, a
 *  window narrower than the floor on a platform that allows it — has taken the
 *  room. */
const NARROW_BELOW_PX = 760

function bodyZoom(): number {
  let zoom = BASE_ZOOM
  try {
    const z = parseFloat(getComputedStyle(document.body).zoom)
    if (Number.isFinite(z) && z > 0) zoom = z
  } catch { /* no layout engine (tests): the default zoom */ }
  return zoom
}

function layoutWidth(): number {
  return window.innerWidth / bodyZoom()
}

/** True while the layout is narrower than the chrome can share. Read on
 *  resize, and on any change to the body's own size — a UI-scale change moves
 *  the zoom without moving the window, and `resize` does not fire for it. */
export function useNarrowViewport(): boolean {
  return useLayoutBelow(NARROW_BELOW_PX)
}

/** The shell's compact layout: a narrow viewport, or a main row that ran out
 *  of room for another reason (the OS window buttons, a long project name). */
export function useCompactShell(): boolean {
  const narrow = useNarrowViewport()
  const squeezed = useShell((s) => s.barSqueeze >= 2)
  return narrow || squeezed
}

/** True while the layout (CSS px, after zoom) is narrower than `px`. The top
 *  bar uses a wider threshold than the rest of the chrome: it has to fit one
 *  row at the 800px window floor (UI v2 spec §8.5). */
export function useLayoutBelow(px: number, axis: 'width' | 'height' = 'width'): boolean {
  const measure = (): number => axis === 'width' ? layoutWidth() : window.innerHeight / bodyZoom()
  const [narrow, setNarrow] = useState(() => measure() < px)
  useEffect(() => {
    const update = (): void => setNarrow(measure() < px)
    update()
    window.addEventListener('resize', update)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(document.body)
    return () => {
      window.removeEventListener('resize', update)
      observer?.disconnect()
    }
  }, [px, axis]) // eslint-disable-line react-hooks/exhaustive-deps
  return narrow
}

/** Below this layout height (CSS px, after zoom) the shell's rows keep to one
 *  line and scroll sideways rather than wrap: at 800 x 500 and 200% zoom (278
 *  layout pixels) the wrapped rows took the whole window (#360). */
const SHORT_BELOW_PX = 360

/** True in a window that short: the context row and the Feed's header keep
 *  to one line each. */
export function useShortViewport(): boolean {
  return useLayoutBelow(SHORT_BELOW_PX, 'height')
}
