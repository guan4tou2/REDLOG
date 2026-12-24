// Spec 077 T003, T023 — `deliveryOf`: a row's delivery state, one cell at a
// time.
//
// Every row here is hand-built, so the table says what the function does without
// a database, a project or a clock. `operation-unit.test.ts` is the other half:
// the same function with marks resolved per operation, and one block of rows the
// pipeline really stored.
//
// The order of the cases is FR-004's: cleared, then the mark in effect, then the
// scope. Each cell is its own case so a failure names the rule it broke.

import { describe, expect, it } from 'vitest'
import {
  deliveryOf, resolveMarks,
  type DeliveryContext, type DeliveryRow, type DeliveryState
} from '../../src/core/delivery/state'
import { parseMark, type MarkDecision, type MarkReason, type ParsedMark, type Selector } from '../../src/core/delivery/selectors'
import type { ScopePolicy } from '../../src/core/scope-evaluator'

const ENG = 'eng-1'
const CAP = 'cap-1'
const T0 = Date.UTC(2026, 11, 4, 9, 0, 0)

const IN = '10.0.0.5'
const OUTSIDE = '10.9.9.9'
const EXCLUDED = '10.0.0.99'

/** Allow-listed, one declared exclusion, and one address that is neither. */
const SCOPED: ScopePolicy = { targets: [IN], excludeTargets: [EXCLUDED] }
/** No allow-list and no exclusions: `classifyScope` answers `no-scope`, which
 *  delivery reads as `unconfirmed` (FR-112 item 1). */
const NO_SCOPE: ScopePolicy = { targets: [], excludeTargets: [] }

interface RowInit {
  id: string
  agentType?: string
  targetId?: string | null
  /** `_ingest.target_via`; `null` leaves the row with no `_ingest` at all. */
  via?: string | null
  producer?: string
  data?: Record<string, unknown>
  timestamp?: number
}

/** A stored row, with the `_ingest` stamp shape `db/event-write.ts` writes. */
const row = ({
  id, agentType = 'shell', targetId = null, via = targetId ? 'extracted' : 'none',
  producer = 'in-process', data = {}, timestamp = T0
}: RowInit): DeliveryRow => ({
  id, timestamp, engagementId: ENG, sessionId: CAP, agentType, targetId,
  data: { ...data, ...(via === null ? {} : { _ingest: { producer, target_via: via } }) }
})

/** A shell row: `command_start` unless `data` says otherwise. */
const shellRow = (id: string, targetId: string | null = null, data: Record<string, unknown> = {}): DeliveryRow =>
  row({ id, agentType: 'shell', targetId, data: { subtype: 'command_start', command: 'nmap -sV', command_id: `c-${id}`, shell: 'zsh', terminalId: 't1', ...data } })

/** An HTTP row from the capture proxy. */
const httpRow = (id: string, targetId: string | null = null, data: Record<string, unknown> = {}): DeliveryRow =>
  row({ id, agentType: 'scanner', targetId, data: { subtype: 'http_request_start', flow_id: `f-${id}`, ...data } })

/** A DNS row from the capture proxy. */
const dnsRow = (id: string, targetId: string | null = null, data: Record<string, unknown> = {}): DeliveryRow =>
  row({ id, agentType: 'dns', targetId, data: { subtype: 'dns_query', ...data } })

/** An AI tool row. */
const toolRow = (id: string, targetId: string | null = null, data: Record<string, unknown> = {}): DeliveryRow =>
  row({ id, agentType: 'agent', targetId, data: { subtype: 'tool_call', tool_use_id: `u-${id}`, session_id: 'conv-1', agent: 'claude-code', ...data } })

/** A row the pipeline made from another one. */
const derivedRow = (id: string, causeId: string, targetId: string | null, data: Record<string, unknown> = {}): DeliveryRow =>
  row({ id, agentType: 'loot', targetId, producer: 'derived', via: targetId ? 'command' : 'none', data: { subtype: 'loot', _causes: [causeId], ...data } })

/** A `system:*` row, written in-process. */
const systemRow = (id: string, subtype: string, targetId: string | null = null, data: Record<string, unknown> = {}): DeliveryRow =>
  row({ id, agentType: 'system', targetId, via: targetId ? 'explicit' : 'none', data: { subtype, ...data } })

