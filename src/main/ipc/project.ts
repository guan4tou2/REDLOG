import { dialog, type BrowserWindow } from 'electron'
import type { ProjectRuntime } from '../../core/project-runtime'
import type { ConfigStore } from '../config-store'
import { loadConfig, mergeInitialConfig, readProjectIdentity, type RedLogConfig } from '../../core/config'
import { backupProject, restoreBackup, type BackupResult, type RestoreResult } from '../../core/project-backup'
import { recoverProject, type RecoverResult } from '../../core/project-recover'
import { generateOperatorKeyPair, readOperatorPublicKey } from '../../core/signing'
import {
  listProjects, listProjectEntries, projectsRoot, summarizeProjectScopes, inheritableFromLatest, createProject, openProject, deleteProject, renameProject,
  archiveProject, unarchiveProject, adoptRestoredProject,
  canRestoreProjectIndex, restoreProjectIndex, getProjectDir as getProjectPath, type ProjectMeta
} from '../../core/project-manager'
import { availableProjectBytes } from '../project-storage'
import type { GatedIpc } from './gate'
const availableBytes = availableProjectBytes
import { dbReadOnly, type OpenOptions } from '../../core/db/index'
import { isProjectArchived } from '../../core/project-archive'
import { checkProjectDatabase, type CheckOutcome, type CheckPhase } from '../services/integrity-service'
import fs from 'node:fs'
import path from 'node:path'

const appVersion = (): string => typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'

/** What the project handlers need from index.ts: the runtime that holds the
 *  open project, the config store, and the open/close sequence. */
export interface ProjectIpcDeps {
  runtime: Pick<ProjectRuntime, 'current' | 'project' | 'renameProject'>
  configStore: Pick<ConfigStore, 'commit'>
  startProject: (project: ProjectMeta, options?: OpenOptions) => void
  stopProject: () => void
  getMainWindow: () => BrowserWindow | null
  /** e2e only: the integrity worker pauses this long before each phase. */
  integrityHoldMs?: number
}

/** What the picker shows while the open waits for the check. */
export type OpenCheckProgress = { id: string; phase: CheckPhase; bytes: number }

function databaseBytes(projectDir: string): number {
  let total = 0
  for (const name of ['timeline.db', 'timeline.db-wal']) {
    try { total += fs.statSync(path.join(projectDir, name)).size } catch { /* not there */ }
  }
  return total
}

async function pickFolder(win: BrowserWindow | null, create: boolean): Promise<string | null> {
  const options = { properties: create ? ['openDirectory' as const, 'createDirectory' as const] : ['openDirectory' as const] }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
}

/** The engagement each listed project records; a config that cannot be read
 *  counts as its project id, which is what an open would use for one without. */
function engagementInUse(engagementId: string): boolean {
  return listProjectEntries().some((p) => {
    try { return readProjectIdentity(p.path).engagementId === engagementId } catch { return p.id === engagementId }
  })
}

