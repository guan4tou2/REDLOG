// Periodic screenshots stay out of every export unless the operator picks them
// (owner ruling 2026-12-25 §3, revising ruling 7 of 2026-11-12).
//
// A row the screenshot timer wrote carries `trigger: 'periodic'`. Its default
// state is `withhold`, whatever its target and whatever a rule says; only a
// `deliver` mark that names it (the operator picking that one screenshot) lets
// it leave. A screenshot someone asked for (`manual`, `paste`, `api`) is judged
// as before. The stub keeps the reason `operator-excluded`, one of the four
// the bundle verifiers know; the summary counts these rows on their own so the
// export preview can say how many were left out.

import { describe, expect, it } from 'vitest'
import { deliveryOf, resolveMarks, type DeliveryContext, type DeliveryRow } from '../../src/core/delivery/state'
import { deliver, type DeliverableRow, type DeliverySummary } from '../../src/core/delivery/deliver'
import { judgingRow } from '../../src/core/delivery/judging-row'
import { parseMark, type ParsedMark } from '../../src/core/delivery/selectors'
import type { ScopePolicy } from '../../src/core/scope-evaluator'

const IN = '10.0.0.5'
const SCOPED: ScopePolicy = { targets: [IN], excludeTargets: [] }
const T0 = Date.UTC(2026, 11, 25, 9, 0, 0)

const shot = (id: string, trigger: string, targetId: string | null = null): DeliveryRow & DeliverableRow => ({
  id, timestamp: T0, engagementId: 'eng-1', sessionId: 'cap-1', agentType: 'screenshot', targetId,
  tier: 'chained', hash: `h-${id}`, prevHash: null,
  data: { trigger, filename: `${id}.jpg`, sha256: 'a'.repeat(64), _ingest: { producer: 'in-process', target_via: targetId ? 'operator-selected' : 'none' } }
} as DeliveryRow & DeliverableRow)

/** The pick `delivery:setExcluded` writes: a deliver mark with reason `pick`
 *  naming one id. */
const pick = (order: number, id: string): ParsedMark => parseMark({ v: 1, decision: 'deliver', reason: 'pick', selector: { t: 'ids', ids: [id] } }, order)
const clear = (order: number, id: string): ParsedMark => parseMark({ v: 1, decision: 'clear', reason: 'operator-excluded', selector: { t: 'ids', ids: [id] } }, order)

const context = (rows: DeliveryRow[], marks: ParsedMark[] = [], extra: Partial<DeliveryContext> = {}): DeliveryContext => ({
  scope: SCOPED,
  includeOutOfScope: false,
  isCleared: () => false,
  marks: resolveMarks(marks, rows),
  sourceOf: () => undefined,
  ...extra
})

describe('a periodic screenshot is withheld by default', () => {
  it('with no target', () => {
    const r = shot('p1', 'periodic')
    expect(deliveryOf(r, context([r]))).toEqual({ state: 'withhold', reason: 'operator-excluded', automatic: true })
  })

  it('in scope', () => {
    const r = shot('p1', 'periodic', IN)
    expect(deliveryOf(r, context([r]))).toEqual({ state: 'withhold', reason: 'operator-excluded', automatic: true })
  })

  it('when this export includes out-of-scope rows', () => {
    const r = shot('p1', 'periodic', '10.9.9.9')
    expect(deliveryOf(r, context([r], [], { includeOutOfScope: true })).state).toBe('withhold')
  })

  it('when a delivery rule would deliver it: a rule is not a pick', () => {
    const r = shot('p1', 'periodic')
    const ruleOf = (): { state: 'deliver'; reason: 'rule' } => ({ state: 'deliver', reason: 'rule' })
    expect(deliveryOf(r, context([r], [], { ruleOf })).state).toBe('withhold')
  })

  it('is never asked about, so a question group answered "deliver" cannot take it', () => {
    const r = shot('p1', 'periodic')
    expect(deliveryOf(r, context([r])).state).not.toBe('ask')
  })

  it('is still withheld as cleared when cleared', () => {
    const r = shot('p1', 'periodic')
    expect(deliveryOf(r, context([r], [], { isCleared: () => true }))).toEqual({ state: 'withhold', reason: 'cleared' })
  })

  it('after a pick is cleared again', () => {
    const r = shot('p1', 'periodic')
    expect(deliveryOf(r, context([r], [pick(1, 'p1'), clear(2, 'p1')])).state).toBe('withhold')
  })
})

