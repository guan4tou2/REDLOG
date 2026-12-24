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
  return entries.map((e) => e.type === 'block' ? e.block.id
    : e.type === 'turn' ? `turn(${e.blocks.map((b) => b.id).join(' ')})`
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