/** A marker row. */
const markerRow = (id: string, targetId: string | null = null): DeliveryRow =>
  row({ id, agentType: 'marker', targetId, via: targetId ? 'explicit' : 'none', data: { subtype: 'marker' } })

/** A mark as the loader hands it over: read out of stored data, at `order`. */
const mark = (order: number, decision: MarkDecision, reason: MarkReason, selector: Selector): ParsedMark =>
  parseMark({ v: 1, decision, reason, selector }, order)

const ids = (order: number, decision: MarkDecision, reason: MarkReason, ...named: string[]): ParsedMark =>
  mark(order, decision, reason, { t: 'ids', ids: named })

interface CtxOptions {
  scope?: ScopePolicy
  includeOutOfScope?: boolean
  cleared?: readonly string[]
  marks?: readonly ParsedMark[]
  rows?: readonly DeliveryRow[]
  sourceOf?: (id: string) => DeliveryRow | undefined
}

const context = (o: CtxOptions = {}): DeliveryContext => ({
  scope: o.scope ?? SCOPED,
  includeOutOfScope: o.includeOutOfScope ?? false,
  isCleared: (id) => (o.cleared ?? []).includes(id),
  marks: resolveMarks(o.marks ?? [], o.rows ?? []),
  sourceOf: o.sourceOf ?? (() => undefined)
})

/** The state of one row, with `rows` defaulting to that row alone. */
const stateOf = (r: DeliveryRow, o: CtxOptions = {}): DeliveryState =>
  deliveryOf(r, context({ ...o, rows: o.rows ?? [r] }))

const deliver = (reason: 'in-scope' | 'answer' | 'rule' | 'included-this-export'): DeliveryState => ({ state: 'deliver', reason })
const withhold = (reason: 'operator-excluded' | 'out-of-scope' | 'cleared'): DeliveryState => ({ state: 'withhold', reason })
const ask = (reason: 'undetermined' | 'rule-scope-conflict' = 'undetermined'): DeliveryState => ({ state: 'ask', reason })

// ── FR-004's order ─────────────────────────────────────────────────────────

describe('FR-004: cleared, then the mark, then the scope', () => {
  it('cleared beats a `deliver` mark on the same row', () => {
    const r = shellRow('e1', IN)
    expect(stateOf(r, { cleared: ['e1'], marks: [ids(1, 'deliver', 'answer', 'e1')] })).toEqual(withhold('cleared'))
  })

  it('cleared beats in-scope', () => {
    const r = shellRow('e1', IN)
    expect(stateOf(r, { cleared: ['e1'] })).toEqual(withhold('cleared'))
  })

  it('a `withhold` mark beats in-scope', () => {
    const r = shellRow('e1', IN)
    expect(stateOf(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'e1')] })).toEqual(withhold('operator-excluded'))
  })

  it('a `deliver` mark beats out-of-scope', () => {
    const r = shellRow('e1', OUTSIDE)
    expect(stateOf(r, { marks: [ids(1, 'deliver', 'answer', 'e1')] })).toEqual(deliver('answer'))
  })

  it('a `deliver` mark beats `no-target`', () => {
    const r = shellRow('e1', null)
    expect(stateOf(r, { marks: [ids(1, 'deliver', 'answer', 'e1')] })).toEqual(deliver('answer'))
  })

  it('a `withhold` mark with reason `answer` is still a withhold', () => {
    // The operator answered a question group with "do not deliver": the reason
    // records how the decision was reached, not what it does.
    const r = shellRow('e1', IN)
    expect(stateOf(r, { marks: [ids(1, 'withhold', 'answer', 'e1')] })).toEqual(withhold('operator-excluded'))
  })

  it('no mark and no target: asked about', () => {
    expect(stateOf(shellRow('e1', null))).toEqual(ask())
  })
})

// ── FR-021's table ─────────────────────────────────────────────────────────

