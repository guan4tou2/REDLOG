// #128: a timeline event, an HTTP exchange and a screenshot are copied as the
// same Markdown snippet the transcript already produces for a step: where it
// came from first (target, time with its UTC offset, event IDs), then the
// recorded text. An HTTP exchange carries its request line and status line and
// nothing a header or a body held.
import { describe, it, expect } from 'vitest'
import { evidenceToMarkdown, httpSnippet, screenshotSnippet, timelineSnippet } from '../src/renderer/src/lib/evidenceSnippet'
import { blockToMarkdown, localTimeWithOffset } from '../src/renderer/src/lib/transcriptSnippet'

const t = (key: string, vars?: Record<string, string | number>): string => `${key}${vars ? JSON.stringify(vars) : ''}`
const ts = Date.UTC(2026, 8, 27, 2, 0, 4)

describe('a timeline event', () => {
  const command = { id: 'ev-1', timestamp: ts, targetId: '10.0.0.5', agentType: 'shell', data: { subtype: 'command_end', command: 'nmap -sV \\\n  10.0.0.5', terminalId: 'term-3' } }

  it('says where it came from in the transcript snippet\'s own lines', () => {
    const md = evidenceToMarkdown(timelineSnippet(command, 'Shell', '$ nmap -sV …'), t)
    expect(md.split('\n')[0]).toBe(`### ${localTimeWithOffset(ts)} — Shell`)
    const step = blockToMarkdown({ ts, actor: 'op', input: 'x', events: [command] }, t)
    for (const line of ['snippet.target: `10.0.0.5`', `snippet.time: ${localTimeWithOffset(ts)} (UTC 2026-09-27T02:00:04.000Z)`, 'snippet.events: `ev-1`', 'snippet.session: `term-3`']) {
      expect(md).toContain(line)
      expect(step).toContain(line)
    }
  })

  it('copies a command whole, not the clipped title the lane shows', () => {
    expect(evidenceToMarkdown(timelineSnippet(command, 'Shell', '$ nmap -sV …'), t)).toContain('```\nnmap -sV \\\n  10.0.0.5\n```')
  })

  it('copies any other event as the line the timeline shows for it', () => {
    const marker = { id: 'm-1', timestamp: ts, targetId: null, agentType: 'marker', data: { subtype: 'marker', command: 'not a command' } }
    const md = evidenceToMarkdown(timelineSnippet(marker, 'Marker', 'foothold on web01'), t)
    expect(md).toContain('```\nfoothold on web01\n```')
    expect(md).not.toContain('not a command')
    expect(md).toContain('snippet.target: snippet.noTarget')
  })

  it('fences text that holds a fence of its own', () => {
    const md = evidenceToMarkdown(timelineSnippet({ ...command, data: { command: 'echo ```' } }, 'Shell', ''), t)
    expect(md).toContain('````\necho ```\n````')
  })
})

describe('an HTTP exchange', () => {
  const request = {
    id: 'req-1', timestamp: ts, targetId: '10.10.4.12',
    data: {
      subtype: 'http_request_start', flow_id: 'f1', method: 'POST', url: 'https://10.10.4.12/api/v1/login', http_version: 'HTTP/2.0',
      request_headers: [['Authorization', 'Bearer HEADER-SECRET'], ['Cookie', 'sid=COOKIE-SECRET']],
      request_body_preview: 'password=BODY-SECRET', request_body: { data: 'password=BODY-SECRET' }
    }
  }
  const response = {
    id: 'res-1', timestamp: ts + 40, targetId: '10.10.4.12',
    data: { subtype: 'http_response', flow_id: 'f1', status: 302, http_version: 'HTTP/2.0', response_headers: [['Set-Cookie', 'sid=SET-COOKIE-SECRET']], response_preview: 'RESPONSE-SECRET' }
  }

  it('is the request line and the status line, under both event IDs', () => {
    const md = evidenceToMarkdown(httpSnippet([response, request])!, t)
    expect(md).toContain('```\nPOST https://10.10.4.12/api/v1/login HTTP/2.0\nHTTP/2.0 302\n```')
    expect(md).toContain('snippet.events: `req-1`, `res-1`')
    expect(md).toContain('snippet.target: `10.10.4.12`')
    expect(md.split('\n')[0]).toBe(`### ${localTimeWithOffset(ts)} — HTTP`)
  })

  it('holds nothing from a header or a body', () => {
    const md = evidenceToMarkdown(httpSnippet([request, response])!, t)
    expect(md).not.toMatch(/SECRET|Authorization|Cookie|password/)
  })

  it('is the request line alone when no response was saved', () => {
    const md = evidenceToMarkdown(httpSnippet([request])!, t)
    expect(md).toContain('```\nPOST https://10.10.4.12/api/v1/login HTTP/2.0\n```')
    expect(md).toContain('snippet.events: `req-1`')
  })

  it('is nothing when the flow has neither row', () => {
    expect(httpSnippet([])).toBeNull()
    expect(httpSnippet([{ id: 'ws', timestamp: ts, targetId: null, data: { subtype: 'websocket_start' } }])).toBeNull()
  })
})

describe('a screenshot', () => {
  const shot = { id: 'shot-1', timestamp: ts, targetId: null, data: { filename: 'shot-1.png', filePath: 'C:\\Users\\operator\\redlog\\shot-1.png', sha256: 'a'.repeat(64) } }

  it('is a reference: the file name and its recorded hash, never the path', () => {
    const md = evidenceToMarkdown(screenshotSnippet(shot, 'Screenshot', 'File'), t)
    expect(md).toContain('- File: `shot-1.png`')
    expect(md).toContain(`- SHA-256: \`${'a'.repeat(64)}\``)
    expect(md).toContain('snippet.events: `shot-1`')
    expect(md).not.toContain('operator')
    expect(md).not.toContain('```')
  })

  it('leaves out a hash that was never recorded, and keeps a backtick in a name inside its code span', () => {
    const md = evidenceToMarkdown(screenshotSnippet({ ...shot, data: { filename: 'a`b.png' } }, 'Screenshot', 'File'), t)
    expect(md).toContain('- File: ``a`b.png``')
    expect(md).not.toContain('SHA-256')
  })
})
