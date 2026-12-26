// #315 revision 3, gap 5: a string from a bundle, made safe to put in the
// app's own text (a banner, a dialog, a log line). Always rendered as text.

// Bidi embeddings, overrides and isolates, the directional marks, and the line
// and paragraph separators.
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/gu
// C0 and C1 controls.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/gu
const MAX = 200

/** `value` as text: lone surrogates become U+FFFD, control and bidi
 *  characters are removed, and it is capped at 200 characters with an
 *  ellipsis. */
export function bundleText(value: unknown, max = MAX): string {
  const s = String(value).toWellFormed().replace(BIDI, '').replace(CONTROL, '')
  const chars = [...s]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : s
}
