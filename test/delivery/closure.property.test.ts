// Spec 077 T016, slice D5b — `deliver` over the closure equals `deliver` over the
// whole project.
//
// An API read hands `deliver` the closure of the rows it asks about
// (`closure.ts`: the rows asked for, the source each names in `_causes[0]`, and
// every row sharing an operation with either) instead of every row of the
// project. This file holds that to the one claim that matters: for any project,
// any marks, any scope and any rows asked about, the answers are the same.
//
// The project is generated: shell commands that share a `command_id` (start,
// output chunks with and without `terminalId`, end), HTTP exchanges that share a
// flow, tool calls, derived rows whose `_causes[0]` names another row (a marker
// and a `system` row among the candidates, which the judging code refuses to
// follow), scope verdict rows, markers, `system` rows and plain rows. The marks
// are of every kind `selectors.ts` resolves (ids, command, terminal with bounds
// that may hold only an output chunk, flow, ai_session, producer, host) and the
// kinds it cannot ask (a selector it cannot read, an envelope it does not
// understand). The snapshot of the whole project is handed over in a shuffled
// order, so nothing may depend on it.
//
// What is compared: the items (kind, id, reason, redacted, stub chain fields) in
// order, `excluded`, `recordDelivery(...).result`, and the whole summary — except
// `marks.selectorsUnresolvable`. That count is taken over every row of the
// snapshot (a `host` selector answers `cannot-tell` for each row inside its
// bounds), so a smaller snapshot may count fewer. Only the HAR file carries
// `marks`, and the HAR route keeps the whole snapshot (`read-answer.ts`), so no
// answer a closure-read route gives exposes it. The `host` mark whose bounds miss
// the asked rows is generated on purpose, to exercise the exclusion, and one case
// below shows the count differing.

import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { deliver, type DeliverableRow, type DeliveryItem, type DeliveryRequest } from '../../src/core/delivery/deliver'
import { deliveryClosure, type ClosureLookup } from '../../src/core/delivery/closure'
import { judgingRow, type JudgingRow } from '../../src/core/delivery/judging-row'
import { collectDelivery, type LoadedDelivery } from '../../src/core/delivery/read-answer'
import { parseMark, type ParsedMark } from '../../src/core/delivery/selectors'
import type { ScopePolicy } from '../../src/core/scope-evaluator'

const ENG = 'eng-1'
const CAP = 'cap-1'
const IN = '10.0.0.5'
const OUT = '10.9.9.9'
const EXCL = '10.0.0.99'
const TARGETS = [null, IN, OUT, EXCL] as const
const SALTED = 'a'.repeat(64)
const FAR_FUTURE = 5_000

// ── The generated project ─────────────────────────────────────────────────

const KINDS = [
  'cmd_start', 'cmd_out', 'cmd_out_noterm', 'cmd_end', 'sess_out', 'sess_out_noid',
  'http_req', 'http_res', 'http_chunk',
  'tool_call', 'tool_result',
  'derived', 'verdict', 'marker', 'system', 'plain'
] as const
type Kind = (typeof KINDS)[number]

interface RowSpec { kind: Kind; pool: number; target: number; cause: number; ts: number; terminal: number }

const rowSpec: fc.Arbitrary<RowSpec> = fc.record({
  kind: fc.constantFrom(...KINDS),
  pool: fc.integer({ min: 0, max: 2 }),
  target: fc.integer({ min: 0, max: 3 }),
  cause: fc.nat({ max: 30 }),
  ts: fc.integer({ min: 0, max: 20 }),
  terminal: fc.integer({ min: 0, max: 1 })
})

