// Spec 077 T024 — `resolveMarks` and `deliveryOf` together: what a mark does to
// a whole operation, in the words of User Story 3.
//
// `state.test.ts` is the other half: one row, one cell of FR-004's order. This
// file is the operation — a command with its output, an HTTP exchange, a
// WebSocket connection, a tool call — and the marks that touch it. Every row is
// hand-built with the field names the producers really write, except the last
// block, which is rows the pipeline really stored.
//
// Not here, and whose it is:
//   - exclusion rules, T033: "a rule that matches one row withholds the
//     operation", "a rule does not override a `deliver` mark in effect on one
//     row". `DeliveryState` has `rule` and `rule-scope-conflict` for them and
//     nothing in this slice produces either.
//   - the property test, T002: it waits for a dependency.
//   - question groups, T031.
//   - HAR and body references of scenario 5, T013: this file has the rows and
//     their states, not the bytes.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deliveryOf, resolveMarks,
  type DeliveryContext, type DeliveryRow, type DeliveryState, type MarkEffect
} from '../../src/core/delivery/state'
import { parseMark, type MarkDecision, type MarkReason, type ParsedMark, type Selector } from '../../src/core/delivery/selectors'
import type { ScopePolicy } from '../../src/core/scope-evaluator'
import { interceptHttp, openRuntime, storedRows, type Item, type StoredRow } from '../helpers/ingest-delivery'
import { requires } from '../helpers/requires'
import { loadConfig, snapshotScope } from '../../src/core/config'

vi.mock('electron', () => ({
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') },
  dialog: { showOpenDialog: vi.fn() }
}))

const sqlite = requires('better-sqlite3')

const ENG = 'eng-1'
const CAP = 'cap-1'
const T0 = Date.UTC(2026, 11, 4, 9, 0, 0)
const IN = '10.0.0.5'
const OUTSIDE = '10.9.9.9'
const SCOPED: ScopePolicy = { targets: [IN], excludeTargets: [] }

interface RowInit {
  id: string
  agentType?: string
  targetId?: string | null
  via?: string
  producer?: string
  data?: Record<string, unknown>
  timestamp?: number
  sessionId?: string
}

/** A row as the pipeline stores one, with the `_ingest` stamp
 *  `db/event-write.ts` writes. */
const row = ({
  id, agentType = 'shell', targetId = null, via = targetId ? 'extracted' : 'none',
  producer = 'in-process', data = {}, timestamp = T0, sessionId = CAP
}: RowInit): DeliveryRow => ({
  id, timestamp, engagementId: ENG, sessionId, agentType, targetId,
  data: { ...data, _ingest: { producer, target_via: via } }
})

/** A shell row. `command_start` unless `data` says otherwise. */
const shellRow = (id: string, targetId: string | null = IN, data: Record<string, unknown> = {}): DeliveryRow =>
  row({ id, agentType: 'shell', targetId, data: { subtype: 'command_start', command: 'nmap -sV', command_id: 'c1', shell: 'zsh', terminalId: 't1', ...data } })

/** A `command_output` chunk: no `terminalId`, no command text
 *  (`hooks/redlog-relay.py` `_payload`). */
const outputRow = (id: string, commandId = 'c1', seq = 1, timestamp = T0 + 100): DeliveryRow =>
  row({ id, agentType: 'shell', targetId: null, data: { subtype: 'command_output', command_id: commandId, streamed: true, seq, stdout: 'open 22\n' }, timestamp })

/** An HTTP row of the capture proxy. */
const httpRow = (id: string, subtype: string, flowId: string | undefined, targetId: string | null = IN, timestamp = T0): DeliveryRow =>
  row({ id, agentType: 'scanner', targetId, data: { subtype, ...(flowId === undefined ? {} : { flow_id: flowId }) }, timestamp })

/** An AI tool row. `conversation` is `data.session_id`, the AI session the
 *  `tool_use_id` is unique within; `sessionId` is the capture session. */
const toolRow = (id: string, subtype: string, toolUseId: string | undefined, targetId: string | null = IN, sessionId = CAP, timestamp = T0, conversation = 'conv-1'): DeliveryRow =>
  row({ id, agentType: 'agent', targetId, sessionId, data: { subtype, ...(toolUseId === undefined ? {} : { tool_use_id: toolUseId }), session_id: conversation, agent: 'claude-code' }, timestamp })

/** A derived row: a companion the pipeline made from another row. `socks_up` is
 *  the subtype an earlier ingest wrote for `ssh -D`, a legacy `pivot` row; the
 *  tunnel reader now used (`tunnel-command.ts`, `tunnelsInCommand`) writes none. */