describe('a periodic screenshot the operator picked', () => {
  it('leaves, as the operator\'s answer', () => {
    const r = shot('p1', 'periodic')
    expect(deliveryOf(r, context([r], [pick(1, 'p1')]))).toEqual({ state: 'deliver', reason: 'answer' })
  })

  it('takes no other periodic screenshot with it', () => {
    const a = shot('p1', 'periodic', IN)
    const b = shot('p2', 'periodic', IN)
    const ctx = context([a, b], [pick(1, 'p1')])
    expect(deliveryOf(a, ctx).state).toBe('deliver')
    expect(deliveryOf(b, ctx).state).toBe('withhold')
  })
})

// Security review of C1.5: only a mark naming the row by id is a pick. A mark
// the reader cannot resolve for the row (a `host` selector, a mark from a newer
// build) would make the row `ask`, and answering the question group would then
// deliver every frame in it at once.
describe('only a mark naming the frame by id picks it', () => {
  const mark = (order: number, decision: string, selector: unknown): ParsedMark =>
    parseMark({ v: 1, decision, reason: 'answer', selector }, order)

  it('a host mark the reader cannot resolve does not make it ask', () => {
    const r = shot('p1', 'periodic', IN)
    expect(deliveryOf(r, context([r], [mark(1, 'withhold', { t: 'host', hostSaltedSha256: 'b'.repeat(64) })]))).toEqual({ state: 'withhold', reason: 'operator-excluded', automatic: true })
    const other = mark(1, 'deliver', { t: 'host', hostSaltedSha256: 'b'.repeat(64) })
    expect(deliveryOf(r, context([r], [other])).state).toBe('withhold')
  })

  it('a mark this build cannot read does not make it ask', () => {
    const r = shot('p1', 'periodic')
    const unknown = parseMark({ v: 99, decision: 'deliver', reason: 'answer', selector: { t: 'future', x: 1 } }, 1)
    expect(deliveryOf(r, context([r], [unknown]))).toEqual({ state: 'withhold', reason: 'operator-excluded', automatic: true })
  })

  it('a deliver mark over its producer is not a pick', () => {
    const r = shot('p1', 'periodic')
    expect(deliveryOf(r, context([r], [mark(1, 'deliver', { t: 'producer', producer: 'in-process', from: 0, to: null })])).state).toBe('withhold')
  })

  it('a picked frame with an out-of-scope target stays out unless this export includes out of scope', () => {
    const r = shot('p1', 'periodic', '10.9.9.9')
    expect(deliveryOf(r, context([r], [pick(1, 'p1')]))).toEqual({ state: 'withhold', reason: 'out-of-scope' })
    expect(deliveryOf(r, context([r], [pick(1, 'p1')], { includeOutOfScope: true }))).toEqual({ state: 'deliver', reason: 'included-this-export' })
  })

  it('a picked frame a withhold rule covers stays out', () => {
    const r = shot('p1', 'periodic', IN)
    const ruleOf = (): { state: 'withhold'; reason: 'operator-excluded' } => ({ state: 'withhold', reason: 'operator-excluded' })
    expect(deliveryOf(r, context([r], [pick(1, 'p1')], { ruleOf })).state).toBe('withhold')
  })
})

