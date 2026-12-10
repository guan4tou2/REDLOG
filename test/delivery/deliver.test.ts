// Spec 077 T013 (first part), T009 — `deliver`: the stream rows leave through.
//
// Every row is hand-built, so the file says what the function does without a
// database, a project or a clock. `state.test.ts` is the cell-by-cell table for
// `deliveryOf`; this file is the stream built on top of it: which items come
// out, in what order, what a stub is allowed to carry, and what the summary
// counts.
//
// Two things are asserted against a second answer rather than a literal. The
// counts are compared with `deliveryOf` called here on the same rows with its
// own context, so a `deliver` that counts something other than what the state
// says fails (FR-112). And "include out of scope this time" is compared with
// itself, flag off against flag on, so the flag cannot quietly change a row it
// is not about (FR-031 as amended by S19).
//
// Not covered here, because today's inputs cannot express them: FR-112's items
// (3) a one-sided target with no correspondence, (4) a conflict, (7) the scope
// at the time of the event, (8) a machine-layer rule against the project's
// scope. Also not covered: an unknown kind — nothing in `deliveryOf` asks
// whether a row's kind is known, so there is no answer to pin.

import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  deliver,
  type DeliverableRow, type DeliveredRow, type DeliveryItem, type DeliveryRequest, type DeliverySummary, type Stub
} from '../../src/core/delivery/deliver'
import { deliveryOf, resolveMarks, type DeliveryContext, type DeliveryRow } from '../../src/core/delivery/state'
import { parseMark, type MarkDecision, type MarkReason, type ParsedMark, type Selector } from '../../src/core/delivery/selectors'
import type { EventTier } from '../../src/core/db/event-types'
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

// ── Row builders ───────────────────────────────────────────────────────────
// The same shape as `state.test.ts`, with the tier and the two chain fields a
// stub copies. `hash` and `prevHash` are set from the tier unless the case says
// otherwise, and `'hash' in init` is what lets a case say `undefined` on
// purpose — a default parameter cannot.

interface RowInit {
  id: string
  agentType?: string
  targetId?: string | null
  /** `_ingest.target_via`; `null` leaves the row with no `_ingest` at all. */
  via?: string | null
  producer?: string
  data?: Record<string, unknown>
  timestamp?: number
  tier?: EventTier
  hash?: string
  prevHash?: string | null
}

const row = (init: RowInit): DeliverableRow => {
  const {
    id, agentType = 'shell', targetId = null, via = targetId ? 'extracted' : 'none',
    producer = 'in-process', data = {}, timestamp = T0, tier = 'chained'
  } = init
  const chained = tier === 'chained'
  return {
    id, timestamp, engagementId: ENG, sessionId: CAP, agentType, targetId, tier,
    hash: 'hash' in init ? init.hash : (chained ? `h-${id}` : undefined),
    prevHash: 'prevHash' in init ? init.prevHash : (chained ? `p-${id}` : null),
    data: { ...data, ...(via === null ? {} : { _ingest: { producer, target_via: via } }) }
  }
}

/** A shell row: `command_start` unless `data` says otherwise. */
const shellRow = (
  id: string, targetId: string | null = null, data: Record<string, unknown> = {}, extra: Partial<RowInit> = {}
): DeliverableRow =>
  row({
    ...extra, id, agentType: 'shell', targetId,
    data: { subtype: 'command_start', command: 'nmap -sV', command_id: `c-${id}`, shell: 'zsh', terminalId: 't1', ...data }
  })

/** A DNS row from the capture proxy. */
const dnsRow = (id: string, targetId: string | null = null, data: Record<string, unknown> = {}): DeliverableRow =>
  row({ id, agentType: 'dns', targetId, data: { subtype: 'dns_query', ...data } })

/** A row the pipeline made from another one. */
const derivedRow = (id: string, causeId: string, targetId: string | null, data: Record<string, unknown> = {}): DeliverableRow =>
  row({ id, agentType: 'loot', targetId, producer: 'derived', via: targetId ? 'command' : 'none', data: { subtype: 'loot', _causes: [causeId], ...data } })

/** A `system:*` row, written in-process. */
const systemRow = (id: string, subtype: string, targetId: string | null = null, data: Record<string, unknown> = {}): DeliverableRow =>
  row({ id, agentType: 'system', targetId, via: targetId ? 'explicit' : 'none', data: { subtype, ...data } })

// ── Request builders ───────────────────────────────────────────────────────

interface ReqOptions {
  rows: Iterable<DeliverableRow>
  snapshot?: readonly DeliveryRow[]
  marks?: readonly ParsedMark[]
  scope?: ScopePolicy
  includeOutOfScope?: boolean
  cleared?: readonly string[]
  replacementsOf?: (id: string) => Readonly<Record<string, unknown>>
  redact?: DeliveryRequest<DeliverableRow>['redact']
  rules?: DeliveryRequest<DeliverableRow>['rules']
}

const request = (o: ReqOptions): DeliveryRequest<DeliverableRow> => ({
  rows: o.rows,
  snapshot: o.snapshot ?? [...o.rows],
  marks: o.marks ?? [],
  scope: o.scope ?? SCOPED,
  includeOutOfScope: o.includeOutOfScope ?? false,
  isCleared: (id) => (o.cleared ?? []).includes(id),
  replacementsOf: o.replacementsOf ?? (() => ({})),
  redact: o.redact,
  rules: o.rules
})