const derivedRow = (id: string, causeId: string, targetId: string | null = IN, timestamp = T0 + 200): DeliveryRow =>
  row({ id, agentType: 'pivot', targetId, producer: 'derived', via: targetId ? 'command' : 'none', data: { subtype: 'socks_up', _causes: [causeId] }, timestamp })

/** A marker row. */
const markerRow = (id: string, targetId: string | null = null): DeliveryRow =>
  row({ id, agentType: 'marker', targetId, via: targetId ? 'explicit' : 'none', data: { subtype: 'marker' } })

/** A `system:*` row. */
const systemRow = (id: string, subtype: string, targetId: string | null = null): DeliveryRow =>
  row({ id, agentType: 'system', targetId, via: targetId ? 'explicit' : 'none', data: { subtype } })

/** A mark as the loader hands it over. */
const mark = (order: number, decision: MarkDecision, reason: MarkReason, selector: Selector): ParsedMark =>
  parseMark({ v: 1, decision, reason, selector }, order)

const ids = (order: number, decision: MarkDecision, reason: MarkReason, ...named: string[]): ParsedMark =>
  mark(order, decision, reason, { t: 'ids', ids: named })

const terminal = (order: number, decision: MarkDecision, reason: MarkReason, terminalId: string, from: number, to: number | null): ParsedMark =>
  mark(order, decision, reason, { t: 'terminal', terminalId, from, to })

const hostMark = (order: number, decision: MarkDecision, reason: MarkReason, from: number, to: number | null): ParsedMark =>
  mark(order, decision, reason, { t: 'host', hostSaltedSha256: 'a'.repeat(64), from, to })

interface CtxOptions {
  scope?: ScopePolicy
  includeOutOfScope?: boolean
  cleared?: readonly string[]
  marks?: readonly ParsedMark[]
  sourceOf?: (id: string) => DeliveryRow | undefined
}

/** A context over `rows`, with `sourceOf` reading the same array. */
const context = (rows: readonly DeliveryRow[], o: CtxOptions = {}): DeliveryContext => {
  const byId = new Map(rows.map((r) => [r.id, r]))
  return {
    scope: o.scope ?? SCOPED,
    includeOutOfScope: o.includeOutOfScope ?? false,
    isCleared: (id) => (o.cleared ?? []).includes(id),
    marks: resolveMarks(o.marks ?? [], rows),
    sourceOf: o.sourceOf ?? ((id) => byId.get(id))
  }
}

/** Every row's state, by id. */
const states = (rows: readonly DeliveryRow[], o: CtxOptions = {}): Record<string, DeliveryState> => {
  const ctx = context(rows, o)
  return Object.fromEntries(rows.map((r) => [r.id, deliveryOf(r, ctx)]))
}

/** Every row's mark effect, by id. */
const effects = (rows: readonly DeliveryRow[], marks: readonly ParsedMark[]): Record<string, MarkEffect> => {
  const resolution = resolveMarks(marks, rows)
  return Object.fromEntries(rows.map((r) => [r.id, resolution.effectOn(r)]))
}

const deliver = (reason: 'in-scope' | 'answer' | 'rule' | 'included-this-export'): DeliveryState => ({ state: 'deliver', reason })
const withhold = (reason: 'operator-excluded' | 'out-of-scope' | 'cleared'): DeliveryState => ({ state: 'withhold', reason })
const ask = (reason: 'undetermined' | 'rule-scope-conflict' = 'undetermined'): DeliveryState => ({ state: 'ask', reason })

const EXCLUDED = withhold('operator-excluded')

/** Freeze an object and everything under it, so a write anywhere throws. */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner)
  return value
}

// ── US3 scenario 3: a command ──────────────────────────────────────────────

