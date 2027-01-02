// #315 "A single-file `.redlog` bundle": extract a `.redlog` file into private
// staging, under the folder copy's rules (stage.ts) and the archive's own. The
// file is hostile input: no size, count or name it states is believed, nothing
// but new regular files and folders is ever made, and the extracted folder is
// then verified exactly as a copied one (R2). The writer is ../redlog-file.ts.

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { ImportRefused, type RefusalReason } from './refusal'
import { collisionKey, relativePathProblem } from './names'
import { bundleText } from './sanitize'
import { stagingSpaceProblem, type StagedBundle } from './stage'
import type { ImportLimits } from './limits'
import { MAX_EXPANSION, ZIP } from '../redlog-file'

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0
/** The list of entries, at most: 200,000 of them with long names. */
const MAX_DIRECTORY = 64 << 20
/** The longest path, in bytes: macOS holds 1024 with the view folder's own. */
const MAX_PATH = 512
const CHUNK = 64 << 10
const END = 22, LOCATOR64 = 20, END64 = 56

const refuse = (reason: RefusalReason, detail: string): never => {
  throw new ImportRefused('stage', reason, detail)
}
const damaged = (what: string): never => refuse('archive', `the file is not a readable .redlog file: ${what}`)

interface Entry { rel: string; rawName: Buffer; folder: boolean; method: number; crc: number; packed: number; size: number; offset: number }

function readAt(fd: number, offset: number, length: number): Buffer {
  const b = Buffer.alloc(length)
  let done = 0
  while (done < length) {
    const n = fs.readSync(fd, b, done, length - done, offset + done)
    if (n <= 0) damaged('it ends early')
    done += n
  }
  return b
}

/** `length` bytes from `offset`, in chunks. Not a file stream: one closes the
 *  descriptor the other entries still need when it is stopped. */
async function* chunksAt(fd: number, offset: number, length: number): AsyncGenerator<Buffer> {
  for (let done = 0; done < length; done += CHUNK) yield readAt(fd, offset + done, Math.min(CHUNK, length - done))
}

/** Where the list of entries is, from the record at the end of the file. */
function findDirectory(fd: number, fileSize: number): { count: number; offset: number; size: number } {
  if (fileSize < END) damaged('it is too short')
  const length = Math.min(fileSize, END + 0xffff)
  const tail = readAt(fd, fileSize - length, length)
  let at = length - END
  while (at >= 0 && !(tail.readUInt32LE(at) === ZIP.end && at + END + tail.readUInt16LE(at + 20) === length)) at--
  if (at < 0) damaged('it has no list of files')
  let limit = fileSize - length + at
  let count = tail.readUInt16LE(at + 10), size = tail.readUInt32LE(at + 12), offset = tail.readUInt32LE(at + 16)
  let split = tail.readUInt16LE(at + 4) !== 0 || tail.readUInt16LE(at + 6) !== 0 || tail.readUInt16LE(at + 8) !== count
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    if (limit < LOCATOR64 + END64) damaged('its list of files is incomplete')
    const locator = readAt(fd, limit - LOCATOR64, LOCATOR64)
    const end64At = Number(locator.readBigUInt64LE(8))
    if (locator.readUInt32LE(0) !== ZIP.locator64 || end64At > limit - LOCATOR64 - END64) damaged('its list of files is incomplete')
    const end64 = readAt(fd, end64At, END64)
    if (end64.readUInt32LE(0) !== ZIP.end64) damaged('its list of files is incomplete')
    split = end64.readUInt32LE(16) !== 0 || end64.readUInt32LE(20) !== 0 || end64.readBigUInt64LE(24) !== end64.readBigUInt64LE(32)
    count = Number(end64.readBigUInt64LE(32)); size = Number(end64.readBigUInt64LE(40)); offset = Number(end64.readBigUInt64LE(48))
    limit = end64At
  }
  if (split) damaged('it is one part of several')
  if (size > MAX_DIRECTORY || offset + size > limit) damaged('its list of files is out of place')
  return { count, offset, size }
}

/** A PKWARE Unix field that holds more than its fixed part names a link target. */
function namesLinkTarget(extra: Buffer): boolean {
  for (let at = 0; at + 4 <= extra.length;) {
    const length = extra.readUInt16LE(at + 2)
    if (extra.readUInt16LE(at) === 0x000d && length > 12) return true
    at += 4 + length
  }
  return false
}

