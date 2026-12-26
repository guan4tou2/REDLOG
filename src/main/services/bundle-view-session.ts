// C3.2(a) PR B2a, #315 revision 3: open and close an imported bundle view.
//
// A view is a folder under `<userData>/views/<uuid>/` that a finished import
// left (view-complete.json, no staging, the archive marker on its project).
// Opening one, in order:
//   1. the gate's audit over every webContents says a view may open
//      (canEnterView, #315 item 7), right before the mode changes;
//   2. the live project, if one is open, writes its chained capture gap
//      (reason `bundle-view`, gap 4) and closes. A gap that cannot be written
//      refuses the view: the live project stays open and unrecorded time is
//      never left unstated;
//   3. the mode becomes 'view', then the view opens read-only through
//      startReadOnlyProject with a meta and a config RedLog makes here. Nothing
//      the bundle says is read for either (R5): the bundle's own config is
//      never opened.
// Closing stops the view and switches the mode back to 'live'. Neither step
// writes a row: the view's database handle is read-only.

import fs from 'node:fs'
import path from 'node:path'
import type { ProjectMeta } from '../../core/project-manager'
import type { IpcMode } from '../ipc/gate'
import { isViewId, VIEW_COMPLETE } from '../../core/bundle-import/import'
import { bundleText } from '../../core/bundle-import/sanitize'

export type ViewOpenError = 'not-found' | 'busy' | 'gate' | 'gap-failed' | 'open-failed'
export type ViewOpenResult = { ok: true; id: string } | { ok: false; error: ViewOpenError; problems?: string[] }

export interface OpenViewState { id: string; dir: string; projectDir: string }

export interface ViewSessionDeps {
  viewsRoot: string
  /** The gate's audit of every webContents (gate.canEnterView(allContents())). */
  canEnterView: () => { ok: true } | { ok: false; problems: string[] }
  /** An import is running: a view does not open under it. */
  importBusy: () => boolean
  /** Whether a project is open now (live or a view). */
  projectOpen: () => boolean
  /** Write the live project's chained capture gap; throws when it is not written. */
  writeLiveGap: () => void
  stopProject: () => void
  /** startReadOnlyProject with the meta and config made here. */
  startView: (meta: ProjectMeta, projectDir: string, viewId: string) => void
  /** After every switch (the tray menu reads the mode). */
  afterSwitch?: () => void
  log?: (line: string) => void
}

/** Problem lines shown to the operator: sanitized and capped (gap 5). */
const MAX_PROBLEMS = 200

export class BundleViewSession {
  private open_: OpenViewState | null = null

  constructor(private readonly deps: ViewSessionDeps) {}

  /** The gate's mode: 'view' from the moment a view starts opening until it is closed. */
  mode(): IpcMode { return this.open_ ? 'view' : 'live' }

  current(): OpenViewState | null { return this.open_ }

  /** The folders of a finished import, or null. The id must be UUID-shaped
   *  before any path is made from it. */
  private find(id: unknown): OpenViewState | null {
    if (!isViewId(id)) return null
    const dir = path.join(this.deps.viewsRoot, id)
    const projectDir = path.join(dir, 'project')
    try {
      if (!fs.lstatSync(dir).isDirectory()) return null
      if (!fs.lstatSync(path.join(dir, VIEW_COMPLETE)).isFile()) return null
      if (fs.existsSync(path.join(dir, 'staging'))) return null
      if (!fs.lstatSync(path.join(projectDir, 'timeline.db')).isFile()) return null
    } catch { return null }
    return { id, dir, projectDir }
  }

  open(id: unknown): ViewOpenResult {
    if (this.open_) return { ok: false, error: 'busy' }
    if (this.deps.importBusy()) return { ok: false, error: 'busy' }
    const view = this.find(id)
    if (!view) return { ok: false, error: 'not-found' }
    const entry = this.deps.canEnterView()
    if (!entry.ok) return { ok: false, error: 'gate', problems: entry.problems.slice(0, MAX_PROBLEMS).map((p) => bundleText(p)) }
    if (this.deps.projectOpen()) {
      try { this.deps.writeLiveGap() } catch {
        this.deps.log?.('[bundle-view] the live project\'s capture gap was not written; the view does not open')
        return { ok: false, error: 'gap-failed' }
      }
      this.deps.stopProject()
    }
    this.open_ = view
    try {
      this.deps.startView(viewMeta(view), view.projectDir, view.id)
    } catch (e) {
      try { this.deps.stopProject() } catch { /* startReadOnlyProject has rolled back */ }
      this.open_ = null
      this.deps.afterSwitch?.()
      this.deps.log?.(`[bundle-view] the view did not open (${(e as NodeJS.ErrnoException)?.code ?? 'error'})`)
      return { ok: false, error: 'open-failed' }
    }
    this.deps.afterSwitch?.()
    return { ok: true, id: view.id }
  }

  /** Close the open view; false when none is open. */
  close(): boolean {
    if (!this.open_) return false
    try { this.deps.stopProject() } finally {
      this.open_ = null
      this.deps.afterSwitch?.()
    }
    return true
  }
}

/** The meta a view opens with: made by RedLog, not read from the bundle, and
 *  never written to the projects index. */
export function viewMeta(view: OpenViewState): ProjectMeta {
  const now = Date.now()
  return { id: `view-${view.id}`, name: 'Bundle view', createdAt: now, lastOpened: now, path: view.projectDir, archivedAt: now }
}

/** The live project's gap row (gap 4): RedLog's own, content-free shape. */
export function bundleViewGap(now: number): Record<string, unknown> {
  return { subtype: 'capture_gap', gap_contract: 1, source: 'app', reason: 'bundle-view', intentional: true, gap_started_at: now }
}
