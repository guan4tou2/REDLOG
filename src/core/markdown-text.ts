// The #317 rules for writing recorded text into a Markdown export, shared by
// the session file (session-markdown.ts), the cleanup list
// (cleanup-markdown.ts, Spec 081) and the events list (events-markdown.ts). A
// single-line field loses its line breaks, control, bidi and invisible
// characters and goes into inline code no backtick run inside it can end;
// recorded text is fenced by a fence longer than any run of backticks in it,
// with each bidi or invisible character in it shown as its code point.

import { fenceFor } from './transcript-reading'

/** Line breaks, C0 and C1 controls, bidi overrides and zero-width or
 *  invisible characters, which can hide or reorder what a reader sees. */
const UNSAFE = /[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2064\u2066-\u2069\uFEFF]+/g

function oneLine(value: unknown): string {
  return String(value).replace(UNSAFE, ' ').trim()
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

/** Bidi controls and zero-width or invisible characters. Inside a fence a
 *  reader still sees what they do (reorder or hide text) and not that they
 *  are there, so a fence shows each as its code point. */
const HIDDEN = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g

/** Recorded text as a fenced block. A bidi or zero-width character in it is
 *  written as `<U+202E>` and the like, so it can be seen and not obeyed. */
export function fenced(text: string, info = ''): string {
  const shown = text.replace(HIDDEN, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`)
  const f = fenceFor(shown)
  return `${f}${info}\n${shown}${shown.endsWith('\n') ? '' : '\n'}${f}\n`
}

/** A row's time in UTC, or `invalid time` when the row's timestamp is not a
 *  time: one bad row must not end the export. */
export function utcTime(ms: number): string {
  const d = new Date(ms)
  return Number.isNaN(d.getTime()) ? 'invalid time' : d.toISOString()
}

