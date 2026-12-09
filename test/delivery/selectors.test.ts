// Spec 077 T011 — reading a mark and a selector out of stored data, and asking
// whether a selector covers a row.
//
// Three answers, not two: `cannot-tell` is a selector this code cannot resolve,
// and it must not be read as "no such mark" (spec Edge Cases, S18). Today that
// is every `host` selector, because the salt (plan D30) does not exist yet.
//
// The rows are hand-built with the field names the producers write; the
// selectors are written the way plan.md 「資料形狀」 stores them.

import { describe, expect, it } from 'vitest'
import {
  candidateRows, compileSelector, indexRows, parseMark, parseSelector,
  type Coverage, type Selector, type SelectorRow
} from '../../src/core/delivery/selectors'

const ENG = 'eng-1'
const CAP = 'cap-1'
const T0 = Date.UTC(2026, 11, 4, 9, 0, 0)

const row = (over: Partial<SelectorRow> & { data?: Record<string, unknown> } = {}): SelectorRow => ({
  id: 'e1', timestamp: T0, engagementId: ENG, sessionId: CAP, agentType: 'shell',
  data: { subtype: 'command_start', command: 'id', command_id: 'c1', shell: 'zsh', terminalId: 't1' },
  ...over
})

/** The answer `compileSelector(selector)` gives for one row. */
const covers = (selector: Selector, r: SelectorRow): Coverage => compileSelector(selector)(r)

const HASH = 'a'.repeat(64)

// ── parseSelector ─────────────────────────────────────────────────────────

describe('parseSelector: one accepted example per shape', () => {
  const accepted: Array<[string, unknown, Selector]> = [
    ['ids', { t: 'ids', ids: ['e1', 'e2'] }, { t: 'ids', ids: ['e1', 'e2'] }],
    ['ids with a batch and a query', { t: 'ids', ids: ['e1'], batch: 'b1', query: 'nmap' }, { t: 'ids', ids: ['e1'], batch: 'b1', query: 'nmap' }],
    ['ids with an empty list', { t: 'ids', ids: [] }, { t: 'ids', ids: [] }],
    ['command_id', { t: 'command_id', commandId: 'c1' }, { t: 'command_id', commandId: 'c1' }],
    ['terminal', { t: 'terminal', terminalId: 't1', from: 1, to: 2 }, { t: 'terminal', terminalId: 't1', from: 1, to: 2 }],
    ['terminal still running', { t: 'terminal', terminalId: 't1', from: 1, to: null }, { t: 'terminal', terminalId: 't1', from: 1, to: null }],
    ['ai_session', { t: 'ai_session', sessionId: 'conv-1' }, { t: 'ai_session', sessionId: 'conv-1' }],
    ['ai_session with bounds', { t: 'ai_session', sessionId: 'conv-1', from: 1, to: 2 }, { t: 'ai_session', sessionId: 'conv-1', from: 1, to: 2 }],
    ['flow_ids', { t: 'flow_ids', flowIds: ['f1'] }, { t: 'flow_ids', flowIds: ['f1'] }],
    ['producer', { t: 'producer', producer: 'in-process', from: 1, to: 2 }, { t: 'producer', producer: 'in-process', from: 1, to: 2 }],
    ['host', { t: 'host', hostSaltedSha256: HASH }, { t: 'host', hostSaltedSha256: HASH }],
    ['host with bounds', { t: 'host', hostSaltedSha256: HASH, from: 1, to: 2 }, { t: 'host', hostSaltedSha256: HASH, from: 1, to: 2 }]
  ]

  it.each(accepted)('reads %s', (_name, raw, expected) => {
    expect(parseSelector(raw)).toEqual(expected)
  })

  it('keeps a from later than to: it is understood and covers nothing', () => {
    expect(parseSelector({ t: 'terminal', terminalId: 't1', from: 2, to: 1 }))
      .toEqual({ t: 'terminal', terminalId: 't1', from: 2, to: 1 })
  })

  it('returns a fresh object, not the one it was given', () => {
    const raw = { t: 'ids', ids: ['e1'] }
    const parsed = parseSelector(raw)
    expect(parsed).not.toBe(raw)
    expect(parsed!.t === 'ids' && parsed!.ids).not.toBe(raw.ids)
  })
})