// #179: moved out of src/main/index.ts unchanged.
export function registerProjectIpc(ipc: GatedIpc, deps: ProjectIpcDeps): void {
  const { runtime, configStore, startProject, stopProject, getMainWindow } = deps
  // Spec 073 FR-039a: the check of the open that is waiting for it. A second
  // open, or Cancel, ends it; the open it belonged to is then not made.
  let pendingCheck: AbortController | null = null
  // Every check still running, per project id, until its worker has answered.
  // pendingCheck is only the newest: Cancel or a second open drops it, but a
  // worker already told to REINDEX runs to its end and writes the database
  // meanwhile. Archiving it then would let the next open read it immutable
  // under that writer (Spec 073 FR-032), so archive and unarchive wait.
  const checking = new Map<string, number>()
  const checkRunning = (id: string): boolean => (checking.get(id) ?? 0) > 0
  ipc.handle('project:list', () => listProjects())
  ipc.handle('project:scopeSummaries', () => summarizeProjectScopes(listProjectEntries()))
  ipc.handle('project:inheritableScope', () => inheritableFromLatest(listProjectEntries()))
  ipc.handle('project:root', () => projectsRoot())
  ipc.handle('project:availableBytes', () => availableProjectBytes(projectsRoot()))
  ipc.handle('project:canRestoreIndex', () => !runtime.current() && canRestoreProjectIndex())
  ipc.handle('project:restoreIndex', () => !runtime.current() && restoreProjectIndex())
  ipc.handle('project:create', (_e, name: string, initialConfig?: Partial<RedLogConfig>) => {
    const project = createProject(name)
    // The engagement is the project. Every new project used to inherit the
    // template's `default` / "Default Engagement", so the dashboard of a
    // project called Review-Engagement announced a different name, and every
    // event carried `engagement_id: default` — the same id for every project
    // on the box. Seed both from what the operator just typed; the advanced
    // setup (or a later edit) still overrides.
    const projectDir = getProjectPath(project)
    // Written, not applied: another project may still be open. The open below
    // applies it.
    configStore.commit(projectDir, mergeInitialConfig(loadConfig(projectDir), project.id, initialConfig), { reason: 'create' })
    startProject(project)
    return project
  })
  ipc.handle('project:open', async (_e, id: string) => {
    const entry = listProjectEntries().find((p) => p.id === id)
    if (!entry) return null
    // Spec 073 FR-039a: the check runs in the integrity worker, and the open
    // waits for it; until it passes nothing reads or writes the database and
    // the API, hooks and capture of this project do not start. The open
    // project, if any, keeps running meanwhile. Reopening the open project
    // checks in-process: its database is in use here.
    let outcome: CheckOutcome = { kind: 'unavailable', reason: 'the project is open' }
    if (runtime.project()?.id !== id) {
      pendingCheck?.abort()
      const controller = new AbortController()
      pendingCheck = controller
      const bytes = databaseBytes(entry.path)
      const progress = (phase: CheckPhase): void => {
        const win = getMainWindow()
        if (win && !win.isDestroyed()) win.webContents.send('project:openCheck', { id, phase, bytes } satisfies OpenCheckProgress)
      }
      checking.set(id, (checking.get(id) ?? 0) + 1)
      try {
        outcome = await checkProjectDatabase(
          { projectDir: entry.path, readOnly: isProjectArchived(entry.path), holdMs: deps.integrityHoldMs ?? 0 },
          { signal: controller.signal, onPhase: progress }
        )
      } finally {
        if (pendingCheck === controller) pendingCheck = null
        const left = (checking.get(id) ?? 1) - 1
        if (left > 0) checking.set(id, left)
        else checking.delete(id)
      }
    }
    if (outcome.kind === 'cancelled') return { cancelled: true as const, repaired: outcome.repaired }
    if (outcome.kind === 'refused') throw new Error(outcome.message)
    if (outcome.kind === 'unavailable' && outcome.reason !== 'the project is open') console.warn(`[project] integrity worker unavailable, checking in-process: ${outcome.reason}`)
    const project = openProject(id)
    if (!project) return null
    startProject(project, { checked: outcome.kind === 'passed' })
    return { ...project, readOnly: dbReadOnly() }
  })
  ipc.handle('project:cancelOpen', () => {
    if (!pendingCheck) return false
    pendingCheck.abort()
    return true
  })
  // Never the open project: its database, casts and API token are in use, and
  // the API answered 401 once the folder went. The picker deletes from the
  // closed state; `false` is the refusal it already reports.
  ipc.handle('project:delete', (_e, id: string) => deleteProject(id, runtime.project()?.id))
  // Spec 073 FR-031: only a project that is not open, and only from the picker,
  // which is on screen only while none is; and not while its open-time check
  // or repair is still running (above). Null is the refusal.
  ipc.handle('project:archive', (_e, id: string) => runtime.current() || checkRunning(id) ? null : archiveProject(id, runtime.project()?.id, appVersion()))
  ipc.handle('project:unarchive', (_e, id: string) => runtime.current() || checkRunning(id) ? null : unarchiveProject(id, runtime.project()?.id, appVersion()))
  // Spec 073 FR-038, FR-039 (owner, 2026-12-25). A backup only of a project
  // that is not open; a restore only into a new folder. Both pick their folder
  // here, so the renderer never names a path.
  ipc.handle('project:backup', async (_e, id: string): Promise<BackupResult | { ok: false; reason: 'open' | 'unknown' | 'cancelled' }> => {
    if (runtime.project()?.id === id) return { ok: false, reason: 'open' }
    const project = listProjectEntries().find((p) => p.id === id)
    if (!project) return { ok: false, reason: 'unknown' }
    const dest = await pickFolder(getMainWindow(), true)
    if (!dest) return { ok: false, reason: 'cancelled' }
    if (runtime.project()?.id === id) return { ok: false, reason: 'open' }
    return backupProject(project.path, project, dest, { appVersion: appVersion(), availableBytes })
  })
  // Spec 073 FR-039a (owner, 2026-12-25): the readable rows of a project that
  // is not open, into a new folder with a report. The original is only read.
  ipc.handle('project:recover', async (_e, id: string): Promise<RecoverResult | { ok: false; reason: 'open' | 'unknown' | 'cancelled' }> => {
    if (runtime.project()?.id === id) return { ok: false, reason: 'open' }
    const project = listProjectEntries().find((p) => p.id === id)
    if (!project) return { ok: false, reason: 'unknown' }
    const dest = await pickFolder(getMainWindow(), true)
    if (!dest) return { ok: false, reason: 'cancelled' }
    if (runtime.project()?.id === id) return { ok: false, reason: 'open' }
    return recoverProject(project.path, project, dest, { appVersion: appVersion(), availableBytes })
  })
  ipc.handle('project:restore', async (): Promise<RestoreResult | { ok: false; reason: 'cancelled' }> => {
    const from = await pickFolder(getMainWindow(), false)
    if (!from) return { ok: false, reason: 'cancelled' }
    const restored = await restoreBackup(from, {
      projectsRoot: projectsRoot(), engagementInUse, readIdentity: readProjectIdentity,
      localPublicKey: readOperatorPublicKey, createLocalKey: (id) => generateOperatorKeyPair(id).publicKey, availableBytes
    })
    if (!restored.ok) return restored
    const listed = adoptRestoredProject(restored.project)
    return listed ? restored : { ok: false, reason: 'failed', detail: 'the restored folder could not be listed' }
  })
  ipc.handle('project:rename', (_e, id: string, name: string) => {
    const updated = renameProject(id, name)
    // Keep the open project's name in sync if it is the one renamed — the
    // main-window title bar reads it on subsequent renders.
    const open = runtime.current()
    if (updated && open?.projectId === id) runtime.renameProject(open, updated.name)
    // The bridge contract (preload/api-contract.ts) is `{ ok, name?, error? }`. This returned
    // the bare ProjectMeta, so both callers read `res.ok` as undefined and
    // treated every successful rename as a refusal.
    return updated ? { ok: true, name: updated.name } : { ok: false, error: 'rename-refused' }
  })
  ipc.handle('project:active', () => {
    const project = runtime.project()
    return project ? { id: project.id, name: project.name, createdAt: project.createdAt, readOnly: dbReadOnly() } : null
  })
  ipc.handle('project:close', () => {
    if (runtime.current()) stopProject()
    return true
  })
}
