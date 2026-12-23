// @vitest-environment jsdom
//
// Comparing what went out with what came back is the entire reason an
// operator opens an HTTP flow, and both halves were rendering in one column:
// the event's own, then its partner appended underneath. On a 440px pane the
// response body began somewhere below a request that had its own params,
// headers and body, so the comparison was a scroll rather than a glance.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { HttpDetail } from '../src/renderer/src/components/HttpDetail'
import { ToastContainer } from '../src/renderer/src/components/Toast'

const REQUEST = {
  subtype: 'http_request_start',
  flow_id: 'f1',
  method: 'POST',
  url: 'https://10.10.4.12/api/v1/login',
  request_body_preview: 'REQUEST-BODY-MARKER'
}
const RESPONSE = {
  subtype: 'http_response',
  flow_id: 'f1',
  status: 200,
  response_preview: 'RESPONSE-BODY-MARKER'
}

function bridge(partner: Record<string, unknown> | null, platform: NodeJS.Platform = 'darwin'): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform,
    clipboard: { writeText: vi.fn(async () => true) },
    events: {
      queryByFlowId: vi.fn(async () => partner ? [{ id: 'other', data: partner }] : []),
      streamCompletion: vi.fn(async () => null)
    },
    httpBody: { read: vi.fn(async () => null) },
    content: {
      list: vi.fn(async ({ projectId, eventId }: { projectId: string; eventId: string }) => ({ ok: true, value: [{ field: 'response_body', status: 'available', ref: { projectId, eventId, field: 'response_body', version: 'saved' }, bytes: 42, format: 'utf8', capture: 'unknown' }] })),
      read: vi.fn(async () => ({ ok: true, value: { offset: 0, end: 27, total: 27, text: 'complete paired sidecar END', format: 'utf8', hasMore: false, nextCursor: null } }))
    }
  }
}

const draw = (data: Record<string, unknown>): void => {
  render(<I18nProvider><HttpDetail projectId="project" data={data} eventId="self" /><ToastContainer /></I18nProvider>)
}

beforeEach(() => localStorage.setItem('redlog-locale', 'zh-TW'))
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

// #128: the exchange as a snippet for a write-up. Its request line and status
// line, under the IDs of both rows; a header or a body is not in it.
describe('copy as Markdown', () => {
  const label = '複製為 Markdown'
  const rows = [
    { id: 'req', timestamp: 1_700_000_000_000, targetId: '10.10.4.12', data: { ...REQUEST, request_headers: [['Cookie', 'sid=HEADER-MARKER']] } },
    { id: 'res', timestamp: 1_700_000_000_040, targetId: '10.10.4.12', data: RESPONSE }
  ]

  it.each(['request', 'response'])('copies the exchange when the paired %s is selected', async selected => {
    bridge(selected === 'request' ? RESPONSE : REQUEST)
    draw(selected === 'request' ? REQUEST : RESPONSE)
    const button = within(await screen.findByTestId('http-section-request')).getByRole('button', { name: label })
    vi.mocked(window.redlog.events.queryByFlowId).mockResolvedValueOnce(rows as never)
    fireEvent.click(button)
    await waitFor(() => expect(window.redlog.clipboard.writeText).toHaveBeenCalledTimes(1))
    const markdown = String(vi.mocked(window.redlog.clipboard.writeText).mock.calls[0][0])
    expect(markdown).toContain('```\nPOST https://10.10.4.12/api/v1/login HTTP/1.1\nHTTP/1.1 200\n```')
    expect(markdown).toContain('`req`, `res`')
    expect(markdown).toContain('`10.10.4.12`')
    expect(markdown).not.toMatch(/MARKER|Cookie/)
  })

  it('says so and writes nothing when the rows cannot be read', async () => {
    bridge(null)
    draw(REQUEST)
    vi.mocked(window.redlog.events.queryByFlowId).mockRejectedValueOnce(new Error('read failed'))
    fireEvent.click(await screen.findByRole('button', { name: label }))
    expect(await screen.findByText('無法複製到剪貼簿')).toBeTruthy()
    expect(window.redlog.clipboard.writeText).not.toHaveBeenCalled()
  })

  it.each(['ws_message', 'tcp_message'])('is not offered for a single %s', subtype => {
    bridge(null)
    draw({ subtype })
    expect(screen.queryByRole('button', { name: label })).toBeNull()
  })
})

