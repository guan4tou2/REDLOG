// Spec 077 T022 (first half), FR-113 item 3 — the delivery record's two
// computable halves.
//
// `record.ts` composes `basis` and `result` from what a delivery already knows:
// the chain head the request was loaded at, and the summary `deliver` ended
// with. Nothing calls it yet, so this file is the only place the shape is
// asserted. What it does NOT do is as much of the point as what it does: the
// fields nothing can compute yet are absent, not zero, and the record is not
// written anywhere.
//
// The digests are checked against the definition written out here again (each
// id, sorted by its UTF-8 bytes, one LF after each, SHA-256, lowercase hex), so
// a change to `idListSha256` shows up as a failure rather than as a test that
// moved with it.

import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { deliveryBasis, deliveryRecord, idListSha256, recordDelivery, type ChainHead } from '../../src/core/delivery/record'
import type { DeliverySummary } from '../../src/core/delivery/deliver'

const SHA256_OF_NOTHING = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

/** The definition, written out a second time. */
const digest = (ids: readonly string[]): string => {
  const ordered = [...ids].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))
  return createHash('sha256').update(ordered.map((id) => `${id}\n`).join('')).digest('hex')
}

const HEAD: ChainHead = { id: 'ev-9', hash: 'aa11' }

const summary = (over: Partial<DeliverySummary> = {}): DeliverySummary => ({
  kind: 'summary',
  delivered: 2,
  withheld: { operatorExcluded: 1, outOfScope: 2, unanswered: 0, cleared: 0 },
  includedOutOfScope: 1,
  redacted: 3,
  tiers: {
    chained: { delivered: 1, withheld: { operatorExcluded: 1, outOfScope: 1, unanswered: 0, cleared: 0 } },
    logged: { delivered: 1, withheld: { operatorExcluded: 0, outOfScope: 1, unanswered: 0, cleared: 0 } }
  },
  marks: { marksNotUnderstood: 0, selectorsNotUnderstood: 0, selectorsUnresolvable: 0 },
  selectedIdsSha256: digest(['a', 'l']),
  stubIdsSha256: digest(['b']),
  ...over
})

const loaded = (over: Partial<{ chainHead: ChainHead | null; includeOutOfScope: boolean; scopeBasis: 'current' | 'at-event' }> = {}) => ({
  chainHead: HEAD,
  includeOutOfScope: false,
  ...over
})

// ── The digest ─────────────────────────────────────────────────────────────

describe('`idListSha256`: the ids sorted by their UTF-8 bytes, one LF each', () => {
  it('the empty list is the SHA-256 of no bytes', () => {
    expect(idListSha256([])).toBe(SHA256_OF_NOTHING)
  })

  it('is the definition, for one id and for two', () => {
    expect(idListSha256(['a'])).toBe(digest(['a']))
    expect(idListSha256(['a', 'b'])).toBe(digest(['a', 'b']))
  })

  it('does not depend on the order it is given', () => {
    expect(idListSha256(['b', 'a'])).toBe(idListSha256(['a', 'b']))
  })

  it('sorts by bytes, not by UTF-16 code units', () => {
    // U+FFFF is EF BF BF in UTF-8, U+1F600 is F0 9F 98 80, so by bytes the
    // first comes first; by code units the surrogate pair does. The two orders
    // are two digests, and only one of them is this one.
    const inOrder = (ids: readonly string[]): string =>
      createHash('sha256').update(ids.map((id) => `${id}\n`).join('')).digest('hex')
    expect(idListSha256(['\uFFFF', '\u{1F600}'])).toBe(digest(['\uFFFF', '\u{1F600}']))
    expect(idListSha256(['\uFFFF', '\u{1F600}'])).not.toBe(inOrder(['\u{1F600}', '\uFFFF']))
  })

  it('hashes a repeated id twice', () => {
    expect(idListSha256(['a', 'a'])).toBe(digest(['a', 'a']))
    expect(idListSha256(['a', 'a'])).not.toBe(idListSha256(['a']))
  })

  it('leaves the list it is given alone', () => {
    const ids = ['b', 'a']
    idListSha256(ids)
    expect(ids).toEqual(['b', 'a'])
  })
})

// ── The record ─────────────────────────────────────────────────────────────

describe('`recordDelivery`: the basis is the state the delivery was worked out from', () => {
  it('carries the chain head as `{id, hash}`, and nothing else of the row', () => {
    const { basis } = recordDelivery(loaded(), summary())
    expect(basis.chainHead).toEqual({ id: 'ev-9', hash: 'aa11' })
  })

  it('a basis with no chained row has a null head', () => {
    const { basis } = recordDelivery(loaded({ chainHead: null }), summary())
    expect(basis.chainHead).toBeNull()
  })

  it('`scopeVersion` is null: nothing puts a scope version on the chain yet (S19)', () => {
    expect(recordDelivery(loaded(), summary()).basis.scopeVersion).toBeNull()
  })

  it('carries the request’s "include out of scope this time", both ways', () => {
    expect(recordDelivery(loaded(), summary()).basis.includeOutOfScope).toBe(false)
    expect(recordDelivery(loaded({ includeOutOfScope: true }), summary()).basis.includeOutOfScope).toBe(true)
  })

  it('carries the scope basis: current unless the request asks for the scope at the time (FR-118)', () => {
    expect(recordDelivery(loaded(), summary()).basis.scopeBasis).toBe('current')
    expect(recordDelivery(loaded({ scopeBasis: 'at-event' }), summary()).basis.scopeBasis).toBe('at-event')
  })

  it('is exactly four keys: the rest of FR-113’s basis is not computable yet', () => {
    // `policyVersion`, `rulesDigest` and `mappingsDigest` are left out rather
    // than set to 0 or '': a field that is always zero reads as a measurement
    // (S23 item 5). This case is what stops one being added early.
    expect(Object.keys(recordDelivery(loaded(), summary()).basis).sort()).toEqual([
      'chainHead', 'includeOutOfScope', 'scopeBasis', 'scopeVersion'
    ])
  })
})