const drain = (o: ReqOptions): DeliveryItem<DeliverableRow>[] => [...deliver(request(o))]

const summaryOf = (items: readonly DeliveryItem<DeliverableRow>[]): DeliverySummary =>
  items[items.length - 1] as DeliverySummary

const rowItems = (items: readonly DeliveryItem<DeliverableRow>[]): DeliveredRow<DeliverableRow>[] =>
  items.filter((i): i is DeliveredRow<DeliverableRow> => i.kind === 'row')

const stubs = (items: readonly DeliveryItem<DeliverableRow>[]): Stub[] =>
  items.filter((i): i is Stub => i.kind === 'stub')

/** Each item as one tag, so a case can assert the whole sequence and not two
 *  filtered views of it. */
const tags = (items: readonly DeliveryItem<DeliverableRow>[]): string[] =>
  items.map((i) => (i.kind === 'row' ? `row:${i.row.id}` : i.kind === 'stub' ? `stub:${i.id}` : 'summary'))

/** A mark as the loader hands it over: read out of stored data, at `order`. */
const mark = (order: number, decision: MarkDecision, reason: MarkReason, selector: Selector): ParsedMark =>
  parseMark({ v: 1, decision, reason, selector }, order)

const ids = (order: number, decision: MarkDecision, reason: MarkReason, ...named: string[]): ParsedMark =>
  mark(order, decision, reason, { t: 'ids', ids: named })

/** What `deliveryOf` answers for each row, counted by state and reason. The
 *  second answer the summary is held against. */
const tally = (
  rows: readonly DeliverableRow[],
  snapshot: readonly DeliveryRow[],
  marks: readonly ParsedMark[],
  cleared: readonly string[],
  includeOutOfScope = false
): Map<string, number> => {
  const byId = new Map(snapshot.map((r) => [r.id, r]))
  const context: DeliveryContext = {
    scope: SCOPED,
    includeOutOfScope,
    isCleared: (id) => cleared.includes(id),
    marks: resolveMarks(marks, snapshot),
    sourceOf: (id) => byId.get(id)
  }
  const out = new Map<string, number>()
  for (const r of rows) {
    const state = deliveryOf(r, context)
    const key = state.state === 'ask' ? 'ask' : `${state.state}:${state.reason}`
    out.set(key, (out.get(key) ?? 0) + 1)
  }
  return out
}

const count = (counts: Map<string, number>, key: string): number => counts.get(key) ?? 0

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key])
    Object.freeze(value)
  }
  return value
}

// ── The stream ─────────────────────────────────────────────────────────────

describe('the stream: rows in the order given, one summary at the end', () => {
  it('leaves in the order given, and the summary is the last item and appears once', () => {
    const a = shellRow('a1', IN)
    const b = shellRow('b1', OUTSIDE)
    const c = shellRow('c1', IN)
    const items = drain({ rows: [c, a, b] })
    expect(rowItems(items).map((i) => i.row.id)).toEqual(['c1', 'a1'])
    expect(stubs(items).map((s) => s.id)).toEqual(['b1'])
    expect(items.filter((i) => i.kind === 'summary')).toHaveLength(1)
    expect(items[items.length - 1].kind).toBe('summary')
  })

  it('interleaves rows and stubs in the order given', () => {
    // The case above compares the delivered ids and the stub ids separately, so
    // a stream that yields every stub after every row would pass it. This one
    // asserts the sequence itself.
    const a = shellRow('a', IN)
    const b = shellRow('b', OUTSIDE)
    const c = shellRow('c', IN)
    const d = shellRow('d', null)
    const e = shellRow('e', IN)
    expect(tags(drain({ rows: [a, b, c, d, e] }))).toEqual(['row:a', 'stub:b', 'row:c', 'stub:d', 'row:e', 'summary'])
  })

  it('reads `rows` one row at a time, so a writer can stream a selection', () => {
    const rows = [shellRow('a', IN), shellRow('b', IN), shellRow('c', IN)]
    let pulled = 0
    function* counted(): Generator<DeliverableRow, void, void> {
      for (const r of rows) {
        pulled += 1
        yield r
      }
    }

    const stream = deliver(request({ rows: counted(), snapshot: rows }))
    const first = stream.next()
    expect(first.done).toBe(false)
    expect(first.value).toMatchObject({ kind: 'row', row: { id: 'a' } })
    expect(pulled).toBe(1)

    const rest = [...stream]
    expect(tags(rest)).toEqual(['row:b', 'row:c', 'summary'])
    expect(pulled).toBe(3)
  })

  it('an empty request yields only a summary of zeros', () => {
    const items = drain({ rows: [] })
    expect(items).toHaveLength(1)
    expect(items[0]).toEqual({
      kind: 'summary',
      delivered: 0,
      withheld: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 },
      includedOutOfScope: 0,
      deliveredByDecision: 0,
      redacted: 0,
      tiers: {
        chained: { delivered: 0, withheld: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 } },
        logged: { delivered: 0, withheld: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 } }
      },
      marks: { marksNotUnderstood: 0, selectorsNotUnderstood: 0, selectorsUnresolvable: 0 },
      // SHA-256 of no bytes: nothing left, and no stub left in its place.
      selectedIdsSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      stubIdsSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    })
  })
})

