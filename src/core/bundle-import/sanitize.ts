// #315 revision 3, gap 5: a string from a bundle, made safe to put in the
// app's own text (a banner, a dialog, a log line). Always rendered as text.

// Bidi embeddings, overrides and isolates, the directional marks (U+200E,
// U+200F, U+061C), the line and paragraph separators, and the invisible
// characters that can hide or join text: zero-width space and joiners, the
// byte-order mark, the Mongolian vowel separator and the tag block.
const BIDI = /[\u061c\u180e\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff\u{e0000}-\u{e007f}]/gu
// Combining marks past the fourth on one base character ("zalgo" text that
// spills over the lines around it).
const MARK_RUN = /(\p{M}{4})\p{M}+/gu
// C0 and C1 controls.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/gu
const MAX = 200

/** `value` as text: lone surrogates become U+FFFD, control, bidi and
 *  invisible characters are removed, combining marks are kept to four per
 *  character, and it is capped at 200 characters with an
 *  ellipsis. */
export function bundleText(value: unknown, max = MAX): string {
  const s = String(value).toWellFormed().replace(BIDI, '').replace(CONTROL, '').replace(MARK_RUN, '$1')
  const chars = [...s]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : s
}
