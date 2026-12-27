import { useCallback, useSyncExternalStore } from 'react'
import type { ExportSubset } from '../../../core/export-plan'

// The evidence basket (UI v2 spec sections 9.3 and 13.1): the rows the
// operator pinned, held outside React so a row, the context row's count chip
// and the export dialog read one state without a provider, and each
// re-renders only when the slice it selected changes.
//
// The pins themselves live in the open project's database, local and off
// the chain (core/db/event-pins.ts). This store mirrors them: every change
// goes to main, and the basket is replaced with what main says it now holds,
// so the store never claims a pin main refused.
//
// Nothing here decides delivery. Exporting the basket sends its ids as an
// explicit pick, and the plan still withholds a pinned row the operator marked
// "do not deliver" (`pinDisplay` says how such a row reads).

/** The `detail.source` of the OPEN_EXPORT_EVENT the basket's export button
 *  sends; ExportMenu answers it with `pickedSubset()`. */
export const PINNED_EXPORT_SOURCE = 'pinned'

export type PinBasketStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface PinBasketState {
  /** Which project the ids belong to; null before the first load. */
  projectId: string | null
  /** Pinned ids, oldest pin first. Replaced, never mutated. */
  ids: readonly string[]
  /** For `isPinned` without a scan. Replaced with `ids`. */
  set: ReadonlySet<string>
  /** An archived project or an imported bundle's view: pins cannot change. */
  readOnly: boolean
  status: PinBasketStatus
  /** The last refusal or failure, as a code: `project-read-only`,
   *  `pin-limit`, `invalid-request`, `no-project` or `unavailable`. */
  error: string | null
}

const EMPTY: PinBasketState = Object.freeze({
  projectId: null, ids: Object.freeze([]) as readonly string[], set: new Set<string>(), readOnly: false, status: 'idle', error: null
})

let state: PinBasketState = EMPTY
const listeners = new Set<() => void>()
// A load or a change that answers after a newer one, or after the project
// changed, is dropped rather than painted over the newer state.
let sequence = 0

function update(next: Partial<PinBasketState>): void {
  state = Object.freeze({ ...state, ...next })
  for (const l of listeners) l()
}

function withIds(ids: readonly string[]): Pick<PinBasketState, 'ids' | 'set'> {
  return { ids: Object.freeze([...ids]), set: new Set(ids) }
}

export function subscribePins(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function getPinBasket(): PinBasketState {
  return state
}

/** Subscribe to one slice. The component re-renders only when the slice
 *  changes by `Object.is`, so a selector should return a primitive or a part
 *  of the state as it is (`s => s.ids`), not a new object. */
export function usePinBasket<T>(selector: (s: PinBasketState) => T): T {
  const read = useCallback(() => selector(state), [selector])
  return useSyncExternalStore(subscribePins, read, read)
}

/** The basket's size, for the "Pinned N" chip. */
export const selectPinCount = (s: PinBasketState): number => s.ids.length

/** Whether one row is pinned, as a hook: the row re-renders only when its own
 *  answer changes, not when another row is pinned. */
export function useIsPinned(eventId: string): boolean {
  const select = useCallback((s: PinBasketState) => s.set.has(eventId), [eventId])
  return usePinBasket(select)
}

/** Read the open project's pins. Called when a project opens; a project
 *  change clears the old basket before anything of the new one is shown. */
export async function loadPins(projectId: string): Promise<void> {
  const mine = ++sequence
  if (state.projectId !== projectId) update({ ...EMPTY, projectId, status: 'loading' })
  else update({ status: 'loading', error: null })
  try {
    const result = await window.redlog.events.pins()
    if (mine !== sequence) return
    if (!result.ok) { update({ ...withIds([]), status: 'error', error: result.error }); return }
    update({ ...withIds(result.ids), readOnly: result.readOnly, status: 'ready', error: null })
  } catch {
    if (mine === sequence) update({ status: 'error', error: 'unavailable' })
  }
}

/** Pin or unpin rows (one, or a batch from the selection bar). Refused
 *  without a call in a read-only project. The basket becomes what main
 *  returns; on a refusal it stays as it was and `error` says why. */
export async function setPins(ids: readonly string[], pinned: boolean): Promise<boolean> {
  if (state.readOnly) { update({ error: 'project-read-only' }); return false }
  if (ids.length === 0) return true
  const mine = ++sequence
  const projectId = state.projectId
  try {
    const result = await window.redlog.events.setPinned([...ids], pinned)
    if (mine !== sequence || projectId !== state.projectId) return false
    if (!result.ok) {
      update({ error: result.error, ...(result.error === 'project-read-only' ? { readOnly: true } : {}) })
      return false
    }
    update({ ...withIds(result.ids), status: 'ready', error: null })
    return true
  } catch {
    if (mine === sequence) update({ error: 'unavailable' })
    return false
  }
}

export function togglePin(eventId: string): Promise<boolean> {
  return setPins([eventId], !state.set.has(eventId))
}

/** Forget the basket, as when no project is open. */
export function resetPins(): void {
  ++sequence
  update(EMPTY)
}

/** What the export dialog plans for the basket: the ids as they are when it
 *  opens, as an explicit pick, for the project they were read from. Main
 *  refuses the plan when that is no longer the open project. Null when there
 *  is nothing to pick. */
export function pickedSubset(s: PinBasketState = state): Extract<ExportSubset, { kind: 'picked' }> | null {
  if (!s.projectId || s.status !== 'ready' || s.ids.length === 0) return null
  return { kind: 'picked', projectId: s.projectId, eventIds: [...s.ids] }
}

/** How a row shows its pin. "Do not deliver" wins over a pin (DECISIONS
 *  2026-12-25 section 4 item 3): the row stays pinned, and says it will not
 *  be delivered. */
export function pinDisplay(pinned: boolean, doNotDeliver: boolean): 'unpinned' | 'pinned' | 'pinned-not-delivered' {
  if (!pinned) return 'unpinned'
  return doNotDeliver ? 'pinned-not-delivered' : 'pinned'
}
