import fs from 'fs'

// Reading a file out of a handoff directory (~/.redlog/pending) that another
// process writes into.
//
// Same-user processes are outside the threat model (Spec 071 Assumptions), but
// the directory is not only theirs: a container that bind-mounts it to spool
// its shell's commands writes into it from another security domain
// (#176). Whatever is named `*.json` there was read with
// `fs.readFileSync(path)`, which follows a symbolic link and opens anything:
//   - `x.json -> /home/op/.redlog/api-token` was read, failed to parse, and
//     the parse error, which quotes the first ten characters, was written to
//     the quarantine's `.why` beside the link, inside the shared directory;
//   - `x.json` as a FIFO blocked the main thread, which also serves the API,
//     until something wrote to it; `-> /dev/zero` read until memory ran out.
// So only a regular file is read, opened without following a final symbolic
// link and without waiting on a FIFO, and checked again on the descriptor so
// that a file swapped in after the caller's lstat is not read either.

const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)

/** Thrown by `readRegularSpoolFile` for anything that is not a regular file. */
export class NotRegularSpoolFile extends Error {
  constructor(file: string) {
    super(`not a regular file: ${file}`)
    this.name = 'NotRegularSpoolFile'
  }
}

/** The text of `file` when it is a regular file. A symbolic link, FIFO,
 *  socket, device or directory throws `NotRegularSpoolFile` without being
 *  read; any other error (gone, permissions, I/O) is thrown as it is. */
export function readRegularSpoolFile(file: string): string {
  let fd: number
  try {
    fd = fs.openSync(file, OPEN_FLAGS)
  } catch (e) {
    // O_NOFOLLOW on a symbolic link: ELOOP (Linux, macOS), EMLINK (FreeBSD).
    // A directory can fail to open for read on some systems.
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ELOOP' || code === 'EMLINK' || code === 'EISDIR') throw new NotRegularSpoolFile(file)
    throw e
  }
  try {
    if (!fs.fstatSync(fd).isFile()) throw new NotRegularSpoolFile(file)
    return fs.readFileSync(fd, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
}
