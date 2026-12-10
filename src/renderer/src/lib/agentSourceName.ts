const NAMES: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex' }

/** What an operator calls an AI source. A source is whatever a writer put in
 *  `data.agent`; one with no name here is shown by that id, never dropped. */
export function agentSourceName(source: string): string {
  return NAMES[source] ?? source
}
