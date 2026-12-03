// Spec 077 T012 — the delivery target classifier, one cell at a time.
//
// Every case is a hand-built row, so the table says what the function does
// without a database, a project or a clock. `session-target.test.ts` is the
// other half: the same answers, read off rows the pipeline really stored.
//
// The four vias come from `_ingest.target_via` (Spec 071 FR-010), which the
// receiver writes on every row. The four scope relations are the four answers
// `classifyScope` can give: allow-listed, a declared exclusion, not on the
// allow-list, and a project with no allow-list at all. The last one is the
// reason this file exists — `classifyScope` calls it `no-scope` with distance
// `in_scope`, and delivery must not read that as in scope (FR-112 item 1).

import { describe, expect, it, vi } from 'vitest'
import { classifyTarget, determinedTarget, type TargetBasis, type TargetRelation, type TargetRow } from '../../src/core/delivery/target'
import { classifyScope, type ScopePolicy } from '../../src/core/scope-evaluator'

const IN = '10.0.0.5'
const EXCLUDED = '10.0.0.99'
const OUTSIDE = '10.9.9.9'

/** Allow-listed, one declared exclusion, and one address that is neither. */
const SCOPED: ScopePolicy = { targets: [IN], excludeTargets: [EXCLUDED] }
/** No allow-list and no exclusions: `classifyScope` answers `no-scope`. */
const NO_SCOPE: ScopePolicy = { targets: [], excludeTargets: [] }
/** No allow-list, one exclusion: everything else is still `no-scope`. */
const EXCLUDE_ONLY: ScopePolicy = { targets: [], excludeTargets: [EXCLUDED] }

const row = (targetId: string | null, via: string | null, extra: Record<string, unknown> = {}): TargetRow => ({
  id: `row-${targetId ?? 'none'}-${via ?? 'missing'}`,
  targetId,
  data: {
    ...(via === null ? {} : { _ingest: { target_via: via } }),
    ...extra
  }
})

describe('the four vias against the four scope relations (FR-021, FR-022)', () => {
  const VIAS: TargetBasis[] = ['explicit', 'operator-selected', 'extracted', 'command']

  type Cell = {
    name: string
    target: string
    scope: ScopePolicy
    expected: TargetRelation
  }

  const cells: Cell[] = VIAS.flatMap((via) => [
    {
      name: `${via} on an allow-listed target`,
      target: IN,
      scope: SCOPED,
      expected: { relation: 'in-scope', target: IN, basis: via, matchedBy: IN }
    },
    {
      name: `${via} on a declared exclusion`,
      target: EXCLUDED,
      scope: SCOPED,
      expected: { relation: 'out-of-scope', target: EXCLUDED, basis: via, excludedBy: EXCLUDED }
    },
    {
      name: `${via} on a target the allow-list does not name`,
      target: OUTSIDE,
      scope: SCOPED,
      expected: { relation: 'out-of-scope', target: OUTSIDE, basis: via }
    },
    {
      name: `${via} in a project with no scope set`,
      target: IN,
      scope: NO_SCOPE,
      expected: { relation: 'unconfirmed', target: IN, basis: via, why: 'no-scope' }
    }
  ])

  it.each(cells)('$name', ({ target, scope, expected }) => {
    const via = (expected as { basis: TargetBasis }).basis
    expect(classifyTarget(row(target, via), scope)).toEqual(expected)
  })

  it('the four relations really are four different answers', () => {
    // Without this the matrix could collapse into one relation and still pass.
    const statuses = [
      classifyScope(IN, SCOPED).status,
      classifyScope(EXCLUDED, SCOPED).status,
      classifyScope(OUTSIDE, SCOPED).status,
      classifyScope(IN, NO_SCOPE).status
    ]
    expect(statuses).toEqual(['in-scope', 'excluded', 'out-of-scope', 'no-scope'])
    expect(new Set(statuses).size).toBe(4)
  })
})

