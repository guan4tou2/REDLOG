// Spec 077 T103 (FR-118): `deliver` judged by the scope at the time of each row.
//
// Hand-built rows and versions, no database. `at-event` reads FR-117's answer
// (`scope-history.ts`) in place of the frozen scope's relation: `yes` is in
// scope, `no` out of scope, `unknown` asked about. A row before the first
// version is unknown, never in scope (R34). `current` is unchanged.
// test/delivery/scope-history.test.ts runs the owner's example over a real
// chain; test/api-scope-basis.test.ts runs the API parameter.

import { describe, expect, it } from 'vitest'
import { deliver, type DeliverableRow, type DeliveryItem, type DeliveryRequest, type DeliverySummary, type Stub } from '../../src/core/delivery/deliver'
import { replayScopeVersions } from '../../src/core/delivery/scope-history'
import type { EffectiveScope, ScopeVersionRow } from '../../src/core/scope-version'
import type { ScopePolicy } from '../../src/core/scope-evaluator'

const at = (hhmm: string): number => new Date(`2026-11-13T${hhmm}:00Z`).getTime()

const scope = (hash: string, targets: string[], excludeTargets: string[] = []): EffectiveScope =>
  ({ hash, targets, excludeTargets, scopeFile: null })
const version = (id: string, timestamp: number, basis: 'saved' | 'observed', from: EffectiveScope | null, to: EffectiveScope): ScopeVersionRow =>
  ({ id, timestamp, basis, from, to })

const row = (id: string, target: string | null, timestamp: number): DeliverableRow => ({
  id, timestamp, engagementId: 'eng-1', sessionId: 'cap-1', agentType: 'shell', targetId: target, tier: 'chained',
  hash: `h-${id}`, prevHash: `p-${id}`,
  data: { subtype: 'command_start', command: 'nmap -sV', command_id: `c-${id}`, shell: 'zsh', terminalId: 't1', _ingest: { producer: 'in-process', target_via: target ? 'explicit' : 'none' } }
})

const OLD = scope('old', ['10.0.1.0/24'])
const NEW = scope('new', ['10.0.1.0/24', '10.0.0.0/24'])
/** The owner's example: 13:50 the first open, 14:30 a save adds 10.0.0.0/24. */
const HISTORY = replayScopeVersions([version('v-open', at('13:50'), 'observed', null, OLD), version('v-save', at('14:30'), 'saved', OLD, NEW)])
const NOW: ScopePolicy = { targets: NEW.targets, excludeTargets: [] }

function run(rows: DeliverableRow[], over: Partial<DeliveryRequest<DeliverableRow>> = {}): { items: DeliveryItem<DeliverableRow>[]; summary: DeliverySummary } {
  const items = [...deliver({
    rows, snapshot: rows, marks: [], scope: NOW, includeOutOfScope: false,
    isCleared: () => false, replacementsOf: () => ({}), ...over
  })]
  return { items, summary: items.at(-1) as DeliverySummary }
}
const withheld = (items: DeliveryItem<DeliverableRow>[], id: string): string | undefined =>
  (items.find((item) => item.kind === 'stub' && item.id === id) as Stub | undefined)?.withheld
const delivered = (items: DeliveryItem<DeliverableRow>[], id: string): boolean =>
  items.some((item) => item.kind === 'row' && item.row.id === id)

describe('deliver by the scope at the time of each row (Spec 077 FR-118)', () => {
  const scan = row('scan', '10.0.0.5', at('14:00'))

  it('current (the default): the 14:00 scan of 10.0.0.5 is in scope now and delivered', () => {
    expect(delivered(run([scan]).items, 'scan')).toBe(true)
    expect(delivered(run([scan], { scopeBasis: 'current', scopeHistory: HISTORY }).items, 'scan')).toBe(true)
  })

  it('at-event: out of scope then, so withheld as out-of-scope; included when the request includes out of scope', () => {
    const { items, summary } = run([scan], { scopeBasis: 'at-event', scopeHistory: HISTORY })
    expect(withheld(items, 'scan')).toBe('out-of-scope')
    expect(summary.withheld.outOfScope).toBe(1)
    const included = run([scan], { scopeBasis: 'at-event', scopeHistory: HISTORY, includeOutOfScope: true })
    expect(delivered(included.items, 'scan')).toBe(true)
    expect(included.summary.includedOutOfScope).toBe(1)
  })

  it('at-event: a row in scope then and out of scope now is delivered', () => {
    const narrowed = replayScopeVersions([version('v1', at('13:50'), 'observed', null, NEW), version('v2', at('14:30'), 'saved', NEW, OLD)])
    const { items } = run([scan], { scope: { targets: OLD.targets, excludeTargets: [] }, scopeBasis: 'at-event', scopeHistory: narrowed })
    expect(delivered(items, 'scan')).toBe(true)
    expect(withheld(run([scan], { scope: { targets: OLD.targets, excludeTargets: [] } }).items, 'scan')).toBe('out-of-scope')
  })

  it('at-event: a row before the first version is asked about (unanswered), never in scope (R34)', () => {
    const early = row('early', '10.0.1.9', at('13:00'))
    expect(delivered(run([early]).items, 'early')).toBe(true)
    const { items, summary } = run([early], { scopeBasis: 'at-event', scopeHistory: HISTORY })
    expect(withheld(items, 'early')).toBe('unanswered')
    expect(summary.withheld.unanswered).toBe(1)
  })

  it('at-event: a row in a gap the two ends judge differently is asked about; one they judge alike keeps its answer', () => {
    const NARROW = scope('n', ['10.0.0.0/24'])
    const WIDE = scope('w', ['10.0.0.0/16'])
    const gap = replayScopeVersions([version('v1', at('13:50'), 'observed', null, NARROW), version('v2', at('15:00'), 'observed', NARROW, WIDE)])
    const differs = row('differs', '10.0.9.9', at('14:00'))
    const same = row('same', '10.0.0.5', at('14:00'))
    const { items } = run([differs, same], { scope: { targets: WIDE.targets, excludeTargets: [] }, scopeBasis: 'at-event', scopeHistory: gap })
    expect(withheld(items, 'differs')).toBe('unanswered')
    expect(delivered(items, 'same')).toBe(true)
  })

  it('at-event: a row with no target is asked about, as by the scope now', () => {
    const bare = row('bare', null, at('14:00'))
    expect(withheld(run([bare], { scopeBasis: 'at-event', scopeHistory: HISTORY }).items, 'bare')).toBe('unanswered')
  })

  it('at-event without the history is a mistake in the caller, not a guess', () => {
    expect(() => run([scan], { scopeBasis: 'at-event' })).toThrow(/scope history/)
  })
})
