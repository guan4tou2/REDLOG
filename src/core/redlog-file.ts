// C3.2, #315 "A single-file `.redlog` bundle": an exported bundle folder in
// one ZIP file. Nothing is added to the bundle and nothing in it is changed:
// an entry is a file of the folder under its relative path, and both verifiers
// run on the extracted folder. The import side is bundle-import/archive.ts.
//
// The file says nothing the bundle does not: every entry carries the same
// fixed time, no mode, no owner, no comment and no extra field.

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { compareCodeUnits } from './code-unit-order'
import { IMPORT_LIMITS, type ImportLimits } from './bundle-import/limits'

/** The most an import lets an entry, or the whole file, grow (#315). */
export const MAX_EXPANSION = 200
/** An entry that compresses better than this is stored as it is, so that the
 *  import's limit never refuses a file RedLog wrote. */
const STORE_ABOVE = MAX_EXPANSION / 2

export const ZIP = Object.freeze({
  local: 0x04034b50, central: 0x02014b50, end: 0x06054b50, end64: 0x06064b50, locator64: 0x07064b50,
  /** 1980-01-01 00:00, the earliest time the format can hold. */
  date: 0x0021, time: 0,
  /** Names are UTF-8. */
  utf8: 0x0800
})

const CHUNK = 4 << 20

interface Entry { name: Buffer; method: 0 | 8; crc: number; packed: number; size: number; offset: number }

/** Every file under `dir`, as relative paths with forward slashes, sorted. */
function filesOf(dir: string, limits: ImportLimits): string[] {
  const files: string[] = []
  let count = 0, bytes = 0
  const walk = (rel: string): void => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name
      // The import refuses a bundle over these limits, so none is written.
      if (++count > limits.files) throw new Error('single-file-too-large')
      if (entry.isDirectory()) { walk(child); continue }
      if (!entry.isFile()) throw new Error('bundle holds something that is not a file')
      bytes += fs.statSync(path.join(dir, child)).size
      if (bytes > limits.totalBytes) throw new Error('single-file-too-large')
      files.push(child)
    }
  }
  walk('')
  return files.sort(compareCodeUnits)
}

function header(e: Entry, central: boolean): Buffer {
  const b = Buffer.alloc(central ? 46 : 30)
  let at = b.writeUInt32LE(central ? ZIP.central : ZIP.local, 0)
  if (central) at = b.writeUInt16LE(20, at)
  at = b.writeUInt16LE(20, at)
  at = b.writeUInt16LE(ZIP.utf8, at)
  at = b.writeUInt16LE(e.method, at)
  at = b.writeUInt16LE(ZIP.time, at)
  at = b.writeUInt16LE(ZIP.date, at)
  at = b.writeUInt32LE(e.crc, at)
  at = b.writeUInt32LE(e.packed, at)
  at = b.writeUInt32LE(e.size, at)
  b.writeUInt16LE(e.name.length, at)
  if (central) b.writeUInt32LE(e.offset, 42)
  return Buffer.concat([b, e.name])
}

/** Write the bundle folder `dir` as the new file `out`. A ZIP64 end record is
 *  added only for more than 65,534 entries; the size limit keeps every other
 *  field within ZIP's own. */
export function writeRedlogFile(dir: string, out: string, limits: ImportLimits = IMPORT_LIMITS): void {
  const files = filesOf(dir, limits)
  const fd = fs.openSync(out, 'wx', 0o600)
  try {
    let pos = 0
    const write = (b: Buffer): void => {
      for (let done = 0; done < b.length;) done += fs.writeSync(fd, b, done, b.length - done, pos + done)
      pos += b.length
    }
    const buffer = Buffer.allocUnsafe(CHUNK)
    /** The entry's content at the current position, in bounded memory: each
     *  chunk ends on a flush, so the chunks join into one deflate stream. */
    const content = (src: number, e: Entry): void => {
      const start = pos
      e.crc = 0; e.size = 0
      for (let at = 0, n: number; (n = fs.readSync(src, buffer, 0, CHUNK, at)) > 0; at += n) {
        const chunk = buffer.subarray(0, n)
        e.crc = zlib.crc32(chunk, e.crc)
        e.size += n
        write(e.method === 0 ? chunk : zlib.deflateRawSync(chunk, { finishFlush: zlib.constants.Z_SYNC_FLUSH }))
      }
      if (e.method === 8) write(zlib.deflateRawSync(Buffer.alloc(0)))
      e.packed = pos - start
    }
    const entries: Entry[] = []
    for (const rel of files) {
      const e: Entry = { name: Buffer.from(rel), method: 8, crc: 0, packed: 0, size: 0, offset: pos }
      const src = fs.openSync(path.join(dir, rel), 'r')
      try {
        write(header(e, false))
        const start = pos
        content(src, e)
        if (e.packed >= e.size || e.size > e.packed * STORE_ABOVE) {
          fs.ftruncateSync(fd, start)
          pos = start
          e.method = 0
          content(src, e)
        }
      } finally { fs.closeSync(src) }
      const end = pos
      pos = e.offset
      write(header(e, false))
      pos = end
      entries.push(e)
    }
    const start = pos
    for (const e of entries) write(header(e, true))
    const size = pos - start
    const many = entries.length >= 0xffff
    if (many) {
      const end64 = Buffer.alloc(56 + 20)
      end64.writeUInt32LE(ZIP.end64, 0)
      end64.writeBigUInt64LE(44n, 4)
      end64.writeUInt16LE(45, 12)
      end64.writeUInt16LE(45, 14)
      end64.writeBigUInt64LE(BigInt(entries.length), 24)
      end64.writeBigUInt64LE(BigInt(entries.length), 32)
      end64.writeBigUInt64LE(BigInt(size), 40)
      end64.writeBigUInt64LE(BigInt(start), 48)
      end64.writeUInt32LE(ZIP.locator64, 56)
      end64.writeBigUInt64LE(BigInt(pos), 64)
      end64.writeUInt32LE(1, 72)
      write(end64)
    }
    const end = Buffer.alloc(22)
    end.writeUInt32LE(ZIP.end, 0)
    end.writeUInt16LE(many ? 0xffff : entries.length, 8)
    end.writeUInt16LE(many ? 0xffff : entries.length, 10)
    end.writeUInt32LE(size, 12)
    end.writeUInt32LE(start, 16)
    write(end)
  } finally { fs.closeSync(fd) }
}
