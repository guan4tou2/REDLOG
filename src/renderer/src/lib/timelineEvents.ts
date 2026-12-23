import { operationPairKey } from '../../../core/operation-pair-key'
import { sameSourceContent, sourceContent } from './eventContent'
import type { RedLogEvent } from '../../../core/db/events'

// Pure event-shaping helpers pulled out of Timeline.tsx (D1 decomposition):
// collapsing agent turns, collapsing command_start/end pairs, and the literal
// "fuzzy" score the palette + filter share. No React, no DOM — so they can be
// unit-tested directly, which the 5000-line component never allowed. Behaviour
// is identical to the previous inline definitions; test/timeline-events.test.ts
// is the guard.

/** v0.9.3 U3: per-turn agent subtypes hidden when "collapse agent sessions" is
 *  on. `transcript_snapshot` / `session_end` stay visible — they ARE the
 *  session-level view — and housekeeping (schema_drift / parent_missing /
 *  transcript_compacted) stays visible so operators still see anomalies. */
const COLLAPSIBLE_AGENT_SUBTYPES = new Set([
  'user_message',
  'assistant_message',
  'tool_call',
  'tool_result',
  'thinking',
  'compact_summary',
  'tool_interrupted',
  'away_summary'
])

/** The event came from an AI agent's transcript. What such an event carries
 *  (a tool's result above all) is the agent's own report, not something RedLog
 *  observed, and readers label it so. Not the same question as "is this turn
 *  collapsible": that is a display choice and may change. */
export function isAgentEvent(e: { agentType: string }): boolean {
  return e.agentType === 'agent'
}

export function isCollapsibleAgentTurn(e: RedLogEvent): boolean {
  return isAgentEvent(e)
    && COLLAPSIBLE_AGENT_SUBTYPES.has(String(e.data?.subtype ?? ''))
}

export function filterAgentTurns(events: RedLogEvent[], collapse: boolean): RedLogEvent[] {
  if (!collapse) return events
  return events.filter((e) => !isCollapsibleAgentTurn(e))
}

/** Fold only an unambiguous, source-scoped command exchange. Missing identity
 * keeps the original Events visible; PID and text never substitute for it. */
export function collapseCommandPairs(events: RedLogEvent[]): RedLogEvent[] {
  const closed = new Map<string, { data: Record<string, unknown>; conflict: boolean }>()
  for (const event of events) {
    if (event.agentType !== 'shell' || event.data?.subtype !== 'command_end') continue
    const key = operationPairKey(event)
    if (!key) continue
    const previous = closed.get(key)
    if (!previous) closed.set(key, { data: event.data, conflict: false })
    else if (!sameSourceContent(previous.data, event.data)) previous.conflict = true
  }
  return events.filter(event => {
    if (event.agentType !== 'shell' || event.data?.subtype !== 'command_start') return true
    const key = operationPairKey(event)
    const end = key ? closed.get(key) : undefined
    return !end || end.conflict || typeof event.data.command !== 'string' || end.data.command !== event.data.command
  })
}

/** command_start rows whose source-scoped pair key has no command_end anywhere
 * in `events`. "Unfinished" is a statement about what was loaded, not about the
 * process: it may be running, interrupted, or ended outside this window, so
 * callers say "running / unknown", never "failed". A start with no pair key
 * cannot be matched at all and is left out rather than guessed at. */
export function unfinishedCommandIds(events: RedLogEvent[]): Set<string> {
  const ended = new Set<string>()
  for (const event of events) {
    if (event.agentType !== 'shell' || event.data?.subtype !== 'command_end') continue
    const key = operationPairKey(event)
    if (key) ended.add(key)
  }
  const out = new Set<string>()
  for (const event of events) {
    if (event.agentType !== 'shell' || event.data?.subtype !== 'command_start') continue
    const key = operationPairKey(event)
    if (key && !ended.has(key)) out.add(event.id)
  }
  return out
}

