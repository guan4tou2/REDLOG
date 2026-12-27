import { describe, expect, it } from 'vitest'
import { eventMarkdown, eventsMarkdownFooter, eventsMarkdownHeader, type EventsMarkdownRow } from '../src/core/events-markdown'
import { rowToMarkdown } from '../src/core/session-markdown'

// The events list's row writer (UI v2 C3.4). The end-to-end cases, masking and
// withholding through `deliver()`, are test/events-markdown-export.test.ts.

const row = (agentType: string, subtype: string, data: Record<string, unknown>, id = 'e1'): EventsMarkdownRow =>
  ({ id, timestamp: 1000, agentType, targetId: 'in.test', data: { subtype, ...data } })
const write = (r: EventsMarkdownRow): string => eventMarkdown(r, rowToMarkdown(r as never, 'full'))

/** What a Markdown reader renders as markup: every line outside a fence, with
 *  each line's inline code taken out. */
function markup(text: string): string {
  const out: string[] = []
  let fence: string | null = null
  for (const line of text.split('\n')) {
    const tick = /^(`{3,})/.exec(line)?.[1]
    if (fence) { if (line === fence) fence = null; continue }
    if (tick) { fence = tick; continue }
    out.push(line.replace(/(`+) ?.*? ?\1/g, ''))
  }
  expect(fence).toBeNull()
  return out.join('\n')
}

describe('one delivered row as Markdown', () => {
  it('writes a finished command as the session file does, one heading level down, with its target', () => {
    const text = write(row('shell', 'command_end', { command: 'id', exit_code: 0, stdout: 'uid=0' }))
    expect(text.startsWith('### Command\n\nTarget `in.test`.\n\n')).toBe(true)
    expect(text).toContain('$ id')
    expect(text).toContain('exit 0')
  })

  it('writes an AI turn under this file\'s own level', () => {
    const text = write(row('agent', 'user_message', { full: 'scan it' }))
    expect(text.startsWith('### User\n')).toBe(true)
  })

  it('gives an HTTP exchange its request and status lines, never its headers or body', () => {
    const request = write(row('scanner', 'http_request_start', { method: 'POST', url: 'https://in.test/login', http_version: 'HTTP/2', request_headers: { cookie: 'sid=1' }, body: 'pw=x' }))
    expect(request).toContain('POST https://in.test/login HTTP/2')
    const response = write(row('scanner', 'http_response', { url: 'https://in.test/login', status: 302, response_headers: { location: '/' } }))
    expect(response).toContain('HTTP/1.1 302')
    for (const text of [request, response]) for (const left of ['sid=1', 'pw=x', 'location']) expect(text).not.toContain(left)
  })

  it('writes a marker, an amendment and a screenshot by their own fields', () => {
    expect(write(row('marker', '', { title: 'Admin panel', notes: 'found it' }))).toContain('### Marker: `Admin panel`')
    expect(write(row('marker', 'amended', { markerId: 'm1', title: 'Admin panel v2' }))).toContain(', amends `m1`')
    const shot = write(row('screenshot', '', { filename: 'shot.png', sha256: 'abc' }))
    expect(shot).toContain('- File: `shot.png`')
    expect(shot).toContain('- SHA-256: `abc`')
  })

  it('writes any other kind by its single-line fields, leaving out bookkeeping and nested values', () => {
    const text = write(row('process', 'spawn', { pid: 42, name: 'nc', argv: ['nc', '-l'], _ingest: { door: 'x' } }))
    expect(text).toContain('### `process:spawn`')
    expect(text).toContain('- `pid`: `42`')
    expect(text).toContain('- `name`: `nc`')
    expect(text).not.toContain('argv')
    expect(text).not.toContain('_ingest')
  })

  it('writes no probe from a recorded field where a reader would render it', () => {
    const probes = ['<img src=x onerror=alert(1)>', '[click](javascript:alert(1))', '![t](https://evil.test/p.png)', '# Fake heading', 'a``b```c', 'x‮evil', 'zero​width', 'ctl\u0007bell']
    for (const p of probes) {
      const rows = [
        row('marker', '', { title: p, notes: p }),
        row('marker', 'amended', { markerId: p, title: p }),
        row('shell', 'command_start', { command: p }),
        row('scanner', 'http_request_start', { method: p, url: p }),
        row('scanner', 'http_response', { url: p, status: p }),
        row('screenshot', '', { filename: p, sha256: p }),
        row(p, p, { [p]: p }),
        { ...row('marker', '', { title: 't' }), id: p, targetId: p }
      ]
      for (const r of rows) {
        const shown = markup(write(r))
        for (const raw of ['<img', 'javascript:', '![t]', '# Fake', '‮', '​', '\u0007']) expect(shown, `${r.agentType} ${JSON.stringify(p)}`).not.toContain(raw)
      }
    }
  })
})

describe('the file around the rows', () => {
  it('names the project, where the rows came from and the plan, and closes with the delivery record', () => {
    const header = eventsMarkdownHeader({ project: 'Acme', source: 'picked', exportedAt: 'T', exportPlan: { id: 'p', fingerprint: 'f' } })
    expect(header).toContain('# Events: `Acme`')
    expect(header).toContain('The events picked by hand.')
    expect(header).toContain('Export plan `p`, fingerprint `f`.')
    expect(eventsMarkdownHeader({ project: 'Acme', source: 'selection', exportedAt: 'T', exportPlan: { id: 'p', fingerprint: 'f' } }))
      .toContain('The events of the selection')
    const footer = eventsMarkdownFooter(2, { withheld: { operatorExcluded: 1, outOfScope: 0 } })
    expect(footer).toContain('2 events are listed.')
    expect(footer).toContain('1 row was withheld and is not in this file (operatorExcluded 1).')
    expect(eventsMarkdownFooter(0, {})).toContain('No events.')
    expect(eventsMarkdownFooter(0, {})).toContain('Nothing was withheld.')
  })
})
