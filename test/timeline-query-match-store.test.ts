import { describe, expect, it, vi } from 'vitest'
import { createQueryMatchStore, type MatchAsk } from '../src/renderer/src/lib/timelineQueryMatchStore'
import type { ParsedQuery } from '../src/core/query/contract'
import type { RedLogEvent } from '../src/core/db/events'

const rows = (...ids: string[]): RedLogEvent[] => ids.map((id) => ({ id }) as RedLogEvent)
const parsed = { text: 'x' } as unknown as ParsedQuery
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** Matches every id in `hits`; records each call's ids. */
const asker = (hits: string[]) => {
  const calls: string[][] = []
  const ask = vi.fn<MatchAsk>(async (ids) => { calls.push(ids); return ids.filter((id) => hits.includes(id)) })
  return { ask, calls }
}

describe('timeline query match store (#179)', () => {
  it('is idle with no answer while there is no query', () => {
    const { ask } = asker([])
    const store = createQueryMatchStore(ask, 10)
    store.sync(null, null, rows('a'))
    expect(store.getSnapshot()).toEqual({ matchedIds: null, boxState: 'idle' })
    expect(ask).not.toHaveBeenCalled()
  })

  it('says matching, then the matches, asking in chunks', async () => {
    const { ask, calls } = asker(['b', 'c'])
    const store = createQueryMatchStore(ask, 2)
    store.sync('q', parsed, rows('a', 'b', 'c'))
    expect(store.getSnapshot()).toEqual({ matchedIds: null, boxState: 'matching' })
    await flush()
    expect(calls).toEqual([['a', 'b'], ['c']])
    expect(store.getSnapshot().boxState).toBe('matched')
    expect([...store.getSnapshot().matchedIds!]).toEqual(['b', 'c'])
  })

  it('asks about appended rows only, and keeps the answer on screen meanwhile', async () => {
    const { ask, calls } = asker(['a', 'd'])
    const store = createQueryMatchStore(ask, 10)
    const first = rows('a', 'b')
    store.sync('q', parsed, first)
    await flush()
    const states: string[] = []
    store.subscribe(() => states.push(store.getSnapshot().boxState))
    store.sync('q', parsed, [...first, ...rows('c', 'd')])
    expect(store.getSnapshot().boxState).toBe('matched')
    await flush()
    expect(calls).toEqual([['a', 'b'], ['c', 'd']])
    expect(states).not.toContain('matching')
    expect([...store.getSnapshot().matchedIds!].sort()).toEqual(['a', 'd'])
  })

  it('keeps the same set when new rows add no match', async () => {
    const { ask } = asker(['a'])
    const store = createQueryMatchStore(ask, 10)
    const first = rows('a')
    store.sync('q', parsed, first)
    await flush()
    const before = store.getSnapshot().matchedIds
    store.sync('q', parsed, [...first, ...rows('b')])
    await flush()
    expect(store.getSnapshot().matchedIds).toBe(before)
  })

  it('starts over for a new query and drops the old one\'s late answer', async () => {
    let release: (ids: string[]) => void = () => {}
    const ask = vi.fn<MatchAsk>((ids) => new Promise((r) => { release = r }))
    const store = createQueryMatchStore(ask, 10)
    const loaded = rows('a', 'b')
    store.sync('q1', parsed, loaded)
    const stale = release
    store.sync('q2', parsed, loaded)
    expect(ask).toHaveBeenCalledTimes(2)
    stale(['a'])
    await flush()
    expect(store.getSnapshot()).toEqual({ matchedIds: null, boxState: 'matching' })
    release(['b'])
    await flush()
    expect([...store.getSnapshot().matchedIds!]).toEqual(['b'])
  })

  // #23: a page of history and a flush of live rows each start a check, and
  // asked together they queued in the main process ahead of its ingest.
  it('asks one check of a query at a time, in the order the rows arrived', async () => {
    const pending: Array<{ ids: string[]; reply: (hits: string[]) => void }> = []
    const ask = vi.fn<MatchAsk>((ids) => new Promise((reply) => { pending.push({ ids, reply }) }))
    const store = createQueryMatchStore(ask, 10)
    const first = rows('a', 'b')
    const second = [...first, ...rows('c')]
    store.sync('q', parsed, first)
    store.sync('q', parsed, second)
    store.sync('q', parsed, [...second, ...rows('d')])
    await flush()
    expect(pending.map((p) => p.ids)).toEqual([['a', 'b']])
    pending[0].reply(['a'])
    await flush()
    expect(pending.map((p) => p.ids)).toEqual([['a', 'b'], ['c']])
    // Nothing is published while a check is still waiting its turn.
    expect(store.getSnapshot().matchedIds).toBeNull()
    pending[1].reply([])
    await flush()
    expect(pending.map((p) => p.ids)).toEqual([['a', 'b'], ['c'], ['d']])
    pending[2].reply(['d'])
    await flush()
    expect(store.getSnapshot().boxState).toBe('matched')
    expect([...store.getSnapshot().matchedIds!]).toEqual(['a', 'd'])
  })

  it('a check waiting its turn asks nothing once its query is replaced, and a failed check passes the turn on', async () => {
    const pending: Array<{ ids: string[]; reply: (hits: string[]) => void; fail: (e: Error) => void }> = []
    const ask = vi.fn<MatchAsk>((ids) => new Promise((reply, fail) => { pending.push({ ids, reply, fail }) }))
    const store = createQueryMatchStore(ask, 10)
    const first = rows('a')
    store.sync('q1', parsed, first)
    store.sync('q1', parsed, [...first, ...rows('b')])
    const other = rows('z')
    store.sync('q2', parsed, other)
    // The new query asks at once; q1's second check never does.
    expect(pending.map((p) => p.ids)).toEqual([['a'], ['z']])
    pending[0].reply(['a'])
    await flush()
    expect(pending).toHaveLength(2)
    store.sync('q2', parsed, [...other, ...rows('y')])
    pending[1].fail(new Error('gone'))
    await flush()
    expect(store.getSnapshot().boxState).toBe('failed')
    expect(pending.map((p) => p.ids)).toEqual([['a'], ['z'], ['y']])
  })

  it('reports a failed check, and a retry asks about every row again', async () => {
    let fail = true
    const calls: string[][] = []
    const ask = vi.fn<MatchAsk>(async (ids) => { calls.push(ids); if (fail) throw new Error('down'); return ids })
    const store = createQueryMatchStore(ask, 10)
    store.sync('q', parsed, rows('a', 'b'))
    await flush()
    expect(store.getSnapshot().boxState).toBe('failed')
    fail = false
    store.retry()
    await flush()
    expect(calls).toEqual([['a', 'b'], ['a', 'b']])
    expect(store.getSnapshot().boxState).toBe('matched')
    expect([...store.getSnapshot().matchedIds!]).toEqual(['a', 'b'])
  })

  it('clearing the query forgets the answer', async () => {
    const { ask } = asker(['a'])
    const store = createQueryMatchStore(ask, 10)
    store.sync('q', parsed, rows('a'))
    await flush()
    store.sync(null, null, rows('a'))
    expect(store.getSnapshot()).toEqual({ matchedIds: null, boxState: 'idle' })
  })
})
