// The de-confliction table: what the red team did to one target, one row per
// action, for a blue team to match against its own alerts (C3.2, C4.1).
//
// One function shapes the table for every surface that hands it out. Today
// that is the API (`GET /api/deconflict`, which `redlog-cli deconflict`
// prints). The Export menu's de-confliction export (C3.2) is not built yet; it
// is to call this module rather than shape its own, so a blue team comparing
// the CLI's answer with the file finds one table.
//
// The rows given here must be what `deliver()` yielded: this module masks
// nothing and decides nothing about scope or withholding. It reads no store.
//
// Which rows are actions is a denylist of follow-up and derived rows, not an
// allowlist of actions: a kind this module has never heard of (a plugin's) is
// shown rather than silently dropped, so the table never reads as "nothing
// happened" because RedLog did not recognise what did.

import type { RedLogEvent } from './db/event-types'

/** Column order of the table and of its CSV. */
export const DECONFLICT_COLUMNS = ['timeUtc', 'sourceIp', 'operator', 'tool', 'command', 'url', 'target', 'eventId'] as const

export type DeconflictRow = Record<(typeof DECONFLICT_COLUMNS)[number], string>

/** Kinds that are never an action on a target: RedLog's own rows, and rows
 *  derived from another row that is already in the table. */
const NOT_ACTIONS = new Set(['system', 'loot', 'marker', 'screenshot', 'credential_use', 'browser'])

/** Per kind, the subtypes that follow an action (its output, its end, its
 *  answer) or describe the capture rather than the target. */
const FOLLOW_UPS: Readonly<Record<string, ReadonlySet<string>>> = {
  shell: new Set(['command_end', 'command_output', 'session_start', 'session_end', 'session_output', 'command_boundary', 'capture_stopped', 'capture_resumed', 'wsl_test']),
  terminal: new Set(['command_end', 'command_output', 'session_start', 'session_end', 'session_output']),
  scanner: new Set(['http_response', 'http_response_chunk', 'websocket_end', 'tcp_end', 'cookie_change', 'capture_gap', 'connection_end', 'pcap_segment']),
  dns: new Set(['dns_response']),
  process: new Set(['process_exit']),
  file_transfer: new Set(['file_created', 'file_modified', 'file_deleted', 'artifact_added'])
}

/** An agent row is an action only when the agent ran a tool. */
function isAction(row: Pick<RedLogEvent, 'agentType' | 'data'>): boolean {
  if (NOT_ACTIONS.has(row.agentType)) return false
  const subtype = typeof row.data.subtype === 'string' ? row.data.subtype : ''
  if (row.agentType === 'agent') return subtype === 'tool_call'
  return !FOLLOW_UPS[row.agentType]?.has(subtype)
}

const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')

function commandOf(data: Record<string, unknown>): string {
  const input = data.tool_input
  const fromInput = input && typeof input === 'object' ? text((input as Record<string, unknown>).command) : ''
  const method = text(data.method)
  const url = text(data.url)
  return text(data.command) || fromInput || (method && url ? `${method} ${url}` : '')
    || text(data.query_name) || text(data.task) || url
}

function toolOf(row: Pick<RedLogEvent, 'agentType' | 'data'>, command: string): string {
  const d = row.data
  const named = text(d.tool_name) || text(d.tool) || text(d.framework)
  if (named) return named
  if (row.agentType === 'shell' || row.agentType === 'terminal' || row.agentType === 'process') {
    const first = command.trim().split(/\s+/)[0] ?? ''
    if (first) return first.split('/').pop() ?? first
  }
  return row.agentType
}

/** The table for delivered rows, in the order given. `operatorName` turns a
 *  recorded operator id into the name to show; an id it does not know should
 *  come back as itself, so a row is never unattributed. */
export function deconflictRows(rows: readonly RedLogEvent[], operatorName: (operatorId: string) => string): DeconflictRow[] {
  const out: DeconflictRow[] = []
  for (const row of rows) {
    if (!isAction(row)) continue
    const command = commandOf(row.data)
    out.push({
      timeUtc: new Date(row.timestamp).toISOString(),
      sourceIp: row.sourceIP ?? '',
      operator: operatorName(row.operatorId),
      tool: toolOf(row, command),
      command,
      url: text(row.data.url),
      target: row.targetId ?? '',
      eventId: row.id
    })
  }
  return out
}

/** One CSV cell. The command and URL hold text a target can influence, and the
 *  file is opened in a spreadsheet: a cell that starts with `=`, `+`, `-`, `@`,
 *  a tab or a CR would run as a formula or a DDE call there. Such a cell gets a
 *  leading apostrophe, which a spreadsheet shows as text, and is quoted. */
function csvCell(value: string): string {
  const inert = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return inert !== value || /[",\r\n]/.test(inert) ? `"${inert.replace(/"/g, '""')}"` : inert
}

/** RFC 4180 CSV of the table, header first, CRLF line ends. Cells that a
 *  spreadsheet would run are neutralised (csvCell). */
export function deconflictCsv(rows: readonly DeconflictRow[]): string {
  return [DECONFLICT_COLUMNS.join(','), ...rows.map((r) => DECONFLICT_COLUMNS.map((c) => csvCell(r[c])).join(','))].join('\r\n')
}
