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
  try { files = (JSON.parse(fs.readFileSync(path.join(bundle, 'manifest.json'), 'utf8')) as { files: typeof files }).files } catch { return null }
  if (!Array.isArray(files)) return null
  const entry = files.find((f) => f?.sha256 === sha256 && typeof f.path === 'string' && relativePathProblem(f.path, IMPORT_LIMITS.depth) === null)
  if (!entry) return null
  const abs = path.join(bundle, entry.path as string)
  let fd: number
  try {
    if (!fs.lstatSync(abs).isFile()) return null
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
