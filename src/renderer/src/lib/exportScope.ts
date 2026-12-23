import { useEffect } from 'react'
import { useSyncExternalStore } from 'react'
import type { ExportRequest } from '../../../core/export-plan'

// Who can export what, kept outside React so the shell's one export control
// (docs/UIUX-STANDARD.md §10) can offer a view's own scope without the shell
// having to know what views exist.
//
// The alternative was the shape this replaced: each view grew its own export
// button, worded its own way, because the view was the only place that knew
// what "this" meant. That put the same verb in six places and made the scope
// a property of where you clicked. Here the view contributes only the part it
// alone knows — how to serialise its current subset — and the menu stays the
// single place the verb appears.

/** Window events between the Evidence page and the title bar's export control.
 *  The page asks the control to open its dialog; the control says when a file
 *  was written, so the page's "last export" line is read again. The dialog and
 *  the file-writing call stay in ExportMenu. */
export const OPEN_EXPORT_EVENT = 'redlog:open-export'
export const EXPORT_DONE_EVENT = 'redlog:export-done'

export interface ViewExport {
  /** What the operator will recognise this subset as, in the menu. */
  disabledReason?: string
  label: string
  /** Declarative selection used by the canonical preview/execute plan. */
  request: ExportRequest
  /** Events in this subset, for the preview line. Omit if not countable. */
  count?: number
}

let current: ViewExport | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function getViewExport(): ViewExport | null {
  return current
}

/** Read the currently contributed view export, in the shell. */
export function useViewExport(): ViewExport | null {
  return useSyncExternalStore(subscribe, getViewExport, () => null)
}

/**
 * Contribute this view's export while it is mounted.
 *
 * Registration is cleared on unmount, so navigating away cannot leave the menu
 * offering a subset that is no longer on screen — an export labelled "this
 * view" that quietly means the previous one is worse than no option at all.
 */
export function useContributeExport(entry: ViewExport | null): void {
  const disabledReason = entry?.disabledReason
  const label = entry?.label
  const count = entry?.count
  const request = entry?.request
  useEffect(() => {
    if (!label || !request) {
      return
    }
    const contribution = { label, request, count, disabledReason }
    current = contribution
    emit()
    return () => {
      if (current === contribution) {
        current = null
        emit()
      }
    }
  }, [label, count, request, disabledReason])
}
