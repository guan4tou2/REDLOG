import type { IpcMain } from 'electron'
import { getCaptureHealth, clearUnattributedCommands } from '../../core/capture-health'
import { storageBreakdown, cleanLargeSidecars } from '../../core/retention'
import { rescanTrigger, type createToolDetector } from '../../core/tool-detection'
import { dbReadOnly } from '../../core/db/index'

export interface CaptureIpcDeps {
  hasProject: () => boolean
  /** The scope applied to the open project and who it is, or null when none
   *  is applied: nothing to pin a cleanup against. */
  appliedScope: () => { targets: string[]; identity: { engagementId: string; operatorId: string } } | null
  toolDetector: Pick<ReturnType<typeof createToolDetector>, 'snapshot' | 'rescan'>
}

// #179: moved out of src/main/index.ts unchanged: capture health, the
// storage breakdown and large-file cleanup, the unattributed spool, and tool
// detection.
export function registerCaptureIpc(ipcMain: IpcMain, deps: CaptureIpcDeps): void {
  // Spec 073 FR-032: an archived project's session captures nothing, so it has
  // no capture health to report; "working" there would be untrue.
  ipcMain.handle('capture:health', () => deps.hasProject() && !dbReadOnly() ? getCaptureHealth() : null)
  // #255. `upTo` is the newest write time the card was showing: the operator
  // confirmed deleting what they were shown, not whatever has arrived since.
  // A4: where the open project's disk goes, and the operator's cleanup of the
  // large sidecars no in-scope event points at. `upTo` is the newest write
  // time the page showed, as with the spool below. The scope is the one
  // applied to the open project, not a fresh read of the file; with none
  // applied there is nothing to pin against, so both answer nothing.
  const { appliedScope, toolDetector } = deps
  ipcMain.handle('storage:breakdown', () => {
    const scope = appliedScope()
    return scope ? storageBreakdown(scope.targets) : null
  })
  ipcMain.handle('storage:cleanLarge', (_e, upTo: unknown) => {
    const none = { removed: 0, freedBytes: 0, failed: 0 }
    const scope = appliedScope()
    if (!scope || typeof upTo !== 'number' || !Number.isFinite(upTo)) return none
    return cleanLargeSidecars(scope.targets, upTo, scope.identity)
  })
  ipcMain.handle('capture:clearUnattributedSpool', (_e, upTo: unknown) => {
    if (typeof upTo !== 'number' || !Number.isFinite(upTo)) return { removed: 0, failed: 0 }
    return clearUnattributedCommands(upTo)
  })
  // #499 PR B. `detection` only reads; `rescan` is the one way the renderer can
  // cause a lookup, and only for the two reasons it can have.
  ipcMain.handle('tools:detection', () => toolDetector.snapshot())
  ipcMain.handle('tools:rescan', (_e, reason: unknown) => {
    const trigger = rescanTrigger(reason)
    return trigger ? toolDetector.rescan(trigger) : toolDetector.snapshot()
  })
}