describe('US3 scenario 3: a command is one operation', () => {
  /** One command: start, end, two output chunks, a companion, and a second
   *  command in the same terminal. */
  const rows = (): DeliveryRow[] => [
    shellRow('s1', IN, { command_id: 'c1' }),
    shellRow('s2', IN, { command_id: 'c1', subtype: 'command_end', exit_code: 0 }),
    outputRow('o1', 'c1', 1),
    outputRow('o2', 'c1', 2),
    derivedRow('d1', 's1'),
    shellRow('other', IN, { command_id: 'c2', command: 'ls' })
  ]

  it('marking `command_end` only withholds the whole command', () => {
    const r = rows()
    expect(states(r, { marks: [ids(1, 'withhold', 'operator-excluded', 's2')] })).toEqual({
      s1: EXCLUDED, s2: EXCLUDED, o1: EXCLUDED, o2: EXCLUDED, d1: EXCLUDED,
      other: deliver('in-scope')
    })
  })

  it('marking `command_start` only withholds the whole command', () => {
    const r = rows()
    expect(states(r, { marks: [ids(1, 'withhold', 'operator-excluded', 's1')] })).toEqual({
      s1: EXCLUDED, s2: EXCLUDED, o1: EXCLUDED, o2: EXCLUDED, d1: EXCLUDED,
      other: deliver('in-scope')
    })
  })

  it('marking an output chunk withholds the whole command', () => {
    const r = rows()
    expect(states(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'o2')] })).toEqual({
      s1: EXCLUDED, s2: EXCLUDED, o1: EXCLUDED, o2: EXCLUDED, d1: EXCLUDED,
      other: deliver('in-scope')
    })
  })

  it('the command’s own rows are the ones the mark covers, and the companion is not', () => {
    const r = rows()
    expect(effects(r, [ids(1, 'withhold', 'operator-excluded', 's1')])).toEqual({
      s1: 'withhold', s2: 'withhold', o1: 'withhold', o2: 'withhold', d1: 'none', other: 'none'
    })
  })
})

// ── US3 scenario 5: an HTTP exchange ───────────────────────────────────────

describe('US3 scenario 5: an HTTP exchange is one operation', () => {
  const rows = (): DeliveryRow[] => [
    httpRow('q1', 'http_request_start', 'f1'),
    httpRow('r1', 'http_response', 'f1'),
    httpRow('c1', 'http_response_chunk', 'f1', IN, T0 + 10),
    httpRow('e1', 'http_error', 'f1', IN, T0 + 20),
    // The same URL on another exchange: a different `flow_id`.
    httpRow('q2', 'http_request_start', 'f2', IN, T0 + 30)
  ]

  it('marking the request row withholds the exchange', () => {
    expect(states(rows(), { marks: [ids(1, 'withhold', 'operator-excluded', 'q1')] })).toEqual({
      q1: EXCLUDED, r1: EXCLUDED, c1: EXCLUDED, e1: EXCLUDED, q2: deliver('in-scope')
    })
  })

  it('marking the response row withholds the exchange', () => {
    expect(states(rows(), { marks: [ids(1, 'withhold', 'operator-excluded', 'r1')] })).toEqual({
      q1: EXCLUDED, r1: EXCLUDED, c1: EXCLUDED, e1: EXCLUDED, q2: deliver('in-scope')
    })
  })

  it('marking a chunk withholds the exchange', () => {
    expect(states(rows(), { marks: [ids(1, 'withhold', 'operator-excluded', 'c1')] })).toEqual({
      q1: EXCLUDED, r1: EXCLUDED, c1: EXCLUDED, e1: EXCLUDED, q2: deliver('in-scope')
    })
  })
})

// ── US3 scenario 6: a WebSocket connection ─────────────────────────────────

describe('US3 scenario 6: a WebSocket connection is one operation', () => {
  /** The upgrade request, its response, three messages and the end. */
  const rows = (): DeliveryRow[] => [
    httpRow('q1', 'http_request_start', 'f1'),
    httpRow('r1', 'http_response', 'f1'),
    httpRow('m1', 'ws_message', 'f1', IN, T0 + 10),
    httpRow('m2', 'ws_message', 'f1', IN, T0 + 20),
    httpRow('m3', 'ws_message', 'f1', IN, T0 + 30),
    httpRow('w1', 'websocket_end', 'f1', IN, T0 + 40)
  ]

  it('marking one message excludes the whole connection', () => {
    const r = rows()
    expect(states(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'm2')] })).toEqual({
      q1: EXCLUDED, r1: EXCLUDED, m1: EXCLUDED, m2: EXCLUDED, m3: EXCLUDED, w1: EXCLUDED
    })
  })

  it('the number of excluded rows is the number of rows of the connection', () => {
    const r = rows()
    const s = states(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'm2')] })
    expect(Object.values(s).filter((v) => v.state === 'withhold')).toHaveLength(r.length)
  })

  it('a message of another connection is not excluded', () => {
    const r = [...rows(), httpRow('m9', 'ws_message', 'f2', IN, T0 + 50)]
    expect(states(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'm2')] }).m9).toEqual(deliver('in-scope'))
  })
})

// ── US3 scenario 7: a tool call ────────────────────────────────────────────