describe('copy as curl', () => {
  const label = '複製為 curl'
  const request = {
    ...REQUEST,
    request_headers: [['Content-Type', 'application/json']],
    request_body: { data: '{"user":"test"}', encoding: 'text', size: 15 }
  }
  const sidecar = { sha256: 'f'.repeat(64), file: 'request.body', size: 0, encoding: 'text' }
  const bodyless = { ...REQUEST, flow_id: undefined, method: 'GET', request_body_preview: undefined }

  it.each(['request', 'response'])('copies the request when the paired %s is selected', async selected => {
    bridge(selected === 'request' ? RESPONSE : request)
    draw(selected === 'request' ? request : RESPONSE)
    const requestSection = await screen.findByTestId('http-section-request')
    const button = within(requestSection).getByRole('button', { name: label })
    expect(within(screen.getByTestId('http-section-response')).queryByRole('button', { name: label })).toBeNull()
    expect(button.getAttribute('title')).toBeNull()
    fireEvent.click(button)
    await screen.findByRole('button', { name: '✓ 已複製' })
    expect(window.redlog.clipboard.writeText).toHaveBeenCalledExactlyOnceWith([
      "curl 'https://10.10.4.12/api/v1/login'",
      "  -H 'Content-Type: application/json'",
      "  -H 'User-Agent:'",
      "  -H 'Accept:'",
      "  --data-raw '{\"user\":\"test\"}'"
    ].join(' \\\n'))
    expect(window.redlog.content.list).not.toHaveBeenCalled()
  })

  it('copies a single bodyless request and gives Windows shell guidance', async () => {
    bridge(null, 'win32')
    draw(bodyless)
    const button = screen.getByRole('button', { name: label })
    expect(button.getAttribute('title')).toBe('請在 Git Bash 或 WSL 執行這行指令。')
    fireEvent.click(button)
    await screen.findByRole('button', { name: '✓ 已複製' })
    expect(window.redlog.clipboard.writeText).toHaveBeenCalledExactlyOnceWith("curl 'https://10.10.4.12/api/v1/login' \\\n  -H 'User-Agent:' \\\n  -H 'Accept:'")
  })

  it.each(['http_response', 'ws_message', 'tcp_message'])('offers no command for a single %s', subtype => {
    bridge(null)
    draw({ subtype })
    expect(screen.queryByRole('button', { name: label })).toBeNull()
  })

  it('reads both UTF-8 windows from the paired request before copying', async () => {
    const first = '第一行\n'
    const last = 'last line\n'
    const split = 10
    const total = split + last.length
    const ref = { projectId: 'project', eventId: 'other', field: 'request_body', version: 'saved' } as const
    const cursor = { version: ref.version, offset: split }
    bridge({ ...REQUEST, request_body_ref: { ...sidecar, size: total } })
    vi.mocked(window.redlog.content.list).mockResolvedValueOnce({
      ok: true, value: [{ field: 'request_body', status: 'available', ref, bytes: total, format: 'utf8', capture: 'unknown' }]
    })
    vi.mocked(window.redlog.content.read)
      .mockResolvedValueOnce({
        ok: true, value: { offset: 0, end: split, total, text: first, format: 'utf8', hasMore: true, nextCursor: cursor }
      })
      .mockImplementationOnce(async () => {
        expect(window.redlog.clipboard.writeText).not.toHaveBeenCalled()
        return { ok: true, value: { offset: split, end: total, total, text: last, format: 'utf8', hasMore: false, nextCursor: null } }
      })
    draw(RESPONSE)
    fireEvent.click(await screen.findByRole('button', { name: label }))
    await screen.findByRole('button', { name: '✓ 已複製' })
    expect(window.redlog.content.list).toHaveBeenCalledExactlyOnceWith({ projectId: 'project', eventId: 'other' })
    expect(vi.mocked(window.redlog.content.read).mock.calls).toEqual([[{ ref, offset: 0 }], [{ ref, cursor }]])
    expect(window.redlog.clipboard.writeText).toHaveBeenCalledExactlyOnceWith("curl 'https://10.10.4.12/api/v1/login' \\\n  -H 'User-Agent:' \\\n  -H 'Accept:' \\\n  -H 'Content-Type:' \\\n  --data-raw '" + first + last + "'")
  })

  it.each([
    { data: { request_body: { data: 'AAEC', encoding: 'base64', size: 3 } }, why: '請求主體含有二進位資料。' },
    { data: { request_body: { data: 'a\0b', encoding: 'text', size: 3 } }, why: '請求主體含有二進位資料。' },
    { data: { request_body: { data: 'partial', encoding: 'text', size: 7, truncated: true } }, why: '請求主體在擷取時遭截斷。' },
    { data: { request_body_preview: 'preview only' }, why: '已無法取得完整的請求主體。' },
    { data: { request_headers: [['Content-Length', '9']] }, why: '已無法取得完整的請求主體。' },
    { data: { request_body_ref: { ...sidecar, size: 1024 * 1024 + 1 } }, why: '請求主體超過 1 MiB。' },
    { data: { request_headers: { 'x-ReDlOg-TrUnCaTeD': '300 total, showing 250' } }, why: '請求標頭在擷取時遭截斷。' }
  ])('keeps the clipboard when $why', async ({ data, why }) => {
    bridge(null)
    draw({ ...bodyless, ...data })
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(await screen.findByText(why)).toBeTruthy()
    expect(screen.getByText('無法複製為 curl')).toBeTruthy()
    expect(window.redlog.clipboard.writeText).not.toHaveBeenCalled()
    expect(window.redlog.content.list).not.toHaveBeenCalled()
  })

  it.each([
    { status: 'missing', why: '已無法取得完整的請求主體。' },
    { status: 'failed', why: '無法讀取完整的請求資料。' }
  ] as const)('keeps the clipboard when a sidecar read returns $status', async ({ status, why }) => {
    const ref = { projectId: 'project', eventId: 'self', field: 'request_body', version: 'saved' } as const
    const cursor = { version: ref.version, offset: 5 }
    bridge(null)
    vi.mocked(window.redlog.content.list).mockResolvedValueOnce({
      ok: true, value: [{ field: 'request_body', status: 'available', ref, bytes: 10, format: 'utf8', capture: 'unknown' }]
    })
    vi.mocked(window.redlog.content.read)
      .mockResolvedValueOnce({
        ok: true, value: { offset: 0, end: 5, total: 10, text: 'start', format: 'utf8', hasMore: true, nextCursor: cursor }
      })
      .mockResolvedValueOnce({ ok: false, status, message: 'could not access request body' })
    draw({ ...bodyless, request_body_ref: { ...sidecar, size: 10 } })
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(await screen.findByText(why)).toBeTruthy()
    expect(window.redlog.clipboard.writeText).not.toHaveBeenCalled()
  })

  it('uses the existing clipboard failure toast', async () => {
    bridge(null)
    vi.mocked(window.redlog.clipboard.writeText).mockRejectedValueOnce(new Error('clipboard rejected'))
    draw(bodyless)
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(await screen.findByText('剪貼簿拒絕寫入，可能被其他應用程式占用。')).toBeTruthy()
    expect(screen.getByText('無法複製到剪貼簿')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '✓ 已複製' })).toBeNull()
  })
})

