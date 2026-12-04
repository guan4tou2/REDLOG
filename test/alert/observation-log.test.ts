import { describe, it, expect, beforeEach } from 'vitest'
import { ObservationLog } from '../../src/core/alert/surface'
import type { TargetHitSignal } from '../../src/core/alert/signal'
import type { ScopeVerdict, Verdict } from '../../src/core/alert/policy'

// ObservationLog counts the scope verdicts that were not `in_scope`, for the
// two numbers the local API reports (`/api/status` scopeViolations and
// `/api/scope` violationCount). It holds no rows: the screen that lists
// observations reads the database through `scope:getObservations`, not this
// class. The count stops at the cap, exactly as the old rolling list did —
// the numbers the API reports must not move.

function hit(target: string): TargetHitSignal {
  return {
    kind: 'target_hit',
    timestamp: 1_700_000_000_000,
    target,
    source: 'shell',
    sourceEventId: null,
    action: `curl https://${target}/`
  }
}

function scopeVerdict(target: string, distance: ScopeVerdict['distance']): Verdict {
  return {
    kind: 'scope',
    distance,
    authority: 'fact',
    severity: distance === 'in_scope' ? 'clean' : 'critical',
    signal: hit(target)
  }
}

function ipVerdict(): Verdict {
  return { kind: 'ip', value: 'safe', authority: 'fact', severity: 'clean' }
}

describe('ObservationLog — the out-of-scope count', () => {
  let log: ObservationLog
  beforeEach(() => { log = new ObservationLog() })

  it('counts one per scope verdict that is not in_scope', () => {
    log.handle(scopeVerdict('outside.test', 'unrelated'))
    log.handle(scopeVerdict('admin.target.test', 'excluded'))
    log.handle(scopeVerdict('10.0.0.99', 'adjacent_subnet'))
    expect(log.count()).toBe(3)
  })

  it('ignores an in_scope verdict', () => {
    log.handle(scopeVerdict('www.target.test', 'in_scope'))
    expect(log.count()).toBe(0)
    log.handle(scopeVerdict('outside.test', 'unrelated'))
    log.handle(scopeVerdict('www.target.test', 'in_scope'))
    expect(log.count()).toBe(1)
  })

  it('ignores a verdict whose kind is not scope', () => {
    log.handle(ipVerdict())
    expect(log.count()).toBe(0)
  })

  it('stops at the cap', () => {
    const capped = new ObservationLog(3)
    for (const target of ['a.test', 'b.test', 'c.test', 'd.test', 'e.test']) {
      capped.handle(scopeVerdict(target, 'unrelated'))
    }
    expect(capped.count()).toBe(3)
  })

  it('reset() returns the count to zero', () => {
    log.handle(scopeVerdict('outside.test', 'unrelated'))
    expect(log.count()).toBe(1)
    log.reset()
    expect(log.count()).toBe(0)
  })

  it('exposes no method that returns what was observed', () => {
    expect('list' in log).toBe(false)
  })
})