describe('FR-021: where the row stands in the scope', () => {
  it('a marker row with an out-of-scope target is delivered', () => {
    expect(stateOf(markerRow('e1', OUTSIDE))).toEqual(deliver('in-scope'))
  })

  it('a `system:*` row with an out-of-scope target is delivered', () => {
    expect(stateOf(systemRow('e1', 'scope_recomputed', OUTSIDE))).toEqual(deliver('in-scope'))
  })

  it('an in-scope target is delivered', () => {
    expect(stateOf(shellRow('e1', IN))).toEqual(deliver('in-scope'))
  })

  it('an out-of-scope DNS row is asked about', () => {
    expect(stateOf(dnsRow('e1', OUTSIDE))).toEqual(ask())
  })

  it('an out-of-scope row is withheld', () => {
    expect(stateOf(shellRow('e1', OUTSIDE))).toEqual(withhold('out-of-scope'))
  })

  it('an out-of-scope row is delivered as included when this export includes it', () => {
    expect(stateOf(shellRow('e1', OUTSIDE), { includeOutOfScope: true })).toEqual(deliver('included-this-export'))
  })

  it('a project with no declared scope is unconfirmed, so asked about', () => {
    expect(stateOf(shellRow('e1', IN), { scope: NO_SCOPE })).toEqual(ask())
  })

  it('a declared exclusion is out of scope', () => {
    expect(stateOf(shellRow('e1', EXCLUDED))).toEqual(withhold('out-of-scope'))
  })

  it('a row with no target is asked about', () => {
    expect(stateOf(shellRow('e1', null))).toEqual(ask())
  })

  it('an in-scope DNS row is delivered', () => {
    // FR-021's `dns` row asks about an out-of-scope one; in scope it is a row
    // like any other.
    expect(stateOf(dnsRow('e1', IN))).toEqual(deliver('in-scope'))
  })
})

// ── FR-022: the vias ───────────────────────────────────────────────────────

describe('FR-022: every via is a determined target, and none is not', () => {
  const VIAS = ['explicit', 'extracted', 'operator-selected', 'command'] as const

  it.each(VIAS)('`%s` on an in-scope target is delivered', (via) => {
    const r = row({ id: 'e1', targetId: IN, via })
    expect(stateOf(r)).toEqual(deliver('in-scope'))
  })

  it.each(VIAS)('`%s` on an out-of-scope target is withheld', (via) => {
    const r = row({ id: 'e1', targetId: OUTSIDE, via })
    expect(stateOf(r)).toEqual(withhold('out-of-scope'))
  })

  it('`none` is no determined target: asked about', () => {
    const r = row({ id: 'e1', targetId: null, via: 'none' })
    expect(stateOf(r)).toEqual(ask())
  })

  it('a row with no `_ingest` is not understood, so asked about', () => {
    // Never guessed from `targetId` alone (FR-112): an unknown row is asked
    // about even when it carries an address.
    const r = row({ id: 'e1', targetId: IN, via: null })
    expect(stateOf(r)).toEqual(ask())
  })

  it('a `remote:<name>` producer row is judged by its own target', () => {
    // The remote machine is the operator's own (R12), so its name is never the
    // target; the row's own fields give one.
    const inScope = row({ id: 'e1', targetId: IN, via: 'extracted', producer: 'remote:jump' })
    expect(stateOf(inScope)).toEqual(deliver('in-scope'))
    const outOfScope = row({ id: 'e2', targetId: OUTSIDE, via: 'extracted', producer: 'remote:jump' })
    expect(stateOf(outOfScope)).toEqual(withhold('out-of-scope'))
  })
})

// ── T023: the DNS and pivot rows, and "include out of scope" ───────────────

