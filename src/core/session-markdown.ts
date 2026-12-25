// One AI session as a Markdown file (C3.3a).
//
// The rows come from `deliver()` for an approved session plan, so they are
// the masked rows the export preview showed, in delivery order. This file
// only decides how a row reads: nothing is added that is not in the row, and
// recorded text is fenced, so a backtick run in a command or an output cannot
// end the block early or reflow the rest of the file.
//
// The reading mode is the transcript's: `conversation` leaves out thinking,
// `commands` keeps only the tool calls and commands with what came back, and
// `full` keeps every turn. A row the mode leaves out is not written; the
// closing section says how many rows were delivered and how many are shown.
//
// No imports: the renderer bundles this file for the mode list.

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

function fenced(text: string, info = ''): string {
  const f = fenceFor(text)
  return `${f}${info}\n${text}${text.endsWith('\n') ? '' : '\n'}${f}\n`
}

/** The fields of a row this file reads. A delivered RedLogEvent has them. */
export interface SessionMarkdownRow {
  id: string
  timestamp: number
  agentType: string
  data?: Record<string, unknown> | null
}

export interface SessionMarkdownHeader {
  mode: SessionMarkdownMode
  exportedAt: string
  exportPlan: { id: string; fingerprint: string }
}

const str = (v: unknown): string | undefined => typeof v === 'string' && v ? v : undefined
const when = (ms: number): string => new Date(ms).toISOString()

/** Where one row says it came from: time in UTC and the event id. */
function source(row: SessionMarkdownRow): string {
  return `${when(row.timestamp)}, event \`${row.id}\``
}

function toolInput(input: unknown): { text: string; info: string } {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const command = (input as Record<string, unknown>).command
    if (typeof command === 'string') return { text: `$ ${command}`, info: 'sh' }
  }
  if (typeof input === 'string') return { text: input, info: '' }
  return { text: JSON.stringify(input ?? null, null, 2), info: 'json' }
}

type Kind = 'user' | 'assistant' | 'thinking' | 'tool' | 'result' | 'command' | null

function kindOf(row: SessionMarkdownRow): Kind {
  const sub = String(row.data?.subtype ?? '')
  if (row.agentType === 'agent') {
    if (sub === 'user_message') return 'user'
    if (sub === 'assistant_message') return 'assistant'
    if (sub === 'thinking') return 'thinking'
    if (sub === 'tool_call' || sub.endsWith('_tool')) return 'tool'
    if (sub === 'tool_result') return 'result'
    return null
  }
  if (row.agentType === 'shell' && sub === 'command_end') return 'command'
  return null
}

function shownIn(kind: Kind, mode: SessionMarkdownMode): boolean {
  if (kind === null) return false
  if (mode === 'full') return true
  if (mode === 'commands') return kind === 'tool' || kind === 'result' || kind === 'command'
  return kind !== 'thinking'
}

/** How the recorded text ends: whole, or cut where the record says it was. */
function clipNote(text: string, recorded: unknown): string {
  return typeof recorded === 'number' && recorded > text.length
    ? `Recorded ${recorded} characters; ${text.length} are in this file.\n\n` : ''
}

/** The Markdown for one row, or `null` when the mode leaves it out. */
export function rowToMarkdown(row: SessionMarkdownRow, mode: SessionMarkdownMode): string | null {
  const kind = kindOf(row)
  if (!shownIn(kind, mode)) return null
  const d = row.data ?? {}
  if (kind === 'user' || kind === 'assistant' || kind === 'thinking') {
    const body = str(d.full) ?? str(d.preview) ?? ''
    if (!body) return null
    const title = kind === 'user' ? 'User' : kind === 'assistant' ? 'Assistant' : 'Thinking'
    return `## ${title}\n\n${source(row)}\n\n${clipNote(body, d.full_length)}${fenced(body, 'text')}`
  }
  if (kind === 'tool') {
    const tool = str(d.tool_name) ?? str(d.tool) ?? 'tool'
    const input = toolInput(d.tool_input ?? d.input)
    const id = str(d.tool_use_id)
    const output = str(d.output_preview) ?? str(d.output)
    return `### Tool call: ${tool}\n\n${source(row)}${id ? `, tool use \`${id}\`` : ''}\n\n${fenced(input.text, input.info)}`
      + (output ? `\nOutput:\n\n${fenced(output, 'text')}` : '')
  }
  if (kind === 'result') {
    const output = typeof d.output === 'string' ? d.output : ''
    const id = str(d.tool_use_id)
    return `### Tool result\n\n${source(row)}${id ? `, tool use \`${id}\`` : ''}\n\n`
      + (output ? `${clipNote(output, d.output_length)}${fenced(output, 'text')}` : 'No output was recorded.\n')
  }
  const output = [d.stdout, d.stderr, d.output_preview].filter((x): x is string => typeof x === 'string').join('')
  const exit = d.exit_code == null ? 'exit status not recorded' : `exit ${String(d.exit_code)}`
  return `### Command\n\n${source(row)}, ${exit}\n\n${fenced(`$ ${String(d.command ?? '')}`, 'sh')}`
    + (output ? `\nOutput:\n\n${fenced(output, 'text')}` : '')
}

const MODE_TITLE: Record<SessionMarkdownMode, string> = {
  conversation: 'Conversation (thinking left out)',
  commands: 'Commands only',
  full: 'Full transcript'
}

/** The file's opening: which session, which reading, which approved plan. */
export function sessionMarkdownHeader(header: SessionMarkdownHeader, first: SessionMarkdownRow | null): string {
  const d = first?.data ?? {}
  const agent = str(d.agent) ?? 'AI'
  const session = str(d.session_id)
  return `# ${agent} session${session ? ` \`${session}\`` : ''}\n\n`
    + `Exported from RedLog at ${header.exportedAt}. Reading: ${MODE_TITLE[header.mode]}.\n`
    + `Export plan \`${header.exportPlan.id}\`, fingerprint \`${header.exportPlan.fingerprint}\`.\n`
    + 'Times are UTC. Recorded text is quoted as delivered, after masking.\n\n'
}

/** The closing section: how much of the delivery this reading shows, and the
 *  delivery record every file export carries. */
export function sessionMarkdownFooter(delivered: number, shown: number, record: { withheld?: object }): string {
  const withheld = (Object.entries(record.withheld ?? {}) as Array<[string, unknown]>).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0)
  const total = withheld.reduce((sum, [, n]) => sum + n, 0)
  return `## Delivery\n\n${shown} of ${delivered} delivered rows are shown in this reading.\n`
    + (total ? `${total} rows of this session were withheld and are not in this file (${withheld.map(([why, n]) => `${why} ${n}`).join(', ')}).\n` : '')
    + '\n' + fenced(JSON.stringify(record, null, 2), 'json')
}