/** The project: row `i` is `r<i>`. A derived row and a verdict name another row of the project. */
function build(specs: readonly RowSpec[]): DeliverableRow[] {
  return specs.map((s, i): DeliverableRow => {
    const id = `r${i}`
    const targetId = TARGETS[s.target]
    const stamp = (producer: string) => ({ producer, ...(targetId ? { target_via: 'explicit' } : {}) })
    const cause = specs.length > 0 ? `r${s.cause % specs.length}` : 'r0'
    const base = { id, timestamp: s.ts, engagementId: ENG, sessionId: CAP, targetId, hash: `h-${id}`, prevHash: `p-${id}` }
    const chained = (agentType: string, data: Record<string, unknown>): DeliverableRow =>
      ({ ...base, agentType, tier: 'chained', data })
    switch (s.kind) {
      case 'cmd_start':
        return chained('shell', { subtype: 'command_start', command_id: `c${s.pool}`, shell: 'zsh', terminalId: `t${s.terminal}`, _ingest: stamp('door') })
      case 'cmd_end':
        return chained('shell', { subtype: 'command_end', command_id: `c${s.pool}`, shell: 'zsh', terminalId: `t${s.terminal}`, _ingest: stamp('door') })
      case 'cmd_out':
        return chained('shell', { subtype: 'command_output', command_id: `c${s.pool}`, shell: 'zsh', terminalId: `t${s.terminal}`, _ingest: stamp('door') })
      // The interactive session a command opened (hooks/redlog-session.py): its
      // own terminal id, the command's `command_id`. Part of that command's
      // operation since ruling 56; without the id, a row of its own.
      case 'sess_out':
        return chained('shell', { subtype: 'session_output', command_id: `c${s.pool}`, terminalId: `s-t${s.terminal}`, _ingest: stamp('door') })
      case 'sess_out_noid':
        return chained('shell', { subtype: 'session_output', terminalId: `s-t${s.terminal}`, _ingest: stamp('door') })
      case 'cmd_out_noterm':
        // A chunk carries no `terminalId` (hooks/redlog-relay.py `_payload`).
        return chained('shell', { subtype: 'command_output', command_id: `c${s.pool}`, shell: 'zsh', _ingest: stamp('door') })
      case 'http_req':
      case 'http_res':
      case 'http_chunk':
        return {
          ...base, agentType: 'scanner', tier: 'logged', hash: undefined, prevHash: null,
          data: {
            subtype: s.kind === 'http_req' ? 'http_request_start' : s.kind === 'http_res' ? 'http_response' : 'http_response_chunk',
            flow_id: `f${s.pool}`, source: 'mitm', _ingest: stamp('door')
          }
        }
      case 'tool_call':
      case 'tool_result':
        return chained('agent', {
          subtype: s.kind, agent: 'claude', session_id: `s${s.terminal}`, tool_use_id: `u${s.pool}`, _ingest: stamp('door')
        })
      case 'derived':
        return chained('loot', { subtype: 'loot', _ingest: stamp('derived'), _causes: [cause] })
      case 'verdict':
        return chained('system', { subtype: 'scope_violation', _ingest: stamp('in-process'), _causes: [cause] })
      case 'marker':
        return chained('marker', { subtype: 'marker', _ingest: stamp('door') })
      case 'system':
        return chained('system', { subtype: 'note', _ingest: stamp('in-process') })
      case 'plain':
        return chained('browser', { subtype: 'page', _ingest: stamp('door') })
    }
  })
}

// ── The generated marks ───────────────────────────────────────────────────

interface MarkSpec { sel: number; decision: 'withhold' | 'deliver' | 'clear'; a: number; b: number; ids: number[]; pool: number }

const markSpec: fc.Arbitrary<MarkSpec> = fc.record({
  sel: fc.integer({ min: 0, max: 9 }),
  decision: fc.constantFrom('withhold', 'deliver', 'clear'),
  a: fc.integer({ min: 0, max: 20 }),
  b: fc.integer({ min: 0, max: 20 }),
  ids: fc.array(fc.nat({ max: 30 }), { maxLength: 4 }),
  pool: fc.integer({ min: 0, max: 2 })
})

