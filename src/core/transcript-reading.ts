// The transcript's readings and the code-fence rule, shared by the renderer
// and the session Markdown export (C3.3a). A leaf with no imports, so the
// renderer can use these without bundling the export's row writer.

export type SessionMarkdownMode = 'conversation' | 'commands' | 'full'
export const SESSION_MARKDOWN_MODES: readonly SessionMarkdownMode[] = ['conversation', 'commands', 'full']

export function isSessionMarkdownMode(value: unknown): value is SessionMarkdownMode {
  return typeof value === 'string' && (SESSION_MARKDOWN_MODES as readonly string[]).includes(value)
}

/** A code fence no line of `text` can close early. */
export function fenceFor(text: string): string {
  let longest = 0
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length)
  return '`'.repeat(Math.max(3, longest + 1))
}
