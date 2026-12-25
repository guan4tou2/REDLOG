import fs from 'node:fs'
import path from 'node:path'
import glob from 'fast-glob'
import { describe, expect, it } from 'vitest'
import { rowToMarkdown, sessionMarkdownFooter, sessionMarkdownHeader, type SessionMarkdownRow } from '../src/core/session-markdown'
import { fenceFor, isSessionMarkdownMode } from '../src/core/transcript-reading'
import { normalizeExportRequest } from '../src/core/export-plan'

// C3.3a: one AI session as Markdown, in the transcript's reading. The rows
// here stand for what `deliver()` lets out; the export test drives the real
// plan, masking and writer.

const at = Date.UTC(2026, 11, 25, 12, 0, 0)
const row = (id: string, data: Record<string, unknown>, agentType = 'agent'): SessionMarkdownRow =>
  ({ id, timestamp: at, agentType, data: { agent: 'claude-code', session_id: 'sess-1', ...data } })

const user = row('u1', { subtype: 'user_message', full: 'scan the host' })
const thinking = row('k1', { subtype: 'thinking', full: 'plan the scan' })
const assistant = row('a1', { subtype: 'assistant_message', full: 'Running nmap.' })
const call = row('c1', { subtype: 'tool_call', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'nmap -sV 10.0.0.5' } })
const result = row('r1', { subtype: 'tool_result', tool_use_id: 'toolu_1', output: '22/tcp open ssh' })
const command = row('s1', { subtype: 'command_end', command: 'id', stdout: 'uid=0', exit_code: 0 }, 'shell')
const other = row('x1', { subtype: 'session_start' })

describe('one row as Markdown', () => {
  it('conversation leaves out thinking and keeps the turns and the calls', () => {
    const shown = [user, thinking, assistant, call, result].map(r => rowToMarkdown(r, 'conversation'))
    expect(shown.map(s => s !== null)).toEqual([true, false, true, true, true])
    expect(shown[0]).toContain('## User')
    expect(shown[0]).toContain('scan the host')
    expect(shown[3]).toContain('### Tool call: Bash')
    expect(shown[3]).toContain('$ nmap -sV 10.0.0.5')
    expect(shown[3]).toContain('tool use `toolu_1`')
    expect(shown[4]).toContain('22/tcp open ssh')
  })

  it('commands keeps only calls, results and commands', () => {
    expect([user, thinking, assistant, call, result, command].map(r => rowToMarkdown(r, 'commands') !== null))
      .toEqual([false, false, false, true, true, true])
    expect(rowToMarkdown(command, 'commands')).toContain('exit 0')
  })

  it('full keeps thinking too, and no mode writes a row it cannot read', () => {
    expect(rowToMarkdown(thinking, 'full')).toContain('## Thinking')
    for (const mode of ['conversation', 'commands', 'full'] as const) expect(rowToMarkdown(other, mode)).toBeNull()
  })

  it('says where each row came from: UTC time and the event id', () => {
    expect(rowToMarkdown(user, 'full')).toContain('2026-12-25T12:00:00.000Z, event `u1`')
  })

  it('fences recorded text so a backtick run cannot close the block', () => {
    const tricky = row('t1', { subtype: 'tool_result', output: 'before\n````\nafter' })
    const md = rowToMarkdown(tricky, 'full')!
    expect(fenceFor('before\n````\nafter')).toBe('`````')
    expect(md).toContain('`````text\nbefore\n````\nafter\n`````')
  })

  it('says when the record holds more than the row carries', () => {
    const clipped = row('cl', { subtype: 'assistant_message', full: 'abc', full_length: 900 })
    expect(rowToMarkdown(clipped, 'full')).toContain('Recorded 900 characters; 3 are in this file.')
  })

  it('a result with no output says so instead of an empty block', () => {
    expect(rowToMarkdown(row('e1', { subtype: 'tool_result', output: '' }), 'full')).toContain('No output was recorded.')
  })
})

describe('the file around the rows', () => {
  it('names the session, the reading and the approved plan', () => {
    const head = sessionMarkdownHeader({ mode: 'commands', exportedAt: '2026-12-25T12:00:00.000Z', exportPlan: { id: 'plan-1', fingerprint: 'fp-1' } }, user)
    expect(head).toContain('# claude-code session `sess-1`')
    expect(head).toContain('Reading: Commands only.')
    expect(head).toContain('Export plan `plan-1`, fingerprint `fp-1`.')
  })

  it('closes with how much of the delivery the reading shows and the delivery record', () => {
    const foot = sessionMarkdownFooter(5, 3, { delivered: 5, redacted: 1, withheld: { outOfScope: 0, unanswered: 2 } })
    expect(foot).toContain('3 of 5 delivered rows are shown in this reading.')
    expect(foot).toContain('2 rows of this session were withheld and are not in this file (unanswered 2).')
    expect(foot).toContain('"redacted": 1')
    expect(sessionMarkdownFooter(1, 1, { withheld: { unanswered: 0 } })).not.toContain('withheld and are not')
  })
})