describe('T023: out-of-scope DNS rows are asked about, not withheld', () => {
  it.each(['dns_query', 'dns_response'])('an out-of-scope %s is asked about', (subtype) => {
    expect(stateOf(dnsRow('e1', OUTSIDE, { subtype }))).toEqual(ask())
  })

  it.each(['dns_query', 'dns_response'])('an out-of-scope %s stays asked about when this export includes out-of-scope rows', (subtype) => {
    // "Include out of scope this time" changes only rows that would be
    // `out-of-scope` (FR-004). The DNS row is not one of them: FR-021 asks
    // about it.
    expect(stateOf(dnsRow('e1', OUTSIDE, { subtype }), { includeOutOfScope: true })).toEqual(ask())
  })

  it('the same out-of-scope host on a shell command and on an HTTP row is withheld', () => {
    expect(stateOf(shellRow('e1', OUTSIDE, { command: `nmap -sV ${OUTSIDE}` }))).toEqual(withhold('out-of-scope'))
    expect(stateOf(httpRow('e2', OUTSIDE))).toEqual(withhold('out-of-scope'))
  })

  it('the same host is included when this export includes out-of-scope rows', () => {
    expect(stateOf(shellRow('e1', OUTSIDE, { command: `nmap -sV ${OUTSIDE}` }), { includeOutOfScope: true }))
      .toEqual(deliver('included-this-export'))
    expect(stateOf(httpRow('e2', OUTSIDE), { includeOutOfScope: true })).toEqual(deliver('included-this-export'))
  })

  it('including out-of-scope rows does not answer an unconfirmed row', () => {
    expect(stateOf(shellRow('e1', IN), { scope: NO_SCOPE, includeOutOfScope: true })).toEqual(ask())
  })

  it('including out-of-scope rows does not answer a row with no target', () => {
    expect(stateOf(shellRow('e1', null), { includeOutOfScope: true })).toEqual(ask())
  })

  it('including out-of-scope rows does not override an operator exclusion', () => {
    expect(stateOf(shellRow('e1', OUTSIDE), {
      includeOutOfScope: true, marks: [ids(1, 'withhold', 'operator-excluded', 'e1')]
    })).toEqual(withhold('operator-excluded'))
  })

  it('including out-of-scope rows does not override a cleared row', () => {
    expect(stateOf(shellRow('e1', OUTSIDE), { includeOutOfScope: true, cleared: ['e1'] })).toEqual(withhold('cleared'))
  })

  // T061: the setup command is evidence that requires review.
  const PIVOTS = [
    'ssh -D 1080 me@10.9.9.9',
    'sshuttle -r me@10.9.9.9 10.10.0.0/16',
    'chisel client 10.9.9.9:8080 R:socks',
    'ligolo -connect 10.9.9.9:11601'
  ]

  it.each(PIVOTS)('T061: an out-of-scope pivot command is asked about: %s', (command) => {
    const r = shellRow('e1', OUTSIDE, { command })
    expect(stateOf(r)).toEqual(ask())
    expect(stateOf(r, { includeOutOfScope: true })).toEqual(ask())
  })

  // The setup is read by the tunnel reader (`tunnelsInCommand`), in the row's
  // own shell. A line it refuses, or reads as no such tunnel, is not a setup:
  // its out-of-scope target is withheld like any other row's.
  const outside = (command: string, shell = 'zsh'): DeliveryState => stateOf(shellRow('e1', OUTSIDE, { command, shell }))

  it.each([
    'ligolo-ng -connect 10.9.9.9:11601',
    'agent -connect 10.9.9.9:11601 -ignore-cert',
    'ssh -oDynamicForward=1080 me@10.9.9.9',
    'cd /tmp && ssh -D 1080 me@10.9.9.9'
  ])('T061: the tunnel reader reads a setup in: %s', (command) => {
    expect(outside(command)).toEqual(ask())
  })

  it.each([
    'chisel client 10.9.9.9:8080',
    'chisel client --mystery 10.9.9.9:8080 socks',
    'sshuttle --mystery -r me@10.9.9.9 10.10.0.0/16',
    'ssh -D $PORT me@10.9.9.9',
    'ligolo -connect',
    'ssh -L 8080:10.0.0.5:80 me@10.9.9.9',
    'autossh -M 0 -D 1080 -N me@10.9.9.9'
  ])('T061: no setup the tunnel reader can claim: %s', (command) => {
    expect(outside(command)).toEqual(withhold('out-of-scope'))
  })

  it('T061: the line is read in the row\'s recorded shell', () => {
    expect(outside("ssh -D 1080 'me@10.9.9.9'", 'powershell')).toEqual(ask())
    expect(outside('ligolo -connect 10.9.9.9:11601', 'pwsh')).toEqual(ask())
    expect(outside('chisel client 10.9.9.9:8080 R:socks &', 'bash')).toEqual(ask())
    // PowerShell's `&` and `$` are refused, so the line claims no setup.
    expect(outside('chisel client 10.9.9.9:8080 R:socks &', 'powershell')).toEqual(withhold('out-of-scope'))
    expect(outside('ssh -D 1080 me@$env:JUMP', 'powershell')).toEqual(withhold('out-of-scope'))
  })
})

// ── Derived rows ───────────────────────────────────────────────────────────