// Owner ruling on #319 (2026-12-25): the automatic screenshots of before
// 2026-11-18 — on command end (`command`) and on idle (`idle`) — are excluded
// by the same check as `periodic`, counted with them, and picked the same way.
describe('an old automatic screenshot is judged as a periodic one', () => {
  it.each(['command', 'idle'])('%s, in scope, is withheld and counted', (trigger) => {
    const r = shot('a1', trigger, IN)
    expect(deliveryOf(r, context([r]))).toEqual({ state: 'withhold', reason: 'operator-excluded', automatic: true })
    const items = [...deliver({ rows: [r], snapshot: [r], marks: [], scope: SCOPED, includeOutOfScope: false, isCleared: () => false, replacementsOf: () => ({}) })]
    expect((items[items.length - 1] as DeliverySummary).automaticScreenshots).toBe(1)
  })

  it.each(['command', 'idle'])('%s, picked by id, leaves', (trigger) => {
    const r = shot('a1', trigger, IN)
    expect(deliveryOf(r, context([r], [pick(1, 'a1')]))).toEqual({ state: 'deliver', reason: 'answer' })
  })
})

// Lead on #319: an allowlist. Only manual, paste and api are delivered without
// a pick; `mcp` (the MCP server of 2026-07/08, an agent's request), a trigger
// nobody has written yet, and a row with none are excluded by default.
describe('a trigger outside the allowlist is excluded by default', () => {
  it.each(['mcp', 'some-future-trigger', ''])('trigger %j', (trigger) => {
    const r = shot('u1', trigger, IN)
    expect(deliveryOf(r, context([r]))).toEqual({ state: 'withhold', reason: 'operator-excluded', automatic: true })
  })

  // Every app writer stores a trigger; a row with none was posted by an
  // outside tool, like `api`, and is judged as before.
  it('no trigger at all: posted by an outside tool, judged as before', () => {
    const r = shot('u1', 'manual', IN)
    delete (r.data as Record<string, unknown>).trigger
    expect(deliveryOf(r, context([r]))).toEqual({ state: 'deliver', reason: 'in-scope' })
  })

  it('a trigger that is not a string', () => {
    const r = shot('u1', 'manual', IN)
    ;(r.data as Record<string, unknown>).trigger = 7
    expect(deliveryOf(r, context([r])).state).toBe('withhold')
  })
})

// Security review of 655eecd9 (M1): before #319 an automatic frame could be
// `ask`, so a question-group answer may name it. Such an answer is not a pick
// after the upgrade: only the mark `delivery:setExcluded` writes counts.
describe('an answer written before #319 is not a pick', () => {
  const answer = (order: number, ids: string[], extra: Record<string, unknown> = {}): ParsedMark =>
    parseMark({ v: 1, decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids, ...extra } }, order)

  it('a group answer over the frame and another row does not deliver the frame', () => {
    const p = shot('p1', 'periodic', IN)
    const other = shot('m1', 'manual')
    const ctx = context([p, other], [answer(1, ['p1', 'm1'])])
    expect(deliveryOf(p, ctx)).toEqual({ state: 'withhold', reason: 'operator-excluded', automatic: true })
    expect(deliveryOf(other, ctx)).toEqual({ state: 'deliver', reason: 'answer' })
  })

  it('a group answer over the frame alone does not deliver it either', () => {
    const p = shot('p1', 'command', IN)
    expect(deliveryOf(p, context([p], [answer(1, ['p1'])])).state).toBe('withhold')
  })

  it('a pick-shaped mark over two ids, or in a batch, is not a pick', () => {
    const p = shot('p1', 'periodic', IN)
    const q = shot('p2', 'periodic', IN)
    const two = parseMark({ v: 1, decision: 'deliver', reason: 'pick', selector: { t: 'ids', ids: ['p1', 'p2'] } }, 1)
    expect(deliveryOf(p, context([p, q], [two])).state).toBe('withhold')
    const batched = parseMark({ v: 1, decision: 'deliver', reason: 'pick', selector: { t: 'ids', ids: ['p1'], batch: 'b-1' } }, 1)
    expect(deliveryOf(p, context([p], [batched])).state).toBe('withhold')
  })
})