describe('a delivered row is the object it was given, with the state’s reason', () => {
  it('in-scope', () => {
    const r = shellRow('e1', IN)
    const [item] = rowItems(drain({ rows: [r] }))
    expect(item.row).toBe(r)
    expect(item.reason).toBe('in-scope')
  })

  it('answer: an `ids` `deliver` mark on an out-of-scope row', () => {
    const r = shellRow('e1', OUTSIDE)
    const [item] = rowItems(drain({ rows: [r], marks: [ids(1, 'deliver', 'answer', 'e1')] }))
    expect(item.row).toBe(r)
    expect(item.reason).toBe('answer')
  })

  it('included-this-export', () => {
    const r = shellRow('e1', OUTSIDE)
    const [item] = rowItems(drain({ rows: [r], includeOutOfScope: true }))
    expect(item.row).toBe(r)
    expect(item.reason).toBe('included-this-export')
  })
})

describe('a delivered row carries the operator’s sanitized values', () => {
  it('a replacement is in the yielded row, the input is untouched, and only that row is redacted', () => {
    const a = deepFreeze(shellRow('a', IN, { command: 'curl http://10.0.0.5/clients/acme.csv' }))
    const b = deepFreeze(shellRow('b', IN))
    const items = drain({ rows: [a, b], replacementsOf: (id) => (id === 'a' ? { command: 'curl http://10.0.0.5/clients/[redacted]' } : {}) })
    const [ra, rb] = rowItems(items)
    expect(ra.row.data.command).toBe('curl http://10.0.0.5/clients/[redacted]')
    expect(ra.redacted).toBe(true)
    expect(a.data.command).toBe('curl http://10.0.0.5/clients/acme.csv')
    expect(rb.row).toBe(b)
    expect(rb.redacted).toBe(false)
    const summary = summaryOf(items)
    expect(summary.redacted).toBe(1)
    expect(summary.delivered).toBe(2)
  })

  it('holds a machine-rule conflict as unanswered', () => {
    const source = shellRow('conflict', IN)
    const items = drain({
      rows: [{ ...source, createdAt: 100 }],
      rules: { project: [], machine: [{ id: 'machine', action: 'withhold', since: 1, match: { kind: 'host', pattern: IN } }] }
    })
    expect(stubs(items)).toMatchObject([{ id: 'conflict', withheld: 'unanswered' }])
    expect(rowItems(items)).toHaveLength(0)
  })

  it('an automatic mask is applied before yielding the row', () => {
    const source = shellRow('a', IN)
    const items = drain({
      rows: [source],
      redact: row => ({ ...row, data: { ...row.data, command: '[REDACTED:token]' } })
    })
    expect(rowItems(items)[0].row.data.command).toBe('[REDACTED:token]')
    expect(summaryOf(items).redacted).toBe(1)
  })

  it('a rowId is dropped from the yielded row, and that alone is not redacted', () => {
    const r = deepFreeze({ ...shellRow('a', IN), rowId: 41 })
    const items = drain({ rows: [r] })
    const [item] = rowItems(items)
    expect('rowId' in item.row).toBe(false)
    expect(item.row.data).toBe(r.data)
    expect(item.redacted).toBe(false)
    expect(summaryOf(items).redacted).toBe(0)
  })

  it('`replacementsOf` is asked once for each delivered row, and for no other', () => {
    const asked: string[] = []
    const rows = [
      shellRow('in1', IN),
      shellRow('out1', OUTSIDE),
      shellRow('none1', null),
      shellRow('log1', OUTSIDE, {}, { tier: 'logged' }),
      shellRow('ans1', OUTSIDE)
    ]
    const items = drain({
      rows, marks: [ids(1, 'deliver', 'answer', 'ans1')],
      replacementsOf: (id) => { asked.push(id); return {} }
    })
    expect(tags(items)).toEqual(['row:in1', 'stub:out1', 'stub:none1', 'row:ans1', 'summary'])
    expect(asked).toEqual(['in1', 'ans1'])
  })

  it('a withheld row with a replacement on file is still a stub of five keys, and is not counted', () => {
    const r = shellRow('out1', OUTSIDE)
    const items = drain({ rows: [r], replacementsOf: () => ({ command: 'x' }) })
    const [stub] = stubs(items)
    expect(Object.keys(stub).sort()).toEqual(['hash', 'id', 'kind', 'prevHash', 'withheld'])
    expect(summaryOf(items).redacted).toBe(0)
  })
})

