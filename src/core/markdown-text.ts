// The #317 rules for writing recorded text into a Markdown export, shared by
// the session file (session-markdown.ts), the cleanup list
// (cleanup-markdown.ts, Spec 081) and the events list (events-markdown.ts). A
// single-line field loses its line breaks, control, bidi and invisible
// characters and goes into inline code no backtick run inside it can end;
// recorded text is fenced by a fence longer than any run of backticks in it,
// with each bidi or invisible character in it shown as its code point.

import { fenceFor } from './transcript-reading'
import { HIDDEN_CHARACTERS } from './hidden-characters'

/** Line breaks and C0 and C1 controls. With HIDDEN_CHARACTERS (bidi,
 *  separators, invisible characters), what can hide or reorder what a
 *  reader sees. */
const CONTROLS = /[\u0000-\u001F\u007F-\u009F]/g

function oneLine(value: unknown): string {
  // A run of them becomes one space. NUL marks each first: no control is
  // left by then to be confused with it.
  return String(value).replace(CONTROLS, '\0').replace(HIDDEN_CHARACTERS, '\0').replace(/\0+/g, ' ').trim()
}

/** A single-line field as inline code nothing inside it can end. */
export function code(value: unknown): string {
  const text = oneLine(value) || ' '
  let longest = 0
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length)
  const tick = '`'.repeat(longest + 1)
  // CommonMark drops one space each side, so a value that starts or ends
  // with a backtick is padded and every other value is written as it is.
  const pad = /^`|`$/.test(text) ? ' ' : ''
  return `${tick}${pad}${text}${pad}${tick}`
}

/** Recorded text as a fenced block. A bidi or zero-width character in it is
 *  written as `<U+202E>` and the like, so it can be seen and not obeyed. */
export function fenced(text: string, info = ''): string {
  // Inside a fence a reader sees what these do and not that they are there.
  const shown = text.replace(HIDDEN_CHARACTERS, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`)
  const f = fenceFor(shown)
  return `${f}${info}\n${shown}${shown.endsWith('\n') ? '' : '\n'}${f}\n`
}

/** A row's time in UTC, or `invalid time` when the row's timestamp is not a
 *  time: one bad row must not end the export. */
export function utcTime(ms: number): string {
  const d = new Date(ms)
  return Number.isNaN(d.getTime()) ? 'invalid time' : d.toISOString()
}

