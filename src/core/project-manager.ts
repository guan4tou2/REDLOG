import fs from 'fs'
import path from 'path'
import os from 'os'
import { randomUUID } from 'node:crypto'
import { PROJECT_NAME_MAX } from './project-name'
export { PROJECT_NAME_MAX } from './project-name'
import { mkdirPrivate, writePrivateFileAtomic } from './private-fs'
import { readInheritableScope, readProjectScope, type InheritableScope, type ProjectScopeSummary } from './config'
import { readArchiveMarker, removeArchiveMarker, writeArchiveMarker } from './project-archive'
import { RESTORE_STAGING_PREFIX } from './project-restore-staging'

export interface ProjectMeta {
  id: string
  name: string
  createdAt: number
  lastOpened: number
  path: string
  dbSize?: number
  /** Spec 073 FR-031. Set while the project is archived; read back from the
   *  marker in the project folder, which wins over the index. */
  archivedAt?: number
}

interface ProjectsIndex {
  recent: ProjectMeta[]
}

const PROJECTS_DIR = path.join(os.homedir(), '.redlog', 'projects')
const INDEX_PATH = path.join(os.homedir(), '.redlog', 'projects.json')
const INDEX_BACKUP_PATH = `${INDEX_PATH}.bak`

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) mkdirPrivate(dir)
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