function buildMark(s: MarkSpec, size: number, order: number): ParsedMark {
  const from = Math.min(s.a, s.b), to = Math.max(s.a, s.b)
  const envelope = (selector: unknown, extra: Record<string, unknown> = {}) =>
    ({ v: 1, decision: s.decision, reason: s.decision === 'deliver' ? 'answer' : 'operator-excluded', selector, ...extra })
  switch (s.sel) {
    case 0: return parseMark(envelope({ t: 'ids', ids: [...new Set(s.ids.map((i) => `r${i % Math.max(size, 1)}`))] }), order)
    case 1: return parseMark(envelope({ t: 'command_id', commandId: `c${s.pool}` }), order)
    // Bounds that hold only some rows: an output chunk with no `terminalId` is covered by its command's terminal.
    case 2: return parseMark(envelope({ t: 'terminal', terminalId: `t${s.pool % 2}`, from, to }), order)
    // Half of these name a session's own terminal: the mark reaches the command through its session rows.
    case 3: return parseMark(envelope({ t: 'terminal', terminalId: `${s.a % 2 === 1 ? 's-t' : 't'}${s.pool % 2}`, from, to: null }), order)
    case 4: return parseMark(envelope({ t: 'flow_ids', flowIds: [`f${s.pool}`] }), order)
    case 5: return parseMark(envelope({ t: 'ai_session', sessionId: `s${s.pool % 2}`, from, to }), order)
    case 6: return parseMark(envelope({ t: 'producer', producer: s.pool === 0 ? 'derived' : 'door', from, to }), order)
    // A `host` selector answers `cannot-tell` inside its bounds. Bounds beyond every row (`FAR_FUTURE`) miss the asked rows.
    case 7: return parseMark(envelope({ t: 'host', hostSaltedSha256: SALTED, from, to }), order)
    case 8: return parseMark(envelope({ t: 'host', hostSaltedSha256: SALTED, from: FAR_FUTURE, to: FAR_FUTURE + 10 }), order)
    // A selector this build cannot read, and an envelope it does not understand.
    default: return s.pool === 0
      ? parseMark(envelope({ t: 'not-a-kind' }), order)
      : parseMark({ v: 9, decision: s.decision, reason: 'answer', selector: { t: 'command_id', commandId: `c${s.pool}` } }, order)
  }
}

const SCOPES: ScopePolicy[] = [
  { targets: [IN], excludeTargets: [EXCL] },
  { targets: [], excludeTargets: [] },
  { targets: [IN, OUT], excludeTargets: [] }
]

interface World {
  rows: DeliverableRow[]
  asked: DeliverableRow[]
  marks: ParsedMark[]
  scope: ScopePolicy
  includeOutOfScope: boolean
  shuffle: number
}

const worldArb: fc.Arbitrary<World> = fc.record({
  specs: fc.array(rowSpec, { minLength: 1, maxLength: 24 }),
  mask: fc.array(fc.boolean(), { minLength: 24, maxLength: 24 }),
  marks: fc.array(markSpec, { maxLength: 5 }),
  scope: fc.constantFrom(...SCOPES),
  includeOutOfScope: fc.boolean(),
  shuffle: fc.nat({ max: 1000 })
}).map(({ specs, mask, marks, scope, includeOutOfScope, shuffle }) => {
  const rows = build(specs)
  return {
    rows,
    asked: rows.filter((_, i) => mask[i]),
    marks: marks.map((m, i) => buildMark(m, rows.length, i)),
    scope, includeOutOfScope, shuffle
  }
})

// ── What is compared ──────────────────────────────────────────────────────

/** The whole project's lookup: what the loader answers from SQL, in memory. It
 *  answers loosely on purpose (any row carrying one of the ids), so the closure's
 *  own `operationKey` filter is what is tested. */
function lookupOver(rows: readonly DeliverableRow[]): ClosureLookup {
  return {
    rowsById: (ids) => rows.filter((r) => ids.includes(r.id)).map((r) => judgingRow(r)),
    rowsOfOperations: (refs) => rows.filter((r) => {
      const d = r.data
      return (typeof d.command_id === 'string' && refs.commandIds.includes(d.command_id))
        || (typeof d.flow_id === 'string' && refs.flowIds.includes(d.flow_id))
        || (typeof d.tool_use_id === 'string' && refs.toolUseIds.includes(d.tool_use_id))
    }).map((r) => judgingRow(r))
  }
}

