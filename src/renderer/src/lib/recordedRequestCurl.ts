import type { ContentCursor, ContentUnavailable } from '../../../core/content-contract'
import { curlCommand, recordedRequestHeaders } from './curlCommand'

const BODY_LIMIT = 1024 * 1024

type BodyError = 'binary' | 'truncated' | 'missing' | 'readFailed' | 'tooLarge'
type BodyResult = { body?: string } | { error: BodyError }

function readError(status: ContentUnavailable): BodyResult {
  return { error: status === 'missing' || status === 'not-captured' ? 'missing' : 'readFailed' }
}

async function readBodySidecar(projectId: string, eventId: string): Promise<BodyResult> {
  const content = window.redlog.content
  const list = await content.list({ projectId, eventId })
  if (!list.ok) return readError(list.status)

  const field = list.value.find(field => field.field === 'request_body')
  if (!field) return { error: 'missing' }
  if (field.status !== 'available') return readError(field.status)
  if (!field.ref) return { error: 'readFailed' }
  if (field.capture === 'partial') return { error: 'truncated' }
  if (field.format === 'binary') return { error: 'binary' }
  if (field.bytes > BODY_LIMIT) return { error: 'tooLarge' }

  const chunks: string[] = []
  const encoder = new TextEncoder()
  let cursor: ContentCursor | undefined
  for (;;) {
    const reply = await content.read({ ref: field.ref, ...(cursor ? { cursor } : { offset: 0 }) })
    if (!reply.ok) return readError(reply.status)

    const { offset, end, total, text, format, hasMore, nextCursor } = reply.value
    if (format === 'binary' || text.includes('\0')) return { error: 'binary' }
    if (total > BODY_LIMIT) return { error: 'tooLarge' }
    if (total !== field.bytes || offset !== (cursor?.offset ?? 0) || end > total ||
        end - offset !== encoder.encode(text).length || hasMore !== (end < total)) {
      return { error: 'readFailed' }
    }
    chunks.push(text)
    if (!hasMore) return { body: chunks.join('') }
    if (end <= offset || nextCursor?.offset !== end || nextCursor.version !== field.ref.version) {
      return { error: 'readFailed' }
    }
    cursor = nextCursor
  }
}

export async function recordedRequestCurl(data: Record<string, unknown>, projectId: string, eventId: string): Promise<
  { command: string } | { error: BodyError | 'headersTruncated' }
> {
  const { url, method } = data
  try {
    const headers = recordedRequestHeaders(data.request_headers)
    if (!headers) return { error: 'headersTruncated' }
    if (typeof url !== 'string' || !url || url.startsWith('-') || url.includes('\0') ||
        typeof method !== 'string' || !method || method.includes('\0') ||
        headers.some(([name, value]) => name.includes('\0') || value.includes('\0'))) {
      return { error: 'readFailed' }
    }

    const inline = data.request_body as { data?: string; encoding?: string; size?: number; truncated?: boolean } | undefined
    const ref = data.request_body_ref as { encoding?: string; size?: number; truncated?: boolean; totalSize?: number } | undefined
    if (inline?.truncated || ref?.truncated || data.request_body_truncated === true || (ref?.totalSize ?? 0) > (ref?.size ?? 0)) {
      return { error: 'truncated' }
    }
    if (inline?.encoding === 'base64' || ref?.encoding === 'base64' || inline?.data?.includes('\0')) {
      return { error: 'binary' }
    }
    if ((ref?.size ?? 0) > BODY_LIMIT || (inline?.size ?? 0) > BODY_LIMIT) return { error: 'tooLarge' }

    let result: BodyResult = {}
    if (ref) {
      result = await readBodySidecar(projectId, eventId)
    } else if (inline?.encoding === 'text' && typeof inline.data === 'string') {
      if (new TextEncoder().encode(inline.data).length > BODY_LIMIT) return { error: 'tooLarge' }
      result = { body: inline.data }
    } else if (inline || data.request_body_preview ||
        (typeof data.content_length === 'number' && data.content_length > 0) ||
        headers.some(([name, value]) => name.toLowerCase() === 'content-length' && Number(value) > 0)) {
      return { error: 'missing' }
    }
    if ('error' in result) return result
    return { command: curlCommand(method, url, headers, result.body) }
  } catch {
    return { error: 'readFailed' }
  }
}