describe('parseSelector: what it does not understand', () => {
  const rejected: Array<[string, unknown]> = [
    ['null', null],
    ['undefined', undefined],
    ['a string', 'ids'],
    ['a number', 7],
    ['an array', [{ t: 'ids', ids: [] }]],
    ['an object with no t', { ids: ['e1'] }],
    ['an unknown t', { t: 'rows', ids: ['e1'] }],
    ['a t that is not a string', { t: 1, ids: ['e1'] }],
    ['a key the shape does not list', { t: 'ids', ids: ['e1'], extra: true }],
    ['a key the shape does not list, on command_id', { t: 'command_id', commandId: 'c1', from: 1 }],
    ['ids that are not an array', { t: 'ids', ids: 'e1' }],
    ['an ids list holding a number', { t: 'ids', ids: ['e1', 2] }],
    ['an ids list holding an empty string', { t: 'ids', ids: [''] }],
    ['a batch that is not a string', { t: 'ids', ids: [], batch: 1 }],
    ['a query that is not a string', { t: 'ids', ids: [], query: 1 }],
    ['an empty commandId', { t: 'command_id', commandId: '' }],
    ['a commandId that is not a string', { t: 'command_id', commandId: 1 }],
    ['an empty terminalId', { t: 'terminal', terminalId: '', from: 1, to: 2 }],
    ['a terminal with no from', { t: 'terminal', terminalId: 't1', to: 2 }],
    ['a terminal with no to', { t: 'terminal', terminalId: 't1', from: 1 }],
    ['a terminal whose from is a string', { t: 'terminal', terminalId: 't1', from: '1', to: 2 }],
    ['a terminal whose from is not finite', { t: 'terminal', terminalId: 't1', from: Infinity, to: 2 }],
    ['a terminal whose to is not finite', { t: 'terminal', terminalId: 't1', from: 1, to: NaN }],
    ['an empty sessionId', { t: 'ai_session', sessionId: '' }],
    ['an ai_session whose from is not a number', { t: 'ai_session', sessionId: 'conv-1', from: '1' }],
    ['an ai_session whose to is null', { t: 'ai_session', sessionId: 'conv-1', to: null }],
    ['flowIds that are not an array', { t: 'flow_ids', flowIds: 'f1' }],
    ['a flowIds list holding an empty string', { t: 'flow_ids', flowIds: [''] }],
    ['an empty producer', { t: 'producer', producer: '', from: 1, to: 2 }],
    ['a producer with no to', { t: 'producer', producer: 'in-process', from: 1 }],
    ['a hash that is too short', { t: 'host', hostSaltedSha256: 'a'.repeat(63) }],
    ['a hash that is too long', { t: 'host', hostSaltedSha256: 'a'.repeat(65) }],
    ['a hash in upper case', { t: 'host', hostSaltedSha256: 'A'.repeat(64) }],
    ['a hash that is not hex', { t: 'host', hostSaltedSha256: 'g'.repeat(64) }],
    ['a hash with a prefix', { t: 'host', hostSaltedSha256: `sha256:${'a'.repeat(64)}` }]
  ]

  it.each(rejected)('refuses %s', (_name, raw) => {
    expect(parseSelector(raw)).toBeNull()
  })

  it('never throws, whatever it is given', () => {
    const hostile: unknown[] = [
      Object.create(null),
      new Map([['t', 'ids']]),
      { t: 'ids', ids: [], get extra() { throw new Error('no') } },
      { t: 'ids', ids: ['e1'], toString: () => { throw new Error('no') } }
    ]
    hostile.forEach((raw, i) => {
      expect(() => parseSelector(raw), `input ${i}`).not.toThrow()
    })
  })
})

// ── parseMark ─────────────────────────────────────────────────────────────

