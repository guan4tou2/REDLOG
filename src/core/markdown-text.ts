// The #317 rules for writing recorded text into a Markdown export, shared by
// the session file (session-markdown.ts) and the cleanup list
// (cleanup-markdown.ts, Spec 081). A single-line field loses its line breaks,
// control, bidi and invisible characters and goes into inline code no
// backtick run inside it can end; recorded text is fenced by a fence longer
// than any run of backticks in it.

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

export function fenced(text: string, info = ''): string {
  const f = fenceFor(text)
  return `${f}${info}\n${text}${text.endsWith('\n') ? '' : '\n'}${f}\n`
}

