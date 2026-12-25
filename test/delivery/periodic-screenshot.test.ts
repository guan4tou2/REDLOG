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

const pick = (order: number, id: string): ParsedMark => parseMark({ v: 1, decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: [id] } }, order)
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
    expect(deliveryOf(r, context([r]))).toEqual({ state: 'withhold', reason: 'operator-excluded', periodic: true })
  })

  it('in scope', () => {
    const r = shot('p1', 'periodic', IN)
    expect(deliveryOf(r, context([r]))).toEqual({ state: 'withhold', reason: 'operator-excluded', periodic: true })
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
    expect(summary.periodicScreenshots).toBe(2)
  })

  it('a picked one leaves and is not counted', () => {
    const { summary } = run([shot('p1', 'periodic', IN), shot('p2', 'periodic')], [pick(1, 'p1')])
    expect(summary.delivered).toBe(1)
    expect(summary.periodicScreenshots).toBe(1)
  })

  it('no periodic screenshot: the count is absent, as localInScope is', () => {
    const { summary } = run([shot('m1', 'manual', IN)])
    expect(summary).not.toHaveProperty('periodicScreenshots')
  })
})
