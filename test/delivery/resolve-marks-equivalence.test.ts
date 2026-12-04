// Spec 077 T013 — `resolveMarks` asks a selector only about the rows it can be
// about. This file checks that the indexed version answers as the plain one
// (`helpers/resolve-marks-reference.ts`) does, over generated tables, and that
// the saving is real: the number of times a row's data is read does not follow
// the size of the table for a selector that names rows.
//
// No database. The generator is a seeded 32-bit PRNG: no `Math.random`, no
// clock, so a failing seed fails again.

import { describe, expect, it } from 'vitest'
import { resolveMarks, type DeliveryRow, type MarkEffect, type MarkResolution } from '../../src/core/delivery/state'
import type { MarkDecision, MarkReason, ParsedMark, Selector } from '../../src/core/delivery/selectors'
import { resolveMarksReference } from './helpers/resolve-marks-reference'

const T0 = Date.UTC(2026, 11, 4, 9, 0, 0)
const SEEDS = 300

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Gen {
  int(n: number): number
  chance(p: number): boolean
  pick<T>(list: readonly T[]): T
  shuffle<T>(list: T[]): T[]
}

function generator(seed: number): Gen {
  const next = mulberry32(seed)
  const int = (n: number): number => Math.floor(next() * n)
  return {
    int,
    chance: (p) => next() < p,
    pick: (list) => list[int(list.length)],
    shuffle: (list) => {
      for (let i = list.length - 1; i > 0; i--) {
        const j = int(i + 1)
        ;[list[i], list[j]] = [list[j], list[i]]
      }
      return list
    }
  }
}

const SPAN = 30 // timestamps are T0 + 0..SPAN, so a time bound cuts through operations

interface Table {
  rows: DeliveryRow[]
  commandIds: string[]
  flowIds: string[]
  terminals: string[]
  sessions: string[]
  producers: string[]
  hasRepeatedId: boolean
}

function makeRow(id: string, agentType: string, timestamp: number, data: Record<string, unknown>, producer: string): DeliveryRow {
  return {
    id, timestamp, engagementId: 'eng-1', sessionId: 'cap-1', agentType, targetId: null,
    data: { ...data, _ingest: { producer, target_via: 'none' } }
  }
}

function makeTable(seed: number): Table {
  const g = generator(seed)
  const rows: DeliveryRow[] = []
  const commandIds: string[] = []
  const flowIds: string[] = []
  const terminals = ['t1', 't2', 't3']
  const sessions = ['conv-1', 'conv-2']
  const producers = ['in-process', 'remote:burp', 'remote:zap']
  const target = 20 + g.int(61)
  let n = 0
  const nextId = (): string => `r${n++}`
  const ts = (): number => T0 + g.int(SPAN + 1)
  const producer = (): string => (g.chance(0.3) ? g.pick(producers.slice(1)) : 'in-process')

  while (rows.length < target) {
    const kind = g.int(10)
    if (kind <= 3) {
      // A shell command: start, output chunks with no terminalId, end.
      const commandId = `c${commandIds.length}`
      commandIds.push(commandId)
      const terminalId = g.pick(terminals)
      const base = g.int(SPAN - 5)
      const src = producer()
      rows.push(makeRow(nextId(), 'shell', T0 + base, { subtype: 'command_start', command: 'nmap', command_id: commandId, shell: 'zsh', terminalId }, src))
      const chunks = 1 + g.int(3)
      for (let i = 0; i < chunks; i++) {
        rows.push(makeRow(nextId(), 'shell', T0 + base + 1 + g.int(4), { subtype: 'command_output', command_id: commandId, seq: i + 1, streamed: true, stdout: 'x' }, src))
      }
      rows.push(makeRow(nextId(), 'shell', T0 + base + 5, { subtype: 'command_end', command_id: commandId, shell: 'zsh', ...(g.chance(0.5) ? { terminalId } : {}), exit_code: 0 }, src))
    } else if (kind <= 5) {
      const flowId = `f${flowIds.length}`
      flowIds.push(flowId)
      const src = producer()
      rows.push(makeRow(nextId(), 'scanner', ts(), { subtype: 'http_request_start', flow_id: flowId }, src))
      rows.push(makeRow(nextId(), 'scanner', ts(), { subtype: 'http_response', flow_id: flowId }, src))
    } else if (kind === 6) {
      const session = g.pick(sessions)
      const toolUse = `u${n}`
      rows.push(makeRow(nextId(), 'agent', ts(), { subtype: 'tool_call', tool_use_id: toolUse, session_id: session, agent: 'claude-code' }, producer()))
      if (g.chance(0.6)) rows.push(makeRow(nextId(), 'agent', ts(), { subtype: 'tool_result', tool_use_id: toolUse, session_id: session, agent: 'claude-code' }, producer()))
    } else if (kind === 7) {
      rows.push(makeRow(nextId(), 'marker', ts(), { subtype: 'marker', terminalId: g.pick(terminals) }, 'in-process'))
    } else if (kind === 8) {
      rows.push(makeRow(nextId(), 'system', ts(), { subtype: g.pick(['scope_violation', 'capture_started']), terminalId: g.pick(terminals) }, 'in-process'))
    } else {
      // A row with no identifying field at all.
      rows.push({ id: nextId(), timestamp: ts(), engagementId: 'eng-1', sessionId: 'cap-1', agentType: 'note', targetId: null, data: {} })
    }
  }

  // In some tables two row objects share an id: a different row, same id.
  let hasRepeatedId = false
  if (g.chance(0.3) && rows.length > 2) {
    hasRepeatedId = true
    const twins = 1 + g.int(2)
    for (let i = 0; i < twins; i++) {
      const original = g.pick(rows)
      const flowId = g.chance(0.5) && flowIds.length > 0 ? g.pick(flowIds) : undefined
      const copy = flowId === undefined
        ? { ...original, data: { ...original.data } }
        : makeRow(original.id, 'scanner', ts(), { subtype: 'http_response', flow_id: flowId }, producer())
      rows.splice(g.int(rows.length + 1), 0, copy)
    }
  }
  return { rows, commandIds, flowIds, terminals, sessions, producers, hasRepeatedId }
}

