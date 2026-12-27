// #15: which captured rows name an AI tool call. The link is the three
// identifiers a RedLog producer recorded in `agent_cause`
// (hooks/shell-common.sh), and nothing else: a row with the same command, or
// at the same moment, is not evidence; an agent row is never evidence for
// itself; another session's call with the same id is not this one.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import os from 'os'
import path from 'path'

let initDB: typeof import('../src/core/db').initDB
let closeDB: typeof import('../src/core/db').closeDB
let insertEvent: typeof import('../src/core/db/event-write').insertEvent
let fetchToolCauseEvidence: typeof import('../src/core/db/event-queries').fetchToolCauseEvidence
let fetchToolTargets: typeof import('../src/core/db/event-queries').fetchToolTargets
let available = false

if (requires('better-sqlite3').ok) {
  const db = await import('../src/core/db')
  const write = await import('../src/core/db/event-write')
  const queries = await import('../src/core/db/event-queries')
  initDB = db.initDB
  closeDB = db.closeDB
  insertEvent = write.insertEvent
  fetchToolCauseEvidence = queries.fetchToolCauseEvidence
  fetchToolTargets = queries.fetchToolTargets
  available = true
}

const describeDB = available ? describe : describe.skip
let dir: string
const S = '0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'
const ids = { operatorId: 'op', engagementId: 'project' }
const cause = (tool: string, session = S, agent = 'claude-code') => ({ agent_cause: { agent, session_id: session, tool_use_id: tool } })

describeDB('captured evidence for an AI tool call', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tool-cause-'))
    initDB(dir)
  })
  afterEach(() => {
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('finds the shell rows that name the call, with their command', () => {
    insertEvent('agent', { subtype: 'tool_call', agent: 'claude-code', session_id: S, tool_use_id: 'toolu_A', tool_name: 'Bash', tool_input: { command: 'nmap -sV 10.0.0.5' } }, ids)
    const start = insertEvent('shell', { subtype: 'command_start', command: 'nmap -sV 10.0.0.5', command_id: 'c1', ...cause('toolu_A') }, ids)!
    const end = insertEvent('shell', { subtype: 'command_end', command: 'nmap -sV 10.0.0.5', command_id: 'c1', exit_code: 0, ...cause('toolu_A') }, ids)!
    const found = fetchToolCauseEvidence([{ toolUseId: 'toolu_A', sessionIds: [S], ts: Date.now() }])
    expect(found.map((e) => e.eventId).sort()).toEqual([start.id, end.id].sort())
    expect(found[0]).toMatchObject({ toolUseId: 'toolu_A', agentType: 'shell', command: 'nmap -sV 10.0.0.5' })
    // Identifiers, the run and the captured command only: no output, and nothing of the transcript.
    for (const e of found) expect(Object.keys(e).sort()).toEqual(['agentType', 'command', 'commandId', 'eventId', 'subtype', 'timestamp', 'toolUseId'])
    // Both rows of the run say which run they are: the Transcript shows one line for it.
    expect(new Set(found.map((e) => e.commandId))).toEqual(new Set(['c1']))
  })

  it('is not fooled by the same command, by an agent row, by another session or by another agent', () => {
    insertEvent('shell', { subtype: 'command_start', command: 'nmap -sV 10.0.0.5', command_id: 'c2' }, ids)
    insertEvent('agent', { subtype: 'tool_result', agent: 'claude-code', session_id: S, tool_use_id: 'toolu_A', output: 'x', ...cause('toolu_A') }, ids)
    insertEvent('shell', { subtype: 'command_start', command: 'id', command_id: 'c3', ...cause('toolu_A', 'another-session') }, ids)
    insertEvent('shell', { subtype: 'command_start', command: 'id', command_id: 'c4', ...cause('toolu_A', S, 'other-agent') }, ids)
    expect(fetchToolCauseEvidence([{ toolUseId: 'toolu_A', sessionIds: [S], ts: Date.now() }])).toEqual([])
  })

  it('reads a subagent call under its parent session too', () => {
    const row = insertEvent('shell', { subtype: 'command_start', command: 'id', command_id: 'c5', ...cause('toolu_B', 'parent') }, ids)!
    expect(fetchToolCauseEvidence([{ toolUseId: 'toolu_B', sessionIds: ['agent-1', 'parent'], ts: Date.now() }]).map((e) => e.eventId)).toEqual([row.id])
  })

  it('searches only near the calls, so a page does not read the whole project', () => {
    const row = insertEvent('shell', { subtype: 'command_end', command: 'id', command_id: 'c6', exit_code: 0, ...cause('toolu_C') }, ids)!
    const at = row.timestamp
    expect(fetchToolCauseEvidence([{ toolUseId: 'toolu_C', sessionIds: [S], ts: at - 60_000 }]).map((e) => e.eventId)).toEqual([row.id])
    // A command ending more than six hours after its call is not looked for: reported only, never someone else's.
    expect(fetchToolCauseEvidence([{ toolUseId: 'toolu_C', sessionIds: [S], ts: at - 7 * 3600_000 }])).toEqual([])
    expect(() => fetchToolCauseEvidence([{ toolUseId: 'toolu_C', sessionIds: [S], ts: Number.NaN }])).toThrow(/Invalid/)
  })

  it('answers for a whole page at once, and refuses a key that is not an identifier', () => {
    expect(fetchToolCauseEvidence([])).toEqual([])
    expect(() => fetchToolCauseEvidence([{ toolUseId: "x' OR 1=1", sessionIds: [S], ts: Date.now() }])).toThrow(/Invalid/)
    expect(() => fetchToolCauseEvidence([{ toolUseId: 'toolu_A', sessionIds: ['../x'], ts: Date.now() }])).toThrow(/Invalid/)
  })

  it('carries a captured row\'s own target', () => {
    insertEvent('shell', { subtype: 'command_end', command: 'curl http://10.0.0.7/', command_id: 'c7', exit_code: 0, ...cause('toolu_D') }, { ...ids, targetId: '10.0.0.7' })
    expect(fetchToolCauseEvidence([{ toolUseId: 'toolu_D', sessionIds: [S], ts: Date.now() }])[0]).toMatchObject({ target: '10.0.0.7', commandId: 'c7' })
  })
})

