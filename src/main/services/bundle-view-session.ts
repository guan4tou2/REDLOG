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
// When the live project's stop or the view's open fails, the mode goes back to
// 'live' and the live project that was open is opened again, so a failed view
// does not leave the app with no project. Its gap row stays: recording did
// stop for that moment.
// Closing stops the view and switches the mode back to 'live'. Neither step
// writes a row: the view's database handle is read-only.
// A failure answers a fixed error and an errno-style code only, never a
// message, which can name a path.

import fs from 'node:fs'
import path from 'node:path'
import type { ProjectMeta } from '../../core/project-manager'
import type { IpcMode } from '../ipc/gate'
import { isViewId, VIEW_COMPLETE } from '../../core/bundle-import/import'
import { bundleText } from '../../core/bundle-import/sanitize'
import { gapErrorCode } from '../../core/gap-contract'
import { deleteViewFolder, listViews, type ListedView } from '../../core/bundle-import/views'

export type ViewOpenError = 'not-found' | 'busy' | 'gate' | 'gap-failed' | 'open-failed' | 'mixed-engagements'
export type ViewOpenResult = { ok: true; id: string } | { ok: false; error: ViewOpenError; code?: string; problems?: string[] }
export type ViewCloseResult = { ok: true } | { ok: false; error?: 'close-failed'; code?: string }
/** B2e: a delete answers codes only, never a path. */
export type ViewDeleteResult = { ok: true } | { ok: false; error: 'not-found' | 'busy' | 'in-view' | 'failed'; code?: string }

export interface OpenViewState { id: string; dir: string; projectDir: string }

/** What a view opens with, read from its verified copy before anything stops. */
export type ViewInspection<F> = { ok: true; files: F; engagementId: string } | { ok: false; error: 'not-found' | 'mixed-engagements'; problems?: string[] }

export interface ViewSessionDeps<F = unknown> {
  viewsRoot: string
  /** The view's files and the engagement it opens as (B2b): ViewFiles.open
   *  and viewEngagement. Runs before the audit, so a refusal stops nothing. */
  inspect: (view: OpenViewState) => ViewInspection<F>
  /** The gate's audit of every webContents (gate.canEnterView(allContents())). */
  canEnterView: () => { ok: true } | { ok: false; problems: string[] }
  /** An import is running: a view does not open under it. */
  importBusy: () => boolean
  /** The live project open now, or null. */
  liveProject: () => Readonly<ProjectMeta> | null
  /** Open that project again after a view did not open (startProject). */
  reopenLive: (meta: Readonly<ProjectMeta>) => void
  /** Write the live project's chained capture gap; throws when it is not written. */
  writeLiveGap: () => void
  stopProject: () => void
  /** startReadOnlyProject with the meta made here, the config made for the
   *  engagement `inspect` found, and the view's files. */
  startView: (meta: ProjectMeta, projectDir: string, viewId: string, opened: { files: F; engagementId: string }) => void
  /** B2d-2: a re-export is reading this view folder now. */
  reexportBusy?: (viewDir: string) => boolean
  /** After every switch (the tray menu reads the mode). */
  afterSwitch?: () => void
  log?: (line: string) => void
}

/** Problem lines shown to the operator: sanitized and capped (gap 5). */
const MAX_PROBLEMS = 200

export class BundleViewSession<F = unknown> {
  private open_: OpenViewState | null = null
  /** B2e: the ids being deleted now; open on one of them answers busy. */
  private readonly deleting = new Set<string>()

