// #315 revision 3, gap 1: copy a bundle folder into private staging without
// following any link and without reading a byte from outside it. What is
// verified afterwards is this copy, never the source (R2).
//
// Node has no openat, so the walk emulates it: it opens every directory and
// file with O_NOFOLLOW (O_DIRECTORY for directories), compares the descriptor's
// dev:ino with the lstat of that path, and after each file rechecks every
// directory it holds open. A directory swapped for a link mid-walk fails that
// recheck. On Windows there is no O_NOFOLLOW; lstat reports a symlink and a
// junction as a link there, and the walk refuses what it reports that way.
//
// Every folder and file must also be on the bundle folder's own volume, so a
// mount point inside the bundle, or a swap that reaches another volume, is
// refused. What is left: a local process that swaps a folder for a link to
// elsewhere on the same volume and back again, between the open of a file and
// the recheck after it, could make the copy read that one file. It takes a
// process on the operator's machine writing in the folder they chose during
// the import; nothing in the bundle's content can do it.

import fs from 'node:fs'
import path from 'node:path'
import { ImportRefused } from './refusal'
import { collisionKey, componentProblem } from './names'
import { bundleText } from './sanitize'
import type { ImportLimits } from './limits'

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0
const DIR_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0) | NOFOLLOW
const FILE_FLAGS = fs.constants.O_RDONLY | NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0)
const CHUNK = 1 << 20

interface Held { abs: string; dev: number; ino: number }

export interface StagedBundle {
  /** Relative paths copied, forward slashes, in walk order. */
  files: string[]
  bytes: number
}

const refuse = (reason: ConstructorParameters<typeof ImportRefused>[1], detail: string): never => {
  throw new ImportRefused('stage', reason, detail)
}

/** Open `abs` as `flags` and refuse unless it is what lstat says is there. */
function openSame(abs: string, rel: string, flags: number, want: 'dir' | 'file'): { fd: number; st: fs.Stats } {
  let before: fs.Stats
  try { before = fs.lstatSync(abs) } catch { return refuse('source-changed', `${bundleText(rel)} disappeared during the copy`) }
  if (before.isSymbolicLink()) refuse('link', `${bundleText(rel)} is a link`)
  if (want === 'dir' ? !before.isDirectory() : !before.isFile()) refuse('not-a-file', `${bundleText(rel)} is not a regular file or folder`)
  let fd: number
  try { fd = fs.openSync(abs, flags) } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    // O_NOFOLLOW on a link: ELOOP (Linux, macOS), EMLINK (FreeBSD).
    if (code === 'ELOOP' || code === 'EMLINK') refuse('link', `${bundleText(rel)} is a link`)
    return refuse('source-changed', `${bundleText(rel)} could not be opened (${code ?? 'error'})`)
  }
  const st = fs.fstatSync(fd)
  if (st.dev !== before.dev || st.ino !== before.ino || (want === 'dir' ? !st.isDirectory() : !st.isFile())) {
    fs.closeSync(fd)
    refuse('source-changed', `${bundleText(rel)} changed while it was opened`)
  }
  return { fd, st }
}

/** Every directory held open is still the one that was opened. */
function recheckHeld(held: Held[], rel: string): void {
  for (const h of held) {
    let st: fs.Stats
    try { st = fs.lstatSync(h.abs) } catch { return refuse('source-changed', `a folder above ${bundleText(rel)} disappeared during the copy`) }
    if (st.isSymbolicLink() || st.dev !== h.dev || st.ino !== h.ino) refuse('source-changed', `a folder above ${bundleText(rel)} was replaced during the copy`)
  }
}

/** Why a bundle that states it holds `stated` bytes does not fit, or null. */
export function stagingSpaceProblem(stated: number, limits: ImportLimits, freeBytes: number | null): string | null {
  return freeBytes !== null && freeBytes < Math.min(stated, limits.totalBytes) * 3 + 64 * 1024 ** 2
    ? 'not enough free disk space for the copy and the database built from it' : null
}

/** Copy the bundle folder `src` into `dest`, which must not exist yet.
 *  `freeBytes` is the space on dest's volume, null when it cannot be read. */
