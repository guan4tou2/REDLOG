import { bodySkipped, bodyTruncation, capturedContentIsPartial } from '../../../core/content-contract'
import type { StreamCompletion } from '../../../core/stream-completion'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Button } from './Button'
import { CopyButton } from './CopyButton'
import { EventContentReader, type ReaderControl } from './EventContentReader'
import { hasContentReader } from '../lib/timelineEvents'
import { useState, useEffect } from 'react'
import { useI18n } from '../i18n'
import { toast } from './Toast'
import { writeClipboard } from '../lib/clipboard'
import { evidenceToMarkdown, httpSnippet } from '../lib/evidenceSnippet'
import { recordedRawRequest, recordedRequestCurl } from '../lib/recordedRequestCurl'
import { TRUNCATION_HEADER } from '../lib/curlCommand'

// ---------------------------------------------------------------------------
// Shared constants & helpers
// ---------------------------------------------------------------------------


export const STREAM_ACCENTS: Record<'emerald' | 'amber' | 'zinc', { label: string; bar: string; bg: string; badge: string }> = {
  emerald: { label: 'text-redlog-safe', bar: 'border-redlog-safe/40', bg: 'bg-redlog-safe/12', badge: 'text-redlog-safe bg-redlog-safe/12' },
  amber:   { label: 'text-redlog-warn',   bar: 'border-redlog-warn/40',   bg: 'bg-redlog-warn/12',   badge: 'text-redlog-warn bg-redlog-warn/12' },
  zinc:    { label: 'text-redlog-text',    bar: 'border-redlog-border/60',    bg: 'bg-redlog-surface/40',    badge: 'text-redlog-text bg-redlog-elevated/60' }
}

const INLINE_PREVIEW_BYTES = 4096

import { formatElapsedMs, formatSize } from '../lib/time'
const formatBytes = formatSize
export { formatBytes }