describe('a derived row takes its source row’s state (FR-022 item 5)', () => {
  const withSource = (source: DeliveryRow, derived: DeliveryRow, o: CtxOptions = {}): DeliveryState =>
    deliveryOf(derived, context({ ...o, rows: [source, derived], sourceOf: (id) => (id === source.id ? source : undefined) }))

  it('an in-scope command: the derived row is delivered', () => {
    const command = shellRow('c1', IN)
    expect(withSource(command, derivedRow('d1', 'c1', IN))).toEqual(deliver('in-scope'))
  })

  it('an out-of-scope command: the derived row is withheld', () => {
    const command = shellRow('c1', OUTSIDE)
    expect(withSource(command, derivedRow('d1', 'c1', OUTSIDE))).toEqual(withhold('out-of-scope'))
  })

  it('a command with no target: the derived row is asked about', () => {
    const command = shellRow('c1', null)
    expect(withSource(command, derivedRow('d1', 'c1', null))).toEqual(ask())
  })

  it('a cleared command: the derived row is withheld as cleared', () => {
    const command = shellRow('c1', IN)
    expect(withSource(command, derivedRow('d1', 'c1', IN), { cleared: ['c1'] })).toEqual(withhold('cleared'))
  })

  it('a withheld command takes a derived row that has an earlier `deliver` mark of its own', () => {
    const command = shellRow('c1', IN)
    const derived = derivedRow('d1', 'c1', IN)
    expect(withSource(command, derived, {
      marks: [ids(1, 'deliver', 'answer', 'd1'), ids(2, 'withhold', 'operator-excluded', 'c1')]
    })).toEqual(withhold('operator-excluded'))
  })

  it('a withheld command takes a derived row that has a later `deliver` mark of its own', () => {
    const command = shellRow('c1', IN)
    const derived = derivedRow('d1', 'c1', IN)
    expect(withSource(command, derived, {
      marks: [ids(1, 'withhold', 'operator-excluded', 'c1'), ids(2, 'deliver', 'answer', 'd1')]
    })).toEqual(withhold('operator-excluded'))
  })

  it('a `withhold` mark on the derived row only withholds the derived row', () => {
    const command = shellRow('c1', IN)
    const derived = derivedRow('d1', 'c1', IN)
    const marks = [ids(1, 'withhold', 'operator-excluded', 'd1')]
    expect(withSource(command, derived, { marks })).toEqual(withhold('operator-excluded'))
    expect(stateOf(command, { marks })).toEqual(deliver('in-scope'))
  })

  it('a `deliver` mark on the derived row delivers it while the command is still asked about', () => {
    const command = shellRow('c1', null)
    const derived = derivedRow('d1', 'c1', null)
    const marks = [ids(1, 'deliver', 'answer', 'd1')]
    expect(withSource(command, derived, { marks })).toEqual(deliver('answer'))
    expect(stateOf(command, { marks })).toEqual(ask())
  })

  it('the derived row itself cleared: withheld as cleared whatever the command is', () => {
    const command = shellRow('c1', IN)
    const derived = derivedRow('d1', 'c1', IN)
    expect(withSource(command, derived, { cleared: ['d1'] })).toEqual(withhold('cleared'))
  })

  it('a derived row with no `_causes` is judged by its own target', () => {
    const command = shellRow('c1', IN)
    const derived = row({ id: 'd1', agentType: 'loot', targetId: OUTSIDE, producer: 'derived', via: 'command', data: { subtype: 'loot' } })
    expect(withSource(command, derived)).toEqual(withhold('out-of-scope'))
  })

  it('a derived row whose source the caller does not have is judged by its own target', () => {
    const command = shellRow('c1', IN)
    const derived = derivedRow('d1', 'missing', OUTSIDE)
    expect(withSource(command, derived)).toEqual(withhold('out-of-scope'))
  })

  it('two hops: the outer row takes the middle row’s own answer, not the command’s', () => {
    // The middle row is out of scope on its own fields while the command it was
    // made from is in scope. One hop only: the outer row reads the middle row
    // and never asks it for its source.
    const command = shellRow('c1', IN)
    const middle = derivedRow('m1', 'c1', OUTSIDE)
    const outer = derivedRow('o1', 'm1', OUTSIDE)
    const lookup = (id: string): DeliveryRow | undefined => ({ c1: command, m1: middle })[id]
    expect(deliveryOf(outer, context({ rows: [command, middle, outer], sourceOf: lookup }))).toEqual(withhold('out-of-scope'))
  })

  it('a scope verdict row written by a recompute takes the source row’s state', () => {
    // The fields are exactly the ones `scope-recompute-run.ts:291–312` writes.
    const source = shellRow('s1', IN)
    const summary = systemRow('sum1', 'scope_recomputed')
    const verdict = systemRow('v1', 'scope_violation', OUTSIDE, {
      authority: 'policy', severity: 'high', target: OUTSIDE, action: 'nmap', source: 'shell',
      distance: 'unrelated', judged: 'retroactive', recompute_id: 'sum1',
      source_ts: T0, source_tier: 'chained', _causes: ['s1', 'sum1']
    })
    const lookup = (id: string): DeliveryRow | undefined => ({ s1: source, sum1: summary })[id]
    expect(deliveryOf(verdict, context({ rows: [source, summary, verdict], sourceOf: lookup }))).toEqual(deliver('in-scope'))
  })

  it('a scope verdict row whose source is a `system:*` row is judged by its own target', () => {
    // A real `scope_recomputed` row carries no target (`scope-recompute-run.ts`
    // 253–285 passes no `targetId`), so the summary is built with none. The
    // verdict's own target is out of scope, and it must not pass as "a system
    // row is delivered".
    const summary = systemRow('sum1', 'scope_recomputed')
    const verdict = systemRow('v1', 'scope_violation', OUTSIDE, {
      authority: 'policy', severity: 'high', target: OUTSIDE, action: 'nmap', source: 'shell',
      distance: 'unrelated', judged: 'retroactive', recompute_id: 'sum1',
      source_ts: T0, source_tier: 'chained', _causes: ['sum1', 'sum1']
    })
    const lookup = (id: string): DeliveryRow | undefined => ({ sum1: summary })[id]
    expect(deliveryOf(verdict, context({ rows: [summary, verdict], sourceOf: lookup })))
      .toEqual(withhold('out-of-scope'))
  })

  it('a scope verdict row whose source command is withheld is withheld with it', () => {
    // The same fields as the case above, with the source command marked. The
    // verdict row also carries a `deliver` mark of its own, so the source's
    // `withhold` is the only thing that can produce this answer: the in-scope
    // source, the system pass and the own `deliver` all say `deliver`.
    const source = shellRow('s1', IN)
    const summary = systemRow('sum1', 'scope_recomputed')
    const verdict = systemRow('v1', 'scope_violation', OUTSIDE, {
      authority: 'policy', severity: 'high', target: OUTSIDE, action: 'nmap', source: 'shell',
      distance: 'unrelated', judged: 'retroactive', recompute_id: 'sum1',
      source_ts: T0, source_tier: 'chained', _causes: ['s1', 'sum1']
    })
    const lookup = (id: string): DeliveryRow | undefined => ({ s1: source, sum1: summary })[id]
    const marks = [ids(1, 'withhold', 'operator-excluded', 's1'), ids(2, 'deliver', 'answer', 'v1')]
    expect(deliveryOf(verdict, context({ rows: [source, summary, verdict], sourceOf: lookup, marks })))
      .toEqual(withhold('operator-excluded'))
    // And the same row with no mark of its own: still the source's answer.
    expect(deliveryOf(verdict, context({ rows: [source, summary, verdict], sourceOf: lookup, marks: [marks[0]] })))
      .toEqual(withhold('operator-excluded'))
  })

  it('a mark of an unknown version naming the derived row asks about it, and leaves the command alone', () => {
    const command = shellRow('c1', IN)
    const derived = derivedRow('d1', 'c1', IN)
    const unknown = parseMark({ v: 2, decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: ['d1'] } }, 1)
    expect(unknown.understood).toBe(false)
    expect(withSource(command, derived, { marks: [unknown] })).toEqual(ask())
    expect(stateOf(command, { marks: [unknown] })).toEqual(deliver('in-scope'))
  })

  it('a derived row of an out-of-scope command is included when this export includes out-of-scope rows', () => {
    const command = shellRow('c1', OUTSIDE)
    const derived = derivedRow('d1', 'c1', OUTSIDE)
    expect(withSource(command, derived, { includeOutOfScope: true })).toEqual(deliver('included-this-export'))
  })

  it('a `system:scope_cleared` row goes with the host it names: ruling 24 (spec 077 Q21)', () => {
    expect(stateOf(systemRow('e1', 'scope_cleared', OUTSIDE))).toEqual(withhold('out-of-scope'))
    expect(stateOf(systemRow('e2', 'scope_cleared', EXCLUDED))).toEqual(withhold('out-of-scope'))
    expect(stateOf(systemRow('e3', 'scope_cleared', IN))).toEqual(deliver('in-scope'))
    expect(stateOf(systemRow('e4', 'scope_cleared', OUTSIDE), { includeOutOfScope: true })).toEqual(deliver('included-this-export'))
    expect(stateOf(systemRow('e5', 'scope_cleared', IN), { scope: NO_SCOPE })).toEqual(ask())
  })

  it('a marker that carries the `scope_cleared` subtype is still a marker, and is delivered', () => {
    // Ruling 24 is about the recompute's own `system` row. A marker an outside
    // tool posts is judged as a marker (FR-021).
    expect(stateOf(row({ id: 'm1', agentType: 'marker', targetId: OUTSIDE, via: 'explicit', data: { subtype: 'scope_cleared' } }))).toEqual(deliver('in-scope'))
  })

  it('a `system:scope_recomputed` row is delivered: ruling 21 (Q17) keeps it and takes the host names out', () => {
    expect(stateOf(systemRow('e1', 'scope_recomputed', OUTSIDE))).toEqual(deliver('in-scope'))
  })

  it('an `ids` mark withholds a `system:*` row', () => {
    const r = systemRow('e1', 'scope_recomputed', IN)
    expect(stateOf(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'e1')] })).toEqual(withhold('operator-excluded'))
  })

  it('a `terminal` mark whose bounds include a `system:*` row does not withhold it', () => {
    // Only an id selector may cover a marker or a `system:*` row. The row
    // carries a `terminalId` and sits inside the bounds, so the answer is the
    // selector rule's and not "it has no terminal to match".
    const r = systemRow('e1', 'scope_recomputed', IN, { terminalId: 't1' })
    const terminal = mark(1, 'withhold', 'operator-excluded', { t: 'terminal', terminalId: 't1', from: T0 - 1000, to: T0 + 1000 })
    expect(stateOf(r, { marks: [terminal] })).toEqual(deliver('in-scope'))
  })
})

