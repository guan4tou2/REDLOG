// #315 revision 3, B3: a body, attachment, screenshot or cast in a view is
// found by its SHA-256 only, among the files the verified manifest lists,
// inside the view's own bundle copy. A row's path or ref fields are never
// joined to a directory. A cast row names its recording by a path, so its
// basename is matched exactly against one `casts/<basename>` entry of the
// manifest, and that entry is read by its own SHA-256.
//
// One object per open view (ViewFiles.open): the manifest is read and parsed
// once. Every lookup walks the entry's path from the view folder down with
// lstat (a link or junction anywhere answers "not in this bundle"), and every
// read checks the bytes' SHA-256 again, asynchronously (fs.promises and
// WebCrypto, whose digest runs on libuv's threadpool), off the main thread.

import fs from 'node:fs'
import path from 'node:path'
import { webcrypto } from 'node:crypto'
import { relativePathProblem } from './names'
import { IMPORT_LIMITS } from './limits'

const SHA256 = /^[0-9a-f]{64}$/
/** The most one read holds in memory. */
export const VIEW_READ_MAX_BYTES = 64 * 1024 ** 2
/** The largest cast part a view opens (the cast readers' own bound is 60 MiB). */
const VIEW_CAST_PART_MAX_BYTES = 64 * 1024 ** 2

/** A view's recording, opened and checked: read only through these handles. */
export interface OpenedCast {
  parts: Array<{ file: string; fd: number; handle: fs.promises.FileHandle }>
  close: () => Promise<void>
}

export interface ViewFileEntry {
  /** The manifest's relative path. */
  path: string
  /** That path under the view's bundle copy. */
  abs: string
  sha256: string
  bytes: number
}

export class ViewFiles {
  private readonly bySha = new Map<string, ViewFileEntry>()
  private readonly pathCount = new Map<string, number>()
  /** Verified files, by the signature they had when their hash was checked. */
  private readonly verified = new Map<string, string>()

  private constructor(readonly viewDir: string, readonly bundleDir: string, private readonly entries: readonly ViewFileEntry[],
    /** The engagement the verified manifest names, or null. */
    readonly manifestEngagement: string | null) {
    for (const e of entries) {
      if (!this.bySha.has(e.sha256)) this.bySha.set(e.sha256, e)
      this.pathCount.set(e.path, (this.pathCount.get(e.path) ?? 0) + 1)
    }
  }

