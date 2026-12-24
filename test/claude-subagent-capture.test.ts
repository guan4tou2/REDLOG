import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { stopAgentTailer } from '../src/main/services/agent-tailer'
import { claudeCodeAdapter } from '../optional-plugins/claude-code/adapter'
import {
  _sessionsForTest,
  registerSession,
  catchUpSession,
  registerAdapter,
  configureHost
} from '../src/main/services/tailer-host'
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { createOperator, generateToken } from '../src/core/db/operators'

// #15: a Claude Code subagent's rows record which session and which tool call
// started it. The fixtures in test/fixtures/claude-code-subagent are synthetic.
// They copy the shape of real transcripts (field names and where they sit),
// not their content.

const FIXTURES = path.join(__dirname, 'fixtures', 'claude-code-subagent')
const SID = '11111111-2222-4333-8444-555555555555'
const AID = 'a0f1e2d3c4b5a6978'
const OP = 'operator-1'

let scratch: string
let root: string

beforeEach(() => {
  configureHost({ enabled: false, enabledAgents: undefined, watchPathsByAgent: undefined, activationStarts: undefined })
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-capture-'))
  root = path.join(scratch, 'claude-projects')
  initDB(scratch)
  createOperator({ id: OP, name: 'Operator 1', token: generateToken() })
  claudeCodeAdapter.transcriptGlob = path.join(root, '**', '*.jsonl')
  registerAdapter(claudeCodeAdapter)
  configureHost({
    enabled: true, identity: { projectId: 'p1', engagementId: 'e1', operatorId: OP },
    idleFlushMs: 60_000, previewChars: 100, emitThinking: false
  })
})

afterEach(() => {
  stopAgentTailer()
  try { closeDB() } catch { /* ignore */ }
  try { fs.rmSync(scratch, { recursive: true, force: true }) } catch { /* ignore */ }
})

/** Copy one fixture file to the same relative path under the scratch root. */
function place(rel: string, projectDir = '-tmp-fixture-proj'): string {
  const dest = path.join(root, projectDir, rel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(path.join(FIXTURES, rel), dest)
  return dest
}

interface Row { id: string; data: string }
function turnRows(): Row[] {
  return getDB().prepare(
    `SELECT id, data FROM events WHERE agent_type = 'agent' AND transcript_uuid IS NOT NULL ORDER BY rowid`
  ).all() as Row[]
}
const parsed = (rows: Row[]): Array<Record<string, unknown>> => rows.map((r) => JSON.parse(r.data))
const byUuid = (rows: Row[]): Map<string, Record<string, unknown>> =>
  new Map(parsed(rows).map((d) => [String(d.transcript_uuid), d]))

/** The stored `data` text, byte for byte, with row ids replaced by their
 *  position and other per-run ids (`_ingest.event_id`) by a placeholder. */
function stableDataText(rows: Row[]): string {
  const pos = new Map(rows.map((r, i) => [r.id, `#${i}`]))
  return rows.map((r) => r.data.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => pos.get(m) ?? '#run')).join('\n')
}
const sha = (s: string | Buffer): string => crypto.createHash('sha256').update(s).digest('hex')

describe('existing transcripts are stored as before', () => {
  // The digests were taken from origin/main before this change, on the same
  // fixture. A transcript with no subagent fields must give the same parsed
  // turns, the same stored `data` bytes and the same sidecar bytes.
  it('a transcript without subagent fields gives the same rows and sidecar', () => {
    const src = place('legacy-session.jsonl')
    const raw = fs.readFileSync(src, 'utf-8').split('\n').filter(Boolean)
    expect(sha(JSON.stringify(raw.map((l) => claudeCodeAdapter.parseUnit(l, src))))).toBe(LEGACY_PARSED_SHA)

    registerSession('claude-code', src)
    const rows = turnRows()
    expect(rows.length).toBe(LEGACY_ROW_COUNT)
    expect(sha(stableDataText(rows))).toBe(LEGACY_DATA_SHA)
    const s = [...(_sessionsForTest().values())][0]
    expect(sha(fs.readFileSync(s.sidecarPath))).toBe(sha(fs.readFileSync(src)))
  })
})

