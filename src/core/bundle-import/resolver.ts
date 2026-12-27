// #315 revision 3, B3: a body, attachment or cast in a view is found by its
// SHA-256 only, among the files the verified manifest lists, inside the view's
// own bundle copy. A row's path or ref fields are never joined to a directory.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { relativePathProblem } from './names'
import { IMPORT_LIMITS } from './limits'

const SHA256 = /^[0-9a-f]{64}$/

/** The bytes of the file the manifest lists under `sha256`, read again and
 *  checked as they are read; null for anything else ("not in this bundle"). */
export function resolveViewFile(viewDir: string, sha256: unknown, maxBytes = 256 * 1024 ** 2): Buffer | null {
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return null
  const bundle = path.join(viewDir, 'bundle')
  let files: Array<{ path?: unknown; sha256?: unknown }>
  const manifest = path.join(bundle, 'manifest.json')
  // No link anywhere above or at the manifest either.
  if (!isPlainDir(viewDir) || !isPlainDir(bundle) || !isPlainFile(manifest)) return null
  try { files = (JSON.parse(fs.readFileSync(manifest, 'utf8')) as { files: typeof files }).files } catch { return null }
  if (!Array.isArray(files)) return null
  const entry = files.find((f) => f?.sha256 === sha256 && typeof f.path === 'string' && relativePathProblem(f.path, IMPORT_LIMITS.depth) === null)
  if (!entry) return null
  // Every component from the view folder down is looked at with lstat: each
  // directory must be one (not a link or a junction), and the leaf a regular
  // file. The open below adds O_NOFOLLOW for the leaf.
  const parts = (entry.path as string).split(/[\\/]/).filter(Boolean)
  let abs = path.join(viewDir, 'bundle')
  let fd: number
  try {
    for (const [i, part] of parts.entries()) {
      abs = path.join(abs, part)
      const st = fs.lstatSync(abs)
      if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return null
    }
    fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  } catch { return null }
  try {
    if (!fs.fstatSync(fd).isFile()) return null
    const chunks: Buffer[] = []
    const hash = crypto.createHash('sha256')
    let total = 0
    const buf = Buffer.allocUnsafe(1 << 20)
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null)
      if (n <= 0) break
      total += n
      if (total > maxBytes) return null
      const part = Buffer.from(buf.subarray(0, n))
      hash.update(part); chunks.push(part)
    }
    return hash.digest('hex') === sha256 ? Buffer.concat(chunks) : null
  } finally { fs.closeSync(fd) }
}

/** A directory reached without following a link: lstat says directory. */
function isPlainDir(dir: string): boolean {
  try { return fs.lstatSync(dir).isDirectory() } catch { return false }
}

function isPlainFile(file: string): boolean {
  try { return fs.lstatSync(file).isFile() } catch { return false }
}