describe('parseMark', () => {
  const selector = { t: 'command_id', commandId: 'c1' }
  const envelope = { v: 1, decision: 'withhold', reason: 'operator-excluded', selector }

  it('reads a mark', () => {
    expect(parseMark(envelope, 3)).toEqual({
      understood: true,
      mark: { order: 3, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'c1' } }
    })
  })

  it('keeps a note when there is one', () => {
    const parsed = parseMark({ ...envelope, note: 'client asked' }, 1)
    expect(parsed.understood && parsed.mark.note).toBe('client asked')
  })

  it('accepts every decision and reason, as the state function decides what they mean', () => {
    for (const decision of ['withhold', 'deliver', 'clear']) {
      for (const reason of ['operator-excluded', 'answer']) {
        expect(parseMark({ ...envelope, decision, reason }, 0).understood, `${decision}/${reason}`).toBe(true)
      }
    }
  })

  it('accepts the keys the stored row carries around it', () => {
    // The row's own `data` also holds `subtype`, `_ingest` and `_causes`.
    const stored = { ...envelope, subtype: 'delivery_mark', _ingest: { producer: 'in-process' }, _causes: ['x'] }
    expect(parseMark(stored, 0).understood).toBe(true)
  })

  it('refuses a version it does not know, and still says which rows it was about', () => {
    expect(parseMark({ ...envelope, v: 2 }, 5)).toEqual({
      understood: false, order: 5, selector: { t: 'command_id', commandId: 'c1' }
    })
  })

  it('refuses an unknown decision', () => {
    expect(parseMark({ ...envelope, decision: 'hide' }, 0).understood).toBe(false)
  })

  it('refuses an unknown reason', () => {
    expect(parseMark({ ...envelope, reason: 'because' }, 0).understood).toBe(false)
  })

  it('refuses a note that is not a string', () => {
    expect(parseMark({ ...envelope, note: 1 }, 0).understood).toBe(false)
  })

  it('refuses a mark whose selector is not understood, and reports no selector', () => {
    expect(parseMark({ ...envelope, selector: { t: 'rows', ids: [] } }, 2)).toEqual({
      understood: false, order: 2, selector: null
    })
  })

  it('refuses a mark with no selector at all', () => {
    expect(parseMark({ v: 1, decision: 'withhold', reason: 'answer' }, 0)).toEqual({
      understood: false, order: 0, selector: null
    })
  })

  it('reports the selector when the envelope is not understood but the selector is', () => {
    // The next slice needs this: rows a mark it could not read was about are
    // asked about, not delivered.
    const parsed = parseMark({ ...envelope, v: 7 }, 4)
    expect(parsed).toEqual({ understood: false, order: 4, selector: { t: 'command_id', commandId: 'c1' } })
  })

  it('refuses data that is not an object, and never throws', () => {
    for (const data of [null, undefined, 'mark', 7, [], [{ ...envelope }]]) {
      expect(parseMark(data, 0), String(data)).toEqual({ understood: false, order: 0, selector: null })
    }
  })
})

// ── compileSelector ───────────────────────────────────────────────────────

describe('compileSelector: ids', () => {
  it('covers a row whose id is in the list, of any kind', () => {
    const selector: Selector = { t: 'ids', ids: ['e1', 'k1'] }
    expect(covers(selector, row())).toBe('covers')
    expect(covers(selector, row({ id: 'k1', agentType: 'marker', data: { subtype: 'marker' } }))).toBe('covers')
  })

  it('does not cover a row whose id is not in the list', () => {
    expect(covers({ t: 'ids', ids: ['e2'] }, row())).toBe('does-not-cover')
  })

  it('covers nothing when the list is empty', () => {
    expect(covers({ t: 'ids', ids: [] }, row())).toBe('does-not-cover')
  })
})

describe('compileSelector: flow_ids', () => {
  const http = row({ id: 'h1', agentType: 'scanner', data: { subtype: 'http_response', flow_id: 'f1' } })

  it('covers a row that carries the flow id, of any kind', () => {
    expect(covers({ t: 'flow_ids', flowIds: ['f1'] }, http)).toBe('covers')
  })

  it('covers a marker that carries the flow id', () => {
    const marker = row({ id: 'k1', agentType: 'marker', data: { subtype: 'marker', flow_id: 'f1' } })
    expect(covers({ t: 'flow_ids', flowIds: ['f1'] }, marker)).toBe('covers')
  })

  it('does not cover a row with another flow id, or with none', () => {
    expect(covers({ t: 'flow_ids', flowIds: ['f2'] }, http)).toBe('does-not-cover')
    expect(covers({ t: 'flow_ids', flowIds: ['f1'] }, row())).toBe('does-not-cover')
  })
})