  /** The view's files, or null when its manifest cannot be read without
   *  following a link or is not a manifest. */
  static open(viewDir: string): ViewFiles | null {
    const bundleDir = path.join(viewDir, 'bundle')
    const manifestPath = path.join(bundleDir, 'manifest.json')
    if (!isPlainDir(viewDir) || !isPlainDir(bundleDir) || !isPlainFile(manifestPath)) return null
    let manifest: { files?: unknown; engagementId?: unknown }
    try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as typeof manifest } catch { return null }
    if (!manifest || !Array.isArray(manifest.files)) return null
    const entries: ViewFileEntry[] = []
    for (const f of manifest.files as Array<Record<string, unknown>>) {
      if (!f || typeof f.path !== 'string' || typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) continue
      if (relativePathProblem(f.path, IMPORT_LIMITS.depth) !== null) continue
      const bytes = typeof f.bytes === 'number' ? f.bytes : -1
      if (!Number.isSafeInteger(bytes) || bytes < 0) continue
      entries.push({ path: f.path, abs: path.join(bundleDir, ...f.path.split(/[\\/]/)), sha256: f.sha256, bytes })
    }
    const engagement = typeof manifest.engagementId === 'string' ? manifest.engagementId : null
    return new ViewFiles(viewDir, bundleDir, entries, engagement)
  }

  /** The listed file with this SHA-256, reached without a link; null for any
   *  other value ("not in this bundle"). */
  entry(sha256: unknown): ViewFileEntry | null {
    if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return null
    const e = this.bySha.get(sha256)
    return e && this.walk(e) ? e : null
  }

  /** The one `casts/<basename>` entry a cast row's path names, or null. The
   *  basename has no separator, NUL, `..` or `:`, and is at most 255 bytes;
   *  zero or several matching entries is "not in this bundle". */
  cast(castPath: unknown): ViewFileEntry | null {
    if (typeof castPath !== 'string') return null
    const base = castPath.split(/[\\/]/).pop() ?? ''
    if (!castBasenameOk(base)) return null
    const rel = `casts/${base}`
    if (this.pathCount.get(rel) !== 1) return null
    const e = this.entryAt(rel)
    return e && this.walk(e) ? e : null
  }

  /** A cast and every part file its recording continues in
   *  (`<base>.partNNNNNN.cast`, numbered from 2 without a gap), each a listed
   *  entry, opened without a link and checked against its SHA-256 through the
   *  handle it stays open on. The readers read only these handles (no rescan
   *  of the folder), and the caller closes them. A part on disk that the
   *  manifest does not list refuses the recording. */
  async openCast(castPath: unknown): Promise<OpenedCast | null> {
    const first = this.cast(castPath)
    if (!first) return null
    const base = path.basename(first.path, '.cast')
    let siblings: string[]
    try { siblings = fs.readdirSync(path.dirname(first.abs)) } catch { return null }
    const partNames = siblings.filter((n) => n.startsWith(`${base}.part`) && /^\d{6,}\.cast$/.test(n.slice(base.length + 5)))
      .sort((a, b) => Number(a.slice(base.length + 5, -5)) - Number(b.slice(base.length + 5, -5)))
    const entries: ViewFileEntry[] = [first]
    for (const [i, name] of partNames.entries()) {
      if (Number(name.slice(base.length + 5, -5)) !== i + 2) return null
      const e = this.entryAt(`casts/${name}`)
      if (!e) return null
      entries.push(e)
    }
    const parts: OpenedCast['parts'] = []
    const close = async (): Promise<void> => { for (const p of parts.splice(0)) await p.handle.close().catch(() => {}) }
    try {
      for (const e of entries) {
        const opened = await this.openVerified(e, VIEW_CAST_PART_MAX_BYTES)
        if (!opened) { await close(); return null }
        parts.push({ file: e.abs, fd: opened.handle.fd, handle: opened.handle })
      }
    } catch { await close(); return null }
    return { parts, close }
  }

  /** The listed file's bytes, checked against its SHA-256 as read; null for
   *  anything else. */
  async read(sha256: unknown, maxBytes = VIEW_READ_MAX_BYTES): Promise<Buffer | null> {
    const e = this.entry(sha256)
    if (!e || e.bytes > maxBytes) return null
    const opened = await this.openVerified(e, maxBytes, true)
    if (!opened) return null
    await opened.handle.close().catch(() => {})
    return opened.bytes
  }

  /** After a file is opened: the walk to it still holds, and the opened file
   *  is the one at the entry's path (same device and inode), so no component
   *  was swapped for a link between the walk and the open. */
  confirm(e: ViewFileEntry, opened: { dev: bigint | number; ino: bigint | number }): boolean {
    if (!this.walk(e)) return false
    try {
      const st = fs.lstatSync(e.abs, { bigint: true })
      return st.isFile() && st.dev === BigInt(opened.dev) && st.ino === BigInt(opened.ino)
    } catch { return false }
  }

  /** Open the entry O_NOFOLLOW, confirm it, and check its bytes against the
   *  SHA-256 (skipped when the handle's signature was checked before, unless
   *  the bytes are wanted). Null for anything else; the handle stays open. */
  private async openVerified(e: ViewFileEntry, maxBytes: number, wantBytes = false): Promise<{ handle: fs.promises.FileHandle; bytes: Buffer | null } | null> {
    let handle: fs.promises.FileHandle | undefined
    try {
      if (!this.walk(e)) return null
      handle = await fs.promises.open(e.abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
      const st = await handle.stat({ bigint: true })
      if (!st.isFile() || st.size !== BigInt(e.bytes) || e.bytes > maxBytes || !this.confirm(e, st)) { await handle.close(); return null }
      const sig = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':')
      if (!wantBytes && this.verified.get(e.abs) === sig) return { handle, bytes: null }
      const bytes = await handle.readFile()
      const digest = Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex')
      const after = await handle.stat({ bigint: true })
      if (bytes.length !== e.bytes || digest !== e.sha256 || [after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs].join(':') !== sig) { await handle.close(); return null }
      this.verified.set(e.abs, sig)
      return { handle, bytes }
    } catch { await handle?.close().catch(() => {}); return null }
  }

  private entryAt(rel: string): ViewFileEntry | null {
    if (this.pathCount.get(rel) !== 1) return null
    return this.entries.find((e) => e.path === rel) ?? null
  }

  /** Every component from the view folder down: plain directories, and a
   *  regular file at the end. */
  private walk(e: ViewFileEntry): boolean {
    // The manifest too: parsed once, but a view whose manifest became a link
    // since is not one to read from.
    if (!isPlainDir(this.viewDir) || !isPlainDir(this.bundleDir) || !isPlainFile(path.join(this.bundleDir, 'manifest.json'))) return false
    const parts = e.path.split(/[\\/]/).filter(Boolean)
    let at = this.bundleDir
    for (const [i, part] of parts.entries()) {
      at = path.join(at, part)
      try {
        const st = fs.lstatSync(at)
        if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return false
      } catch { return false }
    }
    return true
  }
}

/** A cast row's basename the view may look up (B2b, owner ruling). */
export function castBasenameOk(base: string): boolean {
  return base.length > 0 && !/[\\/\0:]/.test(base) && !base.includes('..') && Buffer.byteLength(base, 'utf8') <= 255
}

function isPlainDir(dir: string): boolean {
  try { return fs.lstatSync(dir).isDirectory() } catch { return false }
}

function isPlainFile(file: string): boolean {
  try { return fs.lstatSync(file).isFile() } catch { return false }
}