/** The list of entries, each name and kind checked before anything is written. */
function readEntries(fd: number, fileSize: number, limits: ImportLimits): { entries: Entry[]; dataEnd: number } {
  const dir = findDirectory(fd, fileSize)
  if (dir.count > limits.files) refuse('too-many-files', `more than ${limits.files} files`)
  const list = readAt(fd, dir.offset, dir.size)
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const entries: Entry[] = []
  /** Collision key to the one spelling it may have, and what it is. */
  const seen = new Map<string, { rel: string; kind: 'file' | 'parent' | 'folder' }>()
  const claim = (rel: string, kind: 'file' | 'parent' | 'folder'): void => {
    const key = collisionKey(rel)
    const before = seen.get(key)
    // A folder may be implied by many files, but listed only once.
    const shared = before && before.rel === rel && before.kind !== 'file' && kind !== 'file' && !(before.kind === 'folder' && kind === 'folder')
    if (before && !shared) refuse('name-collision', `${bundleText(rel)} is the same name as another entry once case and Unicode form are ignored`)
    if (!before || kind === 'folder') seen.set(key, { rel, kind })
    if (seen.size > limits.files) refuse('too-many-files', `more than ${limits.files} files`)
  }
  let at = 0
  for (let i = 0; i < dir.count; i++) {
    if (at + 46 > list.length || list.readUInt32LE(at) !== ZIP.central) damaged('its list of files is broken')
    const nameEnd = at + 46 + list.readUInt16LE(at + 28)
    const extraEnd = nameEnd + list.readUInt16LE(at + 30)
    const next = extraEnd + list.readUInt16LE(at + 32)
    if (next > list.length) damaged('its list of files is broken')
    const rawName = list.subarray(at + 46, nameEnd)
    let name: string
    try { name = decoder.decode(rawName) } catch { return refuse('name', `${bundleText(rawName.toString('latin1'))}: a name that is not UTF-8`) }
    name = name.replaceAll('\\', '/').normalize('NFC')
    const folder = name.endsWith('/')
    const rel = folder ? name.slice(0, -1) : name
    const problem = Buffer.byteLength(rel) > MAX_PATH ? `a path longer than ${MAX_PATH} bytes` : relativePathProblem(rel, limits.depth)
    if (problem) refuse('name', `${bundleText(name)}: ${problem}`)

    const flags = list.readUInt16LE(at + 8), method = list.readUInt16LE(at + 10)
    const attributes = list.readUInt32LE(at + 38)
    const type = (attributes >>> 16) & 0xf000
    if (type === 0xa000) refuse('link', `${bundleText(rel)} is a link`)
    if (namesLinkTarget(list.subarray(nameEnd, extraEnd))) refuse('hard-link', `${bundleText(rel)} names another file as its content (a link)`)
    // Unix: a regular file, a folder, or nothing said. DOS: 0x08 is a volume
    // label, 0x10 a folder, 0x40 a device.
    if (type !== 0 && type !== (folder ? 0x4000 : 0x8000)) refuse('not-a-file', `${bundleText(rel)} is not a regular file or folder`)
    if ((attributes & 0x48) !== 0 || (!folder && (attributes & 0x10) !== 0)) refuse('not-a-file', `${bundleText(rel)} is not a regular file or folder`)
    // Encrypted, strongly encrypted, or a list with hidden values.
    if ((flags & 0x2041) !== 0) damaged(`${bundleText(rel)} is encrypted`)
    if (method !== 0 && method !== 8) damaged(`${bundleText(rel)} uses a compression RedLog does not read`)

    const parts = rel.split('/')
    for (let n = 1; n < parts.length; n++) claim(parts.slice(0, n).join('/'), 'parent')
    claim(rel, folder ? 'folder' : 'file')
    const e: Entry = { rel, rawName, folder, method, crc: list.readUInt32LE(at + 16), packed: list.readUInt32LE(at + 20), size: list.readUInt32LE(at + 24), offset: list.readUInt32LE(at + 42) }
    if (folder && (e.size !== 0 || e.packed > 2)) damaged(`${bundleText(rel)} is a folder with content`)
    entries.push(e)
    at = next
  }
  if (at !== list.length) damaged('its list of files is broken')
  return { entries, dataEnd: dir.offset }
}

