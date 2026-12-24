import { describe, expect, it, vi } from 'vitest'
import { createFocusChainStore, type FocusChainDeps } from '../src/renderer/src/lib/timelineFocusChainStore'
import type { EventCausalChain, RedLogEvent } from '../src/core/db/events'

const row = (id: string): RedLogEvent => ({ id }) as RedLogEvent
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const chainOf = (anchorId: string, ids: string[], extra: Partial<EventCausalChain> = {}): EventCausalChain => ({
  anchorId, anchorFound: true, events: ids.map(row), edges: [], unavailableCauseIds: [], truncated: false, ...extra
})

/** Loaded rows in `loaded`; the filter admits ids in `admits`. */
const setup = (over: Partial<FocusChainDeps> & { loaded?: string[]; admits?: string[] } = {}) => {
  const loaded = new Set(over.loaded ?? [])
  const merged: string[][] = []
  const deps: FocusChainDeps = {
    walk: over.walk ?? (async (id) => chainOf(id, [id])),
    admit: over.admit ?? (async (ids) => ids.filter((id) => (over.admits ?? []).includes(id))),
    has: (id) => loaded.has(id),
    merge: (rows) => { merged.push(rows.map((r) => r.id)); for (const r of rows) loaded.add(r.id) },
    chunk: over.chunk ?? 10
  }
  return { store: createFocusChainStore(deps), merged }
}

describe('timeline focus chain store (#179)', () => {
  it('starts with focus off', () => {
    const { store } = setup()
    expect(store.getSnapshot()).toEqual({
      anchorId: null, chain: null, meta: { loading: false, truncated: false, unavailable: 0, failed: false }
    })
  })

  it('loads the chain, merging only the unloaded links the filter admits', async () => {
    const walk = vi.fn(async (id: string) => chainOf(id, ['a', 'b', 'c', 'd'], { truncated: true, unavailableCauseIds: ['z'] }))
    const { store, merged } = setup({ walk, loaded: ['a'], admits: ['b', 'c'] })
    store.setAnchor('a')
    expect(store.getSnapshot()).toMatchObject({ anchorId: 'a', chain: null, meta: { loading: true } })
    await flush()
    expect(merged).toEqual([['b', 'c']])
    const snap = store.getSnapshot()
    expect([...snap.chain!]).toEqual(['a', 'b', 'c', 'd'])
    expect(snap.meta).toEqual({ loading: false, truncated: true, unavailable: 1, failed: false, excluded: 1 })
  })

  it('asks the filter in chunks and merges nothing when it admits nothing', async () => {
    const admit = vi.fn(async () => [] as string[])
    const { store, merged } = setup({ walk: async (id) => chainOf(id, ['a', 'b', 'c']), admit, chunk: 2 })
    store.setAnchor('a')
    await flush()
    expect(admit.mock.calls).toEqual([[['a', 'b']], [['c']]])
    expect(merged).toEqual([])
    expect(store.getSnapshot().meta.excluded).toBe(3)
  })

  it('says failed when the anchor is not found or the walk throws', async () => {
    const missing = setup({ walk: async (id) => ({ ...chainOf(id, []), anchorFound: false }) })
    missing.store.setAnchor('a')
    await flush()
    expect(missing.store.getSnapshot()).toMatchObject({ anchorId: 'a', chain: null, meta: { failed: true, loading: false } })

    const thrown = setup({ walk: async () => { throw new Error('down') } })
    thrown.store.setAnchor('a')
    await flush()
    expect(thrown.store.getSnapshot().meta.failed).toBe(true)
  })

  it('drops the answer for an anchor the operator has left', async () => {
    const pending = new Map<string, (c: EventCausalChain) => void>()
    const walk = (id: string) => new Promise<EventCausalChain>((r) => pending.set(id, r))
    const { store, merged } = setup({ walk, admits: ['x'] })
    store.setAnchor('a')
    store.setAnchor('b')
    pending.get('a')!(chainOf('a', ['a', 'x']))
    await flush()
    expect(merged).toEqual([])
    expect(store.getSnapshot()).toMatchObject({ anchorId: 'b', chain: null, meta: { loading: true } })
    pending.get('b')!(chainOf('b', ['b']))
    await flush()
    expect([...store.getSnapshot().chain!]).toEqual(['b'])
  })

  it('toggle leaves focus on the same anchor; setting the same anchor again walks nothing', async () => {
    const walk = vi.fn(async (id: string) => chainOf(id, [id]))
    const { store } = setup({ walk })
    store.toggle('a')
    await flush()
    store.setAnchor('a')
    expect(walk).toHaveBeenCalledTimes(1)
    store.toggle('a')
    expect(store.getSnapshot()).toMatchObject({ anchorId: null, chain: null, meta: { loading: false } })
  })
})
