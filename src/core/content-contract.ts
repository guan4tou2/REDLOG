export type ContentField = 'command' | 'stdout' | 'stderr' | 'full' | 'preview' | 'output_preview' | 'tool_input' | 'output' | 'request_body' | 'response_body' | 'ws_body' | 'tcp_body' | 'output_body' | 'artifact' | 'ai_raw' | 'event_data'
export type ContentUnavailable = 'not-captured' | 'missing' | 'changed' | 'denied' | 'unsupported' | 'failed' | 'cast-recording'
export interface ContentRef {
  projectId: string
  eventId: string
  field: ContentField
  version: string
}
export interface ContentDescriptor {
  storage?: 'terminal-cast'
  field: ContentField
  status: 'available' | ContentUnavailable
  ref: ContentRef | null
  bytes: number
  format: 'utf8' | 'json' | 'binary'
  capture: 'partial' | 'unknown'
  /** The field holds one merged terminal stream (`mergedOutput`), not fd 1 alone. */
  merged?: true
}
/** Reader presentation is independent of event kind and pagination. */
export type ContentState = 'available' | 'empty' | 'not-captured' | 'unreadable' | 'truncated'

export function contentState(descriptor: Pick<ContentDescriptor, 'status' | 'bytes' | 'capture'>): ContentState {
  if (descriptor.status === 'not-captured') return 'not-captured'
  if (descriptor.status !== 'available') return 'unreadable'
  // Zero saved bytes can still mean capture loss, never a confirmed empty result.
  if (descriptor.capture === 'partial') return 'truncated'
  return descriptor.bytes === 0 ? 'empty' : 'available'
}

export interface ContentCursor {
  version: string
  offset: number
}
export interface ContentReadRequest {
  ref: ContentRef
  offset?: number
  cursor?: ContentCursor
  limit?: number
}
export interface ContentWindow {
  offset: number
  end: number
  total: number
  text: string
  format: ContentDescriptor['format']
  hasMore: boolean
  nextCursor: ContentCursor | null
}
export interface ContentFindCursor extends ContentCursor {
  query: string
  /** Where the scan resumes, at most 11 bytes before `offset` (content-find.ts). */
  from: number
}
export interface ContentFindRequest {
  ref: ContentRef
  needle: string
  cursor?: ContentFindCursor
}
export interface ContentFindResult {
  /** The saved bytes the match covers: an escaped run is longer than the needle. */
  match: {
    offset: number
    bytes: number
  } | null
  searchedThrough: number
  total: number
  hasMore: boolean
  nextCursor: ContentFindCursor | null
}
export type ContentResult<T> = {
  ok: true
  value: T
} | {
  ok: false
  status: ContentUnavailable
  message: string
}

export interface ContentAnchorRequest {
  ref: ContentRef
  start: number
  end: number
}
export interface ContentAnchor extends ContentAnchorRequest {
  v: 1
  coordinate: 'utf8-bytes'
  sha256: string
}

/** Pure reference vocabulary shared by readers, retention, export and UI. */
export const BODY_REF_FIELDS = [
  'request_body_ref', 'response_body_ref', 'ws_body_ref', 'tcp_body_ref',
  'stdout_ref', 'stderr_ref', 'output_body_ref'
] as const

/** A shell command row whose `stdout` holds the terminal's merged stream (fd 1
 *  and fd 2 on one pty), marked by the producer as `stdout_stderr: "merged"`.
 *  Such a row carries no `stderr` fields. A row without the marker is read as
 *  before: `stdout` is fd 1 and `stderr`, when present, is fd 2. Readers ask
 *  this function; none compares the string itself. */
export function mergedOutput(data: Record<string, unknown> | undefined): boolean {
  return data?.stdout_stderr === 'merged'
}

/** Capture loss is independent of how many bytes a reader has paged in. */
export function capturedContentIsPartial(data: Record<string, unknown>): boolean {
  if ((typeof data.stream_not_queued_bytes === 'number' && data.stream_not_queued_bytes > 0) || data.stream_state === 'interrupted') return true
  if (data.truncated === true || data.stdout_truncated === true || data.stderr_truncated === true
    || (data.io as { truncated?: boolean } | undefined)?.truncated === true) return true
  return BODY_REF_FIELDS.some(field => (data[field] as { truncated?: boolean } | undefined)?.truncated === true)
}

/** A body the producer cut short: the bytes that were stored and, only when
 *  the producer reported it, the size it saw (#290). Null for a body that was
 *  not cut. An unknown total is null, never the stored size. */
export function bodyTruncation(
  inline: { data?: string; encoding?: string; size?: number; truncated?: boolean } | undefined,
  ref: { size: number; truncated?: boolean; totalSize?: number } | undefined
): { saved: number; total: number | null } | null {
  if (ref?.truncated) return { saved: ref.size, total: typeof ref.totalSize === 'number' && ref.totalSize > ref.size ? ref.totalSize : null }
  if (!inline?.truncated || typeof inline.data !== 'string') return null
  const saved = inline.encoding === 'base64'
    ? Math.floor(inline.data.length * 3 / 4) - (inline.data.endsWith('==') ? 2 : inline.data.endsWith('=') ? 1 : 0)
    : new TextEncoder().encode(inline.data).length
  return { saved, total: typeof inline.size === 'number' && inline.size > saved ? inline.size : null }
}

/** Network payload bodies (inline `<field>` or `<field>_ref`) whose text the
 *  body index also indexes with JSON `\uXXXX` escapes decoded
 *  (src/core/json-escape-text.ts). Command output and saved files are not
 *  among them. */
export const ESCAPE_DECODED_BODY_FIELDS = ['request_body', 'response_body', 'ws_body', 'tcp_body'] as const