// #15: the host each AI tool call aims at, for the Transcript's target filter.
// Read as the tailer reads it for the scope warning (agent-tool-target.ts).
describeDB('the target of an AI tool call', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tool-target-'))
    initDB(dir)
  })
  afterEach(() => {
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('reads the host from a command or a URL, and nothing from a file path or a non-agent row', () => {
    const call = (input: Record<string, unknown>, tool = 'Bash') => insertEvent('agent', { subtype: 'tool_call', agent: 'claude-code', session_id: S, tool_use_id: `t${Math.random()}`, tool_name: tool, tool_input: input }, ids)!.id
    const curl = call({ command: 'curl -s http://10.0.0.9/admin' })
    const fetch = call({ url: 'https://App.Example.com/login', prompt: 'p' }, 'WebFetch')
    const read = call({ file_path: '/etc/hosts' }, 'Read')
    const shell = insertEvent('shell', { subtype: 'command_start', command: 'curl http://10.0.0.8/', command_id: 'c9' }, ids)!.id
    const got = new Map(fetchToolTargets([curl, fetch, read, shell, 'missing']).map((r) => [r.eventId, r.target]))
    expect(got.get(curl)).toBe('10.0.0.9')
    expect(got.get(fetch)?.toLowerCase()).toBe('app.example.com')
    expect(got.has(read)).toBe(false)
    expect(got.has(shell)).toBe(false)
  })

  it('refuses an ask it would not bound', () => {
    expect(fetchToolTargets([])).toEqual([])
    expect(() => fetchToolTargets(Array.from({ length: 2001 }, (_, i) => `e${i}`))).toThrow(/Invalid/)
    expect(() => fetchToolTargets([7 as unknown as string])).toThrow(/Invalid/)
  })
})
