// The host an AI tool call aims at, read from its tool input. One answer for
// two readers: the tailer judges a recorded tool_call against the scope with
// it (tailer-host.ts, v0.12.0), and the opt-in scope guard judges a call
// before it runs (#15 follow-up, api-server.ts). If they had separate
// answers, the guard would block what the HUD never warned about, or let
// through what it did.

import { extractTargetWithProvenance } from './target-extractor'

/** The tool-input field the target is read from: command, file_path, path,
 *  url, query, first hit wins. */
export function defaultPickCommandForCache(_toolName: string | undefined, input: Record<string, unknown>): string | null {
  const priority = ['command', 'file_path', 'path', 'url', 'query']
  for (const k of priority) {
    const v = input[k]
    if (typeof v === 'string' && v) return v
  }
  return null
}

/** v0.12.0: pull a host out of a tool_input's picked string. URLs get their
 *  hostname; anything shell-command-shaped goes through the same target
 *  extractor the shell lane uses (`curl example.com`, `nmap 10.0.0.5`, …).
 *  Returns null when nothing plausibly host-shaped shows up — file paths
 *  and free-text prompts should NOT trigger a scope check. */
export function extractTargetFromToolInput(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  // A picked `url` field is already a URL; parse rather than shell-lex it.
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed)
      return u.hostname || null
    } catch { return null }
  }
  // File paths shouldn't route through the shell extractor either — an
  // absolute path just happens to start with a slash that the extractor's
  // heuristics don't want.
  if (trimmed.startsWith('/') || trimmed.startsWith('~')) return null
  return extractTargetWithProvenance(trimmed).host
}
