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
// sweep removes (sweepDeletingViews). When that check fails, whatever now has
// the name is moved to `.quarantine-<id>-<ms>`, which nothing removes by
// itself: it was not the folder the delete checked.

import fs from 'node:fs'
import path from 'node:path'
import { isViewId, VIEW_COMPLETE } from './import'
import { readViewSummary, type ViewSummary } from './view-summary'
import { compareCodeUnits } from '../code-unit-order'

export const DELETING_PREFIX = '.deleting-'
/** What a delete that found its renamed folder changed moves it to. Never
 *  removed by RedLog; listViews and the sweep both pass it over. */
export const QUARANTINE_PREFIX = '.quarantine-'
/** Beside a `.deleting-<id>` the delete refused (`.deleting-<id>.refused`):
 *  the sweep leaves that folder. */
export const REFUSED_SUFFIX = '.refused'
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
export type DeleteViewResult = { ok: true } | { ok: false; error: DeleteViewError; code?: string; quarantined?: boolean }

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
      // Not the folder that was checked: out of the sweep's reach, kept. The
      // marker first, so that if the move fails the sweep still leaves it.
      const marker = `${doomed}${REFUSED_SUFFIX}`
      try { fs.writeFileSync(marker, '', { flag: 'wx', mode: 0o600 }) } catch { /* the move below may still work */ }
      let quarantined = false
      try { fs.renameSync(doomed, path.join(root, `${QUARANTINE_PREFIX}${id}-${Date.now()}`)); quarantined = true } catch { /* left as it is, under its marker */ }
      if (quarantined) { try { fs.unlinkSync(marker) } catch { /* harmless */ } }
      return { ok: false, error: 'failed', code: 'ECHANGED', quarantined }
    }
  } catch (e) { return { ok: false, error: 'failed', code: errCode(e) } }
  try {
    await fs.promises.rm(doomed, { recursive: true })
  } catch (e) { return { ok: false, error: 'failed', code: errCode(e) } }
  return { ok: true }
}

/** At startup: remove the `.deleting-<uuid>` folders a delete left (a crash
 *  between the rename and the removal). Only a real directory with exactly
 *  that name whose real parent is the root's real path is removed, without
 *  blocking. Resolves to the ids removed. */
export async function sweepDeletingViews(viewsRoot: string): Promise<string[]> {
  let names: string[]
  let root: string
  try { root = fs.realpathSync(viewsRoot); names = fs.readdirSync(root) } catch { return [] }
  const removed: string[] = []
  for (const name of names) {
    if (!name.startsWith(DELETING_PREFIX)) continue
    const id = name.slice(DELETING_PREFIX.length)
    if (!isViewId(id)) continue
    const dir = path.join(root, name)
    try {
      const st = fs.lstatSync(dir, { throwIfNoEntry: false })
      if (!st?.isDirectory() || st.isSymbolicLink()) continue
      if (path.dirname(fs.realpathSync(dir)) !== root) continue
      if (fs.lstatSync(`${dir}${REFUSED_SUFFIX}`, { throwIfNoEntry: false })) continue
      await fs.promises.rm(dir, { recursive: true })
      removed.push(id)
    } catch { /* left for the next start */ }
  }
  return removed
}

export type ViewsRootState = 'absent' | 'ok' | 'replaced-link' | 'not-a-directory'

/** At startup, before either sweep: the views root must be a real
 *  directory. A link there is removed (unlinking it leaves what it points at
 *  alone) and a private directory made in its place, so nothing RedLog
 *  lists, opens or removes is reached through it. Anything else that is not
 *  a directory is left, and the import's own mkdir fails on it. */
export function prepareViewsRoot(viewsRoot: string): ViewsRootState {
  const st = fs.lstatSync(viewsRoot, { throwIfNoEntry: false })
  if (!st) return 'absent'
  if (st.isSymbolicLink()) {
    fs.unlinkSync(viewsRoot)
    fs.mkdirSync(viewsRoot, { mode: 0o700 })
    return 'replaced-link'
  }
  return st.isDirectory() ? 'ok' : 'not-a-directory'
}