describe('a project with no allow-list is unconfirmed, not in scope (T012, FR-112)', () => {
  it('classifyScope still calls it no-scope with distance in_scope', () => {
    // The classifier itself is T060's; this slice must not change it, and the
    // next case is only meaningful while this one holds.
    expect(classifyScope(IN, NO_SCOPE)).toEqual({ status: 'no-scope', distance: 'in_scope' })
  })

  it('an exclude-only scope: the exclusion is out of scope, anything else is unconfirmed', () => {
    expect(classifyTarget(row(EXCLUDED, 'extracted'), EXCLUDE_ONLY)).toEqual({
      relation: 'out-of-scope', target: EXCLUDED, basis: 'extracted', excludedBy: EXCLUDED
    })
    expect(classifyTarget(row(IN, 'extracted'), EXCLUDE_ONLY)).toEqual({
      relation: 'unconfirmed', target: IN, basis: 'extracted', why: 'no-scope'
    })
  })
})

describe('a row with no determined target (FR-022, FR-112)', () => {
  it('via none with no target at all', () => {
    expect(classifyTarget(row(null, 'none'), SCOPED)).toEqual({ relation: 'no-target', why: 'none' })
  })

  it('via none with a target on the row: the via decides, and it says none', () => {
    // Should not happen — `targetViaOf` writes `none` only for a row with no
    // target — so this pins the answer if it ever does: the target is not
    // promoted to a determined one behind the stamp's back.
    expect(classifyTarget(row(IN, 'none'), SCOPED)).toEqual({ relation: 'no-target', why: 'none' })
  })

  it('no _ingest at all, with a target on the row', () => {
    // A row from before the stamp, or from a writer this code does not know.
    expect(classifyTarget(row(IN, null), SCOPED)).toEqual({ relation: 'no-target', why: 'not-understood' })
  })

  it('a target_via value that does not exist', () => {
    expect(classifyTarget(row(IN, 'terminal-last'), SCOPED)).toEqual({ relation: 'no-target', why: 'not-understood' })
  })

  it('via extracted with a whitespace-only target', () => {
    // `not-understood` would claim the row is unreadable, and it is not: the
    // via is one this code knows and it names no target, which is `none`.
    expect(classifyTarget(row('   ', 'extracted'), SCOPED)).toEqual({ relation: 'no-target', why: 'none' })
  })

  it('determinedTarget answers null for each of them', () => {
    expect(determinedTarget(row(null, 'none'))).toBeNull()
    expect(determinedTarget(row(IN, null))).toBeNull()
    expect(determinedTarget(row(IN, 'terminal-last'))).toBeNull()
    expect(determinedTarget(row('   ', 'extracted'))).toBeNull()
  })

  it('a target is trimmed before it is classified', () => {
    expect(determinedTarget(row('  10.0.0.5  ', 'extracted'))).toEqual({ target: IN, basis: 'extracted' })
  })
})

