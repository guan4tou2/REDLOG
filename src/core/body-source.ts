import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { getProjectDir, viewFiles } from './db/index'
import { VIEW_READ_MAX_BYTES, type ViewFiles } from './bundle-import/resolver'
import type { BodyRef } from './http-body-store'
import type { ContentUnavailable } from './content-contract'
export class ContentAccessError extends Error {
  constructor(public status: ContentUnavailable, message: string) { super(message); }
}
export interface ByteSource {
  bytes: number
  availableBytes?: number
  digest: string
  format: 'utf8' | 'json' | 'binary'
  read: (offset: number, length: number) => Buffer
}
export interface SavedFileRef {
  field: 'artifact' | 'ai_raw'
  file: string
  sha256: string
  size: number
  pending?: boolean
}
/** References recorded by RedLog, never vendor paths or file-watcher notices. */
export function savedFileRefs(event: { agentType?: string; data: Record<string, unknown> }): SavedFileRef[] {
  const d = event.data
  if (event.agentType === 'file_transfer' && d.subtype === 'artifact_added' && typeof d.stored === 'string')
    return [{field:'artifact',file:d.stored,sha256:typeof d.sha256==='string'?d.sha256:'',size:typeof d.size==='number'?d.size:-1}]
  if (event.agentType === 'agent' && d.subtype === 'transcript_snapshot' && typeof d.snapshot_path === 'string')
    return [{field:'ai_raw',file:d.snapshot_path,sha256:typeof d.cumulative_sha256==='string'?d.cumulative_sha256:'',size:typeof d.cumulative_bytes==='number'?d.cumulative_bytes:-1}]
  if (event.agentType === 'agent' && d.subtype === 'transcript_capture_started' && typeof d.sidecar_file === 'string')
    return [{field:'ai_raw',file:path.join('agent-transcripts',d.sidecar_file),sha256:'',size:0,pending:true}]
  return []
}
const verified = new Map<string, {
  signature: string
  format: 'utf8' | 'binary'
}>()
const signature = (s: fs.BigIntStats): string => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
export function withInlineBase64<T>(encoded:string,use:(source:ByteSource)=>T):T {
  if(Buffer.byteLength(encoded)>16384)throw new ContentAccessError('unsupported','Large inline base64 must be stored as a body reference')
  const bytes=Buffer.from(encoded,'base64')
  let text=!bytes.includes(0)
  try{new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{text=false}
  return use({bytes:bytes.length,digest:createHash('sha256').update(bytes).digest('hex'),format:text?'utf8':'binary',read:(offset,length)=>bytes.subarray(offset,offset+length)})
}
/** Fixed, content-addressed sidecars only. Never follow an Event-supplied link
* outside its body store, and never let cached text stand in for changed bytes. */
export function withVerifiedBody<T>(ref: BodyRef, use: (source: ByteSource) => T, dir?: string): T {
  const files = viewFiles()
  if (files) return withViewFile(files, ref?.sha256, null, use)
  const projectDir = dir ?? getProjectDir()
  if (!ref || !/^[a-f0-9]{64}$/.test(ref.sha256) || ref.file !== ref.sha256 + '.body' || !Number.isSafeInteger(ref.size) || ref.size < 0)
    throw new ContentAccessError('denied', 'Invalid stored body reference')
  return withVerifiedFile(path.join(projectDir, 'http-bodies', ref.file), ref, false, use)
}

export function withVerifiedSavedFile<T>(ref: SavedFileRef, use: (source: ByteSource) => T, dir?: string): T {
  if(ref.pending)throw new ContentAccessError('not-captured','A confirmed saved prefix is not available yet')
  const files = viewFiles()
  // A transcript's row names the hash of a confirmed prefix: in a view only a
  // listed file of exactly that hash and size is read, never a prefix of another.
  if (files) return withViewFile(files, ref.sha256, ref.size, use)
  const projectDir = dir ?? getProjectDir()
  const folder = ref.field === 'artifact' ? 'artifacts' : 'agent-transcripts'
  const file = path.resolve(projectDir, ref.file), directory = path.resolve(projectDir, folder)
  if (typeof ref.file !== 'string' || path.dirname(file) !== directory || !/^[a-f0-9]{64}$/.test(ref.sha256)
    || !Number.isSafeInteger(ref.size) || ref.size < 0)
    throw new ContentAccessError('denied', 'Invalid saved evidence reference')
  return withVerifiedFile(file, ref, ref.field === 'ai_raw', use)
}

/** In a bundle view (#315 B3): the listed file with this SHA-256 (and, when
 *  given, this size), read and checked as a live sidecar is; the row's own
 *  file name or path is never used. */
function withViewFile<T>(files: ViewFiles, sha256: unknown, size: number | null, use: (source: ByteSource) => T): T {
  const entry = files.entry(sha256)
  if (!entry || (size !== null && entry.bytes !== size)) throw new ContentAccessError('missing', NOT_IN_BUNDLE)
  // The same bound as the view's other reads; the import's own limit is its 2 GiB total.
  if (entry.bytes > VIEW_READ_MAX_BYTES) throw new ContentAccessError('unsupported', 'Too large to read in a view')
  // After the open: the walk still holds and the open file is the entry's.
  return withVerifiedFile(entry.abs, { sha256: entry.sha256, size: entry.bytes }, false, use, (opened) => files.confirm(entry, opened))
}
/** What a view answers for a ref its manifest does not list. */
export const NOT_IN_BUNDLE = 'Not in this bundle'

function withVerifiedFile<T>(file: string, ref: {sha256:string;size:number}, prefix: boolean, use: (source: ByteSource) => T,
  confirm?: (opened: fs.BigIntStats) => boolean): T {
  let fd: number | undefined
  try {
    const directory = fs.lstatSync(path.dirname(file), { bigint: true })
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new ContentAccessError('denied', 'Stored body directory is not a regular directory')
    const named = fs.lstatSync(file, { bigint: true })
    if (!named.isFile() || named.isSymbolicLink())
      throw new ContentAccessError('denied', 'Stored body is not a regular file')
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    const before = fs.fstatSync(fd, { bigint: true }), sig = signature(before)
    if (confirm && !confirm(before)) throw new ContentAccessError('denied', 'Stored body is not the listed file')
    if (sig !== signature(named) || (prefix ? before.size < BigInt(ref.size) : before.size !== BigInt(ref.size)))
      throw new ContentAccessError('changed', 'Stored body was replaced or resized')
    const read = (offset: number, length: number): Buffer => {
      const buf = Buffer.alloc(Math.min(length, ref.size - offset))
      const n = fs.readSync(fd!, buf, 0, buf.length, offset)
      if (n !== buf.length)
        throw new ContentAccessError('changed', 'Stored body ended before its confirmed boundary')
      return buf
    }
    const cacheKey = `${file}:${ref.sha256}:${ref.size}`
    let cached = verified.get(cacheKey)
    if (cached?.signature !== sig) {
      const hash = createHash('sha256'), decoder = new TextDecoder('utf-8', { fatal: true })
      let text = true
      for (let offset = 0; offset < ref.size; offset += 65536) {
        const buf = read(offset, Math.min(65536, ref.size - offset))
        hash.update(buf)
        if (text) {
          try {
            if (buf.includes(0))
              text = false
            else
              decoder.decode(buf, { stream: true })
          }
          catch {
            text = false
          }
        }
      }
      if (text) {
        try {
          decoder.decode()
        }
        catch {
          text = false
        }
      }
      if (hash.digest('hex') !== ref.sha256 || signature(fs.fstatSync(fd, { bigint: true })) !== sig)
        throw new ContentAccessError('changed', 'Stored body no longer matches its recorded hash')
      cached = { signature: sig, format: text ? 'utf8' : 'binary' }
      if (verified.size >= 64)
        verified.delete(verified.keys().next().value!)
      verified.set(cacheKey, cached)
    }
    const result = use({ bytes: ref.size, availableBytes:Number(before.size), digest: ref.sha256, format: cached.format, read })
    const currentDirectory = fs.lstatSync(path.dirname(file), { bigint: true })
    if (currentDirectory.isSymbolicLink() || !currentDirectory.isDirectory() || currentDirectory.dev !== directory.dev || currentDirectory.ino !== directory.ino) throw new ContentAccessError('denied', 'Stored body directory changed while reading')
    if (signature(fs.fstatSync(fd, { bigint: true })) !== sig || signature(fs.lstatSync(file, { bigint: true })) !== sig)
      throw new ContentAccessError('changed', 'Stored body changed while reading')
    return result
  }
  catch (error) {
    if (error instanceof ContentAccessError)
      throw error
    const code = (error as NodeJS.ErrnoException).code
    throw new ContentAccessError(code === 'ENOENT' ? 'missing' : code === 'EACCES' || code === 'EPERM' || code === 'ELOOP' ? 'denied' : 'failed', error instanceof Error ? error.message : String(error))
  }
  finally {
    if (fd !== undefined)
      fs.closeSync(fd)
  }
}
