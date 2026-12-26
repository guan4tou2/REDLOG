import fs from 'fs'
import path from 'path'
import { retryBusy, writePrivateFileAtomic } from './private-fs'
import { ARCHIVE_MARKER } from './project-archive-marker'

// Spec 073 FR-031: a project on disk is ordinary or archived. The marker file
// in the project folder is the record that counts (it moves with the folder);
// projects.json carries `archivedAt` as well, and the marker wins when the two
// disagree. The marker is local housekeeping, not evidence: archiving writes no
// row to the chain (plan D8, rejected alternatives).
// One line per archive and unarchive, so that unarchiving, which removes the
// marker, still leaves a record of both actions in the project folder. The
// line is written before the marker changes. When the marker then cannot be
// changed (on Windows, another process holding it open: EPERM), a second line
// says the action failed. A reader pairs an action with a failure line after
// it. The second line is best effort: an app killed between the two, or a log
// that can no longer be written, leaves the first line on its own.
export const ARCHIVE_LOG = 'archive-log.jsonl'

export interface ArchiveMarker { archivedAt: number; appVersion: string }

export function isProjectArchived(projectDir: string): boolean {
  return fs.existsSync(path.join(projectDir, ARCHIVE_MARKER))
}

/** The marker's content, or null when the project is not archived. A marker
 *  that is there but cannot be read still archives the project: its time is
 *  then the file's modification time. */
export function readArchiveMarker(projectDir: string): ArchiveMarker | null {
  const file = path.join(projectDir, ARCHIVE_MARKER)
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    return { archivedAt: 0, appVersion: 'unknown' }
  }
  try {
    const value = JSON.parse(text) as Partial<ArchiveMarker>
    if (typeof value.archivedAt === 'number' && Number.isSafeInteger(value.archivedAt) && value.archivedAt >= 0) {
      return { archivedAt: value.archivedAt, appVersion: typeof value.appVersion === 'string' ? value.appVersion : 'unknown' }
    }
  } catch { /* fall through to the file's time */ }
  try { return { archivedAt: Math.floor(fs.statSync(file).mtimeMs), appVersion: 'unknown' } } catch { return { archivedAt: 0, appVersion: 'unknown' } }
}

type ArchiveAction = 'archived' | 'unarchived' | 'archive-failed' | 'unarchive-failed'

function appendLog(projectDir: string, action: ArchiveAction, at: number, appVersion: string, code?: string): void {
  fs.appendFileSync(path.join(projectDir, ARCHIVE_LOG), JSON.stringify({ action, at, appVersion, ...(code ? { code } : {}) }) + '\n', { mode: 0o600 })
}

/** Run the marker change that the log has just announced. When it throws, the
 *  log gets the failure with the error's code, never its message, which names
 *  the path, and the error goes on to the caller. */
function changeMarker(projectDir: string, failed: 'archive-failed' | 'unarchive-failed', appVersion: string, change: () => void): void {
  try {
    change()
  } catch (error) {
    try {
      appendLog(projectDir, failed, Date.now(), appVersion, (error as NodeJS.ErrnoException).code ?? 'unknown')
    } catch { /* the log cannot be written either; the caller still gets the error */ }
    throw error
  }
}

export function writeArchiveMarker(projectDir: string, appVersion: string, now = Date.now()): ArchiveMarker {
  const marker = { archivedAt: now, appVersion }
  appendLog(projectDir, 'archived', now, appVersion)
  changeMarker(projectDir, 'archive-failed', appVersion, () => writePrivateFileAtomic(path.join(projectDir, ARCHIVE_MARKER), JSON.stringify(marker) + '\n'))
  return marker
}

export function removeArchiveMarker(projectDir: string, appVersion: string, now = Date.now()): void {
  appendLog(projectDir, 'unarchived', now, appVersion)
  changeMarker(projectDir, 'unarchive-failed', appVersion, () => retryBusy(() => fs.rmSync(path.join(projectDir, ARCHIVE_MARKER), { force: true })))
}