describe('compileSelector: command_id', () => {
  const selector: Selector = { t: 'command_id', commandId: 'c1' }

  it('covers every row of the command, whatever its subtype', () => {
    for (const subtype of ['command_start', 'command_end', 'command_output']) {
      expect(covers(selector, row({ data: { subtype, command_id: 'c1' } })), subtype).toBe('covers')
    }
  })

  it('covers a command_output row that names no terminal', () => {
    expect(covers(selector, row({ id: 'ch1', data: { subtype: 'command_output', command_id: 'c1' } }))).toBe('covers')
  })

  it('does not cover another command', () => {
    expect(covers(selector, row({ data: { subtype: 'command_start', command_id: 'c2' } }))).toBe('does-not-cover')
  })

  it('does not cover a non-shell row that carries the same command_id', () => {
    const agentRow = row({ id: 'a1', agentType: 'agent', data: { subtype: 'event', command_id: 'c1' } })
    expect(covers(selector, agentRow)).toBe('does-not-cover')
  })

  it('does not cover a command_boundary row of the same command', () => {
    // Today's behaviour: the row is not in SHELL, so it is not the command.
    expect(covers(selector, row({ id: 'b1', data: { subtype: 'command_boundary', command_id: 'c1' } }))).toBe('does-not-cover')
  })
})

describe('compileSelector: time bounds are inclusive at both ends, for every time-range type', () => {
  // Every type that reads bounds is asked the same four questions. Asking them
  // through `terminal` alone let a branch that dropped `insideBounds` pass: the
  // other three were only ever asked about a row inside the bounds.
  const FROM = T0
  const TO = T0 + 1000

  /** A selector of each time-range type, and a row it covers (or, for `host`,
   *  answers `cannot-tell` for) when the row is inside the bounds. */
  const types: Array<{ t: string; selector: Selector; row: SelectorRow; inside: Coverage }> = [
    { t: 'terminal', selector: { t: 'terminal', terminalId: 't1', from: FROM, to: TO }, row: row(), inside: 'covers' },
    {
      t: 'ai_session',
      selector: { t: 'ai_session', sessionId: 'conv-1', from: FROM, to: TO },
      row: row({ id: 't1', agentType: 'agent', data: { subtype: 'tool_call', agent: 'claude-code', session_id: 'conv-1', tool_use_id: 'u1' } }),
      inside: 'covers'
    },
    {
      t: 'producer',
      selector: { t: 'producer', producer: 'in-process', from: FROM, to: TO },
      row: row({ data: { subtype: 'command_start', command_id: 'c1', _ingest: { producer: 'in-process' } } }),
      inside: 'covers'
    },
    { t: 'host', selector: { t: 'host', hostSaltedSha256: HASH, from: FROM, to: TO }, row: row(), inside: 'cannot-tell' }
  ]

  const positions: Array<{ position: string; timestamp: number; covered: boolean }> = [
    { position: 'exactly at from', timestamp: FROM, covered: true },
    { position: 'exactly at to', timestamp: TO, covered: true },
    { position: 'one millisecond before from', timestamp: FROM - 1, covered: false },
    { position: 'one millisecond after to', timestamp: TO + 1, covered: false }
  ]

  const cases = types.flatMap((type) => positions.map((p) => ({
    ...p,
    ...type,
    expected: p.covered ? type.inside : 'does-not-cover'
  })))

  it.each(cases)('$t: a row $position answers $expected', ({ selector, row: r, expected, timestamp }) => {
    expect(covers(selector, { ...r, timestamp })).toBe(expected)
  })

  it('covers a late row whose timestamp is inside the bounds', () => {
    // The row arrived after the mark was written; the selector is evaluated at
    // read time, so it is covered like any other.
    const late = row({ timestamp: T0 + 500 })
    expect(covers({ t: 'terminal', terminalId: 't1', from: FROM, to: TO }, late)).toBe('covers')
    expect(covers({ t: 'producer', producer: 'in-process', from: FROM, to: TO }, { ...late, data: { subtype: 'command_start', _ingest: { producer: 'in-process' } } })).toBe('covers')
  })

  it('treats a null to as open', () => {
    const open: Selector = { t: 'terminal', terminalId: 't1', from: T0, to: null }
    expect(covers(open, row({ timestamp: T0 + 10_000_000 }))).toBe('covers')
  })

  it('treats a missing from and to as open', () => {
    const open: Selector = { t: 'ai_session', sessionId: 'conv-1' }
    const aiRow = row({ agentType: 'agent', data: { subtype: 'tool_call', agent: 'claude-code', session_id: 'conv-1' }, timestamp: T0 + 10_000_000 })
    expect(covers(open, aiRow)).toBe('covers')
  })

  it('covers nothing when from is later than to', () => {
    expect(covers({ t: 'terminal', terminalId: 't1', from: T0 + 1, to: T0 }, row({ timestamp: T0 }))).toBe('does-not-cover')
  })
})

