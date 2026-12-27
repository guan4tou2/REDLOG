import fs from 'node:fs'
import path from 'node:path'

// Spec 073 FR-032: an archived project is opened without creating a file.
//
// A plain read-only open of a WAL database creates `-shm` and an empty `-wal`
// beside it, and both stay after close. `immutable=1` tells SQLite the file
// cannot change, so it takes no lock and opens neither. That is only true of an
// archived project: no writer opens one (initDB refuses it), and a project is
// not archived while its open-time check or repair still runs
// (src/main/ipc/project.ts), so nothing writes the file while it is read. The
// export worker's frozen open is not one of these: it stays the normal
// read-only open (openReadonlyProjectDB).
//
// The one known exception: a `-wal` that still holds frames (a writer that
// crashed before its checkpoint). Its rows are only in the WAL, and an
// immutable open ignores the WAL, so that database is opened read-only the
// normal way. SQLite then creates `-shm`; the database and WAL keep their
// bytes.

/** A WAL file starts with a 32-byte header; a frame follows it. A file this
 *  size or smaller holds no frame. */
const WAL_HEADER_BYTES = 32

/** True when the database has no WAL, or a WAL with no frame. A WAL that
 *  cannot be read counts as one with frames, so the open stays the normal one. */
export function walHasNoFrames(dbPath: string): boolean {
  try {
    return fs.statSync(`${dbPath}-wal`).size <= WAL_HEADER_BYTES
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

/** The `file:` URI that opens `dbPath` with `immutable=1`, or null when the path
 *  cannot be written as one. Each path segment is percent-encoded, so `?`, `#`,
 *  `%`, spaces and non-ASCII stay part of the name. On Windows the drive is kept
 *  as `file:/C:/...`; a UNC path gives null, since SQLite refuses a URI
 *  authority other than `localhost`. */
export function immutableFileUri(dbPath: string, platform: NodeJS.Platform = process.platform): string | null {
  const windows = platform === 'win32'
  let absolute = windows ? path.win32.resolve(dbPath).replace(/\\/g, '/') : path.posix.resolve(dbPath)
  if (windows) {
    if (!/^[A-Za-z]:\//.test(absolute)) return null
    absolute = `/${absolute}`
  }
  try {
    const encoded = absolute.split('/').map((segment, i) => (windows && i === 1 ? segment : encodeURIComponent(segment))).join('/')
    return `file:${encoded}?immutable=1`
  } catch {
    // A lone surrogate cannot be encoded as UTF-8.
    return null
  }
}

/** What an archived project's read-only open passes to `new Database()`: the
 *  immutable URI, or the plain path for the exception above. */
export function archivedOpenTarget(dbPath: string): string {
  if (!walHasNoFrames(dbPath)) return dbPath
  return immutableFileUri(dbPath) ?? dbPath
}