describe('the request', () => {
  const session = { kind: 'session', projectId: 'eng-1', anchorEventId: 'u1',
    snapshot: { chainedMaxRowId: 1, loggedMaxRowId: 0, chainedCount: 1, loggedCount: 0, chainedTailId: 'u1', loggedTailId: null, takenAt: 1 } } as const

  it('Markdown is one session in a named reading, and the reading is part of the plan', () => {
    expect(normalizeExportRequest({ format: 'markdown', subset: session, transcriptMode: 'commands' }).transcriptMode).toBe('commands')
    expect(() => normalizeExportRequest({ format: 'markdown', subset: session })).toThrow('Invalid Markdown export')
    expect(() => normalizeExportRequest({ format: 'markdown', subset: { kind: 'all' }, transcriptMode: 'full' })).toThrow('Invalid Markdown export')
    expect(() => normalizeExportRequest({ format: 'markdown', subset: session, transcriptMode: 'everything' as never })).toThrow('Invalid Markdown export')
  })

  it('no other format takes a reading, and theirs stays as it was', () => {
    expect(() => normalizeExportRequest({ format: 'json', subset: session, transcriptMode: 'full' })).toThrow('Invalid export reading')
    expect('transcriptMode' in normalizeExportRequest({ format: 'json', subset: session })).toBe(false)
    expect(isSessionMarkdownMode('conversation')).toBe(true)
    expect(isSessionMarkdownMode('thinking')).toBe(false)
  })
})

// Security review of #317: a single-line field written outside a fence must
// not open HTML, a link, an image or a heading when the file is rendered
// (GitHub, VS Code, Obsidian). The checker removes fenced blocks and inline
// code spans the way CommonMark reads them, then looks at what is left.
function outsideCode(md: string): string {
  const out: string[] = []
  let fence: string | null = null
  for (const line of md.split('\n')) {
    const open = /^(`{3,})/.exec(line)
    if (fence) { if (line === fence) fence = null; continue }
    if (open) { fence = open[1]; continue }
    out.push(line)
  }
  // An inline span: a backtick run, then the same run again with no longer run inside.
  return out.join('\n').replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, '')
}
const HOSTILE = [
  'x\n<img src=http://evil.test/a.png>',
  'x`<iframe src=http://evil.test></iframe>`',
  'x\r\n## Fake heading',
  '[x](javascript:alert(1))',
  '![](http://evil.test/b.png)',
  'a``b```c\n<b>bold</b>',
  'bidi\u202Eevil\u2066x\u0007bell'
]

describe('single-line fields cannot become Markdown or HTML (#317 review)', () => {
  it.each(HOSTILE)('in every field the writer prints: %j', (bad) => {
    const rows: SessionMarkdownRow[] = [
      { id: bad, timestamp: at, agentType: 'agent', data: { agent: bad, session_id: bad, subtype: 'tool_call', tool_name: bad, tool_use_id: bad, tool_input: { command: 'ls' } } },
      { id: bad, timestamp: at, agentType: 'agent', data: { agent: bad, session_id: bad, subtype: 'tool_result', tool_use_id: bad, output: 'ok' } },
      { id: bad, timestamp: at, agentType: 'shell', data: { subtype: 'command_end', command: 'id', exit_code: bad } },
      { id: bad, timestamp: at, agentType: 'agent', data: { agent: bad, session_id: bad, subtype: 'user_message', full: 'hi' } }
    ]
    const md = sessionMarkdownHeader({ mode: 'full', exportedAt: '2026-12-25T12:00:00.000Z', exportPlan: { id: 'plan-1', fingerprint: 'fp-1' } }, rows[0])
      + rows.map(r => rowToMarkdown(r, 'full')).join('\n')
    const left = outsideCode(md)
    expect(left).not.toMatch(/<[a-z!/]/i)
    expect(left).not.toMatch(/\]\(/)
    expect(left).not.toMatch(/!\[/)
    // Only the writer's own headings start a line with '#'.
    const headings = md.split('\n').filter(l => /^#{1,6} /.test(l))
    expect(headings.every(h => /^(# .* session|### Tool call: |### Tool result$|### Command$|## User$)/.test(h)), headings.join(' | ')).toBe(true)
    expect(headings).toHaveLength(5)
    // No control or bidi character survives anywhere outside a fence.
    expect(left).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/)
  })

  it('keeps an ordinary id readable', () => {
    expect(rowToMarkdown(user, 'full')).toContain('event `u1`')
    expect(rowToMarkdown(call, 'full')).toContain('### Tool call: Bash')
  })
})

describe('who may write a Markdown row (#317 review)', () => {
  it('only the event file writer imports the row writer, and the renderer never bundles it', () => {
    const root = path.join(__dirname, '..')
    const importers = glob.sync('src/**/*.{ts,tsx}', { cwd: root })
      .filter(file => /from\s+['"][^'"]*\/session-markdown['"]/.test(fs.readFileSync(path.join(root, file), 'utf8')))
    expect(importers).toEqual(['src/core/export-events-file.ts'])
  })
})