describe('a withheld chained row yields a stub with the state’s reason', () => {
  it('operator-excluded', () => {
    const r = shellRow('e1', IN)
    const items = drain({ rows: [r], marks: [ids(1, 'withhold', 'operator-excluded', 'e1')] })
    expect(rowItems(items)).toEqual([])
    expect(stubs(items)).toEqual([{ kind: 'stub', id: 'e1', withheld: 'operator-excluded', hash: 'h-e1', prevHash: 'p-e1' }])
  })

  it('out-of-scope', () => {
    const r = shellRow('e1', OUTSIDE)
    const items = drain({ rows: [r] })
    expect(rowItems(items)).toEqual([])
    expect(stubs(items)).toEqual([{ kind: 'stub', id: 'e1', withheld: 'out-of-scope', hash: 'h-e1', prevHash: 'p-e1' }])
  })

  it('cleared', () => {
    const r = shellRow('e1', IN)
    const items = drain({ rows: [r], cleared: ['e1'] })
    expect(rowItems(items)).toEqual([])
    expect(stubs(items)).toEqual([{ kind: 'stub', id: 'e1', withheld: 'cleared', hash: 'h-e1', prevHash: 'p-e1' }])
  })

  it('unanswered: an `ask` becomes its own reason, never another one', () => {
    const r = shellRow('e1', null)
    const items = drain({ rows: [r] })
    expect(rowItems(items)).toEqual([])
    expect(stubs(items)).toEqual([{ kind: 'stub', id: 'e1', withheld: 'unanswered', hash: 'h-e1', prevHash: 'p-e1' }])
  })
})

describe('a stub carries the chain position and nothing else', () => {
  it('has exactly five keys, copies `hash` and `prevHash`, and holds none of the row', () => {
    const r = shellRow('e1', OUTSIDE, { command: 'nmap -sV 10.9.9.9', subtype: 'command_start' })
    const [stub] = stubs(drain({ rows: [r] }))
    expect(Object.keys(stub).sort()).toEqual(['hash', 'id', 'kind', 'prevHash', 'withheld'])
    expect(stub).toEqual({ kind: 'stub', id: 'e1', withheld: 'out-of-scope', hash: 'h-e1', prevHash: 'p-e1' })
    const json = JSON.stringify(stub)
    expect(json).not.toContain('nmap -sV 10.9.9.9')
    expect(json).not.toContain(OUTSIDE)
    expect(json).not.toContain('command_start')
  })

  it('a chained row with no `hash` yields a stub with nulls and does not throw', () => {
    const r = row({ id: 'e1', targetId: OUTSIDE, hash: undefined, prevHash: undefined })
    const items = drain({ rows: [r] })
    expect(stubs(items)).toEqual([{ kind: 'stub', id: 'e1', withheld: 'out-of-scope', hash: null, prevHash: null }])
  })
})

describe('the logged tier has no chain, so it leaves no stub (FR-042 item 5)', () => {
  it('a withheld logged row yields no item and is counted under `tiers.logged`', () => {
    const r = row({ id: 'l1', targetId: OUTSIDE, tier: 'logged' })
    const items = drain({ rows: [r] })
    expect(items).toHaveLength(1)
    const summary = summaryOf(items)
    expect(summary.tiers.logged.withheld.outOfScope).toBe(1)
    expect(summary.withheld.outOfScope).toBe(1)
    expect(summary.tiers.chained.withheld.outOfScope).toBe(0)
  })

  it('a delivered logged row is yielded and counted under `tiers.logged.delivered`', () => {
    const r = row({ id: 'l1', targetId: IN, tier: 'logged' })
    const items = drain({ rows: [r] })
    const [item] = rowItems(items)
    expect(item.row).toBe(r)
    const summary = summaryOf(items)
    expect(summary.tiers.logged.delivered).toBe(1)
    expect(summary.tiers.chained.delivered).toBe(0)
    expect(summary.delivered).toBe(1)
  })

  it('a withheld logged row in the middle of the stream leaves no gap', () => {
    const a = shellRow('a', IN)
    const l = row({ id: 'l', targetId: OUTSIDE, tier: 'logged' })
    const b = shellRow('b', IN)
    const items = drain({ rows: [a, l, b] })
    expect(tags(items)).toEqual(['row:a', 'row:b', 'summary'])
    const summary = summaryOf(items)
    expect(summary.delivered).toBe(2)
    expect(summary.tiers.logged.withheld.outOfScope).toBe(1)
  })
})

// ── The two id digests (FR-113) ───────────────────────────────────────────

/** The digest as `record.ts` defines it, written out again here so the test is
 *  a second answer and not a call of the function it checks: each id, sorted by
 *  its UTF-8 bytes, followed by one LF byte, SHA-256, lowercase hex. */
const digest = (ids: readonly string[]): string => {
  const ordered = [...ids].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))
  return createHash('sha256').update(ordered.map((id) => `${id}\n`).join('')).digest('hex')
}

/** The same hash over the ids in the order given, with no sort: the other order
 *  a byte sort could have produced, so a case can say which one was taken. */
const digestInOrder = (ids: readonly string[]): string =>
  createHash('sha256').update(ids.map((id) => `${id}\n`).join('')).digest('hex')