describe('compileSelector: terminal', () => {
  const selector: Selector = { t: 'terminal', terminalId: 't1', from: T0 - 1, to: T0 + 1 }

  it('covers a row of that terminal inside the bounds', () => {
    expect(covers(selector, row())).toBe('covers')
  })

  it('does not cover a row of another terminal', () => {
    expect(covers(selector, row({ data: { subtype: 'command_start', terminalId: 't2' } }))).toBe('does-not-cover')
  })

  it('does not cover a row with no terminalId', () => {
    expect(covers(selector, row({ data: { subtype: 'command_output', command_id: 'c1' } }))).toBe('does-not-cover')
  })
})

describe('compileSelector: ai_session', () => {
  const selector: Selector = { t: 'ai_session', sessionId: 'conv-1', from: T0 - 1, to: T0 + 1 }
  const tool = (over: Record<string, unknown> = {}): SelectorRow =>
    row({ id: 't1', agentType: 'agent', data: { subtype: 'tool_call', agent: 'claude-code', session_id: 'conv-1', tool_use_id: 'u1', ...over } })

  it('covers an AI row of that session inside the bounds', () => {
    expect(covers(selector, tool())).toBe('covers')
  })

  it('does not cover an AI row of another session', () => {
    expect(covers(selector, tool({ session_id: 'conv-2' }))).toBe('does-not-cover')
  })

  it('does not cover a shell row that carries the same session_id value', () => {
    // `data.session_id` is the AI tool's conversation; a shell row that happens
    // to hold the same string is not part of that conversation.
    const shellRow = row({ data: { subtype: 'command_start', command_id: 'c1', session_id: 'conv-1' } })
    expect(covers(selector, shellRow)).toBe('does-not-cover')
  })

  it('does not cover an agent row that names no AI tool', () => {
    const unnamed = row({ agentType: 'agent', data: { subtype: 'event', session_id: 'conv-1' } })
    expect(covers(selector, unnamed)).toBe('does-not-cover')
  })
})

describe('compileSelector: producer', () => {
  const selector: Selector = { t: 'producer', producer: 'in-process', from: T0 - 1, to: T0 + 1 }

  it('covers a row whose ingest stamp names that producer, inside the bounds', () => {
    expect(covers(selector, row({ data: { subtype: 'command_start', _ingest: { producer: 'in-process' } } }))).toBe('covers')
  })

  it('does not cover a row of another producer', () => {
    expect(covers(selector, row({ data: { subtype: 'command_start', _ingest: { producer: 'derived' } } }))).toBe('does-not-cover')
  })

  it('does not cover a row with no ingest stamp', () => {
    expect(covers(selector, row())).toBe('does-not-cover')
  })
})

describe('compileSelector: host cannot be resolved in this slice', () => {
  const selector: Selector = { t: 'host', hostSaltedSha256: HASH, from: T0 - 1, to: T0 + 1 }

  it('answers cannot-tell for a row inside the bounds', () => {
    // The salt does not exist yet (plan D30), so no row can be shown to be
    // outside this selector. A row it might cover is asked about, not delivered.
    expect(covers(selector, row())).toBe('cannot-tell')
    expect(covers(selector, row({ agentType: 'scanner', data: { subtype: 'http_response', flow_id: 'f1' } }))).toBe('cannot-tell')
  })

  it('answers does-not-cover outside the bounds', () => {
    expect(covers(selector, row({ timestamp: T0 + 5 }))).toBe('does-not-cover')
  })
})