  constructor(private readonly deps: ViewSessionDeps<F>) {}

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
      if (!fs.lstatSync(projectDir).isDirectory()) return null
      if (!fs.lstatSync(path.join(dir, VIEW_COMPLETE)).isFile()) return null
      if (fs.existsSync(path.join(dir, 'staging'))) return null
      if (!fs.lstatSync(path.join(projectDir, 'timeline.db')).isFile()) return null
    } catch { return null }
    return { id, dir, projectDir }
  }

  open(id: unknown): ViewOpenResult {
    if (this.open_) return { ok: false, error: 'busy' }
    if (this.deps.importBusy()) return { ok: false, error: 'busy' }
    if (typeof id === 'string' && this.deleting.has(id)) return { ok: false, error: 'busy' }
    const view = this.find(id)
    if (!view) return { ok: false, error: 'not-found' }
    let inspected: ViewInspection<F>
    try { inspected = this.deps.inspect(view) } catch (e) { return this.failed(e) }
    if (!inspected.ok) {
      return { ok: false, error: inspected.error, ...(inspected.problems ? { problems: inspected.problems.slice(0, MAX_PROBLEMS).map((p) => bundleText(p)) } : {}) }
    }
    const entry = this.deps.canEnterView()
    if (!entry.ok) return { ok: false, error: 'gate', problems: entry.problems.slice(0, MAX_PROBLEMS).map((p) => bundleText(p)) }
    const live = this.deps.liveProject()
    if (live) {
      try { this.deps.writeLiveGap() } catch (e) {
        this.deps.log?.(`[bundle-view] the live project's capture gap was not written (${gapErrorCode(e)}); the view does not open`)
        return { ok: false, error: 'gap-failed', code: gapErrorCode(e) }
      }
      try { this.deps.stopProject() } catch (e) {
        this.reopen(live)
        return this.failed(e)
      }
    }
    this.open_ = view
    try {
      this.deps.startView(viewMeta(view), view.projectDir, view.id, { files: inspected.files, engagementId: inspected.engagementId })
    } catch (e) {
      try { this.deps.stopProject() } catch { /* startReadOnlyProject has rolled back */ }
      this.open_ = null
      if (live) this.reopen(live)
      this.deps.afterSwitch?.()
      return this.failed(e)
    }
    this.deps.afterSwitch?.()
    return { ok: true, id: view.id }
  }

  /** B2d-2: a finished view by id, open or not, unless it is being deleted. */
  finished(id: unknown): OpenViewState | null {
    if (typeof id === 'string' && this.deleting.has(id)) return null
    return this.find(id)
  }

  /** B2e: the finished views, for the project picker. */
  list(): ListedView[] { return listViews(this.deps.viewsRoot) }

  /** B2e: delete a finished view's folder, only outside a view and while no
   *  import runs (views.ts says what is checked). */
  async delete(id: unknown): Promise<ViewDeleteResult> {
    if (this.open_) return { ok: false, error: 'in-view' }
    if (this.deps.importBusy()) return { ok: false, error: 'busy' }
    if (!isViewId(id)) return { ok: false, error: 'not-found' }
    if (this.deleting.has(id)) return { ok: false, error: 'busy' }
    // B2d-2: a view being re-exported is not deleted under its worker.
    if (this.deps.reexportBusy?.(path.join(this.deps.viewsRoot, id))) return { ok: false, error: 'busy' }
    this.deleting.add(id)
    try {
      const done = await deleteViewFolder(this.deps.viewsRoot, id)
      if (done.ok) this.deps.log?.(`[bundle-view] deleted ${id}`)
      else this.deps.log?.(`[bundle-view] a view was not deleted (${done.code ?? done.error}${done.quarantined ? ', quarantined' : ''})`)
      return done.ok ? done : { ok: false, error: done.error, ...(done.code ? { code: done.code } : {}) }
    } finally {
      this.deleting.delete(id)
    }
  }

  /** Close the open view. `{ ok: false }` with no error when none is open. */
  close(): ViewCloseResult {
    if (!this.open_) return { ok: false }
    try {
      this.deps.stopProject()
      return { ok: true }
    } catch (e) {
      this.deps.log?.(`[bundle-view] the view did not close cleanly (${gapErrorCode(e)})`)
      return { ok: false, error: 'close-failed', code: gapErrorCode(e) }
    } finally {
      this.open_ = null
      this.deps.afterSwitch?.()
    }
  }

  private failed(e: unknown): ViewOpenResult {
    this.deps.log?.(`[bundle-view] the view did not open (${gapErrorCode(e)})`)
    return { ok: false, error: 'open-failed', code: gapErrorCode(e) }
  }

  private reopen(live: Readonly<ProjectMeta>): void {
    try { this.deps.reopenLive(live) } catch (e) {
      this.deps.log?.(`[bundle-view] the project that was open did not open again (${gapErrorCode(e)})`)
    }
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