describe('US3 scenario 7: a tool call is one operation', () => {
  const rows = (): DeliveryRow[] => [
    toolRow('t1', 'tool_call', 'u1'),
    toolRow('t2', 'tool_result', 'u1', IN, CAP, T0 + 10),
    toolRow('t3', 'tool_interrupted', 'u1', IN, CAP, T0 + 20),
    // Another row of the same AI session.
    toolRow('t4', 'tool_call', 'u2', IN, CAP, T0 + 30),
    // The same `tool_use_id` in another AI session of the same capture session.
    toolRow('t5', 'tool_call', 'u1', IN, CAP, T0 + 40, 'conv-2'),
    // The same `tool_use_id` in the same AI session, reported by another
    // capture session.
    toolRow('t6', 'tool_call', 'u1', IN, 'cap-2', T0 + 50, 'conv-1'),
    // The shell command the tool call caused: a different operation.
    shellRow('s1', IN, { command_id: 'c9' })
  ]

  it('marking `tool_call` only excludes the call', () => {
    expect(states(rows(), { marks: [ids(1, 'withhold', 'operator-excluded', 't1')] })).toEqual({
      t1: EXCLUDED, t2: EXCLUDED, t3: EXCLUDED,
      t4: deliver('in-scope'), t5: deliver('in-scope'), t6: deliver('in-scope'), s1: deliver('in-scope')
    })
  })

  it('marking `tool_result` only excludes the call', () => {
    expect(states(rows(), { marks: [ids(1, 'withhold', 'operator-excluded', 't2')] })).toEqual({
      t1: EXCLUDED, t2: EXCLUDED, t3: EXCLUDED,
      t4: deliver('in-scope'), t5: deliver('in-scope'), t6: deliver('in-scope'), s1: deliver('in-scope')
    })
  })

  it('marking `tool_interrupted` only excludes the call', () => {
    expect(states(rows(), { marks: [ids(1, 'withhold', 'operator-excluded', 't3')] })).toEqual({
      t1: EXCLUDED, t2: EXCLUDED, t3: EXCLUDED,
      t4: deliver('in-scope'), t5: deliver('in-scope'), t6: deliver('in-scope'), s1: deliver('in-scope')
    })
  })
})

// ── US3 scenario 8: clear ──────────────────────────────────────────────────

describe('US3 scenario 8: a `clear` withdraws, and each row is back to its own scope answer', () => {
  const rows = (): DeliveryRow[] => [
    httpRow('q1', 'http_request_start', 'f1'),
    // The response carries no target of its own, so it is asked about.
    httpRow('r1', 'http_response', 'f1', null)
  ]

  it.each(['q1', 'r1'])('a `clear` on %s leaves no row excluded', (cleared) => {
    const r = rows()
    const s = states(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'q1'), ids(2, 'clear', 'answer', cleared)] })
    expect(Object.values(s).some((v) => v.state === 'withhold')).toBe(false)
    // Each row's own scope answer, which differs between them.
    expect(s).toEqual({ q1: deliver('in-scope'), r1: ask() })
  })

  it('the rows differ after the clear: request in scope, response asked about', () => {
    const r = rows()
    const s = states(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'q1'), ids(2, 'clear', 'answer', 'q1')] })
    expect(s.q1).toEqual(deliver('in-scope'))
    expect(s.r1).toEqual(ask())
  })
})

// ── US3 scenario 9: withhold, clear, deliver, withhold again ───────────────

describe('US3 scenario 9: a later mark replaces the one before it', () => {
  const rows = (): DeliveryRow[] => [
    httpRow('a', 'http_request_start', 'f1'),
    httpRow('b', 'http_response', 'f1', null)
  ]

  it('`withhold` on A then `clear` on B: not excluded', () => {
    const r = rows()
    const marks = [ids(1, 'withhold', 'operator-excluded', 'a'), ids(2, 'clear', 'answer', 'b')]
    expect(effects(r, marks)).toEqual({ a: 'none', b: 'none' })
  })

  it('resolving again with one more row of the operation added: still not excluded', () => {
    const r = [...rows(), httpRow('c', 'http_response_chunk', 'f1', IN, T0 + 10)]
    const marks = [ids(1, 'withhold', 'operator-excluded', 'a'), ids(2, 'clear', 'answer', 'b')]
    expect(effects(r, marks)).toEqual({ a: 'none', b: 'none', c: 'none' })
  })

  it('then `deliver` on A: A is delivered, B is its own scope answer', () => {
    const r = rows()
    const marks = [
      ids(1, 'withhold', 'operator-excluded', 'a'),
      ids(2, 'clear', 'answer', 'b'),
      ids(3, 'deliver', 'answer', 'a')
    ]
    expect(states(r, { marks })).toEqual({ a: deliver('answer'), b: ask() })
  })

  it('then `withhold` on B: every row excluded, A included', () => {
    const r = rows()
    const marks = [
      ids(1, 'withhold', 'operator-excluded', 'a'),
      ids(2, 'clear', 'answer', 'b'),
      ids(3, 'deliver', 'answer', 'a'),
      ids(4, 'withhold', 'operator-excluded', 'b')
    ]
    expect(effects(r, marks)).toEqual({ a: 'withhold', b: 'withhold' })
    expect(states(r, { marks })).toEqual({ a: EXCLUDED, b: EXCLUDED })
  })
})

