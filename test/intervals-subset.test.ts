import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { intervalProjection } from '../src/core/projections/intervals'
import { INTERVALS, STATES } from '../src/core/kinds/intervals'

vi.mock('../src/core/db', () => {
  throw new Error('Interval rebuild must never load the project database')
})

type Row = Parameters<typeof intervalProjection.apply>[1] extends Iterable<infer T> ? T : never

function event(id: string, timestamp: number, kind: string, data: Row['data'] = {}, sessionId = 'capture'): Row {
  const [agentType, subtype] = kind.split(':')
  return { id, timestamp, agentType, data: { subtype, ...data }, engagementId: 'engagement', sessionId }
}

const shell = { terminalId: 'pane', command_id: 'cmd', command: 'date', pid: 42 }

function rebuild(...slices: Array<Iterable<Row>>) {
  const db = new Database(':memory:')
  try {
    intervalProjection.createSchema(db)
    for (const slice of slices) intervalProjection.apply(db, slice)
    return [...intervalProjection.read(db)]
  } finally { db.close() }
}

describe('ordered interval projection (Spec 074 FR-049)', () => {
  it('produces identical intervals after a rebuild or arbitrarily sliced application', () => {
    const rows = [
      event('project-open', 1, 'system:session_start'),
      event('terminal-open', 2, 'shell:session_start', shell),
      event('command-open', 3, 'shell:command_start', shell),
      event('pause', 4, 'system:recording_paused'),
      event('resume', 5, 'system:recording_resumed'),
      event('command-end', 6, 'shell:command_end', { ...shell, _causes: ['command-open'] }),
      event('terminal-end', 7, 'shell:session_end', shell),
      event('project-end', 8, 'system:project_closed')
    ]
    const full = rebuild(rows)
    expect(full).toEqual(rebuild(rows.slice(0, 3), [], rows.slice(3, 6), rows.slice(6)))
    expect(full.map(row => [row.interval, row.start_id, row.end_id, row.end_basis])).toEqual([
      ['project-open', 'project-open', 'project-end', 'observed'],
      ['terminal-session', 'terminal-open', 'terminal-end', 'observed'],
      ['command', 'command-open', 'command-end', 'observed'],
      ['recording-paused', 'pause', 'resume', 'observed']
    ])
  })

  it('can rebuild a delivery without opening the project or inventing excluded endpoints', () => {
    const rows = [
      event('delivered-start', 18, 'shell:command_start', { ...shell, command_id: 'delivered' }),
      event('delivered-end', 19, 'shell:command_end', { ...shell, _causes: ['withheld-start'] }),
      event('delivered-resume', 20, 'system:recording_resumed')
    ]
    const intervals = rebuild(rows)
    expect(intervals).toEqual([
      { interval: 'command', key: 'terminal:pane', start_id: null, start_ts: null, end_id: 'delivered-end', end_ts: 19, end_basis: 'observed', value: null },
      { interval: 'recording-paused', key: 'global', start_id: null, start_ts: null, end_id: 'delivered-resume', end_ts: 20, end_basis: 'observed', value: null },
      { interval: 'command', key: 'terminal:pane', start_id: 'delivered-start', start_ts: 18, end_id: null, end_ts: null, end_basis: 'open', value: null }
    ])
    expect(JSON.stringify(intervals)).not.toContain('withheld-start')
  })

  it('respects explicit links, capture namespaces and recorded terminal identity', () => {
    const one = event('preferred', 1, 'shell:command_start', { ...shell, _ingest: { terminal: 'saved' } })
    const another = event('later', 2, 'shell:command_start', { ...shell, _ingest: { terminal: 'saved' } })
    const otherCapture = event('other-capture', 3, 'shell:command_end', { ...shell, _causes: ['later'] }, 'unrelated')
    const observed = event('end', 4, 'shell:command_end', { ...shell, _causes: ['context-event', 'preferred'] })
    const intervals = rebuild([one, another, otherCapture, observed])
    expect(intervals).toEqual([
      expect.objectContaining({ start_id: null, end_id: 'other-capture' }),
      expect.objectContaining({ key: 'terminal:saved', start_id: 'preferred', end_id: 'end' }),
      expect.objectContaining({ key: 'terminal:saved', start_id: 'later', end_id: null, end_basis: 'open' })
    ])
  })

  it('pairs older commands by terminal, pid and command without exposing the pairing tuple', () => {
    const data = { terminal_id: 'old-pane', pid: 9, command: 'local note' }
    const intervals = rebuild([event('start', 1, 'shell:command_start', data), event('finish', 2, 'shell:command_end', data)])
    expect(intervals).toEqual([expect.objectContaining({ key: 'terminal:old-pane', start_id: 'start', end_id: 'finish' })])
    expect(JSON.stringify(intervals)).not.toContain(data.command)
  })

  it('closes only its own terminal or AI session on a recorded superseding event', () => {
    const ai = { agent: 'codex', session_id: 'ai-one', tool_use_id: 'tool-one' }
    const rows = [
      event('left', 1, 'shell:command_start', shell),
      event('right', 2, 'shell:command_start', { ...shell, terminalId: 'other' }),
      event('tool', 3, 'agent:tool_call', ai),
      event('other-tool', 4, 'agent:tool_call', { ...ai, session_id: 'ai-two' }),
      event('terminal-end', 5, 'shell:session_end', shell),
      event('ai-end', 6, 'agent:session_end', ai)
    ]
    const byStart = new Map(rebuild(rows).map(row => [row.start_id, row]))
    expect(byStart.get('left')).toMatchObject({ end_id: 'terminal-end', end_basis: 'superseded' })
    expect(byStart.get('right')).toMatchObject({ end_id: null, end_basis: 'open' })
    expect(byStart.get('tool')).toMatchObject({ end_id: 'ai-end', end_basis: 'superseded' })
    expect(byStart.get('other-tool')).toMatchObject({ end_id: null, end_basis: 'open' })
  })

  it('pairs tool results by tool-use id even when the transcript parent is a different turn', () => {
    const ai = { agent: 'claude-code', session_id: 'ai-one' }
    const rows = [
      event('first', 1, 'agent:tool_call', { ...ai, tool_use_id: 'tool-one' }),
      event('second', 2, 'agent:tool_call', { ...ai, tool_use_id: 'tool-two' }),
      event('result', 3, 'agent:tool_result', { ...ai, tool_use_id: 'tool-two', _causes: ['first'] })
    ]
    expect(rebuild(rows)).toEqual([
      expect.objectContaining({ interval: 'agent-tool', start_id: 'first', end_id: null }),
      expect.objectContaining({ interval: 'agent-tool', start_id: 'second', end_id: 'result' })
    ])
  })

  it('uses recorded gap ranges and transitions, including null state values', () => {
    const intervals = rebuild([
      event('gap', 10, 'scanner:capture_gap', { gap_started_at: 2, gap_ended_at: 9 }),
      event('bad-gap', 11, 'system:capture_gap', { gap_started_at: 10, gap_ended_at: 4 }),
      event('target-a', 12, 'system:active_target_changed', { active_target: 'kept.example' }),
      event('target-cleared', 13, 'system:active_target_changed', { active_target: null }),
      event('old-open', 14, 'system:session_start'),
      event('new-open', 15, 'system:session_start', {}, 'new')
    ])
    expect(intervals).toEqual([
      expect.objectContaining({ interval: 'capture-gap', start_id: 'gap', start_ts: 2, end_id: 'gap', end_ts: 9, end_basis: 'data-range' }),
      expect.objectContaining({ interval: 'active-target', value: 'kept.example', end_id: 'target-cleared', end_basis: 'superseded' }),
      expect.objectContaining({ interval: 'active-target', value: null, end_id: null }),
      expect.objectContaining({ interval: 'project-open', start_id: 'old-open', end_id: 'new-open', value: 'unknown' }),
      expect.objectContaining({ interval: 'project-open', start_id: 'new-open', end_id: null })
    ])
  })

  it('preserves a recorded command boundary when delivery excludes its start', () => {
    const rows = [event('kept-boundary', 14, 'shell:command_boundary', { ...shell, _causes: ['outside'] })]
    expect(rebuild(rows)).toEqual([
      { interval: 'command', key: 'terminal:pane', start_id: null, start_ts: null, end_id: 'kept-boundary', end_ts: 14, end_basis: 'superseded', value: null }
    ])
  })

  it('reads pause causes and staircase values from the fields the writers record', () => {
    const intervals = rebuild([
      event('operator-pause', 1, 'system:recording_paused', { source: 'api' }),
      event('pane-pause', 2, 'shell:capture_stopped', { ...shell, reason: 'operator' }),
      event('ip', 3, 'system:ip_verdict', { ip_verdict_kind: 'vpn' }),
      event('proxy', 4, 'system:http_proxy_started', { state: 'running' }),
      event('airgap', 5, 'system:opsec_airgap', { enabled: false }),
      event('opsec', 6, 'system:opsec_state_changed', { current: 'protected' })
    ])
    expect(intervals.map(({ interval, value }) => [interval, value])).toEqual([
      ['recording-paused', 'api'], ['terminal-paused', 'operator'], ['ip', 'vpn'],
      ['proxy', 'running'], ['opsec', false], ['opsec', 'protected']
    ])
  })

  it('uses the explicit C2 state to distinguish both edges of one event kind', () => {
    const data = { framework: 'generic', session: 'capture-session', via: 'relay.example' }
    const intervals = rebuild([
      event('open', 1, 'scanner:c2_pivot', { ...data, state: 'open' }),
      event('other', 2, 'scanner:c2_pivot', { ...data, state: 'unknown' }),
      event('closed', 3, 'scanner:c2_pivot', { ...data, state: 'closed' })
    ])
    expect(intervals).toEqual([expect.objectContaining({ interval: 'c2-pivot', start_id: 'open', end_id: 'closed' })])
  })

  it('leaves a failed slice unapplied so the caller can retry from the same cursor', () => {
    const db = new Database(':memory:')
    const row = event('start', 1, 'shell:command_start', shell)
    function* interrupted() {
      yield row
      throw new Error('interrupted slice')
    }
    try {
      intervalProjection.createSchema(db)
      expect(() => intervalProjection.apply(db, interrupted())).toThrow('interrupted slice')
      expect([...intervalProjection.read(db)]).toEqual([])
      intervalProjection.apply(db, [row])
      expect([...intervalProjection.read(db)]).toHaveLength(1)
    } finally { db.close() }
  })

  it('has distinct ids across the interval and state declarations', () => {
    const ids = [...INTERVALS, ...STATES].map(def => def.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