describe('compileSelector: only an id selector covers a marker or a system row', () => {
  const marker = row({ id: 'k1', agentType: 'marker', data: { subtype: 'marker', terminalId: 't1', _ingest: { producer: 'in-process' } } })
  const system = row({ id: 'y1', agentType: 'system', data: { subtype: 'scope_violation', terminalId: 't1', _ingest: { producer: 'in-process' } } })
  const bounds = { from: T0 - 1, to: T0 + 1 }

  it('ids covers them', () => {
    expect(covers({ t: 'ids', ids: ['k1', 'y1'] }, marker)).toBe('covers')
    expect(covers({ t: 'ids', ids: ['k1', 'y1'] }, system)).toBe('covers')
  })

  it('terminal does not cover them, though they carry the terminal id', () => {
    expect(covers({ t: 'terminal', terminalId: 't1', ...bounds }, marker)).toBe('does-not-cover')
    expect(covers({ t: 'terminal', terminalId: 't1', ...bounds }, system)).toBe('does-not-cover')
  })

  it('ai_session does not cover them', () => {
    expect(covers({ t: 'ai_session', sessionId: 'conv-1', ...bounds }, marker)).toBe('does-not-cover')
    expect(covers({ t: 'ai_session', sessionId: 'conv-1', ...bounds }, system)).toBe('does-not-cover')
  })

  it('producer does not cover them', () => {
    expect(covers({ t: 'producer', producer: 'in-process', ...bounds }, marker)).toBe('does-not-cover')
    expect(covers({ t: 'producer', producer: 'in-process', ...bounds }, system)).toBe('does-not-cover')
  })

  it('host answers does-not-cover rather than cannot-tell', () => {
    expect(covers({ t: 'host', hostSaltedSha256: HASH, ...bounds }, marker)).toBe('does-not-cover')
    expect(covers({ t: 'host', hostSaltedSha256: HASH, ...bounds }, system)).toBe('does-not-cover')
  })
})

// ── indexRows and candidateRows ────────────────────────────────────────────

