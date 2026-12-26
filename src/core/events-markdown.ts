// The events picked by hand, or a selection of events, as a Markdown file for
// a write-up (UI v2 C3.4, the export sheet's report page).
//
// The rows are what `deliver()` let out of an approved `picked` or `selection`
// plan, in the order it delivered them, masked as the preview said. Nothing is
// added that is not in a row. This file decides how a row reads, with the #317
// rules (`markdown-text.ts`): a single-line field goes into inline code nothing
// in it can end, recorded text is fenced, and no recorded value is written
// where a Markdown reader would render it as markup.
//
// An AI turn, a tool call or a finished command reads as it does in the
// session file: `export-events-file.ts` hands those rows' text in from
// `session-markdown.ts`, which keeps one caller. An HTTP exchange gives its
// request line and status line only, as the copied snippet does; its headers
// and bodies are in the bundle, under the bundle's policy. Any other row gives
// its kind and the single-line fields it recorded.
//
// Only `export-events-file.ts` imports this file.

import { code, fenced } from './markdown-text'
import { kindOf } from './kinds/registry'
import { kindTagOf } from './kinds/tag'

/** The fields of a row this file reads. A delivered RedLogEvent has them. */
export interface EventsMarkdownRow {
  id: string
  timestamp: number
  agentType: string
  targetId?: string | null
  data?: Record<string, unknown> | null
}

/** Where the file's rows came from: picked by hand, or a selection. */
export type EventsMarkdownSource = 'picked' | 'selection'

export interface EventsMarkdownHeader {
  project: string
  source: EventsMarkdownSource
  exportedAt: string
  exportPlan: { id: string; fingerprint: string }
}

const str = (v: unknown): string | undefined => typeof v === 'string' && v ? v : undefined
const scalar = (v: unknown): string | undefined =>
  typeof v === 'string' ? (v || undefined) : typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'boolean' ? String(v) : undefined

/** Where one row says it came from: time in UTC, the event id, the target. */
function source(row: EventsMarkdownRow): string {
  return `${new Date(row.timestamp).toISOString()}, event ${code(row.id)}, target ${row.targetId ? code(row.targetId) : 'no target'}`
}

const SOURCE_LINE: Record<EventsMarkdownSource, string> = {
  picked: 'The events picked by hand.',
  selection: 'The events of the selection the export was made from.'
}

/** The file's opening: which project, which rows, which approved plan. */
export function eventsMarkdownHeader(header: EventsMarkdownHeader): string {
  return `# Events: ${code(header.project)}\n\n`
    + `Exported from RedLog at ${code(header.exportedAt)}. ${SOURCE_LINE[header.source]}\n`
    + `Export plan ${code(header.exportPlan.id)}, fingerprint ${code(header.exportPlan.fingerprint)}.\n`
    + 'Times are UTC. Recorded text is quoted as delivered, after masking. HTTP exchanges give their request and status lines only.\n\n'
    + '## Events\n\n'
}

/** The fields an unlisted kind is shown by: its single-line values, in the
 *  order the row has them. RedLog's own bookkeeping (`_…`) and nested values
 *  are left out; a nested value is in the JSON and bundle exports. */
function recordedFields(data: Record<string, unknown>): string {
  const lines = Object.entries(data)
    .filter(([key]) => key !== 'subtype' && !key.startsWith('_'))
    .flatMap(([key, value]) => {
      const text = scalar(value)
      return text === undefined ? [] : [`- ${code(key)}: ${code(text)}`]
    })
  return lines.length ? `${lines.join('\n')}\n` : 'No single-line fields were recorded.\n'
}

/** One HTTP row: the request line, or the status line with the URL it answers. */
function httpRow(row: EventsMarkdownRow, d: Record<string, unknown>, request: boolean): string {
  const version = str(d.http_version) ?? 'HTTP/1.1'
  if (request) {
    const line = [str(d.method), str(d.url), version].filter(Boolean).join(' ')
    return `### HTTP request\n\n${source(row)}\n\n${fenced(line, 'http')}`
  }
  const url = str(d.url)
  const status = scalar(d.status) ?? 'status not recorded'
  return `### HTTP response\n\n${source(row)}${url ? `, for ${code(url)}` : ''}\n\n${fenced(`${version} ${status}`, 'http')}`
}

/** The Markdown for one delivered row. `reading` is the row's text in the
 *  session file's full reading, when it has one there; its heading is set one
 *  level down, under this file's `## Events`. */
export function eventMarkdown(row: EventsMarkdownRow, reading: string | null): string {
  if (reading !== null) return (reading.startsWith('## ') ? `#${reading}` : reading).replace(/\n\n/, `\n\n${row.targetId ? `Target ${code(row.targetId)}.\n\n` : ''}`)
  const d = row.data ?? {}
  const sub = str(d.subtype) ?? ''
  // What the row is comes from the kind registry, not from its strings.
  const kind = kindOf({ agentType: row.agentType, data: d })
  if (kind?.export.har === 'flow' && (kind.shape === 'start' || kind.shape === 'end')) return httpRow(row, d, kind.shape === 'start')
  if (kind?.transcript === 'marker') {
    const title = str(d.title)
    const notes = str(d.notes)
    const amends = kind.annotation?.attachesTo === 'event'
    const heading = amends ? 'Marker amendment' : 'Marker'
    const of = amends && str(d.markerId) ? `, amends ${code(d.markerId)}` : ''
    return `### ${heading}: ${code(title ?? 'Untitled')}\n\n${source(row)}${of}\n\n${notes ? fenced(notes, 'text') : 'No notes.\n'}`
  }
  if (kind?.export.attachment === 'screenshot') {
    const facts = [str(d.filename) && `- File: ${code(d.filename)}`, str(d.sha256) && `- SHA-256: ${code(d.sha256)}`].filter(Boolean)
    return `### Screenshot\n\n${source(row)}\n\n${facts.length ? `${facts.join('\n')}\n` : 'No file was recorded.\n'}`
  }
  if (kind?.lane === 'shell' && str(d.command)) {
    return `### Command${sub ? ` (${code(sub)})` : ''}\n\n${source(row)}\n\n${fenced(`$ ${String(d.command)}`, 'sh')}`
  }
  return `### ${code(sub ? kindTagOf(row.agentType, d) : row.agentType)}\n\n${source(row)}\n\n${recordedFields(d)}`
}

/** The closing section: what was listed, what was withheld and why, and the
 *  delivery record every file export carries. */
export function eventsMarkdownFooter(listed: number, record: { withheld?: object }): string {
  const withheld = (Object.entries(record.withheld ?? {}) as Array<[string, unknown]>).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0)
  const total = withheld.reduce((sum, [, n]) => sum + n, 0)
  return `${listed ? '' : 'No events.\n'}\n## Delivery\n\n${listed} event${listed === 1 ? ' is' : 's are'} listed.\n`
    + (total ? `${total} row${total === 1 ? ' was' : 's were'} withheld and ${total === 1 ? 'is' : 'are'} not in this file (${withheld.map(([why, n]) => `${why} ${n}`).join(', ')}).\n` : 'Nothing was withheld.\n')
    + '\n' + fenced(JSON.stringify(record, null, 2), 'json')
}