describe('the summary carries the ids that left and the ids that were stubbed (FR-113)', () => {
  it('`selectedIdsSha256` is over every delivered id, both tiers', () => {
    const a = shellRow('a', IN)
    const l = row({ id: 'l', targetId: IN, tier: 'logged' })
    const summary = summaryOf(drain({ rows: [a, l] }))
    expect(summary.selectedIdsSha256).toBe(digest(['a', 'l']))
    expect(summary.stubIdsSha256).toBe(digest([]))
  })

  it('`stubIdsSha256` is over the withheld chained rows, and a withheld logged row is in neither', () => {
    const a = shellRow('a', IN)
    const b = shellRow('b', OUTSIDE)
    const l = row({ id: 'l', targetId: OUTSIDE, tier: 'logged' })
    const summary = summaryOf(drain({ rows: [a, b, l] }))
    expect(summary.selectedIdsSha256).toBe(digest(['a']))
    expect(summary.stubIdsSha256).toBe(digest(['b']))
  })

  it('the digests do not depend on the order the rows arrive in', () => {
    const rows = [shellRow('c', IN), shellRow('a', OUTSIDE), shellRow('b', IN), shellRow('d', OUTSIDE)]
    const forward = summaryOf(drain({ rows }))
    const backward = summaryOf(drain({ rows: [...rows].reverse() }))
    expect(backward.selectedIdsSha256).toBe(forward.selectedIdsSha256)
    expect(backward.stubIdsSha256).toBe(forward.stubIdsSha256)
    expect(forward.selectedIdsSha256).toBe(digest(['b', 'c']))
    expect(forward.stubIdsSha256).toBe(digest(['a', 'd']))
  })

  it('an id that is not ASCII is sorted by its bytes, not by UTF-16 code units', () => {
    // U+FFFF is EF BF BF in UTF-8 and sorts before U+1F600 (F0 9F 98 80); by
    // UTF-16 code units the surrogate pair sorts first. The two orders give two
    // digests, so this pins which one the summary takes.
    const a = shellRow('\uFFFF', IN)
    const b = shellRow('\u{1F600}', IN)
    const summary = summaryOf(drain({ rows: [b, a] }))
    expect(summary.selectedIdsSha256).toBe(digest(['\uFFFF', '\u{1F600}']))
    expect(summary.selectedIdsSha256).not.toBe(digestInOrder(['\u{1F600}', '\uFFFF']))
  })

  it('the same id twice is hashed twice: the list is the caller’s', () => {
    const a = shellRow('a', IN)
    const summary = summaryOf(drain({ rows: [a, a] }))
    expect(summary.selectedIdsSha256).toBe(digest(['a', 'a']))
  })

  it('a row that is `unanswered` is in no delivered id, and its stub says so', () => {
    // Not in the snapshot, so no state can be reached for it: no content leaves,
    // and `selectedIdsSha256` must not claim it did. It is still a chained row
    // the recipient is told about, so it does leave a stub — the stub says
    // `unanswered`, which is the one reason that is not a decision.
    const ghost = shellRow('ghost', IN)
    const a = shellRow('a', IN)
    const summary = summaryOf(drain({ rows: [a, ghost], snapshot: [a] }))
    expect(summary.withheld.unanswered).toBe(1)
    expect(summary.selectedIdsSha256).toBe(digest(['a']))
    expect(summary.stubIdsSha256).toBe(digest(['ghost']))
  })
})

// ── Counts (T009, FR-112) ──────────────────────────────────────────────────

interface Mixed {
  rows: DeliverableRow[]
  snapshot: DeliveryRow[]
  marks: ParsedMark[]
  cleared: string[]
}

/** One table with every outcome the state can produce today: in scope, out of
 *  scope, a declared exclusion, no target, no `_ingest`, an out-of-scope DNS
 *  row, a withheld operation (a command with its output), a cleared row, a
 *  derived row of the withheld command, an out-of-scope row an `ids` `deliver`
 *  mark answers for, and a logged row of each of the four withheld reasons and
 *  of the delivered one. */
const mixedTable = (): Mixed => {
  const inScope = shellRow('in1', IN)
  const outOfScope = shellRow('out1', OUTSIDE)
  const declaredExcluded = shellRow('excl1', EXCLUDED)
  const noTarget = row({
    id: 'notarget1', targetId: null, via: 'none',
    data: { subtype: 'command_start', command: 'whoami', command_id: 'c-notarget1', shell: 'zsh', terminalId: 't1' }
  })
  const noIngest = row({
    id: 'noingest1', targetId: IN, via: null,
    data: { subtype: 'command_start', command: 'id', command_id: 'c-noingest1', shell: 'zsh', terminalId: 't1' }
  })
  const dns = dnsRow('dns1', OUTSIDE)
  const command = shellRow('cmd1', IN)
  const chunk = shellRow('cmd1out', IN, { subtype: 'command_output', command_id: 'c-cmd1', chunk: 0, terminalId: undefined }, { timestamp: T0 + 5000 })
  const clearedRow = shellRow('cleared1', IN)
  const derived = derivedRow('der1', 'cmd1', IN)
  const answered = shellRow('ans1', OUTSIDE)
  const loggedDelivered = row({ id: 'log1', targetId: IN, tier: 'logged' })
  const loggedOutOfScope = row({ id: 'log2', targetId: OUTSIDE, tier: 'logged' })
  const loggedNoTarget = row({ id: 'log3', targetId: null, via: 'none', tier: 'logged' })
  const loggedExcluded = row({ id: 'log4', targetId: IN, tier: 'logged' })
  const loggedCleared = row({ id: 'log5', targetId: IN, tier: 'logged' })

  const rows = [
    inScope, outOfScope, declaredExcluded, noTarget, noIngest, dns, command, chunk, clearedRow, derived, answered,
    loggedDelivered, loggedOutOfScope, loggedNoTarget, loggedExcluded, loggedCleared
  ]
  return {
    rows,
    snapshot: rows,
    marks: [
      mark(1, 'withhold', 'operator-excluded', { t: 'command_id', commandId: 'c-cmd1' }),
      ids(2, 'withhold', 'operator-excluded', 'log4'),
      ids(3, 'deliver', 'answer', 'ans1')
    ],
    cleared: ['cleared1', 'log5']
  }
}

