import { describe, expect, it, vi } from 'vitest'
import { createTimelineViewStore, VIEW_KEYS, type ViewStorage } from '../src/renderer/src/lib/timelineViewStore'
import { BANDS, LANES } from '../src/renderer/src/lib/timelineDomain'

const memory = (seed: Record<string, string> = {}): ViewStorage & { data: Record<string, string> } => {
  const data = { ...seed }
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = v } }
}
const allBands = BANDS.map((b) => b.id)

describe('timeline view store (#179)', () => {
  it('starts standard, nothing hidden, every band collapsed, and saves nothing before a project', () => {
    const storage = memory()
    const store = createTimelineViewStore(storage)
    expect(store.get().mode).toBe('standard')
    expect([...store.get().hiddenLanes]).toEqual([])
    expect([...store.get().collapsedBands].sort()).toEqual([...allBands].sort())
    store.setMode('lanes')
    expect(storage.data).toEqual({})
  })

  it('loads what the project stored and drops ids an old release named', () => {
    const storage = memory({
      [`${VIEW_KEYS.mode}:p1`]: 'lanes',
      [`${VIEW_KEYS.hiddenLanes}:p1`]: JSON.stringify([LANES[0], 'gone-lane']),
      [`${VIEW_KEYS.collapsedBands}:p1`]: JSON.stringify([allBands[0], 'gone-band'])
    })
    const store = createTimelineViewStore(storage)
    store.load('p1')
    expect(store.get()).toEqual({ mode: 'lanes', hiddenLanes: new Set([LANES[0]]), collapsedBands: new Set([allBands[0]]) })
  })

  it('with nothing stored keeps the mode and lanes it had, puts the bands back to collapsed, and writes all three', () => {
    const storage = memory()
    const store = createTimelineViewStore(storage)
    store.setMode('lanes')
    store.toggleBand(allBands[0])
    store.load('p2')
    expect(store.get().mode).toBe('lanes')
    expect([...store.get().collapsedBands].sort()).toEqual([...allBands].sort())
    expect(storage.data[`${VIEW_KEYS.mode}:p2`]).toBe('lanes')
    expect(JSON.parse(storage.data[`${VIEW_KEYS.hiddenLanes}:p2`])).toEqual([])
    expect(JSON.parse(storage.data[`${VIEW_KEYS.collapsedBands}:p2`]).sort()).toEqual([...allBands].sort())
  })

  it('falls back on unreadable stored values: standard, no hidden lanes, bands collapsed', () => {
    const storage = memory({
      [`${VIEW_KEYS.mode}:p`]: 'dense',
      [`${VIEW_KEYS.hiddenLanes}:p`]: '{not json',
      [`${VIEW_KEYS.collapsedBands}:p`]: '{not json'
    })
    const store = createTimelineViewStore(storage)
    store.load('p')
    expect(store.get().mode).toBe('standard')
    expect(store.get().hiddenLanes.size).toBe(0)
    expect(store.get().collapsedBands.size).toBe(allBands.length)
  })

  it('reads a project once: a second load of the same key changes nothing', () => {
    const storage = memory()
    const store = createTimelineViewStore(storage)
    store.load('p')
    store.toggleBand(allBands[0])
    storage.data[`${VIEW_KEYS.collapsedBands}:p`] = JSON.stringify(allBands)
    store.load('p')
    expect(store.get().collapsedBands.has(allBands[0])).toBe(false)
  })

  it('saves each change under the loaded project and tells subscribers', () => {
    const storage = memory()
    const store = createTimelineViewStore(storage)
    store.load('p')
    const listener = vi.fn()
    const off = store.subscribe(listener)
    store.toggleLane(LANES[1])
    expect(JSON.parse(storage.data[`${VIEW_KEYS.hiddenLanes}:p`])).toEqual([LANES[1]])
    expect(listener).toHaveBeenCalledTimes(1)
    off()
    store.toggleLane(LANES[1])
    expect(listener).toHaveBeenCalledTimes(1)
    expect(JSON.parse(storage.data[`${VIEW_KEYS.hiddenLanes}:p`])).toEqual([])
  })

  it('never hides the last visible lane', () => {
    const store = createTimelineViewStore(null)
    for (const lane of LANES) store.toggleLane(lane)
    expect(store.get().hiddenLanes.size).toBe(LANES.length - 1)
    expect(store.get().hiddenLanes.has(LANES[LANES.length - 1])).toBe(false)
  })

  it('solo shows one populated lane, and solo on it again shows them all', () => {
    const store = createTimelineViewStore(null)
    const populated = new Set([LANES[0], LANES[1], LANES[2]])
    store.soloLane(LANES[1], populated)
    expect(store.get().hiddenLanes).toEqual(new Set([LANES[0], LANES[2]]))
    store.soloLane(LANES[1], populated)
    expect(store.get().hiddenLanes.size).toBe(0)
  })

  it('keeps one snapshot object until something changes', () => {
    const store = createTimelineViewStore(null)
    const a = store.get()
    store.setMode('standard')
    expect(store.get()).toBe(a)
    store.setMode('lanes')
    expect(store.get()).not.toBe(a)
  })
})
