import { describe, expect, it } from 'vitest'
import {
  filterForMode, groupTranscript, orderEntries, parseTranscriptMode,
  type GroupableBlock, type TranscriptEntry
} from '../src/renderer/src/lib/transcriptTurns'

// #15: turns, sessions and subagents, and what each view mode keeps. Synthetic
// blocks in the shape TranscriptView builds from agent rows.

const S = (id: string, subagent = false) => ({ agent: 'claude-code', id, subagent })
const user = (id: string, ts: number, session = S('S1')): GroupableBlock => ({ id, ts, kind: 'agent-turn', turn: 'user', session })
const think = (id: string, ts: number, session = S('S1')): GroupableBlock => ({ id, ts, kind: 'agent-turn', turn: 'thinking', session })
const tool = (id: string, ts: number, session = S('S1')): GroupableBlock => ({ id, ts, kind: 'agent-tool', session })
const reply = (id: string, ts: number, session = S('S1')): GroupableBlock => ({ id, ts, kind: 'agent-turn', turn: 'assistant', session })
const shell = (id: string, ts: number): GroupableBlock => ({ id, ts, kind: 'shell' })

/** A compact picture of the tree: ids, `turn(...)` and `session:<id>(...)`. */
function shape(entries: TranscriptEntry<GroupableBlock>[]): string[] {
  // A tool call that started subagents reads `id[sub:...]`.
  const withSpawned = (b: GroupableBlock, spawned?: Record<string, TranscriptEntry<GroupableBlock>[]>): string =>
    spawned?.[b.id] ? `${b.id}[${shape(spawned[b.id]).join(' ')}]` : b.id
  return entries.map((e) => e.type === 'block' ? withSpawned(e.block, e.spawned)
    : e.type === 'turn' ? `turn(${e.blocks.map((b) => withSpawned(b, e.spawned)).join(' ')})`
    : `${e.session.subagent ? 'sub' : 'session'}:${e.session.id}(${shape(e.entries).join(' ')})`)
}

const oneTurn = [user('u1', 1), think('th1', 2), tool('c1', 3), tool('c2', 4), reply('a1', 5)]

describe('view mode filter', () => {
  it('hides thinking by default, keeps only commands in the commands mode, and everything in full', () => {
    expect(filterForMode(oneTurn, 'conversation').map((b) => b.id)).toEqual(['u1', 'c1', 'c2', 'a1'])
    expect(filterForMode([...oneTurn, shell('sh1', 6)], 'commands').map((b) => b.id)).toEqual(['c1', 'c2', 'sh1'])
    expect(filterForMode(oneTurn, 'full').map((b) => b.id)).toEqual(['u1', 'th1', 'c1', 'c2', 'a1'])
  })

  it('reads an unknown or missing stored mode as the default', () => {
    expect(parseTranscriptMode(null)).toBe('conversation')
    expect(parseTranscriptMode('lanes')).toBe('conversation')
    expect(parseTranscriptMode('commands')).toBe('commands')
    expect(parseTranscriptMode('full')).toBe('full')
  })
})

describe('turn grouping', () => {
  it('puts a prompt, its thinking, tool calls and reply in one turn, in that order', () => {
    expect(shape(groupTranscript(oneTurn, { turns: true }))).toEqual(['turn(u1 th1 c1 c2 a1)'])
  })

  it('starts a new turn at each prompt, and leaves rows before the first prompt outside any turn', () => {
    const blocks = [reply('a0', 0), user('u1', 1), tool('c1', 2), user('u2', 3), reply('a2', 4)]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual(['a0', 'turn(u1 c1)', 'turn(u2 a2)'])
  })

  it('does not form turns when asked not to (the commands mode)', () => {
    const cmds = filterForMode(oneTurn, 'commands')
    expect(shape(groupTranscript(cmds, { turns: false }))).toEqual(['c1', 'c2'])
  })

  it('newest first reverses the turns but a turn still reads top down', () => {
    const blocks = [user('u1', 1), reply('a1', 2), user('u2', 3), reply('a2', 4)]
    expect(shape(orderEntries(groupTranscript(blocks, { turns: true }), true))).toEqual(['turn(u2 a2)', 'turn(u1 a1)'])
  })
})

describe('session and subagent grouping', () => {
  it('draws no session heading when there is one session', () => {
    expect(groupTranscript(oneTurn, { turns: true }).every((e) => e.type !== 'session')).toBe(true)
  })

  it('separates interleaved sessions into one group each, ordered by first row', () => {
    const blocks = [
      user('a-u', 1, S('alpha')), user('b-u', 2, S('beta')), tool('a-c', 3, S('alpha')), reply('b-r', 4, S('beta')), shell('sh', 5)
    ]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual([
      'session:alpha(turn(a-u a-c))', 'session:beta(turn(b-u b-r))', 'sh'
    ])
  })

  it('keeps the same session id from two agents apart', () => {
    const codex = { agent: 'codex', id: 'S1', subagent: false }
    const groups = groupTranscript([user('cc', 1), user('cx', 2, codex)], { turns: true })
    expect(groups.map((g) => g.type === 'session' && g.session.agent)).toEqual(['claude-code', 'codex'])
  })

  it('nests a subagent under its parent session when its rows name that session', () => {
    const blocks = [
      user('u1', 1), tool('task', 2),
      user('su', 3, S('S1', true)), tool('sc', 4, S('S1', true)), reply('sr', 5, S('S1', true)),
      reply('a1', 6), user('u2', 7)
    ]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual([
      'session:S1(turn(u1 task a1) sub:S1(turn(su sc sr)) turn(u2))'
    ])
  })

  it('shows a subagent with its own session id at the top level, not under a guessed tool call', () => {
    const sub = S('agent-a1b2', true)
    const blocks = [user('u1', 1), tool('task', 2), user('su', 3, sub), reply('sr', 4, sub), reply('a1', 5)]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual([
      'session:S1(turn(u1 task a1))', 'sub:agent-a1b2(turn(su sr))'
    ])
  })

  it('newest first reverses sessions and the entries inside each', () => {
    const blocks = [user('a1', 1, S('alpha')), user('a2', 2, S('alpha')), user('b1', 3, S('beta'))]
    expect(shape(orderEntries(groupTranscript(blocks, { turns: true }), true))).toEqual([
      'session:beta(turn(b1))', 'session:alpha(turn(a2) turn(a1))'
    ])
  })
})

