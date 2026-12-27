import path from 'node:path'
import { getProjectDir, viewFiles } from './db/index'
import { prepareCastProjection, withCastProjection } from './cast-content-source'
import { createHash } from 'node:crypto'
import { getReadonlyDB } from './db/index'
import { withVerifiedBody, withVerifiedSavedFile, savedFileRefs, withInlineBase64, ContentAccessError, NOT_IN_BUNDLE, type ByteSource } from './body-source'
import type { BodyRef } from './http-body-store'
import { findInSavedText, MAX_RESUME_BACK } from './content-find'
import { kindTagOf } from './kinds/tag'
import { parseScanOutput, SCAN_PREVIEW_MAX_READ, type ScanPreview } from './scan-preview'
import { ESCAPE_DECODED_BODY_FIELDS, mergedOutput } from './content-contract'
import type { ContentField, ContentDescriptor, ContentRef, ContentReadRequest, ContentFindRequest, ContentWindow, ContentFindResult, ContentResult } from './content-contract'
const FIELDS: Array<{
  field: ContentField
  path: string
  ref?: string
  encoding?: string
}> = [
  { field: 'event_data', path: '$' },
  { field: 'command', path: '$.command' }, { field: 'stdout', path: '$.stdout', ref: '$.stdout_ref' },
  { field: 'stderr', path: '$.stderr', ref: '$.stderr_ref' }, { field: 'full', path: '$.full' },
  { field: 'preview', path: '$.preview' },
  // The producer-side name for a capped tool/command output (codex hook,
  // OpenCode plugin, PowerShell transcript). Its own field, not an alias of
  // `preview`: the two are different things in one row and must not be
  // listed twice under one label.
  { field: 'output_preview', path: '$.output_preview' },
  { field: 'tool_input', path: '$.tool_input' }, { field: 'output', path: '$.output' },
  { field: 'artifact', path: '$.stored' }, { field: 'ai_raw', path: '$.snapshot_path' },
  ...(['request_body', 'response_body', 'ws_body', 'tcp_body', 'output_body'] as const).map(field => ({ field, path: `$.${field}.data`, ref: `$.${field}_ref`, encoding: `$.${field}.encoding` }))
]
const WINDOW = 65536, SCAN = 1024 * 1024
function result<T>(read: () => T): ContentResult<T> {
  try {
    return { ok: true, value: read() }
  }
  catch (error) {
    return { ok: false, status: error instanceof ContentAccessError ? error.status : 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}
function owner(projectId: string, eventId: string) {
  if (typeof projectId !== 'string' || !projectId || typeof eventId !== 'string' || !eventId)
    throw new ContentAccessError('denied', 'Content requires a project and Event')
  const db = getReadonlyDB()
  const rows = db.prepare(`SELECT rowid AS rowid,'events' AS tab,agent_type,subtype FROM events WHERE id=? AND engagement_id=?
  UNION ALL SELECT rowid,'events_logged' AS tab,agent_type,subtype FROM events_logged WHERE id=? AND engagement_id=?`).all(eventId, projectId, eventId, projectId) as Array<{
    rowid: number
    tab: string
    agent_type: string
    subtype: string
  }>
  if (rows.length !== 1)
    throw new ContentAccessError('denied', 'Content Event is unavailable in this project')
  return { db, ...rows[0] }
}
type Owner = ReturnType<typeof owner>
function probe(o: Owner, field: typeof FIELDS[number]) {
  return o.db.prepare(`SELECT json_type(data,?) AS kind,length(CAST(json_extract(data,?) AS BLOB)) AS bytes,
  json_extract(data,?) AS ref,json_extract(data,?) AS encoding,
  COALESCE(json_extract(data,?),json_extract(data,?)) AS truncated FROM ${o.tab} WHERE rowid=?`).get(field.path, field.path, field.ref ?? '$.nonexistent_content_ref', field.encoding ?? '$.nonexistent_encoding', `$.${field.field}_truncated`, `$.${field.field}.truncated`, o.rowid) as {
    kind: string | null
    bytes: number | null
    ref: string | null
    encoding: string | null
    truncated: number | null
  }
}
function withSource<T>(o: Owner, field: typeof FIELDS[number], use: (source: ByteSource, partial: boolean) => T): T {
  if (field.field === 'artifact' || field.field === 'ai_raw') {
    const row = o.db.prepare(`SELECT json_object('subtype',subtype,'stored',json_extract(data,'$.stored'),
      'sha256',json_extract(data,'$.sha256'),'size',json_extract(data,'$.size'),
      'snapshot_path',json_extract(data,'$.snapshot_path'),'cumulative_sha256',json_extract(data,'$.cumulative_sha256'),
      'cumulative_bytes',json_extract(data,'$.cumulative_bytes')) AS data FROM ${o.tab} WHERE rowid=?`).get(o.rowid) as {data:string}
    const ref = savedFileRefs({agentType:o.agent_type,data:JSON.parse(row.data)}).find(ref=>ref.field===field.field)
    if (!ref) throw new ContentAccessError('denied','This Event has no saved content reference')
    return withVerifiedSavedFile(ref, source=>use(source,false))
  }
  const p = probe(o, field)
  const range = castRange(o, field.field)
  if (!p.kind && !p.ref && range) {
    // In a bundle view the recording is the one `casts/<basename>` entry the
    // verified manifest lists (prepareEventContent checked its bytes).
    const files = viewFiles()
    if (files) {
      const entry = files.cast(range.ref)
      if (!entry) throw new ContentAccessError('missing', NOT_IN_BUNDLE)
      return withCastProjection(files.bundleDir, { ...range, ref: entry.path }, source => use(source, range.truncated))
    }
    return withCastProjection(getProjectDir(), range, source => use(source, range.truncated))
  }
  if (p.ref) {
    const ref = JSON.parse(p.ref) as BodyRef
    return withVerifiedBody(ref, source => use(source, ref.truncated === true || p.truncated === 1))
  }
  if (!p.kind || p.kind === 'null')
    throw new ContentAccessError('not-captured', 'This content was not captured')
  const literal = p.kind === 'true' || p.kind === 'false' ? Buffer.from(p.kind) : null
  const size = literal?.length ?? p.bytes ?? 0
  const read = (offset: number, length: number): Buffer => {
    if (length === 0)
      return Buffer.alloc(0)
    if (literal)
      return literal.subarray(offset, offset + length)
    const row = o.db.prepare(`SELECT substr(CAST(json_extract(data,?) AS BLOB),?,?) AS chunk FROM ${o.tab} WHERE rowid=?`).get(field.path, offset + 1, length, o.rowid) as {
      chunk: Buffer
    }
    return row.chunk
  }
  if (p.encoding === 'base64') {
    if (size > 16384) throw new ContentAccessError('unsupported','Large inline base64 must be stored as a body reference')
    return withInlineBase64(read(0,size).toString('utf8'),source=>use(source,p.truncated===1))
  }
  const hash = createHash('sha256')
  let text = true
  for (let off = 0; off < size; off += WINDOW) {
    const buf = read(off, Math.min(WINDOW, size - off))
    hash.update(buf)
    if (buf.includes(0))
      text = false
  }
  return use({ bytes: size, digest: hash.digest('hex'), format: !text ? 'binary' : ['object', 'array', 'true', 'false', 'integer', 'real'].includes(p.kind) ? 'json' : 'utf8', read }, p.truncated === 1 || field.field === 'preview' || field.field === 'output_preview')
}
function refOf(projectId: string, eventId: string, field: ContentField, source: ByteSource): ContentRef {
  const version = 'content1:' + createHash('sha256').update(JSON.stringify([projectId, eventId, field, source.digest, source.bytes, source.format])).digest('hex')
  return { projectId, eventId, field, version }
}
export function describeEventContent(projectId: string, eventId: string): ContentResult<ContentDescriptor[]> {
  return result(() => {
    const o = owner(projectId, eventId), descriptors: ContentDescriptor[] = []
    // A shell row that carries only `output_preview` (PowerShell transcript)
    // has its output in that field; a second "stdout: not captured" entry
    // beside it would say the opposite of the row.
    const outputPreviewField = FIELDS.find(field => field.field === 'output_preview')!
    const hasOutputPreview = probe(o, outputPreviewField).kind !== null
    const merged = isMergedRow(o)
    for (const field of FIELDS.filter(field => field.field !== 'event_data')) {
      const p = probe(o, field)
      // One merged terminal stream: there is no stderr to list, as for a cast.
      if (merged && field.field === 'stderr' && !p.kind && !p.ref) continue
      if (field.field === 'stderr' && !p.kind && !p.ref && castRange(o, 'stdout')) continue
      // #550: a command that produced more than the inline threshold has its
      // bytes in the terminal recording, not in `$.stdout`. Reporting that as
      // "not captured" told the operator the output was lost when it was the
      // one thing the row was sure about. The range is not served as text yet
      // (a cast is JSONL records, not a byte range that can be windowed), so
      // name it and point at the replay the timeline already offers.
      const castBytes = castRangeBytes(o, field.field)
      if (!p.kind && !p.ref && castBytes !== null) {
        const projected = result(() => withSource(o, field, (source, partial) => ({ field: field.field, status: 'available' as const, ref: refOf(projectId, eventId, field.field, source), bytes: source.bytes, format: source.format, capture: partial ? 'partial' as const : 'unknown' as const, storage: 'terminal-cast' as const })))
        if (projected.ok) { descriptors.push(projected.value); continue }
        if (projected.status !== 'cast-recording') { descriptors.push({ field: field.field, status: projected.status, ref: null, bytes: castBytes, format: 'utf8', capture: 'unknown', storage: 'terminal-cast' }); continue }
        descriptors.push({ field: field.field, status: 'cast-recording', ref: null, bytes: castBytes, format: 'utf8', capture: 'unknown' })
        continue
      }
      if (!p.kind && !p.ref && !(o.agent_type === 'shell' && o.subtype === 'command_end' && ['stdout', 'stderr'].includes(field.field)))
        continue
      if (!p.kind && !p.ref && field.field === 'stdout' && hasOutputPreview)
        continue
      const found = result(() => withSource(o, field, (source, partial) => ({ field: field.field, status: 'available' as const, ref: refOf(projectId, eventId, field.field, source), bytes: source.bytes, format: source.format, capture: partial ? 'partial' as const : 'unknown' as const })))
      const entry: ContentDescriptor = found.ok ? found.value : { field: field.field, status: found.status, ref: null, bytes: 0, format: 'utf8', capture: 'unknown' }
      descriptors.push(merged && field.field === 'stdout' ? { ...entry, merged: true } : entry)
    }
    if (descriptors.length === 0 && o.agent_type === 'agent') {
      const expected = ['user_message', 'assistant_message', 'thinking'].includes(o.subtype) ? 'full'
        : o.subtype === 'tool_result' ? 'output' : o.subtype === 'tool_call' ? 'tool_input' : null
      if (expected) descriptors.push({ field: expected, status: 'not-captured', ref: null, bytes: 0, format: 'utf8', capture: 'unknown' })
    }
    // Unknown providers remain readable after their adapter is disabled or
    // removed. The fallback uses the same project/version-bound byte service;
    // it never replaces a known field's missing or unreadable status.
    if (descriptors.length === 0) {
      const field = FIELDS.find(field => field.field === 'event_data')!
      descriptors.push(withSource(o, field, (source, partial) => ({ field: field.field,
        status: 'available', ref: refOf(projectId, eventId, field.field, source),
        bytes: source.bytes, format: source.format, capture: partial ? 'partial' : 'unknown' })))
    }
    return descriptors
  })
}

/** A row the producer marked as one merged terminal stream. Only a shell
 *  command row carries the marker beside `stdout` (`redlog-session` writes it on
 *  `session_start`, which has no output fields). */
function isMergedRow(o: Owner): boolean {
  const row = o.db.prepare(`SELECT json_extract(data,'$.stdout_stderr') AS marker FROM ${o.tab} WHERE rowid=?`).get(o.rowid) as { marker: string | null }
  return mergedOutput({ stdout_stderr: row.marker })
}

/** Bytes this row recorded into the terminal cast for `field`, or null when
 *  there is no cast slice. The built-in terminal writes `io: {stream:'cast',
 *  ref, off, len}` instead of inlining stdout. */
function castRange(o: Owner, field: string): { ref: string; off: number; len: number; truncated: boolean } | null {
  if (field !== 'stdout') return null
  const row = o.db.prepare(`SELECT json_extract(data,'$.io') AS io, json_extract(data,'$.completeness') AS completeness FROM ${o.tab} WHERE rowid=?`).get(o.rowid) as { io: string | null; completeness: string | null }
  const io = row.io ? JSON.parse(row.io) : null
  if (io?.stream !== 'cast' || typeof io.ref !== 'string') return null
  return { ref: io.ref, off: io.off, len: io.len, truncated: io.truncated === true || ['partial', 'truncated', 'interrupted'].includes(row.completeness ?? '') }
}
function castRangeBytes(o: Owner, field: string): number | null {
  const range = castRange(o, field)
  return range && Number.isSafeInteger(range.len) && range.len >= 0 ? range.len : null
}
/** Prepare once through the async IPC path, then reuse the common byte-window API. */
export async function prepareEventContent(projectId: string, eventId: string): Promise<ContentResult<void>> {
  try {
    const o = owner(projectId, eventId)
    const range = castRange(o, 'stdout')
    const inline = probe(o, FIELDS.find(field => field.field === 'stdout')!)
    if (range && Number.isSafeInteger(range.off) && Number.isSafeInteger(range.len) && !inline.kind && !inline.ref) {
      const files = viewFiles()
      if (files) {
        // The cast and each of its parts: listed entries, opened and checked,
        // and read through those handles only.
        const cast = await files.openCast(range.ref)
        if (!cast) throw new ContentAccessError('missing', NOT_IN_BUNDLE)
        try { await prepareCastProjection(files.bundleDir, { ...range, ref: `casts/${path.basename(cast.parts[0].file)}` }, cast.parts) }
        finally { await cast.close() }
      } else await prepareCastProjection(getProjectDir(), range)
    }
    return { ok: true, value: undefined }
  } catch (error) {
    return { ok: false, status: error instanceof ContentAccessError ? error.status : 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}
function access<T>(ref: ContentRef, use: (source: ByteSource) => T): ContentResult<T> {
  return result(() => {
    const field = FIELDS.find(f => f.field === ref?.field)
    if (!field || typeof ref.version !== 'string')
      throw new ContentAccessError('denied', 'Unknown content field')
    return withSource(owner(ref.projectId, ref.eventId), field, source => {
      if (refOf(ref.projectId, ref.eventId, ref.field, source).version !== ref.version)
        throw new ContentAccessError('changed', 'Content version changed; reopen the source')
      return use(source)
    })
  })
}
function position(ref: ContentRef, cursor: {
  version: string
  offset: number
} | undefined, offset = 0): number {
  if (cursor && cursor.version !== ref.version)
    throw new ContentAccessError('changed', 'Content cursor belongs to another version')
  const n = cursor?.offset ?? offset
  if (!Number.isSafeInteger(n) || n < 0)
    throw new ContentAccessError('failed', 'Invalid content offset')
  return n
}
export function readEventContent(request: ContentReadRequest): ContentResult<ContentWindow> {
  return access(request.ref, source => {
    const offset = position(request.ref, request.cursor, request.offset), limit = request.limit ?? WINDOW
    if (!Number.isSafeInteger(limit) || limit < 4 || limit > WINDOW || offset > source.bytes || request.cursor && request.offset != null)
      throw new ContentAccessError('failed', 'Invalid content window')
    let start = offset, end = Math.min(source.bytes, offset + limit), buf: Buffer
    if (source.format === 'binary')
      buf = source.read(start, end - start)
    else {
      const base = Math.max(0, offset - 3), raw = source.read(base, Math.min(source.bytes - base, limit + 6))
      let a = offset - base, b = Math.min(raw.length, offset - base + limit)
      while (a > 0 && (raw[a] & 0xc0) === 0x80)
        a--
      while (b > a && b < raw.length && (raw[b] & 0xc0) === 0x80)
        b--
      start = base + a
      end = base + b
      buf = raw.subarray(a, b)
    }
    return { offset: start, end, total: source.bytes, text: buf.toString(source.format === 'binary' ? 'base64' : 'utf8'), format: source.format, hasMore: end < source.bytes, nextCursor: end < source.bytes ? { version: request.ref.version, offset: end } : null }
  })
}
export function findEventContent(request: ContentFindRequest): ContentResult<ContentFindResult> {
  return access(request.ref, source => {
    if (source.format === 'binary')
      throw new ContentAccessError('unsupported', 'Binary content does not support text search')
    const needle = Buffer.from(request.needle, 'utf8'), offset = position(request.ref, request.cursor)
    if (!needle.length || needle.length > 4096 || offset > source.bytes)
      throw new ContentAccessError('failed', 'Invalid content search')
    // The digest names the matching too (content-find.ts), so a cursor issued
    // when a match was the needle's bytes alone is not continued as this one.
    const query = createHash('sha256').update('find-decoded\0').update(needle).digest('hex')
    if (request.cursor && request.cursor.query !== query)
      throw new ContentAccessError('changed', 'Content search cursor belongs to another query')
    const from = request.cursor ? request.cursor.from : offset
    if (!Number.isSafeInteger(from) || from > offset || offset - from > MAX_RESUME_BACK)
      throw new ContentAccessError('failed', 'Invalid content search cursor')
    const decode = (ESCAPE_DECODED_BODY_FIELDS as readonly string[]).includes(request.ref.field)
    const scan = findInSavedText(source.read, source.bytes, request.needle, { offset, from }, SCAN, decode, WINDOW)
    const next = scan.next, more = next.offset < source.bytes
    return { match: scan.match, searchedThrough: next.offset, total: source.bytes, hasMore: more, nextCursor: more ? { version: request.ref.version, offset: next.offset, from: next.from, query } : null }
  })
}

/** Clipboard transfer is bounded; larger versions remain available as files. */
export function readContentForClipboard(ref: ContentRef): ContentResult<{text:string;bytes:number}> {
  return access(ref,source=>{
    if(source.format==='binary')throw new ContentAccessError('unsupported','Binary content is available as a file')
    if(source.bytes>1024*1024)throw new ContentAccessError('unsupported','clipboard-limit')
    return {text:new TextDecoder('utf-8',{fatal:true}).decode(source.read(0,source.bytes)),bytes:source.bytes}
  })
}

/** Validate and hash a small exact byte range; never persist raw excerpts by default. */
export function createContentAnchor(request: import('./content-contract').ContentAnchorRequest): ContentResult<import('./content-contract').ContentAnchor> {
  return access(request?.ref, source=>{
    const {start,end}=request
    if(source.format==='binary')throw new ContentAccessError('unsupported','Binary selection has no text coordinate map')
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>source.bytes||end-start>16384)throw new ContentAccessError('failed','Selection must be an exact range of at most 16 KiB')
    const bytes=source.read(start,end-start)
    try{new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{throw new ContentAccessError('unsupported','Selection splits a UTF-8 codepoint')}
    const {projectId,eventId,field,version}=request.ref
    return {v:1,coordinate:'utf8-bytes',ref:{projectId,eventId,field,version},start,end,sha256:createHash('sha256').update(bytes).digest('hex')}
  })
}

export function resolveContentAnchor(anchor: import('./content-contract').ContentAnchor): ContentResult<{text:string;offset:number}> {
  if(anchor?.v!==1||anchor.coordinate!=='utf8-bytes'||typeof anchor.sha256!=='string')return {ok:false,status:'unsupported',message:'Unsupported evidence coordinate'}
  const verified=createContentAnchor(anchor)
  if(!verified.ok)return verified
  if(verified.value.sha256!==anchor.sha256)return {ok:false,status:'changed',message:'Evidence fragment digest does not match'}
  return access(anchor.ref,source=>({text:new TextDecoder('utf-8',{fatal:true}).decode(source.read(anchor.start,anchor.end-anchor.start)),offset:anchor.start}))
}

/** A fact preview of an attached Nmap, ffuf or nuclei output file (#176), read
 *  from the verified saved copy. Null when the file is not one of those. The
 *  preview is derived for display and never stored. */
export function previewSavedScan(projectId: string, eventId: string): ContentResult<ScanPreview | null> {
  return result(() => {
    const o = owner(projectId, eventId)
    if (kindTagOf(o.agent_type, { subtype: o.subtype }) !== 'file_transfer:artifact_added')
      throw new ContentAccessError('unsupported', 'Only an attached file has a scan preview')
    return withSource(o, FIELDS.find(field => field.field === 'artifact')!, source => {
      if (source.format === 'binary') return null
      const n = Math.min(source.bytes, SCAN_PREVIEW_MAX_READ), decoder = new TextDecoder('utf-8')
      let text = ''
      for (let off = 0; off < n; off += SCAN) text += decoder.decode(source.read(off, Math.min(SCAN, n - off)), { stream: true })
      if (n === source.bytes) text += decoder.decode()
      return parseScanOutput(text, n, source.bytes)
    })
  })
}