/** Compact duration for a compressed gap label — "2h", "45m". */
export function formatGap(ms: number): string {
  const min = Math.round(ms / 60000)
  if (min < 60) return `${min}m`
  const h = Math.floor(min / 60)
  const rem = min % 60
  return rem ? `${h}h${rem}m` : `${h}h`
}

/** Which reader the Timeline inspector opens an event in. */
export type EventReader = 'command' | 'session' | 'agent-turn' | 'http' | 'console' | 'marker' | 'image' | 'artifact' | 'generic'

/** The scanner subtypes that are an HTTP, WebSocket or proxied TCP exchange.
 *  The rest of `scanner` (connections, C2, pcap flows, capture gaps, cookie
 *  changes) has no request or body to show (report 10, A.4 #8). */
const HTTP_SUBTYPES = new Set(['http_request_start', 'http_response', 'http_response_chunk', 'http_error',
  'http_request_dropped', 'ws_message', 'websocket_end', 'tcp_message', 'tcp_end'])

/** By kind, not by source: a source's other kinds go to the generic reader
 *  (its recorded fields) rather than to a reader for something else. Anything
 *  without a reader of its own is `generic`, so a new source needs no change to
 *  the core. */
export function eventReader(e: Pick<RedLogEvent, 'agentType' | 'data'>): EventReader {
  const sub = String(e.data?.subtype ?? '')
  switch (e.agentType) {
    case 'shell':
      if (sub === 'command_end' || sub === 'command_start') return 'command'
      return (sub === 'session_start' || sub === 'session_end') && e.data?.source === 'builtin-terminal' ? 'session' : 'generic'
    // The turns of a conversation; transcript bookkeeping and errors are not.
    case 'agent': return COLLAPSIBLE_AGENT_SUBTYPES.has(sub) ? 'agent-turn' : 'generic'
    case 'scanner': return HTTP_SUBTYPES.has(sub) ? 'http' : 'generic'
    case 'browser': return 'console'
    case 'marker': return 'marker'
    case 'screenshot': return 'image'
    case 'file_transfer': return sub === 'artifact_added' ? 'artifact' : 'generic'
    default: return 'generic'
  }
}

type InlineBody = { data?: string; encoding?: string } | undefined

/** An inline preview short enough to be shown in the body itself. */
const inlineText = (body: InlineBody): string | null =>
  body?.encoding === 'text' && typeof body.data === 'string' && body.data.length <= 65536 ? body.data : null

/** A body that is saved (a ref, or inline but too large to show) and so is read
 *  in the Reader rather than inline. */
export const hasSavedBody = (inline: InlineBody, ref: unknown): boolean =>
  !!(inline?.data || ref) && !inlineText(inline)

const hasFileRef = (value: unknown): boolean =>
  !!value && typeof (value as { file?: unknown }).file === 'string'

/** Events with saved content the Reader can show: the same condition the body
 *  uses to offer its own "Saved content" button, so the bar never opens an
 *  empty Reader. */
export function hasContentReader(e: Pick<RedLogEvent, 'agentType' | 'data'>): boolean {
  const d = (e.data ?? {}) as Record<string, unknown>
  if (e.agentType === 'shell' && d.subtype === 'command_end') return hasFileRef(d.stdout_ref) || hasFileRef(d.stderr_ref)
  if (e.agentType === 'agent') return ['user_message', 'assistant_message', 'thinking', 'tool_call', 'tool_result'].includes(String(d.subtype))
  // A scanner row's saved content is a body; a connection, C2 or pcap row has
  // none, and its fields are already in the generic reader.
  if (e.agentType !== 'scanner') return eventReader(e) === 'generic' && Object.keys(sourceContent(d)).length > 0
  return hasSavedBody(d.request_body as InlineBody, d.request_body_ref)
    || hasSavedBody(d.response_body as InlineBody, d.response_body_ref)
    || hasSavedBody(d.ws_body as InlineBody, d.ws_body_ref)
    || hasSavedBody(d.tcp_body as InlineBody, d.tcp_body_ref)
}