/** A deterministic shuffle, so the whole snapshot's order is nobody's business. */
function shuffled<T>(list: readonly T[], seed: number): T[] {
  const out = [...list]
  let x = seed + 1
  for (let i = out.length - 1; i > 0; i--) {
    x = (x * 1103515245 + 12345) % 2147483648
    const j = x % (i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function requestOver(world: World, snapshot: readonly JudgingRow[]): LoadedDelivery<DeliverableRow> {
  const request: DeliveryRequest<DeliverableRow> = {
    rows: world.asked, snapshot, marks: world.marks, scope: world.scope, includeOutOfScope: world.includeOutOfScope,
    isCleared: () => false, replacementsOf: () => ({})
  }
  return { ...request, chainHead: null, basis: { chainedMaxRowId: 0, loggedMaxRowId: 0, takenAt: 0 } }
}

const wholeOf = (world: World): JudgingRow[] => shuffled(world.rows.map((r) => judgingRow(r)), world.shuffle)
const closureOf = (world: World, closure = deliveryClosure): JudgingRow[] =>
  closure(world.asked.map((r) => judgingRow(r)), lookupOver(world.rows))

function answerOf(loaded: LoadedDelivery<DeliverableRow>) {
  const items: DeliveryItem<DeliverableRow>[] = [...deliver(loaded)]
  const answer = collectDelivery(loaded, items)
  const shape = items.map((item) => item.kind === 'row'
    ? { kind: item.kind, id: item.row.id, reason: item.reason, redacted: item.redacted }
    : item.kind === 'stub' ? item : { kind: item.kind })
  // `marks.selectorsUnresolvable` is left out: see the header.
  const { marks, ...summary } = answer.summary
  const { selectorsUnresolvable: _left, ...markCounts } = marks
  return { shape, excluded: answer.excluded, result: answer.delivery.result, summary, markCounts, selectorsUnresolvable: marks.selectorsUnresolvable }
}

function compare(world: World, closure = deliveryClosure): void {
  const whole = answerOf(requestOver(world, wholeOf(world)))
  const small = answerOf(requestOver(world, closureOf(world, closure)))
  const { selectorsUnresolvable: _a, ...w } = whole
  const { selectorsUnresolvable: _b, ...s } = small
  expect(s).toEqual(w)
}

describe('deliver over the closure equals deliver over the whole project (T016, D5b)', () => {
  it('holds for generated projects, marks, scopes and asked rows', async () => {
    await fc.assert(fc.property(worldArb, (world) => { compare(world) }), { numRuns: 400, seed: 20261205 })
  })

  it('the closure is a strict part of the project often enough for the property to mean something', async () => {
    let smaller = 0, withSource = 0, withSiblings = 0
    await fc.assert(fc.property(worldArb, (world) => {
      const closure = closureOf(world)
      if (closure.length < world.rows.length) smaller++
      const askedIds = new Set(world.asked.map((r) => r.id))
      if (closure.some((r) => !askedIds.has(r.id) && world.asked.some((a) => (a.data._causes as string[] | undefined)?.[0] === r.id))) withSource++
      if (closure.some((r) => !askedIds.has(r.id) && world.asked.some((a) => a.data.command_id !== undefined && a.data.command_id === r.data.command_id))) withSiblings++
    }), { numRuns: 400, seed: 20261205 })
    expect(smaller).toBeGreaterThan(100)
    expect(withSource).toBeGreaterThan(10)
    expect(withSiblings).toBeGreaterThan(10)
  })

  it('the one count it does not hold: a host mark whose bounds miss the asked rows', () => {
    const rows = build([
      { kind: 'cmd_start', pool: 0, target: 1, cause: 0, ts: 1, terminal: 0 },
      { kind: 'plain', pool: 0, target: 1, cause: 0, ts: 3, terminal: 0 }
    ])
    const marks = [parseMark({ v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'host', hostSaltedSha256: SALTED, from: 2, to: 4 } }, 0)]
    // Asked: the command only. The host mark's bounds hold the plain row, which is not in the closure.
    const world: World = { rows, asked: [rows[0]], marks, scope: SCOPES[0], includeOutOfScope: false, shuffle: 0 }
    const whole = answerOf(requestOver(world, wholeOf(world)))
    const small = answerOf(requestOver(world, closureOf(world)))
    expect(whole.selectorsUnresolvable).toBe(1)
    expect(small.selectorsUnresolvable).toBe(0)
    // Everything a closure read exposes is equal all the same.
    compare(world)
  })
})
