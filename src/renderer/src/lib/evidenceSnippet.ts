// One record copied as Markdown from where it is being read (#128): a
// timeline event, an HTTP exchange, a screenshot. The transcript already does
// this for a step (transcriptSnippet.ts, #225); these are the same snippet for
// the other three places a write-up is assembled from.
//
// Report writing stays out of RedLog (docs/PRODUCT-POSITIONING.md). This is
// the hand-off: a piece that can be pasted into another tool and traced back
// to the record by its target, time and event IDs.
//
// What goes in is what the row already shows, and for HTTP less than that:
// the request line and the status line, never headers or a body. A pasted
// snippet is read by people the capture was not shown to, and the place for
// credentials in transit is the export, which has a policy for them.

import { fenceFor, localTimeWithOffset, provenance, type SnippetEvent } from './transcriptSnippet'

type Translate = (key: string, vars?: Record<string, string | number>) => string

export interface EvidenceSnippet {
  ts: number
  /** What kind of record this is, in the words its own view uses. */
  kind: string
  events: SnippetEvent[]
  /** More of where it came from, after the shared lines. */
  facts?: Array<{ label: string; value: string }>
  /** Recorded text, copied whole into a fence. */
  text?: string
}

/** Inline code no backtick in `value` can close early. */
function inlineCode(value: string): string {
  let longest = 0
  for (const run of value.matchAll(/`+/g)) longest = Math.max(longest, run[0].length)
  const fence = '`'.repeat(longest + 1)
  const pad = value.startsWith('`') || value.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${value}${pad}${fence}`
}

export function evidenceToMarkdown(s: EvidenceSnippet, t: Translate): string {
  const lines = [`### ${localTimeWithOffset(s.ts)} — ${s.kind}`, '', ...provenance(s.ts, s.events, t)]
  for (const fact of s.facts ?? []) lines.push(`- ${fact.label}: ${inlineCode(fact.value)}`)
  lines.push('')
  if (s.text) {
    const fence = fenceFor(s.text)
    lines.push(fence, s.text, fence, '')
  }
  return lines.join('\n')
}

/** A timeline event. A command is copied as typed, whole; anything else as
 *  the line the timeline shows for it. */
export function timelineSnippet(event: SnippetEvent & { agentType?: string }, kind: string, title: string): EvidenceSnippet {
  const command = event.agentType === 'shell' && typeof event.data?.command === 'string' ? event.data.command : ''
  return { ts: event.timestamp, kind, events: [event], text: command || title }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')

/** One HTTP exchange from the rows of its flow: the request line and, when a
 *  response was saved, the status line. Null when neither row is there. */
export function httpSnippet(events: SnippetEvent[]): EvidenceSnippet | null {
  const request = events.find((e) => e.data?.subtype === 'http_request_start')
  const response = events.find((e) => e.data?.subtype === 'http_response')
  const first = request ?? response
  if (!first) return null
  const rd = request?.data ?? {}
  const sd = response?.data ?? {}
  const method = text(rd.method) || text(sd.method)
  const url = text(rd.url) || text(sd.url)
  const version = text(rd.http_version) || text(sd.http_version) || 'HTTP/1.1'
  const lines = [[method, url, version].filter(Boolean).join(' ')]
  if (response) lines.push([text(sd.http_version) || version, text(sd.status)].filter(Boolean).join(' '))
  return {
    ts: first.timestamp,
    kind: 'HTTP',
    events: [request, response].filter((e): e is SnippetEvent => !!e),
    text: lines.join('\n')
  }
}

/** A screenshot by reference: its file name and the hash recorded for it. The
 *  name, not the path: the path holds the operator's home directory. */
export function screenshotSnippet(shot: SnippetEvent, kind: string, fileLabel: string): EvidenceSnippet {
  const facts: Array<{ label: string; value: string }> = []
  const filename = text(shot.data?.filename)
  const sha = text(shot.data?.sha256)
  if (filename) facts.push({ label: fileLabel, value: filename })
  if (sha) facts.push({ label: 'SHA-256', value: sha })
  return { ts: shot.timestamp, kind, events: [shot], facts }
}