export function stageBundleFolder(src: string, dest: string, limits: ImportLimits, freeBytes: number | null,
  /** Test seam: runs after a folder is opened and held, before it is read. */
  _afterOpenDir?: (rel: string, abs: string) => void): StagedBundle {
  const seen = new Set<string>()
  const files: string[] = []
  let bytes = 0
  // Before anything is copied: what the folder states it holds, for the
  // space check and an early file count. The caps below still count bytes
  // actually read.
  let stated = 0, count = 0
  const scan = (abs: string, depth: number): void => {
    for (const name of fs.readdirSync(abs)) {
      const st = fs.lstatSync(path.join(abs, name))
      if (++count > limits.files) refuse('too-many-files', `more than ${limits.files} files`)
      if (st.isDirectory() && depth < limits.depth) scan(path.join(abs, name), depth + 1)
      else if (st.isFile()) stated += st.size
    }
  }
  const top = fs.lstatSync(src, { throwIfNoEntry: false })
  if (!top?.isDirectory()) refuse(top?.isSymbolicLink() ? 'link' : 'not-a-folder', 'the chosen bundle is not a folder')
  const root = openSame(src, '.', DIR_FLAGS, 'dir')
  const held: Held[] = [{ abs: src, dev: root.st.dev, ino: root.st.ino }]
  try {
    scan(src, 0)
    const space = stagingSpaceProblem(stated, limits, freeBytes)
    if (space) refuse('no-space', space)
    fs.mkdirSync(dest, { mode: 0o700 })
    count = 0
    const walk = (abs: string, rel: string, out: string, depth: number): void => {
      const names = fs.readdirSync(abs).sort()
      for (const name of names) {
        const childRel = rel ? `${rel}/${name}` : name
        const problem = componentProblem(name)
        if (problem) refuse('name', `${bundleText(childRel)}: ${problem}`)
        const key = collisionKey(childRel)
        if (seen.has(key)) refuse('name-collision', `${bundleText(childRel)} is the same name as another file once case and Unicode form are ignored`)
        seen.add(key)
        if (++count > limits.files) refuse('too-many-files', `more than ${limits.files} files`)
        const childAbs = path.join(abs, name)
        const st = fs.lstatSync(childAbs)
        if (st.isSymbolicLink()) refuse('link', `${bundleText(childRel)} is a link`)
        if (st.isDirectory()) {
          if (depth + 1 > limits.depth) refuse('too-deep', `${bundleText(childRel)} is more than ${limits.depth} folders deep`)
          const dir = openSame(childAbs, childRel, DIR_FLAGS, 'dir')
          if (dir.st.dev !== root.st.dev) { fs.closeSync(dir.fd); refuse('other-volume', `${bundleText(childRel)} is on another volume than the bundle folder`) }
          held.push({ abs: childAbs, dev: dir.st.dev, ino: dir.st.ino })
          try {
            _afterOpenDir?.(childRel, childAbs)
            const childOut = path.join(out, name)
            fs.mkdirSync(childOut, { mode: 0o700 })
            walk(childAbs, childRel, childOut, depth + 1)
          } finally { fs.closeSync(dir.fd); held.pop() }
          continue
        }
        if (!st.isFile()) refuse('not-a-file', `${bundleText(childRel)} is not a regular file or folder`)
        if (st.nlink > 1) refuse('hard-link', `${bundleText(childRel)} has more than one name (a hard link)`)
        const file = openSame(childAbs, childRel, FILE_FLAGS, 'file')
        try {
          if (file.st.nlink > 1) refuse('hard-link', `${bundleText(childRel)} has more than one name (a hard link)`)
          if (file.st.dev !== root.st.dev) refuse('other-volume', `${bundleText(childRel)} is on another volume than the bundle folder`)
          recheckHeld(held, childRel)
          const target = fs.openSync(path.join(out, name), 'wx', 0o600)
          try {
            const buf = Buffer.allocUnsafe(CHUNK)
            for (;;) {
              const n = fs.readSync(file.fd, buf, 0, buf.length, null)
              if (n <= 0) break
              bytes += n
              if (bytes > limits.totalBytes) refuse('too-large', `the bundle holds more than ${limits.totalBytes} bytes`)
              fs.writeSync(target, buf, 0, n)
            }
          } finally { fs.closeSync(target) }
          recheckHeld(held, childRel)
        } finally { fs.closeSync(file.fd) }
        files.push(childRel)
      }
    }
    walk(src, '', dest, 0)
  } finally { fs.closeSync(root.fd) }
  return { files, bytes }
}