export function safePretty(v: unknown): string {
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

// ---------------------------------------------------------------------------
// CollapsibleStream
// ---------------------------------------------------------------------------

export function CollapsibleStream({
  label,
  content,
  bytes,
  truncated,
  truncatedLabel,
  accent,
  startOpen
}: {
  label: string
  content: string
  bytes?: number
  truncated?: boolean
  /** Replaces the shell hook's 100 KB wording for content cut elsewhere. */
  truncatedLabel?: string
  accent: 'emerald' | 'amber' | 'zinc'
  startOpen?: boolean
}): JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(!!startOpen)
  const [copied, setCopied] = useState(false)
  const acc = STREAM_ACCENTS[accent]
  const shownBytes = typeof bytes === 'number' ? bytes : content.length
  const isLarge = content.length > INLINE_PREVIEW_BYTES
  const preview = isLarge ? content.slice(0, INLINE_PREVIEW_BYTES) : content
  const copyFull = async (): Promise<void> => {
    // The bridge, not navigator.clipboard: the renderer is denied that, and a
    // dropped rejection made this button look dead.
    if (await writeClipboard(content)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
      toast(t('toast.copied'), 'success')
    } else {
      toast(t('toast.copyFailed'), 'error')
    }
  }
  return (
    <div className={`border ${acc.bar} rounded ${acc.bg}`}>
      {/* Two controls side by side. The copy control used to sit inside the
          toggle as a `role="button"` span: a button inside a button, which a
          screen reader reads as one control and a keyboard reaches twice (#153). */}
      <div className="flex items-center gap-2 pr-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="min-w-0 flex-1 flex items-center gap-2 px-2 py-1 text-left"
      >
        {open ? <ChevronDown size={16} strokeWidth={1.5} aria-hidden className="text-redlog-text-dim shrink-0" /> : <ChevronRight size={16} strokeWidth={1.5} aria-hidden className="text-redlog-text-dim shrink-0" />}
        <span className={`text-xs font-mono font-semibold uppercase tracking-wider ${acc.label}`}>{label}</span>
        <span className={`text-xs font-mono px-1.5 py-0.5 rounded ${acc.badge}`}>
          {formatBytes(shownBytes)}
        </span>
        {truncated && truncatedLabel && <span className="text-xs font-mono text-redlog-warn">{truncatedLabel}</span>}
        {truncated && !truncatedLabel && (
          <span className="text-xs font-mono text-redlog-warn" title={t('timeline.detail.truncatedHint')}>
            {t('timeline.detail.truncated')}
          </span>
        )}
      </button>
      {isLarge && (
        <Button size="compact" level="quiet" className="shrink-0 font-mono" onClick={() => void copyFull()}>
          {copied ? t('timeline.detail.copied') : t('timeline.detail.copyFull')}
        </Button>
      )}
      </div>
      {open && content.length > 0 && (
        <pre className="mx-2 mb-2 p-2 bg-redlog-bg rounded border border-redlog-border-subtle text-xs text-redlog-text font-mono max-h-80 overflow-y-auto whitespace-pre-wrap break-all">
          {preview}
          {isLarge && (
            <span className="block mt-2 text-xs text-redlog-text-dim">
              {t('timeline.detail.previewCut', { shown: formatBytes(preview.length), total: formatBytes(shownBytes) })}
            </span>
          )}
        </pre>
      )}
      {open && content.length === 0 && (
        <p className="mx-2 mb-2 px-2 py-1 text-xs text-redlog-text-faint font-mono italic">{t('timeline.detail.empty')}</p>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// MetadataGrid
// ---------------------------------------------------------------------------

export function MetadataGrid({ entries }: { entries: Array<[string, unknown]> }): JSX.Element {
  const rows = entries.filter(([, v]) => v !== undefined && v !== null && v !== '')
  if (rows.length === 0) return <></>
  return (
    <div className="rounded border border-redlog-border/60 bg-redlog-bg/40 px-2 py-1.5">
      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs font-mono">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <span className="text-redlog-text-dim">{k}</span>
            <span className="text-redlog-text break-all">{String(v)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// HttpDetail — HTTP exchange detail, shared by Timeline and HttpHistoryPanel
// ---------------------------------------------------------------------------

/** One line for the whole flow: what its saved segments prove about its end.
 *  Without the lookup, fall back to what this row alone says. */
function streamStatus(t: (key: string, vars?: Record<string, string | number>) => string, completion: StreamCompletion | null, data: Record<string, unknown>): { text: string; settled: boolean } | null {
  if (!completion) return data.streamed === true ? { text: t(capturedContentIsPartial(data) ? 'http.streamCapturePartial' : 'http.streamCaptureUnknown'), settled: false } : null
  if (completion.state === 'end-observed') return { text: t('http.streamEndObserved', { saved: completion.saved }), settled: true }
  if (completion.state === 'known-partial') {
    return { text: completion.missing ? t('http.streamMissingSegments', { missing: completion.missing, observed: completion.observed ?? 0 }) : t('http.streamCapturePartial'), settled: false }
  }
  return { text: t(completion.closed ? 'http.streamCaptureUnknown' : 'http.streamNoEnd'), settled: false }
}

function CopyRequestCurl({ data, projectId, eventId }: {
  data: Record<string, unknown>; projectId: string; eventId: string
}): JSX.Element {
  const { t } = useI18n()
  const command = async (): Promise<string | null> => {
    const result = await recordedRequestCurl(data, projectId, eventId)
    if ('command' in result) return result.command
    toast(t('http.copyCurl.failed'), { type: 'error', why: t(`http.copyCurl.${result.error}`) })
    return null
  }
  return <CopyButton text={command} label={t('http.copyCurl.label')} size="compact" level="quiet"
    title={window.redlog.platform === 'win32' ? t('http.copyCurl.windows') : undefined} />
}

/** The request as raw HTTP (#131), for `sqlmap -r` and a proxy's repeater.
 *  It refuses for the same reasons the curl copy does, and says them in the
 *  same words. */
function CopyRequestRaw({ data, projectId, eventId }: {
  data: Record<string, unknown>; projectId: string; eventId: string
}): JSX.Element {
  const { t } = useI18n()
  const text = async (): Promise<string | null> => {
    const result = await recordedRawRequest(data, projectId, eventId)
    if ('text' in result) return result.text
    toast(t('http.copyRaw.failed'), { type: 'error', why: t(`http.copyCurl.${result.error}`) })
    return null
  }
  return <CopyButton text={text} label={t('http.copyRaw.label')} size="compact" level="quiet" />
}

/** The exchange as a Markdown snippet (#128): its request line and status
 *  line with where it came from. Read from the flow's rows when asked for, so
 *  it has the response whichever half is selected. */
function CopyExchangeMarkdown({ flowId, eventId }: { flowId: string; eventId: string }): JSX.Element {
  const { t } = useI18n()
  const markdown = async (): Promise<string | null> => {
    const snippet = await (flowId ? window.redlog.events.queryByFlowId(flowId) : window.redlog.events.getById([eventId]))
      .then(httpSnippet).catch(() => null)
    if (snippet) return evidenceToMarkdown(snippet, t)
    toast(t('common.copyFailed'), 'error')
    return null
  }
  return <CopyButton text={markdown} label={t('snippet.copy')} size="compact" level="quiet" />
}

export function HttpDetail({ data, eventId, projectId, reader }: {
  data: Record<string, unknown>; eventId: string; projectId: string
  /** Held by the Timeline so its bar can open the same Reader. */
  reader?: ReaderControl
}): JSX.Element {
  const { t } = useI18n()
  const subtype = String(data.subtype ?? '')
  const isRequest = subtype === 'http_request_start'
  const isResponse = subtype === 'http_response'
  const flowId = typeof data.flow_id === 'string' ? data.flow_id : ''
  const [partner, setPartner] = useState<{ eventId: string; partnerId: string; data: Record<string, unknown> } | null>(null)
  const [pairedLoading, setPairedLoading] = useState(false)
  const [pairedError, setPairedError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [completion, setCompletion] = useState<{ flowId: string; value: StreamCompletion | null } | null>(null)

  useEffect(() => {
    if (!flowId) return
    let cancelled = false
    // A failed lookup leaves the row-level fallback, never a stale answer.
    Promise.resolve().then(() => window.redlog.events.streamCompletion(flowId))
      .then(value => { if (!cancelled) setCompletion({ flowId, value }) })
      .catch(() => { if (!cancelled) setCompletion(null) })
    return () => { cancelled = true }
  }, [flowId, eventId, attempt])
  useEffect(() => {
    setPartner(null)
    setPairedError(false)
    setPairedLoading(false)
    if (!flowId || (!isRequest && !isResponse)) return
    let cancelled = false
    setPairedLoading(true)
    window.redlog.events.queryByFlowId(flowId).then(events => {
      if (cancelled) return
      const found = events.find(event => event.id !== eventId && (
        isRequest ? event.data?.subtype === 'http_response' : event.data?.subtype === 'http_request_start'
      ))
      setPartner(found ? { eventId, partnerId: found.id, data: found.data } : null)
    }).catch(() => { if (!cancelled) setPairedError(true) })
      .finally(() => { if (!cancelled) setPairedLoading(false) })
    return () => { cancelled = true }
  }, [flowId, eventId, isRequest, isResponse, attempt])

  // Request comes first in DOM order (Spec 069 FR-005), with room for both
  // halves side by side in a wide pane. Both use the same body reader.
  const pairedData = partner?.eventId === eventId ? partner.data : null
  const requestData = isRequest ? data : pairedData
  const responseData = isResponse ? data : pairedData
  const duration = typeof responseData?.duration_ms === 'number' ? formatElapsedMs(responseData.duration_ms) : ''
  const requestId = isRequest ? eventId : partner?.partnerId ?? eventId
  const responseId = isResponse ? eventId : partner?.partnerId ?? eventId
  // The lifted Reader belongs to the half that IS the selected event; the
  // other half of a pair keeps its own, so one click never opens two.
  const stream = streamStatus(t, completion?.flowId === flowId ? completion.value : null, responseData ?? data)
  return (
    <div className="@container mt-2">
      <div className={pairedData ? 'grid grid-cols-1 @min-[880px]:grid-cols-2 gap-x-4 gap-y-1.5' : 'space-y-1.5'}>
        {stream && <p role="status" data-testid="http-stream-status" className={`col-span-full text-xs ${stream.settled ? 'text-redlog-text-dim' : 'text-redlog-warn'}`}>{stream.text}</p>}
        {pairedData && requestData && responseData ? (
          <>
            <section className="min-w-0" data-testid="http-section-request" aria-labelledby={`http-request-${eventId}`}>
              <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-redlog-border-subtle pb-1">
                <h4 id={`http-request-${eventId}`} className="text-xs font-semibold text-redlog-text-dim">{t('timeline.detail.tabRequest')}</h4>
                <div className="flex flex-wrap items-center gap-2">
                  <CopyExchangeMarkdown key={`${requestId}:markdown`} flowId={flowId} eventId={requestId} />
                  <CopyRequestCurl key={requestId} data={requestData} projectId={projectId} eventId={requestId} />
                  <CopyRequestRaw key={`${requestId}:raw`} data={requestData} projectId={projectId} eventId={requestId} />
                </div>
              </div>
              <HttpHalf key={`${eventId}:request`} data={requestData} projectId={projectId} eventId={requestId} reader={requestId === eventId ? reader : undefined} />
            </section>
            <section className="min-w-0" data-testid="http-section-response" aria-labelledby={`http-response-${eventId}`}>
              <div className="flex min-h-9 items-center justify-between gap-2 border-b border-redlog-border-subtle pb-1">
                <h4 id={`http-response-${eventId}`} className="text-xs font-semibold text-redlog-text-dim">{t('timeline.detail.tabResponse')}</h4>
                {duration && <span className="text-xs font-mono text-redlog-text-dim">{duration}</span>}
              </div>
              <HttpHalf key={`${eventId}:response`} data={responseData} projectId={projectId} eventId={responseId} reader={responseId === eventId ? reader : undefined} />
            </section>
          </>
        ) : (
          <>
            {(isRequest || isResponse) && <div className="flex flex-wrap items-center gap-2">
              <CopyExchangeMarkdown key={`${eventId}:markdown`} flowId={flowId} eventId={eventId} />
              {isRequest && <CopyRequestCurl key={`${eventId}:copy`} data={data} projectId={projectId} eventId={eventId} />}
              {isRequest && <CopyRequestRaw key={`${eventId}:raw`} data={data} projectId={projectId} eventId={eventId} />}
            </div>}
            <HttpHalf key={eventId} data={data} projectId={projectId} eventId={eventId} reader={reader} duration={duration} />
          </>
        )}
        {pairedLoading && <p role="status" className="col-span-full text-xs text-redlog-text-dim">{t('http.loadingPaired')}</p>}
        {pairedError && <div role="alert" className="col-span-full flex flex-wrap items-center gap-2 text-xs text-redlog-warn">
          <span>{t('http.pairedFailed')}</span>
          <button type="button" className="min-h-8 underline" onClick={() => setAttempt(value => value + 1)}>{t('common.retry')}</button>
        </div>}
      </div>
    </div>
  )
}

function HttpMessageHead({ startLine, headers }: { startLine: string; headers: unknown }): JSX.Element {
  const { t } = useI18n()
  const pairs: Array<[string, unknown]> = Array.isArray(headers) ? headers : Object.entries(headers ?? {}).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map(item => [name, item]))
  const isMarker = ([name]: [string, unknown]): boolean => name.toLowerCase() === TRUNCATION_HEADER
  const marker = pairs.find(isMarker)
  const recorded = pairs.filter(pair => !isMarker(pair))
  const counts = marker && /^(\d+) total, showing (\d+)$/.exec(String(marker[1]))
  const text = [startLine, ...recorded.map(([name, value]) => `${name}: ${value}`)].filter(Boolean).join('\n')
  // Nothing recorded to put in it: no empty box.
  if (!text && !marker) return <></>

  return (
    <div className="rounded border border-redlog-border-subtle bg-redlog-bg p-2 text-xs font-mono">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 whitespace-pre-wrap break-all text-redlog-text">{startLine}</div>
        {text && <CopyButton text={text} title={t('timeline.detail.copyHttpHead')} size="compact" className="shrink-0" />}
      </div>
      {recorded.map(([name, value], index) => (
        <div key={index} className="whitespace-pre-wrap break-all">
          <span className="text-redlog-text-dim">{name}: </span>
          <span className="text-redlog-text">{String(value)}</span>
        </div>
      ))}
      {marker && <p className="text-redlog-warn">
        {counts ? t('timeline.detail.httpHeadersSavedOf', { total: counts[1], shown: counts[2] }) : t('timeline.detail.httpHeadersTruncated')}
      </p>}
    </div>
  )
}

function HttpHalf({ data, projectId, eventId, reader, duration }: {
  data: Record<string, unknown>; projectId: string; eventId: string
  reader?: ReaderControl
  duration?: string
}): JSX.Element {
  const { t } = useI18n()
  const subtype = String(data.subtype ?? '')
  const isResponse = subtype === 'http_response'
  const isRequest = subtype === 'http_request_start'
  const isHttp = isRequest || isResponse
  const isWs = subtype === 'ws_message'
  const isTcp = subtype === 'tcp_message'
  const tlsInfo = data.tls as Record<string, unknown> | undefined
  const timingInfo = data.timing as Record<string, number> | undefined
  const params = data.params as Record<string, unknown> | undefined
  const preview = typeof data.response_preview === 'string' ? (data.response_preview as string) : ''
  const reqPreview = typeof data.request_body_preview === 'string' ? (data.request_body_preview as string) : ''
  const wsPreview = typeof data.ws_preview === 'string' ? (data.ws_preview as string) : ''
  const tcpPreview = typeof data.tcp_preview === 'string' ? (data.tcp_preview as string) : ''
  const contentType = String(data.content_type ?? '')
  const contentLength = typeof data.content_length === 'number' ? (data.content_length as number) : null

  const inlineReqBody = data.request_body as { data?: string; encoding?: string; size?: number; truncated?: boolean } | undefined
  const inlineRespBody = data.response_body as { data?: string; encoding?: string; size?: number; truncated?: boolean } | undefined
  const inlineWsBody = data.ws_body as { data?: string; encoding?: string; size?: number; truncated?: boolean } | undefined
  const inlineTcpBody = data.tcp_body as { data?: string; encoding?: string; size?: number; truncated?: boolean } | undefined
  const reqBodyRef = data.request_body_ref as { sha256: string; size: number; file: string; encoding: 'text' | 'base64'; truncated?: boolean; totalSize?: number } | undefined
  const respBodyRef = data.response_body_ref as { sha256: string; size: number; file: string; encoding: 'text' | 'base64'; truncated?: boolean; totalSize?: number } | undefined
  const wsBodyRef = data.ws_body_ref as { sha256: string; size: number; file: string; encoding: 'text' | 'base64'; truncated?: boolean; totalSize?: number } | undefined
  const tcpBodyRef = data.tcp_body_ref as { sha256: string; size: number; file: string; encoding: 'text' | 'base64'; truncated?: boolean; totalSize?: number } | undefined

  const hasFullReqBody = !!(inlineReqBody?.data || reqBodyRef)
  const hasFullRespBody = !!(inlineRespBody?.data || respBodyRef)
  const hasFullWsBody = !!(inlineWsBody?.data || wsBodyRef)
  const hasFullTcpBody = !!(inlineTcpBody?.data || tcpBodyRef)

  const reqBodyTruncated = inlineReqBody?.truncated === true || reqBodyRef?.truncated === true
  const respBodyTruncated = inlineRespBody?.truncated === true || respBodyRef?.truncated === true
  const wsBodyTruncated = inlineWsBody?.truncated === true || wsBodyRef?.truncated === true
  const tcpBodyTruncated = inlineTcpBody?.truncated === true || tcpBodyRef?.truncated === true
  const cutLabel = (inline: Parameters<typeof bodyTruncation>[0], ref: Parameters<typeof bodyTruncation>[1]): string | undefined => {
    const cut = bodyTruncation(inline, ref)
    if (!cut) return undefined
    return cut.total === null
      ? t('timeline.detail.bodySavedTotalUnknown', { saved: formatBytes(cut.saved) })
      : t('timeline.detail.bodySavedOf', { saved: formatBytes(cut.saved), total: formatBytes(cut.total) })
  }

  const [ownReaderOpen, setOwnReaderOpen] = useState(false)
  const readerOpen = reader ? reader.mode !== 'closed' : ownReaderOpen
  const setReaderOpen = (open: boolean): void => { if (reader) reader.setMode(open ? 'inline' : 'closed'); else setOwnReaderOpen(open) }
  // Inline previews are already on the Event. Sidecars always use the shared
  // versioned window reader, never the legacy whole-body IPC.
  const inlineText = (body: { data?: string; encoding?: string } | undefined): string | null =>
    body?.encoding === 'text' && typeof body.data === 'string' && body.data.length <= 65536 ? body.data : null
  const loadedReqBody = inlineText(inlineReqBody)
  const loadedRespBody = inlineText(inlineRespBody)
  const loadedWsBody = inlineText(inlineWsBody)
  const loadedTcpBody = inlineText(inlineTcpBody)

  const headers = data.request_headers ?? data.response_headers
  const headersText = (() => {
    if (isHttp || !headers) return ''
    if (Array.isArray(headers)) {
      return (headers as string[][]).map(([n, v]) => `${n}: ${v}`).join('\n')
    }
    return safePretty(headers)
  })()
  const startLine = (isRequest ? [data.method, data.url, data.http_version] : [data.http_version, data.status])
    .filter(value => (typeof value === 'string' && value !== '') || typeof value === 'number').join(' ')

  // C3.2: a body the capture limits did not keep. Its type, size and SHA-256
  // are on the event; saying so replaces the generic "not captured" line.
  const skippedBody = isRequest ? inlineReqBody : isResponse ? inlineRespBody : undefined
  const skipped = bodySkipped(skippedBody) ? skippedBody as { size?: number; sha256?: string; content_type?: string } : null
  const bodyless = !skipped && isResponse && !preview && !hasFullRespBody && contentLength !== null && contentLength > 0
  const binaryish = bodyless && !!contentType && !/json|html|text|xml|javascript/i.test(contentType)

  const ownBlock = (
    <>
      {isRequest && reqPreview.length > 0 && !loadedReqBody && (
        <CollapsibleStream
          label={t('timeline.detail.httpRequestBody')}
          content={reqPreview}
          bytes={inlineReqBody?.size ?? reqPreview.length}
          truncated={reqBodyTruncated}
          truncatedLabel={cutLabel(inlineReqBody, reqBodyRef)}
          accent="zinc"
          startOpen
        />
      )}

      {isRequest && loadedReqBody && (
        <CollapsibleStream
          label={t('timeline.detail.httpRequestBody')}
          content={loadedReqBody}
          bytes={inlineReqBody?.size ?? reqBodyRef?.size}
          truncated={reqBodyTruncated}
          truncatedLabel={cutLabel(inlineReqBody, reqBodyRef)}
          accent="zinc"
          startOpen
        />
      )}
      {isResponse && (preview.length > 0 || (loadedRespBody)) && (
        <CollapsibleStream
          label={t('timeline.detail.httpResponseBody')}
          content={(loadedRespBody) ? loadedRespBody : preview}
          bytes={contentLength ?? ((loadedRespBody) ? loadedRespBody : preview).length}
          truncated={respBodyTruncated}
          truncatedLabel={cutLabel(inlineRespBody, respBodyRef)}
          accent="emerald"
          startOpen
        />
      )}

      {isWs && (wsPreview.length > 0 || (loadedWsBody)) && (
        <CollapsibleStream
          label={t('timeline.detail.wsPayload')}
          content={(loadedWsBody) ? loadedWsBody : wsPreview}
          bytes={data.size as number ?? ((loadedWsBody) ? loadedWsBody : wsPreview).length}
          truncated={wsBodyTruncated}
          truncatedLabel={cutLabel(inlineWsBody, wsBodyRef)}
          accent={data.direction === 'client' ? 'zinc' : 'emerald'}
          startOpen
        />
      )}

      {isTcp && (tcpPreview.length > 0 || (loadedTcpBody)) && (
        <CollapsibleStream
          label={t('timeline.detail.tcpPayload')}
          content={(loadedTcpBody) ? loadedTcpBody : tcpPreview}
          bytes={data.size as number ?? ((loadedTcpBody) ? loadedTcpBody : tcpPreview).length}
          truncated={tcpBodyTruncated}
          truncatedLabel={cutLabel(inlineTcpBody, tcpBodyRef)}
          accent={data.direction === 'client' ? 'zinc' : 'emerald'}
          startOpen
        />
      )}

      {skipped && (
        <p data-testid="http-body-skipped" className="text-xs text-redlog-warn/80 font-mono px-2 py-1 rounded border border-redlog-warn/30 bg-redlog-warn/12 break-all">
          {t('timeline.detail.httpBodySkipped', {
            type: skipped.content_type || contentType || '—', size: formatBytes(skipped.size ?? 0), sha256: skipped.sha256 || '—'
          })}
        </p>
      )}

      {bodyless && (
        <p className="text-xs text-redlog-warn/80 font-mono px-2 py-1 rounded border border-redlog-warn/30 bg-redlog-warn/12">
          {t(binaryish ? 'timeline.detail.httpBodyBinary' : 'timeline.detail.httpBodyNotCaptured', {
            type: contentType || '—', size: formatBytes(contentLength ?? 0)
          })}
        </p>
      )}

      {headersText && (
        <CollapsibleStream
          label={t('timeline.detail.httpHeaders')}
          content={headersText}
          accent="zinc"
        />
      )}
      {!isHttp && <MetadataGrid
        entries={[
          ...(isWs ? [
            ['direction', data.direction],
            ['message_type', data.message_type],
            ['size', formatBytes(data.size as number ?? 0)],
            ['message_#', data.message_count],
          ] as [string, unknown][] : isTcp ? [
            ['direction', data.direction],
            ['size', formatBytes(data.size as number ?? 0)],
            ['port', data.port],
            ['message_#', data.message_count],
            ['tls_version', data.tls_version],
          ] as [string, unknown][] : [
            ['method', data.method],
            ['url', isRequest ? data.url : undefined],
            ['status', data.status],
            ['content_type', contentType || undefined],
            ['content_length', contentLength !== null ? formatBytes(contentLength) : undefined],
            ['duration_ms', data.duration_ms],
            ['http_version', data.http_version],
            ['stream_id', data.stream_id],
          ] as [string, unknown][]),
          ['host', data.host],
          ['flow_id', data.flow_id]
        ]}
      />}
      {isRequest && params && Object.keys(params).length > 0 && (
        <CollapsibleStream
          label={t('timeline.detail.httpRequestParams')}
          content={safePretty(params)}
          accent="zinc"
          startOpen
        />
      )}
      {tlsInfo && (
        <CollapsibleStream
          label={t('timeline.detail.tlsInfo')}
          content={Object.entries(tlsInfo).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join('\n')}
          accent="zinc"
        />
      )}
      {timingInfo && (
        <CollapsibleStream
          label={t('timeline.detail.timing')}
          content={Object.entries(timingInfo).map(([k, v]) => `${k}: ${v}ms`).join('\n')}
          accent="zinc"
        />
      )}
      {isRequest && Array.isArray(data.cookies) && (data.cookies as Array<{name: string; value: string}>).length > 0 && (
        <CollapsibleStream
          label={t('timeline.detail.cookies')}
          content={(data.cookies as Array<{name: string; value: string}>).map(c => `${c.name}=${c.value}`).join('\n')}
          accent="zinc"
        />
      )}
      {isResponse && Array.isArray(data.set_cookies) && (data.set_cookies as Array<Record<string, unknown>>).length > 0 && (
        <CollapsibleStream
          label={t('timeline.detail.setCookies')}
          content={(data.set_cookies as Array<Record<string, unknown>>).map(c => {
            const parts = [`${c.name}=${c.value}`]
            if (c.domain) parts.push(`Domain=${c.domain}`)
            if (c.path) parts.push(`Path=${c.path}`)
            if (c.secure) parts.push('Secure')
            if (c.httponly) parts.push('HttpOnly')
            if (c.samesite) parts.push(`SameSite=${c.samesite}`)
            return parts.join('; ')
          }).join('\n')}
          accent="zinc"
        />
      )}
    </>
  )

  const readerButton = (hasContentReader({ agentType: 'scanner', data }) || readerOpen) &&
    <Button size="compact" level="quiet" aria-expanded={readerOpen} onClick={() => setReaderOpen(!readerOpen)}>{t('content.savedContent')}</Button>

  return <div className="space-y-1.5">
    {duration ? (
      <div className="flex items-center gap-2">
        {readerButton}
        <span className="ml-auto text-xs font-mono text-redlog-text-dim">{duration}</span>
      </div>
    ) : readerButton}
    {isHttp && <HttpMessageHead startLine={startLine} headers={isRequest ? data.request_headers : data.response_headers} />}
    {readerOpen ? <EventContentReader projectId={projectId} eventId={eventId} {...(reader ? { expanded: reader.mode === 'expanded', onExpandedChange: (x: boolean) => reader.setMode(x ? 'expanded' : 'inline') } : {})} /> : ownBlock}
  </div>
}
