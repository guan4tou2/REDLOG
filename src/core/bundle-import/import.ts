// C3.2(a), #315 revision 3: import a bundle folder as a read-only view. The
// pipeline, each stage refusing on its own rules:
//   1. a new view folder, made exclusively under the views root: it can never
//      land on a project or another view (R1);
//   2. copy into its staging, never following a link (gap 1);
//   3. verify the copy (R2) and build its database from the verified lines (B1);
//   4. recheck that the database reproduces the verified files (B2);
//   5. mark it read-only, then complete.
// Any failure deletes the whole view folder. Nothing from the bundle runs or
// configures anything (R5): its files are read as data only.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { mkdirPrivate, restrictTree, writePrivateFileAtomic } from '../private-fs'
import { stageBundleFolder } from './stage'
import { buildView, type BuiltView } from './build'
import { IMPORT_LIMITS, type ImportLimits } from './limits'
import { ImportRefused } from './refusal'
import { viewSummary } from './view-summary'

/** Written last: a view without it is an import that did not finish. */
export const VIEW_COMPLETE = 'view-complete.json'

/** The stages an import reports as it starts each one. */
export type ImportProgress = 'staging' | 'verifying' | 'recheck'

export interface ImportedView extends BuiltView {
  id: string
  dir: string
}

/** Import the bundle folder `src` into a new view under `viewsRoot`, which
 *  must not be inside `projectsRoot`. Throws ImportRefused with the stage and
 *  reason when a rule refuses the bundle. */
const VIEW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Whether `name` is a view folder's name: the UUID an import gave it. */
export function isViewId(name: unknown): name is string {
  return typeof name === 'string' && VIEW_ID.test(name)
}

export function importBundleFolder(src: string, viewsRoot: string, opts: {
  projectsRoot: string
  /** The new view's id, chosen by the caller (main) so it knows what to
   *  delete; a random one when absent. */
  id?: string
  limits?: ImportLimits
  freeBytes?: (dir: string) => number | null
  /** Called with the new view's id once its folder exists, before anything
   *  is copied: what a caller that may stop the import must delete. */
  onCreated?: (id: string) => void
  onProgress?: (stage: ImportProgress) => void
  /** Test seams, passed through to the stage and the build. */
  _afterOpenDir?: (rel: string, abs: string) => void
  _beforeRecheck?: (db: import('better-sqlite3').Database) => void
}): ImportedView {
  const root = path.resolve(viewsRoot), projects = path.resolve(opts.projectsRoot)
  const rel = path.relative(projects, root)
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error('importBundleFolder: the views root is inside the projects root')
  const limits = opts.limits ?? IMPORT_LIMITS
  mkdirPrivate(root)
  const id = opts.id ?? crypto.randomUUID()
  if (!isViewId(id)) throw new Error('importBundleFolder: the view id is not a UUID')
  const dir = path.join(root, id)
  // Exclusive: fails if anything of that name is there.
  fs.mkdirSync(dir, { mode: 0o700 })
  try {
    opts.onCreated?.(id)
    const staging = path.join(dir, 'staging')
    opts.onProgress?.('staging')
    stageBundleFolder(path.resolve(src), staging, limits, opts.freeBytes?.(root) ?? null, opts._afterOpenDir)
    opts.onProgress?.('verifying')
    const built = buildView(staging, path.join(dir, 'project'), limits, opts._beforeRecheck, () => opts.onProgress?.('recheck'))
    fs.renameSync(staging, path.join(dir, 'bundle'))
    restrictTree(dir)
    // The banner's facts (B2c), from the verified copy now under bundle/.
    const rows = Object.values(built.lines).reduce((n, x) => n + x, 0)
    writePrivateFileAtomic(path.join(dir, VIEW_COMPLETE), JSON.stringify(viewSummary(built.verdict, path.join(dir, 'bundle'), { rows, inexact: built.inexact })) + '\n')
    return { id, dir, ...built }
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw e
  }
}

/** At startup: delete every view an import left unfinished (a crash, a quit
 *  mid-import). Only folders named as a view is (a UUID) are touched; anything
 *  else under the root is left alone. Returns the ids removed. */
export function sweepUnfinishedViews(viewsRoot: string): string[] {
  let names: string[]
  try { names = fs.readdirSync(viewsRoot) } catch { return [] }
  const removed: string[] = []
  for (const name of names) {
    if (!isViewId(name)) continue
    const dir = path.join(viewsRoot, name)
    const st = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!st?.isDirectory() || st.isSymbolicLink()) continue
    if (fs.existsSync(path.join(dir, VIEW_COMPLETE)) && !fs.existsSync(path.join(dir, 'staging'))) continue
    fs.rmSync(dir, { recursive: true, force: true })
    removed.push(name)
  }
  return removed
}

export { ImportRefused }
