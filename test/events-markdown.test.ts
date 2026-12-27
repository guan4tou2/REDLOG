import { describe, expect, it } from 'vitest'
import { eventMarkdown, eventsMarkdownFooter, eventsMarkdownHeader, type EventsMarkdownRow } from '../src/core/events-markdown'
import { rowToMarkdown } from '../src/core/session-markdown'
import { code, fenced, utcTime } from '../src/core/markdown-text'
import { bundleText } from '../src/core/bundle-import/sanitize'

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

describe('fences and times (#449 review)', () => {
  it('shows a bidi or zero-width character inside a fence as its code point, in every writer', () => {
    const hidden = 'a\u202Eb\u200Bc\u2066d\uFEFFe\u061Cf'
    const shown = 'a<U+202E>b<U+200B>c<U+2066>d<U+FEFF>e<U+061C>f'
    expect(fenced(hidden, 'text')).toBe('```text\n' + shown + '\n```\n')
    const texts = [
      write(row('marker', '', { title: 't', notes: hidden })),
      write(row('shell', 'command_end', { command: hidden, exit_code: 0, stdout: hidden })),
      write(row('agent', 'user_message', { full: hidden }))
    ]
    for (const text of texts) {
      expect(text).toContain(shown)
      expect(text).not.toMatch(/[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/)
    }
    // Tabs and line breaks are text, not hidden characters.
    expect(fenced('a\tb\nc')).toBe('```\na\tb\nc\n```\n')
  })

  it('writes a time that is not one as `invalid time`', () => {
    expect(utcTime(1000)).toBe('1970-01-01T00:00:01.000Z')
    for (const bad of [Number.NaN, 9e15, Number.POSITIVE_INFINITY]) expect(utcTime(bad)).toBe('invalid time')
    expect(write({ ...row('marker', '', { title: 't' }), timestamp: Number.NaN })).toContain('invalid time, event `e1`')
    expect(write({ ...row('agent', 'user_message', { full: 'x' }), timestamp: Number.NaN })).toContain('invalid time, event `e1`')
  })
})

// #469 review: every character that can hide, reorder or join text, each
// range by both its ends. markdown-text.ts and bundle-import/sanitize.ts read
// the one list in hidden-characters.ts.
describe('the hidden characters, one by one (#469 review)', () => {
  const POINTS: Array<[string, number]> = [
    ['soft hyphen', 0x00AD], ['combining grapheme joiner', 0x034F], ['Arabic letter mark', 0x061C],
    ['Hangul choseong filler', 0x115F], ['Hangul jungseong filler', 0x1160], ['Khmer vowel inherent aq', 0x17B4], ['Khmer vowel inherent aa', 0x17B5],
    ['Mongolian vowel separator', 0x180E], ['zero-width space', 0x200B], ['right-to-left mark', 0x200F],
    ['line separator', 0x2028], ['paragraph separator', 0x2029], ['LRE', 0x202A], ['RLO', 0x202E],
    ['word joiner', 0x2060], ['invisible plus', 0x2064], ['LRI', 0x2066], ['PDI', 0x2069],
    ['braille blank', 0x2800], ['Hangul filler', 0x3164], ['variation selector 1', 0xFE00], ['variation selector 16', 0xFE0F],
    ['byte-order mark', 0xFEFF], ['halfwidth Hangul filler', 0xFFA0],
    ['tag first', 0xE0000], ['tag latin a', 0xE0061], ['cancel tag', 0xE007F],
    ['variation selector 17', 0xE0100], ['variation selector 256', 0xE01EF]
  ]
  for (const [name, cp] of POINTS) {
    it(`U+${cp.toString(16).toUpperCase().padStart(4, '0')} ${name}`, () => {
      const c = String.fromCodePoint(cp)
      const shown = `<U+${cp.toString(16).toUpperCase().padStart(4, '0')}>`
      expect(fenced(`a${c}b`)).toBe('```\na' + shown + 'b\n```\n')
      expect(code(`a${c}b`)).toBe('`a b`')
      expect(bundleText(`a${c}b`)).toBe('ab')
    })
  }

  it('leaves the characters next to them alone', () => {
    for (const cp of [0x00AC, 0x00AE, 0x200A, 0x2010, 0x2027, 0x202F, 0x2065, 0x27FF, 0x2801, 0xFDFF, 0xFE10, 0xFEFE, 0xFF00, 0xE0080, 0xE00FF, 0xE01F0]) {
      const c = String.fromCodePoint(cp)
      expect(fenced(c), cp.toString(16)).toBe('```\n' + c + '\n```\n')
      expect(bundleText(c), cp.toString(16)).toBe(c)
    }
  })

  it('makes a run of them one space in inline code, and keeps recorded spaces', () => {
    expect(code('a\u200B\u200B\u0007b')).toBe('`a b`')
    expect(code('a  b')).toBe('`a  b`')
  })
})