// Security review of 655eecd9 (Low 4): a row that says `manual` but names a
// file the agent wrote for an automatic trigger is judged by the file's name,
// so a forged row cannot deliver a crash-orphan periodic frame.
describe('a row naming an automatic file is automatic whatever its trigger says', () => {
  it('a manual row over a periodic-named file is withheld', () => {
    const r = { ...shot('f1', 'manual', IN) }
    r.data = { ...r.data, filename: '2026-12-25T10-00-00-000Z_periodic.jpg', filePath: '/p/screenshots/2026-12-25T10-00-00-000Z_periodic.jpg' }
    expect(deliveryOf(r, context([r]))).toEqual({ state: 'withhold', reason: 'operator-excluded', automatic: true })
  })

  it('a manual row over a manual-named file is delivered', () => {
    const r = { ...shot('f1', 'manual', IN) }
    r.data = { ...r.data, filename: '2026-12-25T10-00-00-000Z_manual.jpg' }
    expect(deliveryOf(r, context([r])).state).toBe('deliver')
  })
})

describe('a screenshot someone asked for is judged as before', () => {
  it.each(['manual', 'paste', 'api'])('%s, in scope, is delivered', (trigger) => {
    const r = shot('m1', trigger, IN)
    expect(deliveryOf(r, context([r]))).toEqual({ state: 'deliver', reason: 'in-scope' })
  })

  it('a row of another kind that happens to carry trigger: periodic is judged as before', () => {
    const r = { ...shot('s1', 'periodic', IN), agentType: 'shell' }
    expect(deliveryOf(r, context([r])).state).toBe('deliver')
  })
})

describe('the judging row keeps trigger', () => {
  it('so a row cut to what the judging code reads gets the same answer', () => {
    const r = shot('p1', 'periodic', IN)
    const cut = judgingRow(r)
    expect(cut.data.trigger).toBe('periodic')
    expect(deliveryOf(cut, context([cut]))).toEqual(deliveryOf(r, context([r])))
  })
})

describe('deliver()', () => {
  const run = (rows: Array<DeliveryRow & DeliverableRow>, marks: ParsedMark[] = []): { items: unknown[]; summary: DeliverySummary } => {
    const items = [...deliver({
      rows, snapshot: rows, marks, scope: SCOPED, includeOutOfScope: false,
      isCleared: () => false, replacementsOf: () => ({})
    })]
    return { items, summary: items[items.length - 1] as DeliverySummary }
  }

  it('leaves a stub with a reason the verifiers know, and counts periodic screenshots on their own', () => {
    const { items, summary } = run([shot('p1', 'periodic', IN), shot('p2', 'periodic'), shot('m1', 'manual', IN)])
    expect(items.filter((i) => (i as { kind: string }).kind === 'stub')).toEqual([
      { kind: 'stub', id: 'p1', withheld: 'operator-excluded', hash: 'h-p1', prevHash: null },
      { kind: 'stub', id: 'p2', withheld: 'operator-excluded', hash: 'h-p2', prevHash: null }
    ])
    expect(summary.delivered).toBe(1)
    expect(summary.withheld.operatorExcluded).toBe(2)
    expect(summary.automaticScreenshots).toBe(2)
  })

  it('a picked one leaves and is not counted', () => {
    const { summary } = run([shot('p1', 'periodic', IN), shot('p2', 'periodic')], [pick(1, 'p1')])
    expect(summary.delivered).toBe(1)
    expect(summary.automaticScreenshots).toBe(1)
  })

  it('no periodic screenshot: the count is absent, as localInScope is', () => {
    const { summary } = run([shot('m1', 'manual', IN)])
    expect(summary).not.toHaveProperty('automaticScreenshots')
  })
})