// ── US3 scenario 10: an operation that has not ended ───────────────────────

describe('US3 scenario 10: an operation that has not ended', () => {
  it('a command with no `command_end` is withheld, and its late output comes with it', () => {
    const before = [shellRow('s1', IN, { command_id: 'c1' }), outputRow('o1', 'c1', 1)]
    const marks = [ids(1, 'withhold', 'operator-excluded', 's1')]
    expect(effects(before, marks)).toEqual({ s1: 'withhold', o1: 'withhold' })

    // The rows that arrived after the mark, with no new mark.
    const after = [...before, outputRow('o2', 'c1', 2, T0 + 500), shellRow('s2', IN, { command_id: 'c1', subtype: 'command_end' })]
    expect(effects(after, marks)).toEqual({ s1: 'withhold', o1: 'withhold', o2: 'withhold', s2: 'withhold' })
  })

  it('a tool call with no result is withheld, and its late result comes with it', () => {
    const before = [toolRow('t1', 'tool_call', 'u1')]
    const marks = [ids(1, 'withhold', 'operator-excluded', 't1')]
    expect(effects(before, marks)).toEqual({ t1: 'withhold' })
    const after = [...before, toolRow('t2', 'tool_result', 'u1', IN, CAP, T0 + 500)]
    expect(effects(after, marks)).toEqual({ t1: 'withhold', t2: 'withhold' })
  })

  it('a request with no response is withheld, and its late response comes with it', () => {
    const before = [httpRow('q1', 'http_request_start', 'f1')]
    const marks = [ids(1, 'withhold', 'operator-excluded', 'q1')]
    expect(effects(before, marks)).toEqual({ q1: 'withhold' })
    const after = [...before, httpRow('r1', 'http_response', 'f1', IN, T0 + 500)]
    expect(effects(after, marks)).toEqual({ q1: 'withhold', r1: 'withhold' })
  })

  it('an open WebSocket is withheld, and its late messages come with it', () => {
    const before = [httpRow('q1', 'http_request_start', 'f1'), httpRow('r1', 'http_response', 'f1')]
    const marks = [ids(1, 'withhold', 'operator-excluded', 'q1')]
    expect(effects(before, marks)).toEqual({ q1: 'withhold', r1: 'withhold' })
    const after = [...before, httpRow('m1', 'ws_message', 'f1', IN, T0 + 500), httpRow('w1', 'websocket_end', 'f1', IN, T0 + 600)]
    expect(effects(after, marks)).toEqual({ q1: 'withhold', r1: 'withhold', m1: 'withhold', w1: 'withhold' })
  })

  it('today: an HTTP row with no `flow_id` is its own operation', () => {
    const r = [httpRow('q1', 'http_request_start', 'f1'), httpRow('x1', 'http_response', undefined)]
    expect(effects(r, [ids(1, 'withhold', 'operator-excluded', 'q1')])).toEqual({ q1: 'withhold', x1: 'none' })
  })

  it('today: an AI tool row with no `tool_use_id` is its own operation', () => {
    const r = [toolRow('t1', 'tool_call', 'u1'), toolRow('x1', 'tool_result', undefined)]
    expect(effects(r, [ids(1, 'withhold', 'operator-excluded', 't1')])).toEqual({ t1: 'withhold', x1: 'none' })
  })
})

// ── Mark resolution on its own ─────────────────────────────────────────────