// ── a mark is always delivered (spec Edge Cases, FR-002) ───────────────────
//
// A `system:delivery_mark` row says what was withheld and when that was
// withdrawn, and it copies none of the content. A recipient who cannot see it
// cannot check the operator's decisions against the bundle, so no mark changes a
// mark's own state, whatever selector names it. The row is judged as the
// `system` row it is.

describe('a `system:delivery_mark` row is always delivered', () => {
  /** The operator's decision, as it is stored: a `system` row with the mark's data. */
  const deliveryMarkRow = (id: string, targetId: string | null = IN): DeliveryRow =>
    systemRow(id, 'delivery_mark', targetId, {
      v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-9'] }
    })

  it('is delivered when a `withhold` mark names it by id', () => {
    const r = deliveryMarkRow('m1')
    expect(stateOf(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'm1')] })).toEqual(deliver('in-scope'))
  })

  it('is delivered when a mark it cannot read names it by id', () => {
    const r = deliveryMarkRow('m1')
    // v2 is a shape this build does not understand; its `ids` selector is still
    // read, and still cannot reach a mark row.
    const odd = parseMark({ v: 2, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['m1'] } }, 1)
    expect(odd.understood).toBe(false)
    expect(stateOf(r, { marks: [odd] })).toEqual(deliver('in-scope'))
  })

  it('another `system` row named the same way is still withheld', () => {
    // The exemption is about a mark, not about `system` rows: an id selector may
    // still cover any other `system:*` row.
    const r = systemRow('e1', 'config_changed', IN)
    expect(stateOf(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'e1')] })).toEqual(withhold('operator-excluded'))
  })

  it('a `marker` row carrying the subtype is still withheld', () => {
    // An outside tool may post a `marker`, and a marker that carries this subtype
    // is not a mark: the rule asks for a `system` row.
    const r = row({ id: 'k1', agentType: 'marker', targetId: IN, via: 'explicit', data: { subtype: 'delivery_mark' } })
    expect(stateOf(r, { marks: [ids(1, 'withhold', 'operator-excluded', 'k1')] })).toEqual(withhold('operator-excluded'))
  })
})

