// Density — the second display axis (docs/UIUX-STANDARD.md §3).
//
// `--app-zoom` scales everything: text, icons, images, layout. Density changes
// only row heights and padding, through the `--row-h` / `--pad` / `--gap` /
// `--section-gap` variables defined in styles/index.css. The two are
// orthogonal on purpose, because they answer different questions — zoom is
// "I need this bigger", density is "I need more of it on screen".
//
// They interact in one place. Raising the zoom pushes rows off the bottom of
// the window, which is the opposite of what an operator watching a live
// engagement wants, so a raised scale implies tight density unless the user has
// said otherwise. An explicit choice always wins and is remembered.

import { DEFAULT_UI_SCALE, DENSITY_KEY, parseUiScale, pendingScale, RESET_SCALE_KEY, UI_SCALE_KEY } from './uiScale'

export type Density = 'comfortable' | 'tight'

export { DENSITY_KEY }
/** At or above this SCALE — the relative number in Settings, where normal is
 *  1 — density goes tight unless the operator picked one explicitly. Stated in
 *  scale rather than in the zoom that reaches CSS because the two disagreed:
 *  the settings page compared the scale and main.tsx compared the zoom, so 特大
 *  was tight until you reloaded and comfortable afterwards. */
export const AUTO_TIGHT_SCALE = 1.25

/** The density to use given the current zoom and whatever the user has chosen.
 *  `stored` is `null` when they have never chosen. */
export function resolveDensity(scale: number, stored: string | null): Density {
  if (stored === 'comfortable' || stored === 'tight') return stored
  return scale >= AUTO_TIGHT_SCALE ? 'tight' : 'comfortable'
}

/** Reflect the density onto the document. `styles/index.css` keys the variable
 *  overrides off `:root[data-density='tight']`; comfortable is the bare `:root`
 *  default, so the attribute is removed rather than set to a second value. */
export function applyDensity(density: Density): void {
  if (density === 'tight') document.documentElement.setAttribute('data-density', 'tight')
  else document.documentElement.removeAttribute('data-density')
}

/** Read the stored preference, tolerating a disabled or full localStorage. */
export function storedDensity(): string | null {
  try { return localStorage.getItem(DENSITY_KEY) } catch { return null }
}

/** A command can change density while General is still on screen. */
export function subscribeDensity(notify: () => void): () => void {
  window.addEventListener('redlog:density-changed', notify)
  return () => window.removeEventListener('redlog:density-changed', notify)
}

function finishLayoutReset(): void {
  const marker = localStorage.getItem(RESET_SCALE_KEY)
  if (marker === null) return
  const previous = pendingScale(marker)
  if (previous !== null && localStorage.getItem(UI_SCALE_KEY) === null) {
    localStorage.setItem(UI_SCALE_KEY, previous)
  }
  localStorage.removeItem(RESET_SCALE_KEY)
}

export function recoverLayoutReset(): void {
  try { finishLayoutReset() } catch { /* Retry when storage becomes writable. */ }
}

export function resetLayoutPreferences(): void {
  finishLayoutReset()
  const scale = parseUiScale(localStorage.getItem(UI_SCALE_KEY))
  if (scale !== DEFAULT_UI_SCALE && localStorage.getItem(DENSITY_KEY) !== null) {
    localStorage.setItem(RESET_SCALE_KEY, String(scale))
  }
  try {
    localStorage.removeItem(UI_SCALE_KEY)
    localStorage.removeItem(DENSITY_KEY)
  } finally {
    recoverLayoutReset()
  }
  reflectDensity(null, DEFAULT_UI_SCALE)
}

export function saveDensity(value: Density | null, scale: number): void {
  finishLayoutReset()
  if (value === null) localStorage.removeItem(DENSITY_KEY)
  else localStorage.setItem(DENSITY_KEY, value)
  reflectDensity(value, scale)
}

function reflectDensity(value: Density | null, scale: number): void {
  applyDensity(resolveDensity(scale, value))
  window.dispatchEvent(new Event('redlog:density-changed'))
}