describe('the summary counts what `deliveryOf` says, reason by reason (T009, FR-112)', () => {
  it('every withheld reason equals the number of rows the state gives that reason', () => {
    const t = mixedTable()
    const summary = summaryOf(drain({ rows: t.rows, snapshot: t.snapshot, marks: t.marks, cleared: t.cleared }))
    const counts = tally(t.rows, t.snapshot, t.marks, t.cleared)
    expect(summary.withheld.unanswered).toBe(count(counts, 'ask'))
    expect(summary.withheld.operatorExcluded).toBe(count(counts, 'withhold:operator-excluded'))
    expect(summary.withheld.outOfScope).toBe(count(counts, 'withhold:out-of-scope'))
    expect(summary.withheld.cleared).toBe(count(counts, 'withhold:cleared'))
    expect(summary.delivered).toBe(
      count(counts, 'deliver:in-scope') + count(counts, 'deliver:answer') + count(counts, 'deliver:included-this-export')
    )
    // The table really does reach every reason, so the four assertions above
    // are not four comparisons of zero with zero.
    expect(summary.withheld.unanswered).toBeGreaterThan(0)
    expect(summary.withheld.operatorExcluded).toBeGreaterThan(0)
    expect(summary.withheld.outOfScope).toBeGreaterThan(0)
    expect(summary.withheld.cleared).toBeGreaterThan(0)
    expect(summary.delivered).toBeGreaterThan(0)
  })

  it('`deliveredByDecision` counts the rows the operator answered or ruled in, and no other delivered row (ruling 30)', () => {
    const t = mixedTable()
    const summary = summaryOf(drain({ rows: t.rows, snapshot: t.snapshot, marks: t.marks, cleared: t.cleared }))
    const counts = tally(t.rows, t.snapshot, t.marks, t.cleared)
    expect(summary.deliveredByDecision).toBe(count(counts, 'deliver:answer') + count(counts, 'deliver:rule'))
    // Not a comparison of zero with zero, and not the other reasons that deliver: the in-scope rows are
    // delivered and are not in it, and neither are out-of-scope rows included this time.
    expect(summary.deliveredByDecision).toBeGreaterThan(0)
    expect(count(counts, 'deliver:in-scope')).toBeGreaterThan(0)
    expect(summary.deliveredByDecision).toBeLessThan(summary.delivered)
    const included = summaryOf(drain({ rows: t.rows, snapshot: t.snapshot, marks: t.marks, cleared: t.cleared, includeOutOfScope: true }))
    expect(included.includedOutOfScope).toBeGreaterThan(0)
    expect(included.deliveredByDecision).toBe(summary.deliveredByDecision)
    // The three kinds of delivered row are disjoint and add up to `delivered`.
    expect(included.delivered).toBe(
      count(tally(t.rows, t.snapshot, t.marks, t.cleared, true), 'deliver:in-scope') + included.deliveredByDecision + included.includedOutOfScope
    )
  })

  it('conserves every asked-for row, and the totals are the sums of the two tiers', () => {
    const t = mixedTable()
    const items = drain({ rows: t.rows, snapshot: t.snapshot, marks: t.marks, cleared: t.cleared })
    const summary = summaryOf(items)
    const w = summary.withheld
    expect(summary.delivered + w.operatorExcluded + w.outOfScope + w.unanswered + w.cleared).toBe(t.rows.length)
    expect(rowItems(items)).toHaveLength(summary.delivered)

    const chainedWithheld = summary.tiers.chained.withheld
    expect(stubs(items)).toHaveLength(
      chainedWithheld.operatorExcluded + chainedWithheld.outOfScope + chainedWithheld.unanswered + chainedWithheld.cleared
    )

    expect(summary.delivered).toBe(summary.tiers.chained.delivered + summary.tiers.logged.delivered)
    for (const reason of ['operatorExcluded', 'outOfScope', 'unanswered', 'cleared'] as const) {
      expect(w[reason]).toBe(summary.tiers.chained.withheld[reason] + summary.tiers.logged.withheld[reason])
    }

    // Both tiers carry all four withheld reasons, so the four sums above are not
    // each a number plus zero.
    for (const reason of ['operatorExcluded', 'outOfScope', 'unanswered', 'cleared'] as const) {
      expect(summary.tiers.chained.withheld[reason]).toBeGreaterThan(0)
      expect(summary.tiers.logged.withheld[reason]).toBeGreaterThan(0)
    }
    expect(summary.tiers.chained.delivered).toBeGreaterThan(0)
    expect(summary.tiers.logged.delivered).toBeGreaterThan(0)
  })
})