describe('a derived row takes its source row answer (FR-022 item 5)', () => {
  const derived = (id: string, targetId: string | null, via: string | null, causes?: string[]): TargetRow => ({
    id,
    targetId,
    data: {
      ...(via === null ? {} : { _ingest: { target_via: via, producer: 'derived' } }),
      ...(causes === undefined ? {} : { _causes: causes })
    }
  })

  it('the source is in scope while the derived row names a different, out-of-scope host', () => {
    const source = row(IN, 'extracted')
    const child = derived('child', OUTSIDE, 'extracted', [source.id])
    expect(classifyTarget(child, SCOPED, (id) => (id === source.id ? source : undefined))).toEqual({
      relation: 'in-scope', target: IN, basis: 'extracted', matchedBy: IN
    })
  })

  it('the source has no determined target and the derived row has its own', () => {
    // FR-022 item 5: the source decides. A derived row does not fall back to
    // its own target when its source has none.
    const source = row(null, 'none')
    const child = derived('child', IN, 'extracted', [source.id])
    expect(classifyTarget(child, SCOPED, (id) => (id === source.id ? source : undefined))).toEqual({
      relation: 'no-target', why: 'none'
    })
  })

  it('the source is not understood: the derived row is not understood either', () => {
    const source = row(IN, null)
    const child = derived('child', IN, 'extracted', [source.id])
    expect(classifyTarget(child, SCOPED, (id) => (id === source.id ? source : undefined))).toEqual({
      relation: 'no-target', why: 'not-understood'
    })
  })

  it('sourceOf returns nothing for the cited id: the derived row answers from its own fields', () => {
    const child = derived('child', IN, 'extracted', ['gone'])
    expect(classifyTarget(child, SCOPED, () => undefined)).toEqual({
      relation: 'in-scope', target: IN, basis: 'extracted', matchedBy: IN
    })
  })

  it('no sourceOf at all: the derived row answers from its own fields', () => {
    const child = derived('child', IN, 'extracted', ['gone'])
    expect(classifyTarget(child, SCOPED)).toEqual({
      relation: 'in-scope', target: IN, basis: 'extracted', matchedBy: IN
    })
  })

  it('a derived row with no _causes answers from its own fields', () => {
    const child = derived('child', IN, 'extracted')
    expect(classifyTarget(child, SCOPED, () => { throw new Error('sourceOf must not be asked') })).toEqual({
      relation: 'in-scope', target: IN, basis: 'extracted', matchedBy: IN
    })
  })

  it('a derived row whose source is itself derived takes that source own fields, with no second hop', () => {
    // The grandparent is in scope and the parent names the out-of-scope host.
    // A second hop would answer `10.0.0.5`; the answer must be the parent's own.
    const grandparent = row(IN, 'extracted')
    const parent = derived('parent', OUTSIDE, 'extracted', [grandparent.id])
    const child = derived('child', IN, 'extracted', [parent.id])
    const lookup = (id: string): TargetRow | undefined =>
      id === parent.id ? parent : id === grandparent.id ? grandparent : undefined
    expect(classifyTarget(child, SCOPED, lookup)).toEqual({
      relation: 'out-of-scope', target: OUTSIDE, basis: 'extracted'
    })
  })

  it('a row that is not derived but has _causes is not a derivation, and sourceOf is never asked', () => {
    const source = row(IN, 'extracted')
    const child: TargetRow = {
      id: 'child',
      targetId: OUTSIDE,
      data: { _ingest: { target_via: 'extracted', producer: 'in-process' }, _causes: [source.id] }
    }
    const sourceOf = vi.fn((id: string) => (id === source.id ? source : undefined))
    expect(classifyTarget(child, SCOPED, sourceOf)).toEqual({
      relation: 'out-of-scope', target: OUTSIDE, basis: 'extracted'
    })
    expect(sourceOf).not.toHaveBeenCalled()
  })
})

describe('a remote hook row is classified by its own target, never by the machine that sent it (FR-022 item 6)', () => {
  const remote = (targetId: string | null, via: string): TargetRow => ({
    id: `remote-${via}`,
    targetId,
    data: { _ingest: { target_via: via, producer: 'remote:jump' }, hostname: 'jump', source: 'jump' }
  })

  it('nmap on a target, sent from the operator own jump host', () => {
    expect(classifyTarget(remote(IN, 'extracted'), SCOPED)).toEqual({
      relation: 'in-scope', target: IN, basis: 'extracted', matchedBy: IN
    })
  })

  it('ls on the jump host itself has no target', () => {
    expect(classifyTarget(remote(null, 'none'), SCOPED)).toEqual({ relation: 'no-target', why: 'none' })
  })

  it('the jump host name appears nowhere in either answer', () => {
    for (const relation of [classifyTarget(remote(IN, 'extracted'), SCOPED), classifyTarget(remote(null, 'none'), SCOPED)]) {
      expect(JSON.stringify(relation)).not.toContain('jump')
    }
  })
})

// The cell this slice does not make true, written down so it is not forgotten.
// It is `it.fails`: it passes only while the behaviour is still missing, and
// fails the day the task that owns it lands, which is the prompt to delete it.
describe('not in this slice', () => {
  it.fails('T060: a row that names only an address, in a scope that lists only names, is unconfirmed while no mapping connects them', () => {
    // FR-101 rule 6. A side can be judged out of scope only when the scope has
    // an entry of the same kind. Here the row has an address and the scope has
    // a name; with no mapping between the two (FR-103) the answer is
    // unconfirmed. Today the one string is compared as it is, and the answer
    // is out-of-scope.
    const row: TargetRow = { id: 'conflict', targetId: '10.0.0.5', data: { _ingest: { target_via: 'extracted' } } }
    const scope: ScopePolicy = { targets: ['target.test'], excludeTargets: [] }
    expect(classifyTarget(row, scope)).toMatchObject({ relation: 'unconfirmed' })
  })
})
