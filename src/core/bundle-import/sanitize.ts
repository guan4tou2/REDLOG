// #315 revision 3, gap 5: a string from a bundle, made safe to put in the
// app's own text (a banner, a dialog, a log line). Always rendered as text.

// Bidi embeddings, overrides and isolates, the directional marks (U+200E,
// U+200F, U+061C), the line and paragraph separators, and the invisible
// characters that can hide or join text: zero-width space and joiners, the
// byte-order mark, the Mongolian vowel separator and the tag block. Also
// the characters that render as nothing or as a blank and so can pass for
// space or for no text at all: the word joiner and invisible operators
// (U+2060–2064), the soft hyphen, the combining grapheme joiner, the Hangul
// fillers (U+115F, U+1160, U+3164, U+FFA0), the Braille blank, the Khmer
// inherent vowels (U+17B4, U+17B5) and the emoji variation selector.
const BIDI = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\u2028\u2029\u2800\u3164\ufe0f\uffa0\ufeff\u{e0000}-\u{e007f}]/gu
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
