// Spec 077 T005 (the mark and selector parts) — data this code does not
// understand is counted and carried past, never thrown on and never read as a
// decision (spec Edge Cases; S18, S22 item 2).
//
// `parseMark` reads a stored `system:delivery_mark` row and never throws; this
// file feeds what it produces through `deliver` and asks two questions: which
// rows come out `unanswered`, and which of `summary.marks`' three counters moved.
// The counters are the Phase 1 stand-in for the reading service's `health()`
// (tasks T005's S19 note): one number each for a mark that was not understood,
// a selector that was not understood, and a selector that could not be resolved.
//
// Not covered here: an unknown kind. Nothing in `deliveryOf` asks whether a row's
// kind is known, so there is no answer to pin.

import { describe, expect, it } from 'vitest'
import { deliver, type DeliverableRow, type DeliveryItem, type DeliverySummary, type Stub } from '../../src/core/delivery/deliver'
import { parseMark, type ParsedMark } from '../../src/core/delivery/selectors'
import type { ScopePolicy } from '../../src/core/scope-evaluator'

const ENG = 'eng-1'
const CAP = 'cap-1'
const T0 = Date.UTC(2026, 11, 4, 9, 0, 0)
const IN = '10.0.0.5'
const SCOPED: ScopePolicy = { targets: [IN], excludeTargets: [] }

/** A shell row: `command_start`, in scope, one command per row. */
const shellRow = (id: string): DeliverableRow => ({
  id, timestamp: T0, engagementId: ENG, sessionId: CAP, agentType: 'shell', targetId: IN, tier: 'chained',
  hash: `h-${id}`, prevHash: `p-${id}`,
  data: {
    subtype: 'command_start', command: 'nmap -sV', command_id: `c-${id}`, shell: 'zsh', terminalId: 't1',
    _ingest: { producer: 'in-process', target_via: 'extracted' }
  }
})

/** Two rows, two operations, both in scope: with no mark at all both are
 *  delivered, so anything that changes is the mark's doing. */
const ROWS = (): DeliverableRow[] => [shellRow('c1'), shellRow('c2')]

interface Run { items: DeliveryItem<DeliverableRow>[]; summary: DeliverySummary; stubs: Stub[] }

const run = (marks: readonly ParsedMark[]): Run => {
  const rows = ROWS()
  const items = [...deliver({
    rows,
    snapshot: rows,
    marks,
    scope: SCOPED,
    includeOutOfScope: false,
    isCleared: () => false,
    replacementsOf: () => ({})
  })]
  return {
    items,
    summary: items[items.length - 1] as DeliverySummary,
    stubs: items.filter((i): i is Stub => i.kind === 'stub')
  }
}

const unansweredIds = (r: Run): string[] => r.stubs.filter((s) => s.withheld === 'unanswered').map((s) => s.id)

describe('a mark this code cannot read is counted, and the rows it may cover are asked about', () => {
  it('an unknown version (`v: 2`) with a readable selector asks about the rows it names', () => {
    const unknown = parseMark({ v: 2, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['c1'] } }, 1)
    expect(unknown.understood).toBe(false)
    const r = run([unknown])
    expect(unansweredIds(r)).toEqual(['c1'])
    expect(r.summary.marks).toEqual({ marksNotUnderstood: 1, selectorsNotUnderstood: 0, selectorsUnresolvable: 0 })
  })

  it('a selector with an unknown `t` asks about every operation that is not a marker’s or a `system:*` row’s', () => {
    const unknown = parseMark({ v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'nope' } }, 1)
    expect(unknown.understood).toBe(false)
    const r = run([unknown])
    expect(unansweredIds(r)).toEqual(['c1', 'c2'])
    expect(r.summary.marks).toEqual({ marksNotUnderstood: 1, selectorsNotUnderstood: 1, selectorsUnresolvable: 0 })
  })

  it('a selector carrying a key its shape does not list is not understood either', () => {
    const unknown = parseMark({
      v: 1, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['c1'], extra: true }
    }, 1)
    expect(unknown.understood).toBe(false)
    const r = run([unknown])
    expect(unansweredIds(r)).toEqual(['c1', 'c2'])
    expect(r.summary.marks).toEqual({ marksNotUnderstood: 1, selectorsNotUnderstood: 1, selectorsUnresolvable: 0 })
  })

  it('a `host` selector is understood but cannot be resolved, so the rows are asked about', () => {
    // The salt (plan D30) does not exist yet, so every `host` selector answers
    // `cannot-tell`. That is not "no such mark" (S18): the rows are asked about.
    const host = parseMark({
      v: 1, decision: 'withhold', reason: 'operator-excluded',
      selector: { t: 'host', hostSaltedSha256: 'a'.repeat(64) }
    }, 1)
    expect(host.understood).toBe(true)
    const r = run([host])
    expect(unansweredIds(r)).toEqual(['c1', 'c2'])
    expect(r.summary.marks).toEqual({ marksNotUnderstood: 0, selectorsNotUnderstood: 0, selectorsUnresolvable: 1 })
  })

  it('a mark that is not an object at all is a mark with no selector, and nothing throws', () => {
    const notAMark = parseMark(null, 1)
    expect(notAMark).toEqual({ understood: false, order: 1, selector: null })
    const r = run([notAMark])
    expect(unansweredIds(r)).toEqual(['c1', 'c2'])
    expect(r.summary.marks).toEqual({ marksNotUnderstood: 1, selectorsNotUnderstood: 1, selectorsUnresolvable: 0 })
  })
})

describe('a later understood mark takes over, and the counter still reports the one that was not', () => {
  it('the rows are delivered again, and `selectorsUnresolvable` stays at 1', () => {
    const host = parseMark({
      v: 1, decision: 'withhold', reason: 'operator-excluded',
      selector: { t: 'host', hostSaltedSha256: 'a'.repeat(64) }
    }, 1)
    // One row per operation here, so "the same operation" means both rows: a
    // mark that named only `c1` would leave `c2`'s operation on the `host`
    // mark, which is what the case below pins.
    const answer = parseMark({ v: 1, decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: ['c1', 'c2'] } }, 2)
    expect(answer.understood).toBe(true)

    const r = run([host, answer])
    expect(r.stubs).toEqual([])
    const delivered = r.items.filter((i) => i.kind === 'row').map((i) => (i.kind === 'row' ? i.row.id : ''))
    expect(delivered).toEqual(['c1', 'c2'])
    expect(r.summary.marks).toEqual({ marksNotUnderstood: 0, selectorsNotUnderstood: 0, selectorsUnresolvable: 1 })
  })

  it('a mark that names one row leaves the other operation on the mark that could not be resolved', () => {
    const host = parseMark({
      v: 1, decision: 'withhold', reason: 'operator-excluded',
      selector: { t: 'host', hostSaltedSha256: 'a'.repeat(64) }
    }, 1)
    const answer = parseMark({ v: 1, decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: ['c1'] } }, 2)

    const r = run([host, answer])
    expect(unansweredIds(r)).toEqual(['c2'])
    expect(r.items.filter((i) => i.kind === 'row').map((i) => (i.kind === 'row' ? i.row.id : ''))).toEqual(['c1'])
    expect(r.summary.marks).toEqual({ marksNotUnderstood: 0, selectorsNotUnderstood: 0, selectorsUnresolvable: 1 })
  })
})