describe('S45: a mark amendment goes with the mark it amends', () => {
  const amendmentRow = (id: string, causes?: readonly string[], targetId: string | null = null): DeliveryRow =>
    row({ id, agentType: 'marker', targetId, via: targetId ? 'explicit' : 'none', data: { subtype: 'amended', ...(causes ? { _causes: causes } : {}) } })

  const MARK = markerRow('k1')
  const AMEND = amendmentRow('k2', ['k1'])
  /** The amendment judged with `rows` in the snapshot; the lookup finds any of them by id. */
  const amendState = (o: CtxOptions = {}, rows: readonly DeliveryRow[] = [MARK, AMEND], target: DeliveryRow = AMEND): DeliveryState =>
    deliveryOf(target, context({ rows, sourceOf: (id) => rows.find((r) => r.id === id), ...o }))
  const markState = (o: CtxOptions = {}): DeliveryState =>
    deliveryOf(MARK, context({ rows: [MARK, AMEND], sourceOf: (id) => [MARK, AMEND].find((r) => r.id === id), ...o }))

  it('1. a delivered mark delivers its amendment, in or out of scope', () => {
    expect(amendState()).toEqual(deliver('in-scope'))
    const out = [markerRow('k1', OUTSIDE), amendmentRow('k2', ['k1'], OUTSIDE)]
    expect(amendState({}, out, out[1])).toEqual(deliver('in-scope'))
  })

  it('2. a `withhold` mark on the mark withholds the amendment too', () => {
    const o = { marks: [ids(1, 'withhold', 'operator-excluded', 'k1')] }
    expect(amendState(o)).toEqual(withhold('operator-excluded'))
    expect(markState(o)).toEqual(withhold('operator-excluded'))
  })

  it('3. a cleared mark withholds the amendment as cleared', () => {
    expect(amendState({ cleared: ['k1'] })).toEqual(withhold('cleared'))
  })

  it('4. a `withhold` mark on the amendment alone leaves the mark delivered', () => {
    const o = { marks: [ids(1, 'withhold', 'operator-excluded', 'k2')] }
    expect(amendState(o)).toEqual(withhold('operator-excluded'))
    expect(markState(o)).toEqual(deliver('in-scope'))
  })

  it('5. a `deliver` mark on the amendment does not overrule a withheld mark', () => {
    const marks = [ids(1, 'withhold', 'operator-excluded', 'k1'), ids(2, 'deliver', 'answer', 'k2')]
    expect(amendState({ marks })).toEqual(withhold('operator-excluded'))
  })

  it('6. a `deliver` mark on the mark gives the amendment the mark’s own state', () => {
    expect(amendState({ marks: [ids(1, 'deliver', 'answer', 'k1')] })).toEqual(deliver('answer'))
  })

  it('7. a lookup that does not return the mark: asked about', () => {
    expect(amendState({ sourceOf: () => undefined })).toEqual(ask())
  })

  it('8. `_causes[0]` naming another amendment, a shell row, or nothing: asked about', () => {
    const other = amendmentRow('k3', ['k1'])
    const shell = shellRow('s1', IN)
    const find = (id: string): DeliveryRow | undefined => [MARK, other, shell].find((r) => r.id === id)
    const ofAmendment = amendmentRow('k4', ['k3'])
    const ofShell = amendmentRow('k5', ['s1'])
    const ofNothing = amendmentRow('k6')
    const rows = [MARK, other, shell, ofAmendment, ofShell, ofNothing]
    for (const a of [ofAmendment, ofShell, ofNothing]) {
      expect(deliveryOf(a, context({ rows, sourceOf: find }))).toEqual(ask())
    }
  })

  it('9. withheld by its own mark while its mark cannot be found: withheld', () => {
    expect(amendState({ sourceOf: () => undefined, marks: [ids(1, 'withhold', 'operator-excluded', 'k2')] })).toEqual(withhold('operator-excluded'))
    expect(amendState({ sourceOf: () => undefined, cleared: ['k2'] })).toEqual(withhold('cleared'))
  })
})