describe('`recordDelivery`: the result is what left and what was held back', () => {
  it('counts delivered and withheld per tier, from the summary', () => {
    const { result } = recordDelivery(loaded(), summary())
    expect(result.delivered).toEqual({ chained: 1, logged: 1 })
    expect(result.withheld).toEqual({
      chained: { operatorExcluded: 1, outOfScope: 1, unanswered: 0, cleared: 0 },
      logged: { operatorExcluded: 0, outOfScope: 1, unanswered: 0, cleared: 0 }
    })
  })

  it('carries `redacted` and the two id digests from the summary unchanged', () => {
    const s = summary()
    const { result } = recordDelivery(loaded(), s)
    expect(result.redacted).toBe(3)
    expect(result.selectedIdsSha256).toBe(s.selectedIdsSha256)
    expect(result.stubIdsSha256).toBe(s.stubIdsSha256)
  })

  it('is exactly five keys: `unredactable` and `reclassified` are not computable yet', () => {
    const { result } = recordDelivery(loaded(), summary())
    expect(Object.keys(result).sort()).toEqual([
      'delivered', 'redacted', 'selectedIdsSha256', 'stubIdsSha256', 'withheld'
    ])
  })

  it('a delivery that left nothing is zeros and the digest of no bytes', () => {
    const zero = summary({
      delivered: 0,
      withheld: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 },
      includedOutOfScope: 0,
      redacted: 0,
      tiers: {
        chained: { delivered: 0, withheld: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 } },
        logged: { delivered: 0, withheld: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 } }
      },
      selectedIdsSha256: SHA256_OF_NOTHING,
      stubIdsSha256: SHA256_OF_NOTHING
    })
    const { result } = recordDelivery(loaded({ chainHead: null }), zero)
    expect(result.delivered).toEqual({ chained: 0, logged: 0 })
    expect(result.selectedIdsSha256).toBe(SHA256_OF_NOTHING)
    expect(result.stubIdsSha256).toBe(SHA256_OF_NOTHING)
  })
})

describe('`recordDelivery`: the record shares no mutable state with its inputs', () => {
  it('the counts and the head are copies', () => {
    const s = summary()
    const head: ChainHead = { id: 'ev-9', hash: 'aa11' }
    const { basis, result } = recordDelivery({ chainHead: head, includeOutOfScope: false }, s)

    head.hash = 'changed'
    s.tiers.chained.withheld.outOfScope = 99
    s.tiers.logged.withheld.outOfScope = 99
    s.tiers.logged.delivered = 99

    expect(basis.chainHead!.hash).toBe('aa11')
    expect(result.withheld.chained.outOfScope).toBe(1)
    expect(result.withheld.logged.outOfScope).toBe(1)
    expect(result.delivered.logged).toBe(1)
  })

  it('is pure: the same inputs give the same record, and nothing is written', () => {
    const s = summary()
    const before = JSON.stringify(s)
    expect(recordDelivery(loaded(), s)).toEqual(recordDelivery(loaded(), s))
    expect(JSON.stringify(s)).toBe(before)
  })
})

describe('`deliveryRecord`: the two halves with what the caller knows', () => {
  const parts = { exportId: 'export-1', at: '2026-12-04T00:00:00.000Z', format: 'json', destination: 'folder' as const }

  it('is the two halves of `recordDelivery` under `v` 1 and the caller\'s own fields', () => {
    const { basis, result } = recordDelivery(loaded(), summary())
    expect(deliveryRecord(parts, loaded(), summary())).toEqual({ v: 1, ...parts, basis, result })
  })

  it('leaves `artifactSha256` out of `result` unless it is given, and puts it inside `result` when it is', () => {
    expect(deliveryRecord(parts, loaded(), summary()).result).not.toHaveProperty('artifactSha256')
    const withFile = deliveryRecord({ ...parts, artifactSha256: 'f'.repeat(64) }, loaded(), summary())
    expect(withFile.result.artifactSha256).toBe('f'.repeat(64))
    expect(withFile).not.toHaveProperty('artifactSha256')
  })

  it('`deliveryBasis` is the record\'s basis', () => {
    expect(deliveryBasis(loaded())).toEqual(deliveryRecord(parts, loaded(), summary()).basis)
  })
})
