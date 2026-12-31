// Whether the operator has left the Day-0 screen, per project, in this machine's
// localStorage (UI v2 §11). Keyed by project id, so one project's choices never
// reach another. Not evidence and not exported: a reinstall forgets it, and the
// screen comes back only for a project that is still empty.
import { useCallback, useSyncExternalStore } from 'react'

export interface Day0Choices {
  /** The operator left the setup: the Feed shows its live list. */
  done: boolean
  /** The operator asked to see the setup again in a project that has data. */
  reopened: boolean
}

const PREFIX = 'redlog-day0:'
const EMPTY: Day0Choices = { done: false, reopened: false }
const listeners = new Set<() => void>()
/** What was written, for when localStorage refuses it (a private or full
 *  store): without this a refused write made leaving the setup do nothing at all. It
 *  lasts this window's session. */
const memory = new Map<string, string>()

export function day0Key(projectId: string): string {
  return `${PREFIX}${projectId}`
}

function raw(projectId: string): string | null {
  const key = day0Key(projectId)
  if (memory.has(key)) return memory.get(key)!
  try { return localStorage.getItem(key) } catch { return null }
}

/** Stored as `<done 0/1>|<reopened 0/1>`. */
export function parseDay0Choices(value: string | null): Day0Choices {
  // Anything else, an earlier version's longer form included, says nothing.
  if (!value || !/^[01]\|[01]$/.test(value)) return EMPTY
  const [done, reopened] = value.split('|')
  return { done: done === '1', reopened: reopened === '1' }
}

export function formatDay0Choices(c: Day0Choices): string {
  return `${c.done ? 1 : 0}|${c.reopened ? 1 : 0}`
}

/** Test seam: what is stored, or remembered when the store refused it. */
export function _readDay0Choices(projectId: string): Day0Choices {
  return parseDay0Choices(raw(projectId))
}

export function writeDay0Choices(projectId: string, next: Day0Choices): void {
  const key = day0Key(projectId)
  const value = formatDay0Choices(next)
  // Stored, the store is the answer; refused, this session keeps the choice.
  try { localStorage.setItem(key, value); memory.delete(key) } catch { memory.set(key, value) }
  for (const l of listeners) l()
}

/** "Show setup again". */
export function reopenDay0(projectId: string): void {
  writeDay0Choices(projectId, { done: false, reopened: true })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (e: StorageEvent): void => { if (e.key?.startsWith(PREFIX)) listener() }
  window.addEventListener('storage', onStorage)
  return () => { listeners.delete(listener); window.removeEventListener('storage', onStorage) }
}

export function useDay0Choices(projectId: string | null): [Day0Choices, (next: Day0Choices) => void] {
  // The snapshot is the stored string, so an unchanged value is the same value.
  const value = useSyncExternalStore(subscribe, () => (projectId ? raw(projectId) : null), () => null)
  const choices = parseDay0Choices(value)
  const set = useCallback((next: Day0Choices) => { if (projectId) writeDay0Choices(projectId, next) }, [projectId])
  return [choices, set]
}