function makeMarks(seed: number, table: Table): ParsedMark[] {
  const g = generator(seed ^ 0x9e3779b9)
  const count = g.int(26)
  const orders = g.shuffle(Array.from({ length: count }, (_, i) => i + 1))
  const ids = table.rows.map((r) => r.id)
  const from = (): number => T0 + g.int(SPAN + 1)
  const maybe = <T>(list: readonly T[], fallback: string): T | string => (g.chance(0.85) && list.length > 0 ? g.pick(list) : fallback)
  const bounds = (): { from: number; to: number | null } => {
    const a = from()
    const mode = g.int(3)
    return mode === 0 ? { from: a, to: null } : mode === 1 ? { from: a, to: a + g.int(10) } : { from: T0 - 1, to: null }
  }
  const optionalBounds = (): { from?: number; to?: number } => {
    const mode = g.int(3)
    const a = from()
    return mode === 0 ? {} : mode === 1 ? { from: a } : { from: a, to: a + g.int(10) }
  }

  const selectors = (): Selector => {
    switch (g.int(7)) {
      case 0: {
        const named = Array.from({ length: 1 + g.int(4) }, () => maybe(ids, 'nowhere') as string)
        if (g.chance(0.3)) named.push(named[0])
        return { t: 'ids', ids: named }
      }
      case 1: return { t: 'command_id', commandId: maybe(table.commandIds, 'c-nowhere') as string }
      case 2: return { t: 'terminal', terminalId: maybe(table.terminals, 'tx') as string, ...bounds() }
      case 3: return { t: 'ai_session', sessionId: maybe(table.sessions, 'conv-x') as string, ...optionalBounds() }
      case 4: {
        const named = Array.from({ length: 1 + g.int(3) }, () => maybe(table.flowIds, 'f-nowhere') as string)
        if (g.chance(0.3)) named.push(named[0])
        return { t: 'flow_ids', flowIds: named }
      }
      case 5: return { t: 'producer', producer: maybe(table.producers, 'remote:nobody') as string, ...bounds() }
      default: return { t: 'host', hostSaltedSha256: 'a'.repeat(64), ...optionalBounds() }
    }
  }
  const decisions: MarkDecision[] = ['withhold', 'deliver', 'clear']
  const reasons: MarkReason[] = ['operator-excluded', 'answer']

  return orders.map((order): ParsedMark => {
    const roll = g.int(10)
    if (roll === 0) return { understood: false, order, selector: null }
    if (roll === 1) return { understood: false, order, selector: selectors() }
    return { understood: true, mark: { order, decision: g.pick(decisions), reason: g.pick(reasons), selector: selectors() } }
  })
}

const effects = (resolution: MarkResolution, rows: readonly DeliveryRow[]): MarkEffect[] => rows.map((r) => resolution.effectOn(r))

const STRANGER: DeliveryRow = { id: 'not-in-the-table', timestamp: T0, engagementId: 'eng-1', sessionId: 'cap-1', agentType: 'shell', targetId: null, data: {} }

