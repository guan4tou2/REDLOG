// #315 revision 3, gap 5: a string from a bundle, made safe to put in the
// app's own text (a banner, a dialog, a log line). Always rendered as text.

import { HIDDEN_CHARACTERS } from '../hidden-characters'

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
  // Bidi, separator and invisible characters: the list the Markdown exports
  // use too (hidden-characters.ts).
  const s = String(value).toWellFormed().replace(HIDDEN_CHARACTERS, '').replace(CONTROL, '').replace(MARK_RUN, '$1')
  const chars = [...s]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : s
}
