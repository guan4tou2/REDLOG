// C3.2(a) PR B2e: the finished views under `<userData>/views/`, listed for
// the project picker, and one deleted on the operator's confirmation.
//
// Only a folder named as a view is (the UUID an import gave it) is ever
// listed or removed, and only one that is a real directory directly under
// the views root: a symlink, or anything that resolves elsewhere, is left
// alone. Deleting renames the folder to `.deleting-<id>` first, in one step,
// so a half-removed view is never listed or opened; the rename's target is
// checked again (still the same directory, not a link) before anything is
// removed. A crash between the two leaves `.deleting-<id>`, which the startup
// sweep removes (sweepUnfinishedViews).

import fs from 'node:fs'
import path from 'node:path'
import { isViewId, VIEW_COMPLETE } from './import'
import { readViewSummary, type ViewSummary } from './view-summary'
import { compareCodeUnits } from '../code-unit-order'

export const DELETING_PREFIX = '.deleting-'
/** The most views the picker lists. */
export const MAX_LISTED_VIEWS = 200

export interface ListedView { id: string; summary: ViewSummary | null }

/** A finished view: a real directory with view-complete.json as a file and
 *  no staging left by the import. */
function finished(dir: string): boolean {
  try {
    const st = fs.lstatSync(dir)
    if (!st.isDirectory()) return false
    if (!fs.lstatSync(path.join(dir, VIEW_COMPLETE)).isFile()) return false
    return !fs.existsSync(path.join(dir, 'staging'))
  } catch { return false }
}

/** Every finished view under `viewsRoot`, newest import first, at most
 *  MAX_LISTED_VIEWS. An entry that cannot be read is skipped; only an
 *  unreadable root answers []. */
export function listViews(viewsRoot: string): ListedView[] {
  let names: string[]
  try { names = fs.readdirSync(viewsRoot) } catch { return [] }
  const views: ListedView[] = []
  for (const name of names) {
    if (!isViewId(name)) continue // `.deleting-*` and anything else not a view's name
    const dir = path.join(viewsRoot, name)
    if (!finished(dir)) continue
    let summary: ViewSummary | null = null
    try { summary = readViewSummary(dir, VIEW_COMPLETE) } catch { summary = null }
    views.push({ id: name, summary })
  }
  views.sort((a, b) => (b.summary?.completedAt ?? 0) - (a.summary?.completedAt ?? 0) || compareCodeUnits(a.id, b.id))
  return views.slice(0, MAX_LISTED_VIEWS)
}

export type DeleteViewError = 'not-found' | 'failed'
export type DeleteViewResult = { ok: true } | { ok: false; error: DeleteViewError; code?: string }

const errCode = (e: unknown): string => {
  const code = (e as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'error'
}

/** Remove the view `id` from `viewsRoot`. Checks, in order: the id is a
 *  view's name; the root resolves; the folder is a real directory (not a
 *  link) whose real parent is the root's real path. Then it renames the
 *  folder to `.deleting-<id>`, checks the renamed entry is still that
 *  directory (same device and inode, not a link), and removes it without
 *  blocking. A failed check after the rename leaves `.deleting-<id>` for the
 *  startup sweep. Answers codes only, never a path. */
export async function deleteViewFolder(viewsRoot: string, id: unknown, hooks: { afterRename?: () => void } = {}): Promise<DeleteViewResult> {
  if (!isViewId(id)) return { ok: false, error: 'not-found' }
  let root: string
  try { root = fs.realpathSync(viewsRoot) } catch { return { ok: false, error: 'not-found' } }
  const dir = path.join(root, id)
  let before: fs.Stats
  try {
    before = fs.lstatSync(dir)
    if (!before.isDirectory() || before.isSymbolicLink()) return { ok: false, error: 'not-found' }
    if (path.dirname(fs.realpathSync(dir)) !== root) return { ok: false, error: 'not-found' }
  } catch { return { ok: false, error: 'not-found' } }
  const doomed = path.join(root, `${DELETING_PREFIX}${id}`)
  try {
    if (fs.existsSync(doomed)) return { ok: false, error: 'failed', code: 'EEXIST' }
    fs.renameSync(dir, doomed)
  } catch (e) { return { ok: false, error: 'failed', code: errCode(e) } }
  hooks.afterRename?.()
  try {
    const after = fs.lstatSync(doomed)
    if (!after.isDirectory() || after.isSymbolicLink() || after.dev !== before.dev || after.ino !== before.ino) {
      return { ok: false, error: 'failed', code: 'ECHANGED' }
    }
  } catch (e) { return { ok: false, error: 'failed', code: errCode(e) } }
  try {
    await fs.promises.rm(doomed, { recursive: true })
  } catch (e) { return { ok: false, error: 'failed', code: errCode(e) } }
  return { ok: true }
}

/** At startup: remove the `.deleting-<uuid>` folders a delete left (a crash
 *  or a failed check between the rename and the removal). Only a real
 *  directory with exactly that name is removed, without blocking. Resolves
 *  to the ids removed. */
export async function sweepDeletingViews(viewsRoot: string): Promise<string[]> {
  let names: string[]
  try { names = fs.readdirSync(viewsRoot) } catch { return [] }
  const removed: string[] = []
  for (const name of names) {
    if (!name.startsWith(DELETING_PREFIX)) continue
    const id = name.slice(DELETING_PREFIX.length)
    if (!isViewId(id)) continue
    const dir = path.join(viewsRoot, name)
    const st = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!st?.isDirectory() || st.isSymbolicLink()) continue
    try { await fs.promises.rm(dir, { recursive: true }); removed.push(id) } catch { /* left for the next start */ }
  }
  return removed
}
