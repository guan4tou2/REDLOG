import type { IpcMain } from 'electron'
import type { IPStatusShape } from '../services/alert-runtime'
import type { ActivePivot } from '../active-pivots'
import { eventBus } from '../../core/event-bus'
import { getVisibilitySignals } from '../../core/visibility-signals'
import { listLootRules } from '../../core/loot-detector'

export interface StatusIpcDeps {
  ipStatus: () => IPStatusShape
  activePivots: () => ActivePivot[]
  hasProject: () => boolean
  toggleRecording: () => boolean
}

// #179: the last one-line handlers out of src/main/index.ts, unchanged: the
// IP status, the active pivots, the visibility signals, the loot rules and
// the recording switch. The listeners that push their changes stay in
// index.ts with the windows they push to.
export function registerStatusIpc(ipcMain: IpcMain, deps: StatusIpcDeps): void {
  // --- IP ---
  ipcMain.handle('ip:getStatus', () => deps.ipStatus())
  ipcMain.handle('pivots:getActive', () => deps.activePivots())
  // §22: which nouns this engagement has the data for. Read-only, and the
  // flags are monotonic, so a mature project costs no queries at all.
  ipcMain.handle('visibility:signals', () => (deps.hasProject() ? getVisibilitySignals() : null))
  // --- Loot ---
  ipcMain.handle('loot:rules', () => listLootRules())
  // --- Recording ---
  ipcMain.handle('recording:get', () => !eventBus.paused)
  ipcMain.handle('recording:toggle', () => deps.toggleRecording())
}
