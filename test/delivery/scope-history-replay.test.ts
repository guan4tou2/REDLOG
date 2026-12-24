// Spec 077 T102 (FR-117, FR-016): the replay of scope versions, the scope at
// the time of an event, and the word the reader adds. Pure: synthetic versions
// and rows, no database. test/delivery/scope-history.test.ts runs the same
// functions over versions the real write doors put on a real chain.

import { describe, expect, it } from 'vitest'
import { replayScopeVersions, scopeAtEvent, scopeAtEventDetail, scopeThenLabel } from '../../src/core/delivery/scope-history'
import type { EffectiveScope, ScopeVersionRow } from '../../src/core/scope-version'

const scope = (hash: string, targets: string[], excludeTargets: string[] = []): EffectiveScope =>
  ({ hash, targets, excludeTargets, scopeFile: null })

const version = (id: string, timestamp: number, basis: 'saved' | 'observed', from: EffectiveScope | null, to: EffectiveScope): ScopeVersionRow =>
  ({ id, timestamp, basis, from, to })

const row = (target: string | null, timestamp: number) => ({
  id: `row-${target}-${timestamp}`, agentType: 'shell', targetId: target, timestamp,
  data: { _ingest: { target_via: target === null ? 'none' : 'explicit' } }
}) as never

const A = scope('a', ['10.0.1.0/24'])
const B = scope('b', ['10.0.1.0/24', '10.0.0.0/24'])
const WIDE = scope('w', ['10.0.0.0/16'])
const NARROW = scope('n', ['10.0.0.0/24'])

describe('the scope at the time of an event (Spec 077 FR-117)', () => {
  it('is judged by the last version at or before the row\'s time', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, A), version('v2', 200, 'saved', A, B)])
    expect(scopeAtEvent(row('10.0.0.5', 150), history)).toBe('no')
    expect(scopeAtEvent(row('10.0.0.5', 200), history)).toBe('yes')
    expect(scopeAtEvent(row('10.0.1.9', 150), history)).toBe('yes')
    expect(scopeAtEventDetail(row('10.0.0.5', 150), history).version).toBe('v1')
  })

  it('is unknown before the first version, with the reason no-version', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, A)])
    expect(scopeAtEventDetail(row('10.0.1.9', 50), history)).toEqual({ then: 'unknown', why: 'no-version', version: null })
    expect(scopeAtEventDetail(row('10.0.1.9', 50), replayScopeVersions([]))).toEqual({ then: 'unknown', why: 'no-version', version: null })
  })

  it('in a gap before an observed version: alike at both ends keeps the answer, judged differently is unknown', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, NARROW), version('v2', 300, 'observed', NARROW, WIDE)])
    expect(scopeAtEvent(row('10.0.0.5', 200), history)).toBe('yes')
    expect(scopeAtEventDetail(row('10.0.9.9', 200), history)).toEqual({ then: 'unknown', why: 'gap', version: 'v1' })
    expect(scopeAtEvent(row('10.9.9.9', 200), history)).toBe('no')
  })

  it('a saved version whose from is not the earlier version\'s to is a gap too', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, NARROW), version('v2', 300, 'saved', scope('x', ['192.0.2.0/24']), WIDE)])
    expect(scopeAtEventDetail(row('10.0.9.9', 200), history).why).toBe('gap')
    const seen = replayScopeVersions([version('v1', 100, 'observed', null, NARROW), version('v2', 300, 'saved', NARROW, WIDE)])
    expect(scopeAtEvent(row('10.0.9.9', 200), seen)).toBe('no')
  })

  it('a row the judgement asks about is unknown, with the reason ask', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, A)])
    expect(scopeAtEventDetail(row(null, 150), history)).toEqual({ then: 'unknown', why: 'ask', version: 'v1' })
    const empty = replayScopeVersions([version('v1', 100, 'observed', null, scope('e', []))])
    expect(scopeAtEventDetail(row('10.0.0.5', 150), empty).why).toBe('ask')
  })

  it('an exclusion at the time is out of scope at the time', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, scope('x', ['10.0.0.0/16'], ['10.0.0.5']))])
    expect(scopeAtEvent(row('10.0.0.5', 150), history)).toBe('no')
  })
})

describe('the word the reader adds (Spec 077 FR-016, FR-117; ruling (B))', () => {
  const now = { targets: ['10.0.0.0/16'], excludeTargets: [] }

  it('「當時範圍外」 when the row is in scope now and was out of scope then', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, A), version('v2', 200, 'saved', A, B)])
    expect(scopeThenLabel(row('10.0.0.5', 150), history, now)).toBe('out-of-scope-then')
  })

  it('「當時無法確認」 when the row fell in a gap the two ends judge differently', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, NARROW), version('v2', 300, 'observed', NARROW, WIDE)])
    expect(scopeThenLabel(row('10.0.9.9', 200), history, now)).toBe('unknown-then')
  })

  it('nothing when then and now agree', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, WIDE)])
    expect(scopeThenLabel(row('10.0.0.5', 150), history, now)).toBeNull()
    expect(scopeThenLabel(row('10.9.9.9', 150), history, now)).toBeNull()
  })

  it('nothing when the row was in scope then and is not now: the first line already says out of scope', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, WIDE)])
    expect(scopeThenLabel(row('10.0.0.5', 150), history, { targets: ['192.0.2.0/24'], excludeTargets: [] })).toBeNull()
  })

  it('nothing for a row before the first version, though it is unknown at the time (ruling (B))', () => {
    const history = replayScopeVersions([version('v1', 100, 'observed', null, WIDE)])
    expect(scopeAtEvent(row('10.0.0.5', 50), history)).toBe('unknown')
    expect(scopeThenLabel(row('10.0.0.5', 50), history, now)).toBeNull()
  })
})