describe('resolveMarks: the indexed version answers as the plain one does', () => {
  it(`agrees on ${SEEDS} seeds: every row's effect, the summary, and a row it never saw`, () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const table = makeTable(seed)
      const marks = makeMarks(seed, table)
      const plain = resolveMarksReference(marks, table.rows)
      const indexed = resolveMarks(marks, table.rows)
      const where = `seed ${seed}`
      const plainEffects = effects(plain, table.rows)
      const indexedEffects = effects(indexed, table.rows)
      for (let i = 0; i < table.rows.length; i++) {
        if (plainEffects[i] !== indexedEffects[i]) {
          throw new Error(`${where}: row ${table.rows[i].id} (position ${i}) is '${indexedEffects[i]}', the plain version says '${plainEffects[i]}'`)
        }
      }
      expect(indexed.summary, where).toEqual(plain.summary)
      expect(indexed.effectOn(STRANGER), where).toBe('ask')
      expect(plain.effectOn(STRANGER), where).toBe('ask')
    }
  })
})

describe('the generator reaches what it claims to', () => {
  it('produces every selector kind touching an operation, every effect, and the odd cases', () => {
    const touching: Record<Selector['t'], number> = { ids: 0, command_id: 0, terminal: 0, ai_session: 0, flow_ids: 0, producer: 0, host: 0 }
    const seen: Record<MarkEffect, number> = { withhold: 0, deliver: 0, ask: 0, none: 0 }
    let cannotTell = 0
    let notUnderstood = 0
    let nullSelector = 0
    let repeatedIdTables = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const table = makeTable(seed)
      const marks = makeMarks(seed, table)
      if (table.hasRepeatedId) repeatedIdTables++
      for (const mark of marks) {
        const selector = mark.understood ? mark.mark.selector : mark.selector
        if (!mark.understood) notUnderstood++
        if (selector === null) { nullSelector++; continue }
        // Alone and as a `withhold`, a mark touches an operation when some row
        // is not `none`; `ask` is a `host` mark or one that cannot be read.
        const solo = resolveMarksReference([{ understood: true, mark: { order: 1, decision: 'withhold', reason: 'operator-excluded', selector } }], table.rows)
        if (effects(solo, table.rows).some((e) => e !== 'none')) touching[selector.t]++
        if (selector.t === 'host' && effects(solo, table.rows).includes('ask')) cannotTell++
      }
      for (const e of effects(resolveMarksReference(marks, table.rows), table.rows)) seen[e]++
    }
    for (const kind of Object.keys(touching) as Array<Selector['t']>) expect(touching[kind], `${kind} touching an operation`).toBeGreaterThan(0)
    for (const effect of Object.keys(seen) as MarkEffect[]) expect(seen[effect], `effect ${effect}`).toBeGreaterThan(0)
    expect(cannotTell, 'a cannot-tell').toBeGreaterThan(0)
    expect(notUnderstood, 'a mark not understood').toBeGreaterThan(0)
    expect(nullSelector, 'a null selector').toBeGreaterThan(0)
    expect(repeatedIdTables, 'a table with a repeated id').toBeGreaterThan(0)
    process.stdout.write(`[resolve-marks-equivalence] ${JSON.stringify({ touching, seen, cannotTell, notUnderstood, nullSelector, repeatedIdTables })}\n`)
  })

  it('keeps the oracle plain: the reference never asks which rows a selector can be about', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('./helpers/resolve-marks-reference.ts', import.meta.url), 'utf8')
    expect(source).not.toContain('candidateRows')
    expect(source).not.toContain('indexRows')
  })
})

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner)
  }
  return value
}

describe('neither version writes to its input', () => {
  it.each([1, 2, 3, 7, 11, 40, 99, 250])('seed %i: frozen rows and marks go through both', (seed) => {
    const table = makeTable(seed)
    const marks = makeMarks(seed, table)
    deepFreeze(table.rows)
    deepFreeze(marks)
    expect(() => resolveMarksReference(marks, table.rows)).not.toThrow()
    expect(() => resolveMarks(marks, table.rows)).not.toThrow()
  })
})

// ── The cost ──────────────────────────────────────────────────────────────

/** Rows whose `data` counts every property read. One shared counter. */
function countingTable(commands: number, counter: { gets: number }, shape: 'commands' | 'exchanges' = 'commands'): DeliveryRow[] {
  const rows: DeliveryRow[] = []
  const watched = (data: Record<string, unknown>): Record<string, unknown> =>
    new Proxy(data, { get(target, key, receiver) { counter.gets++; return Reflect.get(target, key, receiver) } })
  for (let c = 0; c < commands; c++) {
    if (shape === 'exchanges') {
      // An HTTP exchange: four rows of one flow.
      const http = { engagementId: 'eng-1', sessionId: 'cap-1', agentType: 'scanner', targetId: null }
      for (let i = 0; i < 4; i++) {
        rows.push({ ...http, id: `r${c}-${i}`, timestamp: T0 + c, data: watched({ subtype: i === 0 ? 'http_request_start' : 'http_response', flow_id: `f${c}` }) })
      }
      continue
    }
    const base = { engagementId: 'eng-1', sessionId: 'cap-1', agentType: 'shell', targetId: null }
    const start = { subtype: 'command_start', command: 'id', command_id: `c${c}`, shell: 'zsh', terminalId: `t${c % 5}` }
    rows.push({ ...base, id: `r${c}-0`, timestamp: T0 + c, data: watched(start) })
    rows.push({ ...base, id: `r${c}-1`, timestamp: T0 + c, data: watched({ subtype: 'command_output', command_id: `c${c}`, seq: 1 }) })
    rows.push({ ...base, id: `r${c}-2`, timestamp: T0 + c, data: watched({ subtype: 'command_output', command_id: `c${c}`, seq: 2 }) })
    rows.push({ ...base, id: `r${c}-3`, timestamp: T0 + c, data: watched({ subtype: 'command_end', command_id: `c${c}`, shell: 'zsh', terminalId: `t${c % 5}` }) })
  }
  return rows
}

