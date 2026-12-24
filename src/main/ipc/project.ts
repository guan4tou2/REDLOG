import type { IpcMain } from 'electron'
import type { ProjectRuntime } from '../../core/project-runtime'
import type { ConfigStore } from '../config-store'
import { loadConfig, mergeInitialConfig, type RedLogConfig } from '../../core/config'
import {
  listProjects, listProjectEntries, projectsRoot, summarizeProjectScopes, inheritableFromLatest, createProject, openProject, deleteProject, renameProject,
  archiveProject, unarchiveProject,
  canRestoreProjectIndex, restoreProjectIndex, getProjectDir as getProjectPath, type ProjectMeta
} from '../../core/project-manager'
import { availableProjectBytes } from '../project-storage'
import { dbReadOnly } from '../../core/db/index'

const appVersion = (): string => typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'

/** What the project handlers need from index.ts: the runtime that holds the
 *  open project, the config store, and the open/close sequence. */
export interface ProjectIpcDeps {
  runtime: Pick<ProjectRuntime, 'current' | 'project' | 'renameProject'>
  configStore: Pick<ConfigStore, 'commit'>
  startProject: (project: ProjectMeta) => void
  stopProject: () => void
}

// #179: moved out of src/main/index.ts unchanged.
export function registerProjectIpc(ipcMain: IpcMain, deps: ProjectIpcDeps): void {
  const { runtime, configStore, startProject, stopProject } = deps
  ipcMain.handle('project:list', () => listProjects())
  ipcMain.handle('project:scopeSummaries', () => summarizeProjectScopes(listProjectEntries()))
  ipcMain.handle('project:inheritableScope', () => inheritableFromLatest(listProjectEntries()))
  ipcMain.handle('project:root', () => projectsRoot())
  ipcMain.handle('project:availableBytes', () => availableProjectBytes(projectsRoot()))
  ipcMain.handle('project:canRestoreIndex', () => !runtime.current() && canRestoreProjectIndex())
  ipcMain.handle('project:restoreIndex', () => !runtime.current() && restoreProjectIndex())
  ipcMain.handle('project:create', (_e, name: string, initialConfig?: Partial<RedLogConfig>) => {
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
  ipcMain.handle('project:open', (_e, id: string) => {
    const project = openProject(id)
    if (!project) return null
    startProject(project)
    return { ...project, readOnly: dbReadOnly() }
  })
  // Never the open project: its database, casts and API token are in use, and
  // the API answered 401 once the folder went. The picker deletes from the
  // closed state; `false` is the refusal it already reports.
  ipcMain.handle('project:delete', (_e, id: string) => deleteProject(id, runtime.project()?.id))
  // Spec 073 FR-031: only a project that is not open, and only from the picker,
  // which is on screen only while none is. Null is the refusal.
  ipcMain.handle('project:archive', (_e, id: string) => runtime.current() ? null : archiveProject(id, runtime.project()?.id, appVersion()))
  ipcMain.handle('project:unarchive', (_e, id: string) => runtime.current() ? null : unarchiveProject(id, runtime.project()?.id, appVersion()))
  ipcMain.handle('project:rename', (_e, id: string, name: string) => {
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
  ipcMain.handle('project:active', () => {
    const project = runtime.project()
    return project ? { id: project.id, name: project.name, createdAt: project.createdAt, readOnly: dbReadOnly() } : null
  })
  ipcMain.handle('project:close', () => {
    if (runtime.current()) stopProject()
    return true
  })
}