describe('which mark is in effect', () => {
  const rows = (): DeliveryRow[] => [shellRow('s1', IN, { command_id: 'c1' }), shellRow('s2', IN, { command_id: 'c2' })]

  it('`order` decides, not the array position', () => {
    const r = rows()
    const early = ids(1, 'withhold', 'operator-excluded', 's1')
    const late = ids(2, 'clear', 'answer', 's1')
    expect(effects(r, [early, late])).toEqual({ s1: 'none', s2: 'none' })
    expect(effects(r, [late, early])).toEqual({ s1: 'none', s2: 'none' })
  })

  it('the later mark wins whichever row it named', () => {
    const r = [shellRow('s1', IN, { command_id: 'c1' }), outputRow('o1', 'c1', 1)]
    const marks = [ids(1, 'withhold', 'operator-excluded', 's1'), ids(2, 'clear', 'answer', 'o1')]
    expect(effects(r, marks)).toEqual({ s1: 'none', o1: 'none' })
  })

  it('an unknown mark version whose selector is readable asks about the operations it touches', () => {
    const r = [...rows(), shellRow('s3', IN, { command_id: 'c3' })]
    const v2 = parseMark({ v: 2, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['s1'] } }, 1)
    expect(v2.understood).toBe(false)
    const resolution = resolveMarks([v2], r)
    expect(resolution.effectOn(r[0])).toBe('ask')
    expect(resolution.effectOn(r[1])).toBe('none')
    expect(resolution.summary).toEqual({ marksNotUnderstood: 1, selectorsNotUnderstood: 0, selectorsUnresolvable: 0 })
  })

  it('a mark whose selector is not understood asks about every command, HTTP, tool and message row', () => {
    const r = [
      shellRow('s1', IN, { command_id: 'c1' }),
      httpRow('q1', 'http_request_start', 'f1'),
      toolRow('t1', 'tool_call', 'u1'),
      row({ id: 'msg1', agentType: 'agent', targetId: IN, data: { subtype: 'user_message', transcript_uuid: 'x1', session_id: 'conv-1', agent: 'claude-code' } }),
      markerRow('m1'),
      systemRow('y1', 'scope_recomputed')
    ]
    const blind = parseMark({ v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'nonsense' } }, 1)
    expect(blind).toEqual({ understood: false, order: 1, selector: null })
    const resolution = resolveMarks([blind], r)
    expect(r.map((x) => resolution.effectOn(x))).toEqual(['ask', 'ask', 'ask', 'ask', 'none', 'none'])
    expect(resolution.summary).toEqual({ marksNotUnderstood: 1, selectorsNotUnderstood: 1, selectorsUnresolvable: 0 })
  })

  it('a later `ids` `deliver` mark on one operation’s row gives that row `deliver`', () => {
    const r = [shellRow('s1', IN, { command_id: 'c1' }), shellRow('s2', IN, { command_id: 'c2' })]
    const blind = parseMark({ v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'nonsense' } }, 1)
    const resolution = resolveMarks([blind, ids(2, 'deliver', 'answer', 's1')], r)
    expect(resolution.effectOn(r[0])).toBe('deliver')
    expect(resolution.effectOn(r[1])).toBe('ask')
  })

  it('a `host` selector asks about the operations inside its bounds, whatever its decision', () => {
    const r = [
      shellRow('s1', IN, { command_id: 'c1' }),
      shellRow('s2', IN, { command_id: 'c2' }),
      shellRow('late', IN, { command_id: 'c3', subtype: 'command_start' })
    ]
    r[2] = { ...r[2], timestamp: T0 + 10_000 }
    for (const decision of ['withhold', 'deliver', 'clear'] as const) {
      const resolution = resolveMarks([hostMark(1, decision, 'operator-excluded', T0 - 1000, T0 + 1000)], r)
      expect(resolution.effectOn(r[0]), decision).toBe('ask')
      expect(resolution.effectOn(r[1]), decision).toBe('ask')
      expect(resolution.effectOn(r[2]), decision).toBe('none')
      expect(resolution.summary).toEqual({ marksNotUnderstood: 0, selectorsNotUnderstood: 0, selectorsUnresolvable: 1 })
    }
  })

  it('a `host` selector replaces an earlier `withhold` on the same operation', () => {
    const r = [shellRow('s1', IN, { command_id: 'c1' })]
    const resolution = resolveMarks([ids(1, 'withhold', 'operator-excluded', 's1'), hostMark(2, 'deliver', 'answer', T0 - 1000, T0 + 1000)], r)
    expect(resolution.effectOn(r[0])).toBe('ask')
  })

  it('a not-understood mark followed by a later understood `withhold` on the same operation withholds', () => {
    const r = [shellRow('s1', IN, { command_id: 'c1' })]
    const blind = parseMark({ v: 2, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['s1'] } }, 1)
    const resolution = resolveMarks([blind, ids(2, 'withhold', 'operator-excluded', 's1')], r)
    expect(resolution.effectOn(r[0])).toBe('withhold')
  })

  it('the terminal of an operation: a `terminal` selector that contains only an output chunk excludes the command', () => {
    // The `command_start` is before `from`, and there is no `command_end`.
    const r = [shellRow('s1', IN, { command_id: 'c1' }), outputRow('o1', 'c1', 1, T0 + 5000)]
    const resolution = resolveMarks([terminal(1, 'withhold', 'operator-excluded', 't1', T0 + 1000, null)], r)
    expect(resolution.effectOn(r[0])).toBe('withhold')
    expect(resolution.effectOn(r[1])).toBe('withhold')
  })

  it('the terminal filled in is the row’s own operation’s, not another command’s', () => {
    // Two commands in two terminals, each with its start before `from` and an
    // output chunk inside the bounds. Only the `t1` command is marked.
    const r = [
      shellRow('a1', IN, { command_id: 'c1', terminalId: 't1' }),
      outputRow('ao', 'c1', 1, T0 + 5000),
      shellRow('b1', IN, { command_id: 'c2', terminalId: 't2' }),
      outputRow('bo', 'c2', 1, T0 + 5000)
    ]
    const resolution = resolveMarks([terminal(1, 'withhold', 'operator-excluded', 't1', T0 + 1000, null)], r)
    expect(resolution.effectOn(r[0])).toBe('withhold')
    expect(resolution.effectOn(r[1])).toBe('withhold')
    expect(resolution.effectOn(r[2])).toBe('none')
    expect(resolution.effectOn(r[3])).toBe('none')
  })

  it('a null-selector mark at a later order replaces an understood `withhold`', () => {
    const r = [shellRow('s1', IN, { command_id: 'c1' })]
    const blind = parseMark({ v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'nonsense' } }, 2)
    const resolution = resolveMarks([ids(1, 'withhold', 'operator-excluded', 's1'), blind], r)
    expect(resolution.effectOn(r[0])).toBe('ask')
  })

  it('a null-selector mark at an earlier order does not replace a later `deliver`', () => {
    const r = [shellRow('s1', IN, { command_id: 'c1' }), shellRow('s2', IN, { command_id: 'c2' })]
    const blind = parseMark({ v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'nonsense' } }, 1)
    const deliverMark = ids(2, 'deliver', 'answer', 's1')
    // Array order is the reverse of `order`, so a resolution reading the array
    // would answer the other way round.
    const resolution = resolveMarks([deliverMark, blind], r)
    expect(resolution.effectOn(r[0])).toBe('deliver')
    expect(resolution.effectOn(r[1])).toBe('ask')
  })

  it('the same `terminal` selector for another terminal covers nothing', () => {
    const r = [shellRow('s1', IN, { command_id: 'c1' }), outputRow('o1', 'c1', 1, T0 + 5000)]
    const resolution = resolveMarks([terminal(1, 'withhold', 'operator-excluded', 't9', T0 + 1000, null)], r)
    expect(resolution.effectOn(r[0])).toBe('none')
    expect(resolution.effectOn(r[1])).toBe('none')
  })

  it('today: an output chunk of a command with no row carrying a `terminalId` is not covered', () => {
    // No row of the operation has one, so there is nothing to fill in.
    const r = [outputRow('o1', 'c1', 1, T0 + 5000)]
    const resolution = resolveMarks([terminal(1, 'withhold', 'operator-excluded', 't1', T0 + 1000, null)], r)
    expect(resolution.effectOn(r[0])).toBe('none')
  })

  it('`effectOn` of a row that was not given to `resolveMarks` is `ask`', () => {
    const r = [shellRow('s1', IN, { command_id: 'c1' })]
    const resolution = resolveMarks([], r)
    const unseen = shellRow('s9', IN, { command_id: 'c9' })
    expect(resolution.effectOn(unseen)).toBe('ask')
    expect(deliveryOf(unseen, context(r, { marks: [] }))).toEqual(ask())
  })

  it('purity: the same input gives the same answers, and nothing is modified', () => {
    const r = deepFreeze([
      shellRow('s1', IN, { command_id: 'c1' }),
      outputRow('o1', 'c1', 1)
    ]) as readonly DeliveryRow[]
    const marks = deepFreeze([ids(1, 'withhold', 'operator-excluded', 's1')]) as readonly ParsedMark[]
    const first = resolveMarks(marks, r)
    const second = resolveMarks(marks, r)
    expect(r.map((x) => first.effectOn(x))).toEqual(r.map((x) => second.effectOn(x)))
    expect(first.summary).toEqual(second.summary)
    // Every object is frozen, `data` included: a write would have thrown in
    // strict mode, and the rows are unchanged.
    expect(r[0].data.terminalId).toBe('t1')
    expect(r[1].data.terminalId).toBeUndefined()
  })
})