describe('the cost of a selector that names rows does not grow with the table', () => {
  const marksOf = (make: (i: number) => Selector): ParsedMark[] =>
    Array.from({ length: 50 }, (_, i): ParsedMark => ({
      understood: true, mark: { order: i + 1, decision: 'withhold', reason: 'operator-excluded', selector: make(i) }
    }))

  const reads = (shape: 'commands' | 'exchanges', build: (rows: DeliveryRow[]) => ParsedMark[]): number => {
    const counter = { gets: 0 }
    const rows = countingTable(500, counter, shape) // 2,000 rows
    const marks = build(rows)
    counter.gets = 0
    resolveMarks(marks, rows)
    return counter.gets
  }

  const base = reads('commands', () => [])
  const baseExchanges = reads('exchanges', () => [])

  // Measured with this table (500 x 4 rows, one shared `get` counter):
  //   no marks, commands                    A = 16500
  //   no marks, exchanges                   A = 20000
  //   50 `ids` marks, one id each           B - A = 125
  //   50 `command_id` marks, one each       B - A = 1100
  //   50 `flow_ids` marks, one flow each    B - A = 600
  // The plain version adds 248000 reads for the 50 `ids` marks. Each bound below is a
  // small multiple of the measured number and far below that.
  it('50 `ids` marks of one id each', () => {
    const extra = reads('commands', (rows) => marksOf((i) => ({ t: 'ids', ids: [rows[i * 37].id] }))) - base
    expect(extra).toBeLessThan(500)
  })

  it('50 `flow_ids` marks of one flow each', () => {
    const extra = reads('exchanges', () => marksOf((i) => ({ t: 'flow_ids', flowIds: [`f${i * 7}`] }))) - baseExchanges
    expect(extra).toBeLessThan(2500)
  })

  it('50 `command_id` marks of one command each', () => {
    const extra = reads('commands', () => marksOf((i) => ({ t: 'command_id', commandId: `c${i * 7}` }))) - base
    expect(extra).toBeLessThan(5000)
  })

  it('the plain version, for scale, reads the whole table for each mark', () => {
    const counter = { gets: 0 }
    const rows = countingTable(500, counter)
    const marks = marksOf((i) => ({ t: 'ids', ids: [rows[i * 37].id] }))
    counter.gets = 0
    resolveMarksReference(marks, rows)
    process.stdout.write(`[resolve-marks-equivalence] plain ids B-A=${counter.gets - base}\n`)
    expect(counter.gets - base).toBeGreaterThan(50 * 2000)
  })
})

describe('a selector bounded by time still reaches every row', () => {
  it('a terminal mark covers the output chunks that carry no terminalId', () => {
    const rows: DeliveryRow[] = [
      makeRow('start', 'shell', T0 + 1, { subtype: 'command_start', command: 'id', command_id: 'c1', shell: 'zsh', terminalId: 't1' }, 'in-process'),
      makeRow('chunk', 'shell', T0 + 2, { subtype: 'command_output', command_id: 'c1', seq: 1 }, 'in-process'),
      makeRow('other-start', 'shell', T0 + 1, { subtype: 'command_start', command: 'id', command_id: 'c2', shell: 'zsh', terminalId: 't2' }, 'in-process'),
      makeRow('other-chunk', 'shell', T0 + 2, { subtype: 'command_output', command_id: 'c2', seq: 1 }, 'in-process')
    ]
    const marks: ParsedMark[] = [{
      understood: true,
      mark: { order: 1, decision: 'deliver', reason: 'answer', selector: { t: 'terminal', terminalId: 't1', from: T0, to: null } }
    }]
    const indexed = resolveMarks(marks, rows)
    const plain = resolveMarksReference(marks, rows)
    expect(indexed.effectOn(rows[1])).toBe('deliver')
    expect(indexed.effectOn(rows[3])).toBe('none')
    expect(effects(indexed, rows)).toEqual(effects(plain, rows))
  })
})