const LEGACY_PARSED_SHA = 'ec973964a06c272001f8109f7f1a1a8a7b04db7825bae08d12f14b59650c603d'
const LEGACY_DATA_SHA = '337d94e6dcb17b941f5107a8c727d31b6bd89d64cfc28b35d8ce0d075c253270'
const LEGACY_ROW_COUNT = 12

const SUB_REL = `${SID}/subagents/agent-${AID}.jsonl`
const META_REL = `${SID}/subagents/agent-${AID}.meta.json`
const subagentRows = (): Array<Record<string, unknown>> => parsed(turnRows()).filter((d) => d.session_id === `agent-${AID}`)
const mainRows = (): Array<Record<string, unknown>> => parsed(turnRows()).filter((d) => d.session_id === SID)

describe('a subagent row records its parent session and spawning tool call', () => {
  it('parent session first, then the subagent file with its meta', () => {
    registerSession('claude-code', place(`${SID}.jsonl`))
    place(META_REL)
    registerSession('claude-code', place(SUB_REL))

    const subs = subagentRows()
    // prompt; the assistant line and its tool call; the user line and its tool result; reply
    expect(subs.length).toBe(6)
    for (const d of subs) {
      expect(d.is_sidechain).toBe(true)
      expect(d.agent_id).toBe(AID)
      expect(d.parent_session_id).toBe(SID)
      expect(d.parent_tool_use_id).toBe('toolu_spawn_1')
    }
    const main = mainRows()
    const spawnResult = main.find((d) => d.subtype === 'tool_result' && d.tool_use_id === 'toolu_spawn_1')
    expect(spawnResult?.spawned_agent_id).toBe(AID)
    expect(main.find((d) => d.subtype === 'tool_call')?.tool_use_id).toBe('toolu_spawn_1')
    // Main-session rows carry none of the subagent fields.
    for (const d of main) {
      expect(d.agent_id).toBeUndefined()
      expect(d.parent_session_id).toBeUndefined()
      expect(d.parent_tool_use_id).toBeUndefined()
    }
  })

  it('subagent file before its parent session line, meta written later', () => {
    const sub = place(SUB_REL)
    const lines = fs.readFileSync(sub, 'utf-8').split('\n').filter(Boolean)
    fs.writeFileSync(sub, lines.slice(0, 2).join('\n') + '\n')
    registerSession('claude-code', sub)
    let subs = subagentRows()
    expect(subs.length).toBeGreaterThan(0)
    for (const d of subs) {
      expect(d.parent_session_id).toBe(SID)
      expect(d.agent_id).toBe(AID)
      expect(d.parent_tool_use_id).toBeUndefined()
    }

    place(META_REL)
    fs.appendFileSync(sub, lines.slice(2).join('\n') + '\n')
    catchUpSession('claude-code', `agent-${AID}`)
    subs = subagentRows()
    const late = subs.filter((d) => d.transcript_uuid === 's-u2:tr0' || d.transcript_uuid === 's-a2')
    expect(late.length).toBe(2)
    for (const d of late) expect(d.parent_tool_use_id).toBe('toolu_spawn_1')

    // The parent session arrives last and still names the agent it started.
    registerSession('claude-code', place(`${SID}.jsonl`))
    expect(mainRows().find((d) => d.tool_use_id === 'toolu_spawn_1' && d.subtype === 'tool_result')?.spawned_agent_id).toBe(AID)
  })

  it('no meta file and no toolUseResult: rows keep the session link only', () => {
    const main = place(`${SID}.jsonl`)
    fs.writeFileSync(main, fs.readFileSync(main, 'utf-8').split('\n').filter(Boolean).map((l) => {
      const o = JSON.parse(l); delete o.toolUseResult; return JSON.stringify(o)
    }).join('\n') + '\n')
    registerSession('claude-code', main)
    registerSession('claude-code', place(SUB_REL))
    for (const d of subagentRows()) {
      expect(d.agent_id).toBe(AID)
      expect(d.parent_session_id).toBe(SID)
      expect(d.parent_tool_use_id).toBeUndefined()
    }
    for (const d of mainRows()) expect(d.spawned_agent_id).toBeUndefined()
  })

  it("the line's sessionId wins over the directory, which is the fallback", () => {
    const dir = path.join(root, '-tmp-fixture-proj', 'later-session', 'subagents')
    fs.mkdirSync(dir, { recursive: true })
    const withSid = path.join(dir, 'agent-a1111111111111111.jsonl')
    fs.writeFileSync(withSid, JSON.stringify({ type: 'user', uuid: 'x-u1', isSidechain: true, agentId: 'a1111111111111111', sessionId: 'first-session', cwd: '/tmp/fixture-proj', message: { role: 'user', content: 'hi' } }) + '\n')
    const noSid = path.join(dir, 'agent-a2222222222222222.jsonl')
    fs.writeFileSync(noSid, JSON.stringify({ type: 'user', uuid: 'y-u1', isSidechain: true, cwd: '/tmp/fixture-proj', message: { role: 'user', content: 'hi' } }) + '\n')
    registerSession('claude-code', withSid)
    registerSession('claude-code', noSid)
    const rows = byUuid(turnRows())
    expect(rows.get('x-u1')?.parent_session_id).toBe('first-session')
    expect(rows.get('y-u1')?.parent_session_id).toBe('later-session')
    // No agentId on the line: the file name gives it.
    expect(rows.get('y-u1')?.agent_id).toBe('a2222222222222222')
  })

  it('a forked subagent opens with fork-context-ref and that line is no schema drift', () => {
    const dir = path.join(root, '-tmp-fixture-proj', SID, 'subagents')
    fs.mkdirSync(dir, { recursive: true })
    const fork = path.join(dir, 'agent-a3333333333333333.jsonl')
    fs.writeFileSync(fork, [
      JSON.stringify({ type: 'fork-context-ref', agentId: 'a3333333333333333', parentSessionId: SID, parentLastUuid: 'm-a1', contextLength: 3 }),
      JSON.stringify({ type: 'user', uuid: 'f-u1', isSidechain: true, agentId: 'a3333333333333333', sessionId: SID, cwd: '/tmp/fixture-proj', message: { role: 'user', content: 'go' } })
    ].join('\n') + '\n')
    registerSession('claude-code', fork)
    const all = parsed(getDB().prepare(`SELECT id, data FROM events WHERE agent_type = 'agent'`).all() as Row[])
    expect(all.some((d) => d.subtype === 'transcript_schema_drift')).toBe(false)
    expect(byUuid(turnRows()).get('f-u1')?.parent_session_id).toBe(SID)
  })

  it('one line with two tool results does not guess which started the agent', () => {
    const t = claudeCodeAdapter.parseUnit(JSON.stringify({
      type: 'user', uuid: 'z-u1', toolUseResult: { agentId: AID, status: 'completed' },
      message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'toolu_a', content: 'a' },
        { type: 'tool_result', tool_use_id: 'toolu_b', content: 'b' }
      ] }
    }), path.join(root, 'p', `${SID}.jsonl`))
    const turns = Array.isArray(t) ? t : [t]
    expect(turns.filter((x) => x?.type === 'tool_result').length).toBe(2)
    expect(turns.some((x) => x?.spawnedAgentId)).toBe(false)
  })

  it('reopening the project does not store a subagent row twice', () => {
    place(META_REL)
    const sub = place(SUB_REL)
    registerSession('claude-code', sub)
    const before = turnRows().length
    stopAgentTailer()
    claudeCodeAdapter.transcriptGlob = path.join(root, '**', '*.jsonl')
    registerAdapter(claudeCodeAdapter)
    configureHost({ enabled: true, identity: { projectId: 'p1', engagementId: 'e1', operatorId: OP }, idleFlushMs: 60_000 })
    registerSession('claude-code', sub)
    expect(turnRows().length).toBe(before)
  })
})