describe('an HTTP flow with both halves', () => {
  it('keeps request first in DOM order and reads each half in wire order without clicks', async () => {
    bridge({
      ...REQUEST, http_version: 'HTTP/2', stream_id: 'request-stream', host: '10.10.4.12',
      request_headers: [['Host', '10.10.4.12'], ['X-Repeat', 'first'], ['X-Repeat', 'second']],
      params: { query: { page: 1 } }
    })
    const response = {
      ...RESPONSE, http_version: 'HTTP/2', duration_ms: 1250, content_length: 42,
      response_headers: { 'Content-Type': 'text/plain', 'Content-Length': '42' }
    }
    const { container } = render(<I18nProvider><HttpDetail projectId="project" data={response} eventId="self" /></I18nProvider>)
    const req = await screen.findByTestId('http-section-request')
    const res = screen.getByTestId('http-section-response')
    expect(req.compareDocumentPosition(res) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(container.querySelector('[role="tablist"]')).toBeNull()
    expect(container.firstElementChild?.classList.contains('@container')).toBe(true)
    expect([...req.parentElement!.classList]).toEqual(expect.arrayContaining(['grid-cols-1', '@min-[880px]:grid-cols-2', 'gap-x-4']))

    for (const [half, line, headers, body] of [
      [req, `POST ${REQUEST.url} HTTP/2`, ['Host: 10.10.4.12', 'X-Repeat: first', 'X-Repeat: second'], 'REQUEST-BODY-MARKER'],
      [res, 'HTTP/2 200', ['Content-Type: text/plain', 'Content-Length: 42'], 'RESPONSE-BODY-MARKER']
    ] as const) {
      expect(half.classList.contains('min-w-0')).toBe(true)
      const view = within(half)
      let previous = view.getByText(line)
      for (const header of headers) {
        const row = view.getByText((_, node) => node?.tagName === 'DIV' && node.textContent === header)
        expect(previous.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        previous = row
      }
      expect(previous.compareDocumentPosition(view.getByText(body)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      for (const field of ['method', 'url', 'status', 'content_type', 'content_length', 'duration_ms', 'http_version', 'stream_id', 'host', 'flow_id']) {
        expect(view.queryByText(field)).toBeNull()
      }
    }
    const duration = within(res).getByText('1.3s')
    expect(duration.parentElement).toBe(within(res).getByRole('heading').parentElement)
    expect(screen.getAllByText('1.3s')).toHaveLength(1)
    expect(within(req).getByText('REQUEST-BODY-MARKER').compareDocumentPosition(
      within(req).getByText(/"page": 1/)
    ) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows both halves at once when opened from the request', async () => {
    bridge(RESPONSE)
    draw(REQUEST)
    await screen.findByTestId('http-section-response')
    expect(screen.getByText(`POST ${REQUEST.url}`)).toBeTruthy()
    expect(screen.getByText(/REQUEST-BODY-MARKER/)).toBeTruthy()
    expect(screen.getByText(/RESPONSE-BODY-MARKER/)).toBeTruthy()
  })

  it('keeps line breaks in the raw body', async () => {
    bridge({ ...RESPONSE, response_preview: 'line one\nline two' })
    draw(REQUEST)
    const body = (await screen.findByText(/line one/)).closest('pre')!
    expect(body.className).toContain('whitespace-pre-wrap')
    expect(body.textContent).toBe('line one\nline two')
  })

  it('shows the paired full request body and its capture warning, not only a preview', async () => {
    bridge({ ...REQUEST, request_body: { data: 'complete paired request END', encoding: 'text', size: 4096, truncated: true } })
    draw(RESPONSE)
    expect(await screen.findByText('complete paired request END')).toBeTruthy()
    expect(screen.getByText('已保存 27 B／共 4 KB')).toBeTruthy()
    expect(screen.queryByText('REQUEST-BODY-MARKER')).toBeNull()
  })

  it('can explicitly load the paired response sidecar', async () => {
    bridge({ ...RESPONSE, response_body_ref: { sha256: 'f'.repeat(64), file: 'http-bodies/test.txt', size: 42, encoding: 'text' } })
    draw(REQUEST)
    await screen.findByTestId('http-section-response')
    fireEvent.click(screen.getByRole('button', { name: '已保存內容' }))
    expect(await screen.findByText('complete paired sidecar END')).toBeTruthy()
    expect(window.redlog.content.list).toHaveBeenCalledWith({ projectId: 'project', eventId: 'other' })
    expect(window.redlog.httpBody.read).not.toHaveBeenCalled()
  })

  it('keeps the selected half readable and offers retry when its partner cannot be queried', async () => {
    bridge(REQUEST)
    vi.mocked(window.redlog.events.queryByFlowId).mockRejectedValueOnce(new Error('read failed'))
    draw(RESPONSE)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText(/RESPONSE-BODY-MARKER/)).toBeTruthy()
    expect(screen.queryByTestId('http-section-request')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重試' }))
    expect(await screen.findByTestId('http-section-request')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('a flow with only one half', () => {
  it('shows the response status alone when no version or headers were recorded, and keeps its duration on the top line', () => {
    bridge(null)
    draw({ ...RESPONSE, flow_id: undefined, duration_ms: 0 })
    const status = screen.getByText('200')
    const duration = screen.getByText('0 ms')
    expect(duration.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText('status')).toBeNull()
  })

  it('shows the complete inline text body without a second load action', () => {
    bridge(null)
    draw({ ...RESPONSE, content_length: 30, response_preview: 'short preview', response_body: { data: 'complete response including END', encoding: 'text', size: 30 } })
    expect(screen.getByText('complete response including END')).toBeTruthy()
    expect(screen.queryByText(/載入完整主體/)).toBeNull()
    expect(window.redlog.httpBody.read).not.toHaveBeenCalled()
  })

  it('keeps binary inline bodies behind the explicit load action', () => {
    bridge(null)
    draw({ ...RESPONSE, response_preview: 'binary preview', response_body: { data: 'AAEC', encoding: 'base64', size: 3 } })
    expect(screen.queryByText('AAEC')).toBeNull()
    expect(screen.getByRole('button', { name: '已保存內容' })).toBeTruthy()
  })

  it('shows an inline request body immediately and preserves its capture truncation warning', () => {
    bridge(null)
    draw({ ...REQUEST, request_body: { data: 'saved request bytes', encoding: 'text', size: 19, truncated: true } })
    expect(screen.getByText('saved request bytes')).toBeTruthy()
    // The producer reported no size beyond what it kept: the total is unknown.
    expect(screen.getByText('已保存 19 B・總量未知')).toBeTruthy()
    expect(screen.queryByText(/載入完整主體/)).toBeNull()
  })

  it('draws no section headings — a single half asks a question with one answer', async () => {
    // A request whose response has not landed yet. Common, and not a defect.
    bridge(null)
    draw(REQUEST)
    await waitFor(() => expect(screen.getByText(/REQUEST-BODY-MARKER/)).toBeTruthy())
    expect(screen.queryByTestId('http-section-request')).toBeNull()
    expect(screen.queryByTestId('http-section-response')).toBeNull()
  })

  it('keeps a websocket frame’s field grid without HTTP headings', async () => {
    bridge(null)
    draw({ subtype: 'ws_message', ws_preview: 'WS-MARKER', direction: 'client', flow_id: 'socket-1' })
    await waitFor(() => expect(screen.getByText(/WS-MARKER/)).toBeTruthy())
    expect(screen.getByText('direction')).toBeTruthy()
    expect(screen.getByText('flow_id')).toBeTruthy()
    expect(screen.getByText('socket-1')).toBeTruthy()
    expect(screen.queryByTestId('http-section-request')).toBeNull()
  })
})

it('keeps stream completeness unknown instead of treating an ended response as complete', () => {
  bridge(null)
  draw({ ...RESPONSE, streamed: true, stream_state: 'ended', capture_delivery: 'unknown' })
  expect(screen.getByText('串流使用分段紀錄；完整性未確認。')).toBeTruthy()
})
it('shows known stream loss beside the response', () => {
  bridge(null)
  draw({ ...RESPONSE, streamed: true, stream_state: 'interrupted' })
  expect(screen.getByText('串流中斷，或有區段未排入保存。')).toBeTruthy()
})

// #291: with the flow's saved segments counted, the line says what they prove.
describe('a streamed flow judged by what it kept', () => {
  const withCompletion = (value: unknown): void => {
    bridge(null)
    ;(window as unknown as { redlog: { events: Record<string, unknown> } }).redlog.events.streamCompletion = vi.fn(async () => value)
  }

  it('confirms the end only when the close and the saved segments agree', async () => {
    withCompletion({ state: 'end-observed', saved: 3 })
    draw({ ...RESPONSE, streamed: true, stream_state: 'ended', capture_delivery: 'unknown' })
    expect(await screen.findByText('串流已結束；3 個區段全部保存。')).toBeTruthy()
  })

  it('counts the segments that were never saved', async () => {
    withCompletion({ state: 'known-partial', saved: 1, observed: 4, missing: 3 })
    draw({ ...RESPONSE, streamed: true, stream_state: 'ended' })
    expect(await screen.findByText('4 個串流區段中有 3 個未保存。')).toBeTruthy()
  })

  it('says no end was recorded on the request of a stream whose producer died', async () => {
    // No response row exists, so the row itself carries no stream fields.
    withCompletion({ state: 'completion-unknown', saved: 2, closed: false })
    draw(REQUEST)
    expect(await screen.findByText('沒有紀錄到串流結束：可能仍在進行，或擷取先停止了。')).toBeTruthy()
  })

  it('draws no line for an ordinary flow', async () => {
    withCompletion(null)
    draw(RESPONSE)
    await waitFor(() => expect(screen.getByText(/RESPONSE-BODY-MARKER/)).toBeTruthy())
    expect(screen.queryByTestId('http-stream-status')).toBeNull()
  })
})

// #290: a body cut at the capture cap says how much was kept and of how much,
// and an unknown total says so instead of passing the stored size off as the
// whole. The old badge named the shell hook's 100 KB cap for every body.
describe('a body cut at the capture cap', () => {
  const MiB = 1024 * 1024
  it('says how much of the body was saved, of what total', async () => {
    bridge(null)
    draw({ ...RESPONSE, response_body_ref: { sha256: 'a'.repeat(64), size: 10 * MiB, file: 'x.body', encoding: 'base64', truncated: true, totalSize: 16 * MiB } })
    await screen.findByText(/RESPONSE-BODY-MARKER/)
    expect(screen.getByText('已保存 10.0 MB／共 16.0 MB')).toBeTruthy()
    expect(screen.queryByText(/100 KB/)).toBeNull()
  })

  it('says the total is unknown when nobody reported one', async () => {
    bridge(null)
    draw({ ...RESPONSE, response_body_ref: { sha256: 'a'.repeat(64), size: 10 * MiB, file: 'x.body', encoding: 'base64', truncated: true } })
    await screen.findByText(/RESPONSE-BODY-MARKER/)
    expect(screen.getByText('已保存 10.0 MB・總量未知')).toBeTruthy()
  })
})

// #131: the same request as raw HTTP, for `sqlmap -r`, `ffuf -request` and a
// proxy's repeater. It is held to the curl copy's contract: whole or refused.
describe('copy raw request', () => {
  const label = '複製原始請求'
  const request = {
    ...REQUEST,
    url: 'https://10.10.4.12/api/v1/login?next=%2F',
    request_headers: [['Host', '10.10.4.12'], ['Content-Type', 'application/json'], ['Content-Length', '99']],
    request_body: { data: '{"user":"測試"}', encoding: 'text', size: 17 }
  }

  it('copies request line, headers, a blank line and the body, in CRLF', async () => {
    bridge(RESPONSE)
    draw(request)
    const requestSection = await screen.findByTestId('http-section-request')
    expect(within(screen.getByTestId('http-section-response')).queryByRole('button', { name: label })).toBeNull()
    fireEvent.click(within(requestSection).getByRole('button', { name: label }))
    await screen.findByRole('button', { name: '✓ 已複製' })
    expect(window.redlog.clipboard.writeText).toHaveBeenCalledExactlyOnceWith([
      'POST /api/v1/login?next=%2F HTTP/1.1',
      'Host: 10.10.4.12',
      'Content-Type: application/json',
      // Recomputed for the body given, in bytes: the recorded 99 is not copied.
      'Content-Length: 17',
      '',
      '{"user":"測試"}'
    ].join('\r\n'))
  })

  it('writes an HTTP/2 capture as HTTP/1.1 with its authority as Host', async () => {
    bridge(null)
    draw({ ...REQUEST, flow_id: undefined, method: 'GET', request_body_preview: undefined, http_version: 'HTTP/2.0',
      request_headers: [[':authority', 'app.example'], [':path', '/x'], ['Accept', '*/*']] })
    fireEvent.click(screen.getByRole('button', { name: label }))
    await screen.findByRole('button', { name: '✓ 已複製' })
    expect(window.redlog.clipboard.writeText).toHaveBeenCalledExactlyOnceWith('GET /api/v1/login HTTP/1.1\r\nHost: app.example\r\nAccept: */*\r\n\r\n')
  })

  it.each([
    { data: { request_body: { data: 'partial', encoding: 'text', size: 7, truncated: true } }, why: '請求主體在擷取時遭截斷。' },
    { data: { request_body: { data: 'AAEC', encoding: 'base64', size: 3 } }, why: '請求主體含有二進位資料。' },
    { data: { request_headers: [['x-redlog-truncated', '40 total, showing 20']] }, why: '請求標頭在擷取時遭截斷。' }
  ])('refuses, with the curl copy\'s reason, a request it cannot give whole: $why', async ({ data, why }) => {
    bridge(null)
    draw({ ...REQUEST, flow_id: undefined, request_body_preview: undefined, ...data })
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(await screen.findByText('無法複製原始請求')).toBeTruthy()
    expect(await screen.findByText(why)).toBeTruthy()
    expect(window.redlog.clipboard.writeText).not.toHaveBeenCalled()
  })
})