// ── One block with rows the pipeline really stored ─────────────────────────

sqlite.describe('rows the pipeline stored', () => {
  const dirs: string[] = []

  /** An item as a producer sends it. */
  const shell = (data: Record<string, unknown>): Item => ({ agent_type: 'shell', data })

  beforeEach(() => {
    interceptHttp()
    vi.useFakeTimers({ toFake: ['Date'], now: T0 })
  })
  afterEach(() => {
    vi.useRealTimers()
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })

  /** A project whose allow-list is `targets`, and the rows sent into it. */
  async function ingestInto(label: string, targets: string[], items: Item[]): Promise<{ rows: StoredRow[]; dir: string }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `redlog-${label}`))
    dirs.push(dir)
    const scope = targets.length === 0
      ? ['scope:', '  targets: []', '  excludeTargets: []']
      : ['scope:', '  targets:', ...targets.map((t) => `    - ${t}`), '  excludeTargets: []']
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-equiv', ...scope].join('\n'))
    const rt = await openRuntime(dir)
    try {
      for (const item of items) rt.inProcess(item)
    } finally {
      await rt.close()
    }
    return { rows: await storedRows(dir), dir }
  }

  /** A stored row as `deliveryOf` takes it. */
  const asDeliveryRow = (r: StoredRow): DeliveryRow => ({
    id: String(r.row.id),
    timestamp: Number(r.row.timestamp),
    engagementId: String(r.row.engagement_id),
    sessionId: String(r.row.session_id),
    agentType: String(r.row.agent_type),
    targetId: typeof r.row.target_id === 'string' ? r.row.target_id : null,
    data: r.data
  })

  it('a command that makes the pipeline write a companion: the companion takes the command’s state', async () => {
    // A download is a file transfer: ingest writes a companion from it
    // through `emitCompanion`, which stamps it `derived` and
    // `_causes: [the command row's id]`. What comes out for this command, read
    // back from SQLite: a `file_transfer` row with `subtype: 'download'`. (It
    // was `ssh -D` and its `pivot` companion until ingest stopped writing pivot
    // rows, decision 2026-12-25 §1.)
    const command = `curl -o /tmp/a.sh http://${IN}/a.sh`
    const { rows, dir } = await ingestInto('opunit', [IN], [
      shell({ subtype: 'command_start', command, command_id: 'c1', shell: 'zsh', terminalId: 't1', cwd: '/home/op' })
    ])
    const scope = snapshotScope(loadConfig(dir))

    const stored = rows.map(asDeliveryRow)
    const byId = new Map(stored.map((r) => [r.id, r]))
    const commandRow = stored.find((r) => r.data.subtype === 'command_start')
    expect(commandRow, 'the command row did not land').toBeDefined()

    // The companion the pipeline wrote, found by what it says about itself.
    const companions = stored.filter((r) => (r.data._ingest as { producer?: string } | undefined)?.producer === 'derived')
    expect(companions.length, `no companion came out of ${JSON.stringify(command)}`).toBeGreaterThan(0)
    for (const companion of companions) {
      expect(Array.isArray(companion.data._causes), `${companion.id} has no _causes`).toBe(true)
      expect((companion.data._causes as unknown[])[0], `${companion.id} does not cite the command`).toBe(commandRow!.id)
    }

    const ctx = (marks: readonly ParsedMark[]): DeliveryContext => ({
      scope, includeOutOfScope: false, isCleared: () => false,
      marks: resolveMarks(marks, stored), sourceOf: (id) => byId.get(id)
    })

    // The command is withheld: it and every companion go with it.
    const withholdMark = ids(1, 'withhold', 'operator-excluded', commandRow!.id)
    const excluded = ctx([withholdMark])
    for (const r of [commandRow!, ...companions]) {
      expect(deliveryOf(r, excluded), r.id).toEqual(EXCLUDED)
    }

    // Cleared: every row is back to its own scope answer, which for these rows
    // is the same one — the command's target, which the companion inherited.
    const cleared = ctx([withholdMark, ids(2, 'clear', 'answer', commandRow!.id)])
    for (const r of [commandRow!, ...companions]) {
      expect(deliveryOf(r, cleared), r.id).toEqual(deliver('in-scope'))
    }
  })
})