describe('indexRows and candidateRows', () => {
  const shell = (id: string, commandId: string, data: Record<string, unknown> = {}, timestamp = T0): SelectorRow =>
    row({ id, timestamp, data: { subtype: 'command_start', command: 'id', command_id: commandId, shell: 'zsh', terminalId: 't1', ...data } })
  const output = (id: string, commandId: string): SelectorRow =>
    row({ id, data: { subtype: 'command_output', command_id: commandId, seq: 1 } })
  const http = (id: string, flowId: unknown): SelectorRow =>
    row({ id, agentType: 'scanner', data: { subtype: 'http_response', flow_id: flowId, _ingest: { producer: 'remote:burp' } } })

  const table: SelectorRow[] = [
    shell('s1', 'c1'),
    output('o1', 'c1'),
    shell('s2', 'c2', { terminalId: 't2' }, T0 + 5),
    http('h1', 'f1'),
    http('h2', 'f1'),
    http('h3', 7),
    // A scanner row that carries a command id is not a command row.
    row({ id: 'x1', agentType: 'scanner', data: { subtype: 'http_request_dropped', command_id: 'c1' } }),
    row({ id: 'k1', agentType: 'marker', data: { subtype: 'marker' } }),
    row({ id: 'a1', agentType: 'agent', data: { subtype: 'tool_call', tool_use_id: 'u1', session_id: 'conv-1', agent: 'claude-code' } }),
    // Two row objects, one id.
    shell('d1', 'c3'),
    http('d1', 'f9')
  ]
  const index = indexRows(table)
  const ids = (selector: Selector): string[] => [...candidateRows(selector, index)].map((r) => r.id)

  describe('indexRows', () => {
    it('keeps the array it was given as `all`', () => {
      expect(index.all).toBe(table)
    })

    it('leaves a row whose flow_id is not a string out of every byFlowId list', () => {
      const listed = [...index.byFlowId.values()].flat()
      expect(listed).not.toContain(table.find((r) => r.id === 'h3'))
      expect(index.byFlowId.has('7')).toBe(false)
      expect([...index.byFlowId.keys()].sort()).toEqual(['f1', 'f9'])
    })

    it('puts two rows of one command in one byOperation list, in input order', () => {
      const lists = [...index.byOperation.values()].filter((list) => list.some((r) => r.id === 's1'))
      expect(lists).toHaveLength(1)
      expect(lists[0].map((r) => r.id)).toEqual(['s1', 'o1'])
    })

    it('puts two row objects with one id in that id\'s list', () => {
      expect(index.byId.get('d1')).toEqual([table[9], table[10]])
    })
  })

  describe('candidateRows, one kind each (ids compared in the order named, rows in input order)', () => {
    it('ids: the rows of each id', () => {
      expect(ids({ t: 'ids', ids: ['k1', 's1'] })).toEqual(['k1', 's1'])
    })

    it('ids: both rows of a repeated row id', () => {
      expect(ids({ t: 'ids', ids: ['d1'] })).toEqual(['d1', 'd1'])
    })

    it('ids: a row appears once when the selector repeats its id', () => {
      expect(ids({ t: 'ids', ids: ['s1', 's1', 'o1', 's1'] })).toEqual(['s1', 'o1'])
    })

    it('ids: an id no row has gives nothing', () => {
      expect(ids({ t: 'ids', ids: ['nope'] })).toEqual([])
    })

    it('flow_ids: the rows of each flow', () => {
      expect(ids({ t: 'flow_ids', flowIds: ['f1'] })).toEqual(['h1', 'h2'])
    })

    it('flow_ids: a row appears once when the selector repeats its flow id', () => {
      expect(ids({ t: 'flow_ids', flowIds: ['f1', 'f1'] })).toEqual(['h1', 'h2'])
    })

    it('flow_ids: a flow no row has gives nothing', () => {
      expect(ids({ t: 'flow_ids', flowIds: ['nope', '7'] })).toEqual([])
    })

    it('command_id: the rows of the command, and not a scanner row with the same command_id', () => {
      expect(ids({ t: 'command_id', commandId: 'c1' })).toEqual(['s1', 'o1'])
    })

    it('command_id: a command no row has gives nothing', () => {
      expect(ids({ t: 'command_id', commandId: 'nope' })).toEqual([])
    })

    it.each<[string, Selector]>([
      ['terminal', { t: 'terminal', terminalId: 't1', from: T0, to: null }],
      ['ai_session', { t: 'ai_session', sessionId: 'conv-1' }],
      ['producer', { t: 'producer', producer: 'remote:burp', from: T0, to: null }],
      ['host', { t: 'host', hostSaltedSha256: HASH }]
    ])('%s: every row, in input order', (_kind, selector) => {
      expect(ids(selector)).toEqual(table.map((r) => r.id))
    })
  })

  describe('candidateRows is a superset of what the selector does not rule out', () => {
    const selectors: Selector[] = [
      { t: 'ids', ids: ['s1', 'k1', 'd1', 'nope'] },
      { t: 'flow_ids', flowIds: ['f1', 'f9', 'nope'] },
      { t: 'command_id', commandId: 'c1' },
      { t: 'command_id', commandId: 'c2' },
      { t: 'terminal', terminalId: 't1', from: T0, to: T0 + 1 },
      { t: 'terminal', terminalId: 't2', from: T0, to: null },
      { t: 'ai_session', sessionId: 'conv-1' },
      { t: 'producer', producer: 'remote:burp', from: T0, to: null },
      { t: 'host', hostSaltedSha256: HASH, from: T0, to: T0 + 3 }
    ]

    it.each(selectors.map((selector) => [selector.t + ' ' + JSON.stringify(selector).slice(0, 60), selector] as const))(
      '%s', (_name, selector) => {
        const candidates = new Set(candidateRows(selector, index))
        const covered = table.filter((r) => compileSelector(selector)(r) !== 'does-not-cover')
        for (const r of covered) expect(candidates.has(r)).toBe(true)
      })

    it('the table gives each kind something to be wrong about: a covered row, and for host a cannot-tell', () => {
      for (const kind of ['ids', 'flow_ids', 'command_id', 'terminal', 'ai_session', 'producer'] as const) {
        const covered = selectors.filter((s) => s.t === kind)
          .some((s) => table.some((r) => compileSelector(s)(r) === 'covers'))
        expect(covered, kind).toBe(true)
      }
      const host = selectors.find((s) => s.t === 'host')!
      expect(table.some((r) => compileSelector(host)(r) === 'cannot-tell')).toBe(true)
    })
  })
})