describe('a subagent under the tool call that started it', () => {
  // The fields are those the Claude Code tailer stores on a subagent's rows
  // (`agent_id`, `parent_session_id`, `parent_tool_use_id`) and on the tool
  // result of the call that started it (`spawned_agent_id`).
  const sub = (link: { parentToolUseId?: string; parentSessionId?: string } = {}) =>
    ({ agent: 'claude-code', id: 'agent-a1', subagent: true, agentId: 'a1', ...link })
  const spawn = (id: string, ts: number, toolUseId: string, spawnedAgentId?: string, session = S('S1')): GroupableBlock =>
    ({ id, ts, kind: 'agent-tool', session, toolUseId, ...(spawnedAgentId ? { spawnedAgentId } : {}) })

  it('nests the subagent under the tool call its rows name', () => {
    const s = sub({ parentToolUseId: 'toolu_1', parentSessionId: 'S1' })
    const blocks = [user('u1', 1), spawn('task', 2, 'toolu_1'), user('su', 3, s), reply('sr', 4, s), reply('a1', 5), user('u2', 6)]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual([
      'session:S1(turn(u1 task[sub:agent-a1(turn(su sr))] a1) turn(u2))'
    ])
  })

  it("uses the tool result's agent id when the rows do not name the tool call", () => {
    const s = sub({ parentSessionId: 'S1' })
    const blocks = [user('u1', 1), spawn('task', 2, 'toolu_1', 'a1'), user('su', 3, s), reply('a1', 5)]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual([
      'session:S1(turn(u1 task[sub:agent-a1(turn(su))] a1))'
    ])
  })

  it('takes the link from a later row when the first rows lack it', () => {
    const early = sub({ parentSessionId: 'S1' })
    const late = sub({ parentSessionId: 'S1', parentToolUseId: 'toolu_1' })
    const blocks = [user('u1', 1), spawn('task', 2, 'toolu_1'), user('su', 3, early), reply('sr', 4, late)]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual([
      'session:S1(turn(u1 task[sub:agent-a1(turn(su sr))]))'
    ])
  })

  it('nests in the commands mode too, where there are no turns', () => {
    const s = sub({ parentToolUseId: 'toolu_1' })
    const blocks = [spawn('task', 2, 'toolu_1'), tool('sc', 3, s), tool('c2', 4)]
    expect(shape(groupTranscript(blocks, { turns: false }))).toEqual([
      'session:S1(task[sub:agent-a1(sc)] c2)'
    ])
  })

  it('nests a subagent started by another subagent under that one\'s tool call', () => {
    const outer = sub({ parentToolUseId: 'toolu_1' })
    const inner = { agent: 'claude-code', id: 'agent-b2', subagent: true, agentId: 'b2', parentToolUseId: 'toolu_2' }
    const blocks = [user('u1', 1), spawn('task', 2, 'toolu_1'), user('su', 3, outer), spawn('task2', 4, 'toolu_2', undefined, outer), user('iu', 5, inner)]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual([
      'session:S1(turn(u1 task[sub:agent-a1(turn(su task2[sub:agent-b2(turn(iu))]))]))'
    ])
  })

  it('without a link, falls back to the parent session the rows name', () => {
    const s = sub({ parentSessionId: 'S1' })
    const blocks = [user('u1', 1), spawn('task', 2, 'toolu_1'), user('su', 3, s), reply('a1', 4)]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual([
      'session:S1(turn(u1 task a1) sub:agent-a1(turn(su)))'
    ])
  })

  it('without the tool call loaded, falls back the same way', () => {
    const s = sub({ parentToolUseId: 'toolu_gone', parentSessionId: 'S1' })
    const blocks = [user('u1', 1), reply('a1', 2), user('su', 3, s)]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual([
      'session:S1(turn(u1 a1) sub:agent-a1(turn(su)))'
    ])
  })

  it('does not follow links that loop', () => {
    const a = { agent: 'claude-code', id: 'agent-a', subagent: true, agentId: 'a', parentToolUseId: 'toolu_b' }
    const b = { agent: 'claude-code', id: 'agent-b', subagent: true, agentId: 'b', parentToolUseId: 'toolu_a' }
    const blocks = [spawn('ta', 1, 'toolu_a', undefined, a), spawn('tb', 2, 'toolu_b', undefined, b)]
    expect(shape(groupTranscript(blocks, { turns: true }))).toEqual(['sub:agent-a(ta)', 'sub:agent-b(tb)'])
  })

  it('newest first puts the subagent under its tool call newest first inside', () => {
    const s = sub({ parentToolUseId: 'toolu_1' })
    const blocks = [user('u1', 1), spawn('task', 2, 'toolu_1'), user('su', 3, s), reply('sr', 4, s), user('su2', 5, s)]
    expect(shape(orderEntries(groupTranscript(blocks, { turns: true }), true))).toEqual([
      'session:S1(turn(u1 task[sub:agent-a1(turn(su2) turn(su sr))]))'
    ])
  })
})