// ── FR-112's closed list ───────────────────────────────────────────────────

/** The one stub a single-row request produces, with the two neighbouring
 *  reasons asserted at zero: `unanswered` must be its own reason and not a
 *  quiet `out-of-scope` or `operator-excluded` (FR-112, I3). */
const expectUnanswered = (o: ReqOptions): void => {
  const items = drain(o)
  const found = stubs(items)
  expect(found).toHaveLength(1)
  expect(found[0].withheld).toBe('unanswered')
  const summary = summaryOf(items)
  expect(summary.withheld.outOfScope).toBe(0)
  expect(summary.withheld.operatorExcluded).toBe(0)
}

describe('FR-112: every position that cannot be decided is `unanswered`', () => {
  it('(1) a project with no declared scope', () => {
    expectUnanswered({ rows: [shellRow('e1', IN)], scope: NO_SCOPE })
  })

  it('(2) no determined target: `target_via: none`', () => {
    expectUnanswered({ rows: [row({ id: 'e1', targetId: null, via: 'none' })] })
  })

  it('(2) no determined target: no `_ingest` at all', () => {
    expectUnanswered({ rows: [row({ id: 'e1', targetId: IN, via: null })] })
  })

  it('(2) no determined target: a via this code does not know', () => {
    expectUnanswered({ rows: [row({ id: 'e1', targetId: IN, via: 'telepathy' })] })
  })

  it('(5) a mark of an unknown version', () => {
    const unknown = parseMark({ v: 2, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e1'] } }, 1)
    expectUnanswered({ rows: [shellRow('e1', IN)], marks: [unknown] })
  })

  it('(5) a selector that is not understood', () => {
    const unknown = parseMark({ v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'nope' } }, 1)
    expectUnanswered({ rows: [shellRow('e1', IN)], marks: [unknown] })
  })

  it('(6) a derived row with no source and no determined target of its own', () => {
    expectUnanswered({ rows: [derivedRow('d1', 'missing', null)] })
  })
})

// ── "Include out of scope this time" (FR-031 as amended by S19) ────────────

describe('"include out of scope this time" (FR-031 as amended by S19)', () => {
  const run = (includeOutOfScope: boolean): { items: DeliveryItem<DeliverableRow>[]; summary: DeliverySummary } => {
    const t = mixedTable()
    const items = drain({ rows: t.rows, snapshot: t.snapshot, marks: t.marks, cleared: t.cleared, includeOutOfScope })
    return { items, summary: summaryOf(items) }
  }

  it('moves exactly the out-of-scope rows, and nothing else', () => {
    const off = run(false).summary
    const on = run(true).summary
    expect(off.withheld.outOfScope).toBe(on.includedOutOfScope)
    expect(on.withheld.outOfScope).toBe(0)
    expect(on.delivered - on.includedOutOfScope).toBe(off.delivered)
    expect(on.withheld.unanswered).toBe(off.withheld.unanswered)
    expect(on.withheld.operatorExcluded).toBe(off.withheld.operatorExcluded)
    expect(on.withheld.cleared).toBe(off.withheld.cleared)
    // The literal number of plain out-of-scope rows in `mixedTable()`: `out1`,
    // `excl1` and `log2`. `dns1` is out of scope but stays a stub (FR-021's
    // `dns` row), and `ans1` is out of scope and delivered by a mark, so
    // neither is counted here. Written as a number so this case does not only
    // compare two computed values.
    expect(on.includedOutOfScope).toBe(3)
  })

  it('leaves the out-of-scope DNS row a stub both times', () => {
    expect(stubs(run(false).items).map((s) => s.id)).toContain('dns1')
    expect(stubs(run(true).items).map((s) => s.id)).toContain('dns1')
  })

  it('treats a declared exclusion as out of scope, so the flag includes it', () => {
    // FR-021's third row says 「含宣告的排除」: a declared exclusion is out of
    // scope like any other, and the flag is about out-of-scope rows.
    const off = run(false)
    expect(stubs(off.items).find((s) => s.id === 'excl1')?.withheld).toBe('out-of-scope')
    const on = run(true)
    expect(rowItems(on.items).find((i) => i.row.id === 'excl1')?.reason).toBe('included-this-export')
  })
})

describe('`localInScope` counts delivered in-scope rows on this machine’s own addresses (D39)', () => {
  const LOCAL_SCOPE: ScopePolicy = { targets: ['127.0.0.1', IN], excludeTargets: [] }

  it('counts the loopback rows that scope lists, and not the other in-scope rows', () => {
    const rows = [
      shellRow('lo1', '127.0.0.1'),
      shellRow('lo2', '127.0.0.1', { command: 'curl localhost:8080' }),
      shellRow('remote1', IN)
    ]
    const summary = summaryOf(drain({ rows, scope: LOCAL_SCOPE }))
    expect(summary.delivered).toBe(3)
    expect(summary.localInScope).toBe(2)
  })

  it('leaves the field out of the summary when there is no such row', () => {
    const summary = summaryOf(drain({ rows: [shellRow('remote1', IN)], scope: LOCAL_SCOPE }))
    expect('localInScope' in summary).toBe(false)
  })

  it('does not count a loopback row delivered by an answer or by this export', () => {
    const answered = shellRow('ans1', '127.0.0.1')
    const out = summaryOf(drain({
      rows: [answered],
      scope: SCOPED,
      marks: [ids(1, 'deliver', 'answer', 'ans1')]
    }))
    expect(out.deliveredByDecision).toBe(1)
    expect('localInScope' in out).toBe(false)

    const included = summaryOf(drain({ rows: [shellRow('inc1', '127.0.0.1')], scope: SCOPED, includeOutOfScope: true }))
    expect(included.includedOutOfScope).toBe(1)
    expect('localInScope' in included).toBe(false)
  })
})

// ── `snapshot` and `rows` are not the same list ────────────────────────────

describe('`snapshot` is every row the answers can be reached through; `rows` is what leaves', () => {
  it('a `terminal` mark reaches a command row through an output chunk that is only in `snapshot`', () => {
    const command = shellRow('cmd1', IN)
    const chunk = shellRow(
      'cmd1out', IN,
      { subtype: 'command_output', command_id: 'c-cmd1', chunk: 0, terminalId: undefined },
      { timestamp: T0 + 5000 }
    )
    const terminal = mark(1, 'withhold', 'operator-excluded', { t: 'terminal', terminalId: 't1', from: T0 + 4000, to: T0 + 6000 })
    const items = drain({ rows: [command], snapshot: [command, chunk], marks: [terminal] })
    expect(stubs(items)).toEqual([{ kind: 'stub', id: 'cmd1', withheld: 'operator-excluded', hash: 'h-cmd1', prevHash: 'p-cmd1' }])
  })

  it('a derived row whose source is only in `snapshot` takes the source’s withhold', () => {
    const source = shellRow('c1', IN)
    const derived = derivedRow('d1', 'c1', IN)
    const items = drain({
      rows: [derived], snapshot: [source, derived], marks: [ids(1, 'withhold', 'operator-excluded', 'c1')]
    })
    expect(stubs(items)).toEqual([{ kind: 'stub', id: 'd1', withheld: 'operator-excluded', hash: 'h-d1', prevHash: 'p-d1' }])
  })

  it('a row asked for but not in `snapshot` is `unanswered`, with no marks at all', () => {
    const r = shellRow('e1', IN)
    const items = drain({ rows: [r], snapshot: [] })
    expect(stubs(items)).toEqual([{ kind: 'stub', id: 'e1', withheld: 'unanswered', hash: 'h-e1', prevHash: 'p-e1' }])
  })

  it('the same for a `system:*` row', () => {
    const r = systemRow('e1', 'scope_recomputed', IN)
    const items = drain({ rows: [r], snapshot: [] })
    expect(stubs(items)).toEqual([{ kind: 'stub', id: 'e1', withheld: 'unanswered', hash: 'h-e1', prevHash: 'p-e1' }])
  })
})

describe('purity', () => {
  it('drains deeply frozen inputs without throwing, and twice gives deeply equal items', () => {
    const t = mixedTable()
    const scope: ScopePolicy = deepFreeze({ targets: [IN], excludeTargets: [EXCLUDED] })
    deepFreeze(t.rows)
    deepFreeze(t.snapshot)
    deepFreeze(t.marks)
    deepFreeze(t.cleared)

    const req: DeliveryRequest<DeliverableRow> = {
      rows: t.rows,
      snapshot: t.snapshot,
      marks: t.marks,
      scope,
      includeOutOfScope: false,
      isCleared: (id) => t.cleared.includes(id),
      replacementsOf: () => ({})
    }
    const first = [...deliver(req)]
    const second = [...deliver(req)]
    expect(first.length).toBeGreaterThan(1)
    expect(second).toEqual(first)
  })
})

describe('S45: a mark’s amendment leaves with the mark it amends', () => {
  const markerRow = (id: string, data: Record<string, unknown> = {}): DeliverableRow =>
    row({ id, agentType: 'marker', targetId: null, via: 'none', data: { subtype: 'marker', ...data } })
  const mark = markerRow('k1')
  const amendment = markerRow('k2', { subtype: 'amended', markerId: 'k1', _causes: ['k1'] })

  it('a withheld mark takes its amendment: a stub, and counted as operator-excluded', () => {
    const items = drain({ rows: [mark, amendment], marks: [ids(1, 'withhold', 'operator-excluded', 'k1')] })
    expect(rowItems(items)).toEqual([])
    expect(stubs(items).map((s) => [s.id, s.withheld])).toEqual([['k1', 'operator-excluded'], ['k2', 'operator-excluded']])
    expect(summaryOf(items).withheld.operatorExcluded).toBe(2)
    expect(summaryOf(items).delivered).toBe(0)
  })

  it('without the delivery mark both are delivered', () => {
    const items = drain({ rows: [mark, amendment] })
    expect(rowItems(items).map((i) => i.row.id)).toEqual(['k1', 'k2'])
    expect(stubs(items)).toEqual([])
    expect(summaryOf(items).delivered).toBe(2)
    expect(summaryOf(items).withheld.operatorExcluded).toBe(0)
  })
})
