import type { IpcMain } from 'electron'
import type { ConfigStore } from '../config-store'
import { loadConfig, snapshotScope, readScopeFile } from '../../core/config'
import { queryScopeObservationRows, queryLastScopeRecompute } from '../../core/scope-recompute-run'
import { activeObservationCount } from '../../core/scope-observation-count'
import { handle, type ProjectGate } from './handle'

export interface ScopeIpcDeps {
  /** The open project's directory, or null when none is open. */
  openProjectDir: () => string | null
  /** Whether a project is open. */
  hasProject: () => boolean
  scopeIsConfigured: () => boolean
  configStore: Pick<ConfigStore, 'patch'>
  /** Which project is open, for the calls that name one (#179). */
  gate: ProjectGate
}

// #179: moved out of src/main/index.ts unchanged.
export function registerScopeIpc(ipcMain: IpcMain, deps: ScopeIpcDeps): void {
  const { openProjectDir, hasProject, configStore } = deps
  // Widening the scope by one target. The Targets view used to read the whole
  // config when the button was pressed and write the whole thing back when the
  // undo window closed, seconds later: a project switch in between wrote A's
  // settings into B, and two targets added inside the window overwrote each
  // other. The merge belongs here, against the config as it is NOW, and the
  // caller says which project it meant: another one open by then answers
  // PROJECT_CHANGED, before anything is read or written.
  const claimed = (args: unknown[]): unknown => (args[1] as { expectProjectId?: unknown } | undefined)?.expectProjectId
  handle(ipcMain, 'scope:addTarget', { needsProject: true, gate: deps.gate, claimedProject: claimed }, (_call, target: unknown, opts?: { expectProjectId?: string }) => {
    const projectDir = openProjectDir()
    if (!projectDir || typeof target !== 'string' || !target.trim()) return false
    const targets = loadConfig(projectDir).scope?.targets ?? []
    if (targets.includes(target)) return true
    return configStore.patch({
      ops: [{ path: ['scope', 'targets'], value: [...targets, target], base: targets }],
      ...(opts?.expectProjectId ? { expectProjectId: opts.expectProjectId } : {})
    }).ok
  })
  // Read from the chain, not from the in-process log the alert runtime keeps.
  // That log holds 500 rows and resets on every project switch, so it could
  // never show a retroactive row and would go on counting one that had been
  // withdrawn — the page would contradict the record it exists to show.
  ipcMain.handle('scope:getObservations', () => (hasProject() ? queryScopeObservationRows() : { rows: [], truncated: false }))
  ipcMain.handle('scope:getObservationCount', () => (hasProject() ? activeObservationCount() : 0))
  ipcMain.handle('scope:getLastRecompute', () => (hasProject() ? queryLastScopeRecompute() : null))
  ipcMain.handle('scope:isConfigured', () => deps.scopeIsConfigured())
  // The scope file merged into the lists, as the app enforces it. Only the
  // path saved in this project's config is read: the renderer never supplies a
  // path, so this cannot be used to read an arbitrary file.
  ipcMain.handle('scope:policy', () => {
    const projectDir = openProjectDir()
    if (!projectDir) return null
    const config = loadConfig(projectDir)
    const scope = snapshotScope(config)
    if (scope.scopeFileState === 'unreadable' || scope.scopeFileState === 'invalid') throw new Error('Scope file unavailable')
    return { targets: scope.targets, excludeTargets: scope.excludeTargets }
  })
  ipcMain.handle('scope:fileInForce', () => {
    const projectDir = openProjectDir()
    if (!projectDir) return null
    const file = loadConfig(projectDir).scope?.scopeFile
    return file ? { path: file, ...readScopeFile(file) } : null
  })
}