function projectFolderExists(dir: string): boolean {
  try {
    if (fs.statSync(dir).isDirectory()) return true
    throw new Error('Project path is not a directory')
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

function projectFolders(): string[] {
  try {
    // Not a restore's staging folder: one that a failed restore could not
    // remove is no project, and must not read as a project the index lost.
    return fs.readdirSync(PROJECTS_DIR, { withFileTypes: true })
      .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith(RESTORE_STAGING_PREFIX))
      .map((entry) => entry.name)
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}

function readIndexBytes(): Buffer | null {
  try {
    return fs.readFileSync(INDEX_PATH)
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

function isTimestamp(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
}

function isProjectMeta(value: unknown): value is ProjectMeta {
  if (!value || typeof value !== 'object') return false
  const p = value as Partial<ProjectMeta>
  return typeof p.id === 'string' && /^[a-z0-9-]+$/.test(p.id)
    && p.path === path.join(PROJECTS_DIR, p.id)
    && typeof p.name === 'string' && p.name.trim() !== ''
    && isTimestamp(p.createdAt) && isTimestamp(p.lastOpened)
    && (p.dbSize === undefined || (Number.isSafeInteger(p.dbSize) && p.dbSize >= 0))
    && (p.archivedAt === undefined || isTimestamp(p.archivedAt))
}

function parseIndex(bytes: Buffer): ProjectsIndex {
  let value: { recent?: unknown } | null
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('Project index is invalid')
  }
  const recent = value?.recent
  if (!Array.isArray(recent) || !recent.every(isProjectMeta) || new Set(recent.map((p) => p.id)).size !== recent.length) {
    throw new Error('Project index is invalid')
  }
  return value as ProjectsIndex
}

function indexFromDisk(bytes: Buffer | null): ProjectsIndex {
  const index = bytes === null ? { recent: [] } : parseIndex(bytes)
  if (index.recent.length === 0 && projectFolders().length > 0) {
    throw new Error('Project index does not list the projects on disk')
  }
  return index
}

function loadIndex(): ProjectsIndex {
  return indexFromDisk(readIndexBytes())
}

function saveIndex(index: ProjectsIndex): void {
  ensureDir(path.dirname(INDEX_PATH))
  const text = JSON.stringify(index, null, 2)
  writePrivateFileAtomic(INDEX_PATH, text)
  try {
    writePrivateFileAtomic(INDEX_BACKUP_PATH, text)
  } catch {
    // The index has already committed. The previous backup is still intact.
    console.warn('[projects] could not refresh the project index backup')
  }
}

function indexRecovery(): { original: Buffer | null; index: ProjectsIndex } | null {
  try {
    const original = readIndexBytes()
    try {
      indexFromDisk(original)
      return null
    } catch { /* Replacing the index requires a matching backup. */ }

    const index = parseIndex(fs.readFileSync(INDEX_BACKUP_PATH))
    const existing = index.recent.filter((project) => projectFolderExists(project.path))
    if (index.recent.length > 0 && existing.length === 0) return null
    // An older backup may miss a project written just before the index failed.
    // Keep that failure visible rather than restoring an incomplete list.
    const ids = new Set(existing.map((project) => project.id))
    if (projectFolders().some((name) => !ids.has(name))) return null
    return { original, index: { ...index, recent: existing } }
  } catch {
    return null
  }
}

export function canRestoreProjectIndex(): boolean {
  return indexRecovery() !== null
}

export function restoreProjectIndex(): boolean {
  const recovery = indexRecovery()
  if (!recovery) return false
  if (recovery.original !== null) {
    fs.writeFileSync(`${INDEX_PATH}.damaged-${randomUUID()}`, recovery.original, { flag: 'wx', mode: 0o600, flush: true })
  }
  saveIndex(recovery.index)
  return true
}

function dirSize(dir: string): number {
  let total = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    total += entry.isDirectory() ? dirSize(full) : fs.lstatSync(full).size
  }
  return total
}

/** The projects that still exist on disk, newest first, without measuring them. */
/** Where new projects are created. Each one gets its own folder in here, named
 *  by RedLog — the picker shows this directory, not a guessed folder name. */
export function projectsRoot(): string {
  return PROJECTS_DIR
}

export function listProjectEntries(): ProjectMeta[] {
  return loadIndex().recent
    .filter((p) => projectFolderExists(p.path))
    .map(withArchiveState)
    .sort((a, b) => b.lastOpened - a.lastOpened)
}

/** The marker decides (FR-031): an index entry without one is not archived,
 *  and a marker the index does not know about archives the project. */
function withArchiveState(p: ProjectMeta): ProjectMeta {
  const marker = readArchiveMarker(p.path)
  const { archivedAt: _indexed, ...rest } = p
  return marker ? { ...rest, archivedAt: marker.archivedAt } : rest
}

/** Archive a project that is not open (FR-031). The marker is written first:
 *  it is the record that counts, so a failure writing the index afterwards
 *  still leaves the project archived. Null for an unknown id or the open one. */
export function archiveProject(id: string, activeId: string | null | undefined, appVersion: string): ProjectMeta | null {
  if (activeId != null && id === activeId) return null
  const index = loadIndex()
  const project = index.recent.find((p) => p.id === id)
  if (!project || !projectFolderExists(project.path)) return null
  const existing = readArchiveMarker(project.path)
  const marker = existing ?? writeArchiveMarker(project.path, appVersion)
  project.archivedAt = marker.archivedAt
  saveIndex(index)
  return withArchiveState(project)
}

/** Spec 073 FR-039: list a project a restore has just placed in its folder.
 *  Null when the folder is not there. */
export function adoptRestoredProject(project: { id: string; name: string; createdAt: number }): ProjectMeta | null {
  const meta: ProjectMeta = { id: project.id, name: cleanProjectName(project.name) ?? project.id, createdAt: project.createdAt, lastOpened: Date.now(), path: path.join(PROJECTS_DIR, project.id) }
  if (!projectFolderExists(meta.path)) return null
  // The restore refused a folder that was already there, so an entry with this
  // id can only be one whose folder had gone. An empty index with this one
  // folder on disk is the restore itself, not a lost index; any other folder
  // the index does not list still is.
  const bytes = readIndexBytes()
  const index = bytes === null ? { recent: [] } : parseIndex(bytes)
  if (index.recent.length === 0 && projectFolders().some((name) => name !== project.id)) {
    throw new Error('Project index does not list the projects on disk')
  }
  index.recent = [meta, ...index.recent.filter((p) => p.id !== project.id)]
  saveIndex(index)
  return withArchiveState(meta)
}

/** Undo `archiveProject`; the next open is an ordinary one. */
export function unarchiveProject(id: string, activeId: string | null | undefined, appVersion: string): ProjectMeta | null {
  if (activeId != null && id === activeId) return null
  const index = loadIndex()
  const project = index.recent.find((p) => p.id === id)
  if (!project || !projectFolderExists(project.path)) return null
  if (readArchiveMarker(project.path)) removeArchiveMarker(project.path, appVersion)
  delete project.archivedAt
  saveIndex(index)
  return withArchiveState(project)
}

export function listProjects(): ProjectMeta[] {
  return listProjectEntries().map((p) => {
    try { return { ...p, dbSize: dirSize(p.path) } } catch { return { ...p, dbSize: undefined } }
  })
}

/** One scope answer per project id, for the picker's badge (Spec 068). Read
 *  only: it takes the entries it is given, never touches the index (so
 *  `lastOpened` stays put) and never opens a project database. One project
 *  that throws is `unknown` for that id and no other. */
export function summarizeProjectScopes(
  projects: readonly ProjectMeta[],
  read: (projectDir: string) => ProjectScopeSummary = readProjectScope
): Record<string, ProjectScopeSummary> {
  const out: Record<string, ProjectScopeSummary> = {}
  for (const p of projects) {
    try { out[p.id] = read(p.path) } catch { out[p.id] = { state: 'unknown' } }
  }
  return out
}

/** A project name as stored: trimmed and cut to the limit, or null when
 *  nothing is left. */
export function cleanProjectName(name: unknown): string | null {
  if (typeof name !== 'string') return null
  const clean = name.trim().slice(0, PROJECT_NAME_MAX).replace(/[\uD800-\uDBFF]$/, '')
  return clean || null
}

export function createProject(rawName: string): ProjectMeta {
  const name = cleanProjectName(rawName)
  if (!name) throw new Error('A project needs a name')
  const index = loadIndex()
  const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30)}-${Date.now().toString(36)}`
  const projectPath = path.join(PROJECTS_DIR, id)
  const now = Date.now()
  const meta: ProjectMeta = {
    id,
    name,
    createdAt: now,
    lastOpened: now,
    path: projectPath
  }

  ensureDir(PROJECTS_DIR)
  fs.mkdirSync(projectPath, { mode: 0o700 })
  const screenshots = path.join(projectPath, 'screenshots')
  try {
    mkdirPrivate(screenshots)
    index.recent.unshift(meta)
    saveIndex(index)
  } catch (error) {
    // Clean up only the empty directories from this attempt.
    try { fs.rmdirSync(screenshots) } catch { /* keep any files that appeared */ }
    try { fs.rmdirSync(projectPath) } catch { /* keep any files that appeared */ }
    throw error
  }

  return meta
}

export function openProject(id: string): ProjectMeta | null {
  const index = loadIndex()
  const project = index.recent.find((p) => p.id === id)
  if (!project || !projectFolderExists(project.path)) return null

  project.lastOpened = Date.now()
  index.recent = [project, ...index.recent.filter((p) => p.id !== id)]
  saveIndex(index)

  return project
}

// Rename display name only. The project ID + on-disk path stay stable so
// existing hashes, evidence bundles, and cli references keep working — the
// name change is UI-visible metadata, not a schema change.
export function renameProject(id: string, name: string): ProjectMeta | null {
  const clean = cleanProjectName(name)
  if (!clean) return null
  const index = loadIndex()
  const project = index.recent.find((p) => p.id === id)
  if (!project) return null
  project.name = clean
  saveIndex(index)
  return project
}

/** False, with nothing removed, for an unknown id or for `activeId` — the
 *  project that is open, whose database and recordings are in use. */
export function deleteProject(id: string, activeId?: string | null): boolean {
  if (activeId != null && id === activeId) return false
  const index = loadIndex()
  const project = index.recent.find((p) => p.id === id)
  if (!project) return false

  // Directory first. If rmSync throws (a locked file, permissions) the index
  // entry stays, so the project is still listed and can be deleted again,
  // rather than vanishing from the list while its folder stays on disk.
  if (projectFolderExists(project.path)) {
    fs.rmSync(project.path, { recursive: true, force: true })
  }
  index.recent = index.recent.filter((p) => p.id !== id)
  saveIndex(index)
  return true
}

export function getProjectDir(project: ProjectMeta): string {
  ensureDir(project.path)
  ensureDir(path.join(project.path, 'screenshots'))
  return project.path
}

/** The project a new one may inherit from: the one opened last, and only that
 *  one (#175). "The previous project" is a thing the operator can picture; the
 *  newest project that happens to have exclusions is not. Read only. */
export function inheritableFromLatest(
  projects: readonly ProjectMeta[],
  read: (projectDir: string) => InheritableScope | null = readInheritableScope
): (InheritableScope & { projectName: string }) | null {
  const latest = [...projects].sort((a, b) => b.lastOpened - a.lastOpened)[0]
  if (!latest) return null
  try {
    const scope = read(latest.path)
    return scope ? { projectName: latest.name, ...scope } : null
  } catch { return null }
}
