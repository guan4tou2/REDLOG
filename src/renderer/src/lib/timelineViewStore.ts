import { useSyncExternalStore } from 'react'
import { BANDS, LANES, type BandId, type LaneId } from './timelineDomain'
import { parseTimelineMode, type TimelineMode } from './timelineMode'

// #179 Phase 1: the Timeline's per-project view settings, out of the
// component. Which mode it shows (Spec 069 FR-008), which lanes the operator
// hid, and which capture-group bands are collapsed (§6). Plain TS, so the
// rules below are tested without rendering the 3,000-line component, and the
// component reads one snapshot instead of three useStates and two effects.
//
// One store per Timeline mount, as the useStates were: a new mount reads the
// project's stored settings again.

export interface TimelineView {
  mode: TimelineMode
  hiddenLanes: ReadonlySet<LaneId>
  collapsedBands: ReadonlySet<BandId>
}

/** What the store reads and writes: localStorage in the app. */
export interface ViewStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const VIEW_KEYS = {
  mode: 'redlog-timeline-mode',
  hiddenLanes: 'redlog-timeline-hidden-lanes',
  collapsedBands: 'redlog-timeline-collapsed-bands'
} as const

/** Default: every band collapsed, so the timeline opens as three or four
 *  bands instead of up to eighteen lanes. */
const allCollapsed = (): Set<BandId> => new Set(BANDS.map((b) => b.id))

/** Unknown ids (renamed lanes or bands from an old release) are dropped. */
function decodeLanes(raw: string): Set<LaneId> {
  try {
    const arr = JSON.parse(raw)
    return new Set((Array.isArray(arr) ? arr : []).filter((l): l is LaneId => LANES.includes(l as LaneId)))
  } catch { return new Set() }
}
function decodeBands(raw: string): Set<BandId> {
  try {
    const arr = JSON.parse(raw)
    return new Set((Array.isArray(arr) ? arr : []).filter((b): b is BandId => BANDS.some((x) => x.id === b)))
  } catch { return allCollapsed() }
}

export interface TimelineViewStore {
  get(): TimelineView
  subscribe(listener: () => void): () => void
  /** Reads the project's stored settings, once per project key. A setting
   *  with nothing stored keeps its current value, except the bands, which go
   *  back to all collapsed. Every change after this is saved under the key. */
  load(projectKey: string): void
  setMode(mode: TimelineMode): void
  toggleBand(band: BandId): void
  /** Hides or shows a lane. The last visible lane cannot be hidden. */
  toggleLane(lane: LaneId): void
  /** Shows only `lane` of the populated ones; on the lane already shown alone,
   *  shows them all again. */
  soloLane(lane: LaneId, populated: ReadonlySet<LaneId>): void
}

export function createTimelineViewStore(storage: ViewStorage | null): TimelineViewStore {
  let view: TimelineView = { mode: 'standard', hiddenLanes: new Set(), collapsedBands: allCollapsed() }
  let projectKey: string | null = null
  const listeners = new Set<() => void>()

  const read = (base: string): string | null => {
    if (!storage || !projectKey) return null
    try { return storage.getItem(`${base}:${projectKey}`) } catch { return null }
  }
  // All three together, as the component's save effect wrote them.
  const save = (): void => {
    if (!storage || !projectKey) return
    try {
      storage.setItem(`${VIEW_KEYS.mode}:${projectKey}`, view.mode)
      storage.setItem(`${VIEW_KEYS.hiddenLanes}:${projectKey}`, JSON.stringify([...view.hiddenLanes]))
      storage.setItem(`${VIEW_KEYS.collapsedBands}:${projectKey}`, JSON.stringify([...view.collapsedBands]))
    } catch { /* ignore */ }
  }
  const set = (next: Partial<TimelineView>): void => {
    view = { ...view, ...next }
    save()
    listeners.forEach((l) => l())
  }

  return {
    get: () => view,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load(key) {
      if (projectKey === key) return
      projectKey = key
      const mode = read(VIEW_KEYS.mode)
      const lanes = read(VIEW_KEYS.hiddenLanes)
      const bands = read(VIEW_KEYS.collapsedBands)
      set({
        ...(mode !== null ? { mode: parseTimelineMode(mode) } : {}),
        ...(lanes !== null ? { hiddenLanes: decodeLanes(lanes) } : {}),
        collapsedBands: bands === null ? allCollapsed() : decodeBands(bands)
      })
    },
    setMode(mode) {
      if (mode !== view.mode) set({ mode })
    },
    toggleBand(band) {
      const next = new Set(view.collapsedBands)
      if (next.has(band)) next.delete(band); else next.add(band)
      set({ collapsedBands: next })
    },
    toggleLane(lane) {
      const next = new Set(view.hiddenLanes)
      if (next.has(lane)) next.delete(lane)
      else if (next.size < LANES.length - 1) next.add(lane)
      set({ hiddenLanes: next })
    },
    soloLane(lane, populated) {
      const prev = view.hiddenLanes
      const others = new Set<LaneId>()
      for (const l of populated) if (l !== lane) others.add(l)
      const isSolo = !prev.has(lane) && [...populated].every((l) => l === lane || prev.has(l))
      set({ hiddenLanes: isSolo ? new Set() : others })
    }
  }
}

export function useTimelineView(store: TimelineViewStore): TimelineView {
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}
