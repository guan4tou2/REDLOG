import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import { queryActivityPage } from '../src/core/db/activity-queries'
import { parseQuery } from '../src/core/query/contract'
import { addExportEvent } from './helpers/export-fixtures'
import type { IpcContext } from '../src/main/ipc/types'

// C3.3a end to end in main: the plan, `deliver()`'s masking and the worker's
// writer, through the same two IPC calls the export dialog makes. A canary in
// the project's denylist sits in a prompt, a command and an output; the file
// must carry none of it, and the preview's redaction count must be the file's.

const CANARY = 'cnry-md-0001'
let dir: string
let handlers: Map<string, (_event: unknown, input?: any) => any>

// In scope, so `deliver` lets them out; a row with no target is asked about
// and withheld, which the last case uses.
const agent = (id: string, ts: number, sessionId: string, data: Record<string, unknown>, targetId: string | null = 'in.test') =>
  addExportEvent('events', id, ts, { agentType: 'agent', subtype: String(data.subtype), targetId,
    data: { _ingest: { target_via: targetId ? 'explicit' : 'none' }, agent: 'claude-code', session_id: sessionId, ...data } })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-session-md-'))
  initDB(dir)
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - in.test', '  excludeTargets: []', '  personalDomains: []',
    'redaction:', '  denylist:', `    - ${CANARY}`, ''].join('\n'))
  const project = { id: 'eng-1', name: 'session-md', path: dir, createdAt: 1, lastOpened: 1 }
  handlers = new Map()
  registerDataExportIpc({ handle: (name: string, fn: any) => handlers.set(name, fn) } as never,
    { getActiveProject: () => project, getMainWindow: () => null, getCurrentEngagementId: () => project.id } as IpcContext)
  getDB().transaction(() => {
    agent('u1', 1000, 'sess-1', { subtype: 'user_message', full: `use the key ${CANARY} on the host` })
    agent('k1', 1001, 'sess-1', { subtype: 'thinking', full: 'plan the scan' })
    agent('c1', 1002, 'sess-1', { subtype: 'tool_call', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: `curl -H 'k: ${CANARY}' http://in.test/` } })
    agent('r1', 1003, 'sess-1', { subtype: 'tool_result', tool_use_id: 'toolu_1', output: `ok ${CANARY}` })
    agent('a1', 1004, 'sess-1', { subtype: 'assistant_message', full: 'The host answered.' })
    // Another session: never in this file.
    agent('u2', 1005, 'sess-2', { subtype: 'user_message', full: 'other session words' })
  })()
})
afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

function sessionSubset() {
  const parsed = parseQuery('')
  if (!parsed.ok) throw new Error('query')
  return { kind: 'session', projectId: 'eng-1', anchorEventId: 'u1', snapshot: queryActivityPage({ projectId: 'eng-1', parsed: parsed.parsed }).snapshot }
}

async function exportMarkdown(transcriptMode: string) {
  const resolved = await handlers.get('data:resolveExportPlan')!({}, { format: 'markdown', subset: sessionSubset(), transcriptMode })
  expect(resolved.ok, JSON.stringify(resolved)).toBe(true)
  const executed = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
  expect(executed.ok, JSON.stringify(executed)).toBe(true)
  return { resolved, executed, text: fs.readFileSync(executed.artifactPath, 'utf8') }
}

it('writes the one session, masked as the preview said, in the reading asked for', async () => {
  const { resolved, executed, text } = await exportMarkdown('conversation')
  expect(path.extname(executed.artifactPath)).toBe('.md')
  expect(resolved.plan.request.transcriptMode).toBe('conversation')
  expect(text).not.toContain(CANARY)
  expect(text).toContain('[REDACTED:denylist]')
  expect(text).not.toContain('other session words')
  expect(text).not.toContain('plan the scan')
  expect(text).toContain('# `claude-code` session `sess-1`')
  expect(text).toContain('Reading: Conversation (thinking left out).')
  expect(text).toContain(`Export plan \`${resolved.plan.id}\``)
  expect(text).toContain('The host answered.')
  // Five rows delivered for the session; the conversation reading shows four.
  expect(text).toContain('4 of 5 delivered rows are shown in this reading.')
  const record = JSON.parse(text.slice(text.lastIndexOf('```json\n') + 8, text.lastIndexOf('\n```')))
  expect(record.delivered).toBe(5)
  // The count the preview showed is the count the file carries.
  expect(record.redacted).toBe(resolved.plan.counts.redacted)
  expect(record.redacted).toBeGreaterThan(0)
})

it('the reading changes the file and the plan, never the rows delivered', async () => {
  const commands = await exportMarkdown('commands')
  const full = await exportMarkdown('full')
  expect(commands.resolved.plan.fingerprint).not.toBe(full.resolved.plan.fingerprint)
  expect(commands.resolved.plan.counts.included).toBe(full.resolved.plan.counts.included)
  expect(commands.text).not.toContain('## User')
  expect(commands.text).toContain('### Tool call: `Bash`')
  expect(full.text).toContain('plan the scan')
  expect(full.text).toContain('5 of 5 delivered rows are shown in this reading.')
})

it('a withheld row stays out, and the file says how many and why', async () => {
  agent('w1', 1006, 'sess-1', { subtype: 'assistant_message', full: 'unanswered words' }, null)
  const { text } = await exportMarkdown('full')
  expect(text).not.toContain('unanswered words')
  expect(text).toContain('1 rows of this session were withheld and are not in this file (unanswered 1).')
})

it('refuses Markdown for anything but one session', async () => {
  const resolved = await handlers.get('data:resolveExportPlan')!({}, { format: 'markdown', subset: { kind: 'all' }, transcriptMode: 'full' })
  expect(resolved.ok).toBe(false)
})