/** Extract the `.redlog` file `src` into `dest`, which must not exist yet.
 *  `freeBytes` is the space on dest's volume, null when it cannot be read. */
export async function stageRedlogFile(src: string, dest: string, limits: ImportLimits, freeBytes: number | null): Promise<StagedBundle> {
  const before = fs.lstatSync(src, { throwIfNoEntry: false })
  if (!before?.isFile()) refuse(before?.isSymbolicLink() ? 'link' : 'not-a-file', 'the chosen bundle is not a file')
  const fd = fs.openSync(src, fs.constants.O_RDONLY | NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0))
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) refuse('not-a-file', 'the chosen bundle is not a file')
    const { entries, dataEnd } = readEntries(fd, st.size, limits)
    // What the file states it holds, for the space check only.
    const space = stagingSpaceProblem(entries.reduce((n, e) => n + e.size, 0), limits, freeBytes)
    if (space) refuse('no-space', space)
    fs.mkdirSync(dest, { mode: 0o700 })
    const files: string[] = []
    let bytes = 0
    for (const e of entries) {
      const target = path.join(dest, ...e.rel.split('/'))
      if (e.folder) { fs.mkdirSync(target, { recursive: true, mode: 0o700 }); continue }
      const named = bundleText(e.rel)
      if (e.offset + 30 > dataEnd) damaged(`${named} is out of place`)
      const local = readAt(fd, e.offset, 30)
      const start = e.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
      if (local.readUInt32LE(0) !== ZIP.local || start + e.packed > dataEnd) damaged(`${named} is out of place`)
      if (local.readUInt16LE(8) !== e.method || !readAt(fd, e.offset + 30, local.readUInt16LE(26)).equals(e.rawName)) damaged(`${named} is listed as something else`)
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      let out: number
      try { out = fs.openSync(target, 'wx', 0o600) } catch (error) {
        // Windows, for one, has no file named `a?b`.
        if (['ENOENT', 'EINVAL', 'ENAMETOOLONG'].includes(String((error as NodeJS.ErrnoException).code))) refuse('name', `${named}: this computer cannot hold a file of that name`)
        throw error
      }
      try {
        let size = 0, crc = 0
        const write = async (source: AsyncIterable<Buffer>): Promise<void> => {
          for await (const chunk of source) {
            size += chunk.length
            bytes += chunk.length
            if (bytes > limits.totalBytes) refuse('too-large', `the bundle holds more than ${limits.totalBytes} bytes`)
            if (size > e.packed * MAX_EXPANSION) refuse('expansion', `${named} grows more than ${MAX_EXPANSION} times when it is extracted`)
            if (bytes > st.size * MAX_EXPANSION) refuse('expansion', `the file grows more than ${MAX_EXPANSION} times when it is extracted`)
            if (size > e.size) damaged(`${named} is longer than listed`)
            crc = zlib.crc32(chunk, crc)
            for (let done = 0; done < chunk.length;) done += fs.writeSync(out, chunk, done)
          }
        }
        if (e.packed > 0) {
          const packed = chunksAt(fd, start, e.packed)
          // Kept apart: stopping the pipeline can answer with its own abort.
          let refusal: unknown
          const keep = (source: AsyncIterable<Buffer>): Promise<void> => write(source).catch((error) => { refusal = error; throw error })
          try {
            if (e.method === 0) await write(packed)
            else {
              const inflate = zlib.createInflateRaw()
              await pipeline(packed, inflate, keep)
              if (inflate.bytesWritten !== e.packed) damaged(`${named} has something after its content`)
            }
          } catch (error) {
            if (refusal instanceof ImportRefused) throw refusal
            // The last two: the content ended while packed bytes were left.
            if (/^(Z_|ERR_STREAM_PREMATURE_CLOSE$|ABORT_ERR$)/.test(String((error as NodeJS.ErrnoException).code))) damaged(`${named} cannot be decompressed`)
            throw error
          }
        }
        if (size !== e.size || crc !== e.crc) damaged(`${named} does not match its checksum`)
      } finally { fs.closeSync(out) }
      files.push(e.rel)
    }
    return { files, bytes }
  } finally { fs.closeSync(fd) }
}
