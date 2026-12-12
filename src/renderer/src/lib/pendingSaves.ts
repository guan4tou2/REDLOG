// Saves still waiting to reach main (#223).
//
// Settings debounces its autosave by 350 ms and flushes the pending write when
// it unmounts. Closing the project used to await `project.close()` first and
// only then unmount Settings — so the flush reached main after the project was
// gone, was refused for having no active project, and nothing said so. The
// change the operator had just made was lost.
//
// Closing flushes the current form and any detached draft for the active
// project. A failed flush leaves the project open and the draft recoverable.

import { toast } from '../components/Toast'

type Flush = () => Promise<boolean>

const flushers = new Map<Flush, string | undefined>()

export function registerPendingSave(flush: Flush, projectId?: string): () => void {
  flushers.set(flush, projectId)
  return () => { flushers.delete(flush) }
}

/** Write every pending change now. True when all of them were saved. */
export async function flushPendingSaves(): Promise<boolean> {
  if (flushers.size === 0) return true
  const scoped = [...flushers.values()].some((projectId) => projectId !== undefined)
  const active = scoped ? await window.redlog.project.active().catch(() => undefined) : null
  if (active === undefined) return false
  const results = await Promise.all([...flushers]
    .filter(([, projectId]) => projectId === undefined || projectId === active?.id)
    .map(([flush]) => flush().catch(() => false)))
  return results.every(Boolean)
}

/** Close the active project, after its pending saves. False — and the
 *  project left open — when a save could not be written. */
export async function closeProjectAfterSaves(): Promise<boolean> {
  if (!(await flushPendingSaves())) return false
  await window.redlog.project.close()
  return true
}

/** The title-bar close: pending saves, then close. `onLeft` runs when the
 *  window should go to the project picker, and runs before any toast about the
 *  close so the picker's toast container (not the project view's, which is
 *  about to unmount) receives it. `project.close` can reject after main has
 *  already torn the runtime down, so a rejection is reconciled against what
 *  main says is open rather than assumed to mean "still open". */
export async function leaveProject(
  t: (key: string, vars?: Record<string, string | number>) => string,
  onLeft: () => void
): Promise<void> {
  try {
    if (await closeProjectAfterSaves()) { onLeft(); return }
    toast(t('app.closeSaveFailed'), 'error')
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    const stillOpen = await window.redlog.project.active().catch(() => undefined)
    if (stillOpen === null) {
      onLeft()
      toast(t('app.closeFinishedWithError'), { type: 'error', detail })
      return
    }
    toast(t('app.closeFailed'), { type: 'error', detail })
  }
}