/** Shared partial-index predicate: evidence rows without saved content stay off reader scans.
 *  An inline text body that may hold a `\u` escape is in it too: the body
 *  index keeps that body's decoded text, which the events index cannot. */
export const BODY_SOURCE_PREDICATE = `CASE WHEN json_valid(data) THEN (${[
  ...BODY_REF_FIELDS.map(field => `json_extract(data,'$.${field}.sha256') IS NOT NULL`),
  ...BODY_REF_FIELDS.filter(field => field.endsWith('_body_ref')).map(field => `json_extract(data,'$.${field.slice(0, -4)}.encoding')='base64'`),
  ...ESCAPE_DECODED_BODY_FIELDS.map(field => `instr(json_extract(data,'$.${field}.data'),'\\u')>0`),
  "(agent_type='file_transfer' AND subtype='artifact_added')",
  "(agent_type='agent' AND subtype IN ('transcript_snapshot','transcript_capture_started'))"
].join(' OR ')}) ELSE 0 END`

/** What became of a finished shell command's output. Every reader names these
 *  five (plus the inline text itself) the same way, because every reader asks
 *  this function instead of working it out from `stdout`/`io`/`*_ref` itself
 *  (#591): the Timeline said "nothing recorded" for a command that printed
 *  nothing while the transcript called it "not captured".
 *
 *  - `inline`       text is on the event (even if cut at the cap)
 *  - `saved`        stored beside the event by reference; the content reader opens it
 *  - `recorded`     a bracketed span of the session recording holds it
 *  - `empty`        a bracketed span says the command printed nothing
 *  - `unbracketed`  built-in terminal, but no span could be matched to it
 *  - `not-captured` the producer held no output (the relay never ran, or a row
 *                   from before the relay that carries no output at all)
 *  - `redirected`   the operator sent stdout elsewhere (`> file`, `-oN`)
 *  - `interactive`  a program that owns the terminal; not relayed by design
 *  - `incomplete`   the producer says some output did not reach it
 *  - `unknown`      empty text with no producer statement that capture was
 *                   complete: an older row, or a source that does not say
 *
 *  `empty` is only ever the producer's own claim — a bracketed span of length
 *  0, or `output_disposition: captured` with `completeness: complete`. Empty
 *  strings alone are what a relay that never ran writes too (redlog-relay.py
 *  `emit`), so they are never read as "printed nothing" (report 10, A.4 #1). */
export type CommandOutputState = 'inline' | 'saved' | 'recorded' | 'empty' | 'unbracketed' | 'not-captured'
  | 'redirected' | 'interactive' | 'incomplete' | 'unknown'

/** Identifies output stored on follow-up rows. Inline output can coexist with it. */
export function streamedCommandId(data: Record<string, unknown>): string | undefined {
  if ((data.output_streamed === true || data.late_output === true) && typeof data.command_id === 'string' && data.command_id) {
    return data.command_id
  }
  return undefined
}

export function commandOutputState(data: Record<string, unknown>, hasInlineText = false): CommandOutputState {
  const inline = (text: unknown, bytes: unknown, truncated: unknown): boolean =>
    typeof text === 'string' && (text.length > 0 || Number(bytes) > 0 || truncated === true)
  if (hasInlineText || inline(data.stdout, data.stdout_bytes, data.stdout_truncated)
    || inline(data.stderr, data.stderr_bytes, data.stderr_truncated)
    // PowerShell transcript rows carry their output here (powershell-transcript.ts).
    || (typeof data.output_preview === 'string' && data.output_preview.length > 0)) return 'inline'
  if (data.stdout_ref || data.stderr_ref || streamedCommandId(data)) return 'saved'
  const io = data.io as { len?: unknown; unbracketed?: unknown } | undefined
  if (typeof io?.len === 'number' && !io.unbracketed) return io.len > 0 ? 'recorded' : 'empty'
  if (data.source === 'builtin-terminal') return 'unbracketed'
  if (data.output_disposition === 'redirected') return 'redirected'
  if (data.output_disposition === 'interactive') return 'interactive'
  if (data.output_disposition === 'not-captured') return 'not-captured'
  if (data.completeness === 'truncated' || data.completeness === 'partial') return 'incomplete'
  if (typeof data.stdout === 'string' || typeof data.stderr === 'string')
    return data.output_disposition === 'captured' && data.completeness === 'complete' ? 'empty' : 'unknown'
  // A PowerShell transcript row with no output text: the transcript held the
  // command, and says nothing about whether it printed.
  return data.source === 'start-transcript' ? 'unknown' : 'not-captured'
}

/** The same question for an HTTP response body, as the transcript asks it:
 *  a preview on the event is `inline`, a body the capture limits skipped is
 *  `skipped` (C3.2: its type and size are on the event, its bytes are not), a
 *  stored body (inline object or ref) is `saved` and opens in the HTTP detail,
 *  a declared length of 0 is `empty`, and only the rest is `not-captured`. */
export type ResponseBodyState = 'inline' | 'skipped' | 'saved' | 'empty' | 'not-captured'

/** Whether a body object is the capture limits' marker for a body not kept. */
export function bodySkipped(body: unknown): boolean {
  return !!body && typeof body === 'object' && (body as { skipped?: unknown }).skipped === 'binary-type'
}

export function responseBodyState(data: Record<string, unknown>): ResponseBodyState {
  if (typeof data.response_preview === 'string' && data.response_preview.length > 0) return 'inline'
  if (bodySkipped(data.response_body)) return 'skipped'
  if (data.response_body_ref || data.response_body) return 'saved'
  return data.content_length === 0 ? 'empty' : 'not-captured'
}
