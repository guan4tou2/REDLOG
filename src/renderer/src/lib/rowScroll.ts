import type { FocusEvent } from 'react'

/** Room kept on either side of a control scrolled into a one-line row (CSS px). */
const ROW_PAD_PX = 12

/**
 * A one-line row that scrolls sideways (#360): the control that takes the
 * focus is scrolled whole into the row's visible part, at once.
 *
 * The browser's own focus scroll left a control under the row's end at 200%
 * (CI, #398): the search field and the reading tabs, once the Feed's header
 * joined the context row, came out cut by the row's edge beside the status
 * column. This scrolls by the row's own visible box, so nothing beside the
 * row can stand in for it.
 */
export function keepFocusedInRow(e: FocusEvent<HTMLElement>): void {
  const row = e.currentTarget
  const el = e.target
  if (!(el instanceof HTMLElement) || el === row) return
  const box = row.getBoundingClientRect()
  // Rects are zoomed pixels, scrollLeft is CSS pixels.
  const scale = row.offsetWidth > 0 ? box.width / row.offsetWidth : 1
  const left = box.left + row.clientLeft * scale
  const right = left + row.clientWidth * scale
  const pad = ROW_PAD_PX * scale
  const r = el.getBoundingClientRect()
  if (r.left < left + pad) row.scrollLeft -= (left + pad - r.left) / scale
  else if (r.right > right - pad) row.scrollLeft += (r.right - (right - pad)) / scale
}
