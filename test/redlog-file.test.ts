// C3.2, #315 "A single-file `.redlog` bundle": the writer (redlog-file.ts) and
// the import's extraction (bundle-import/archive.ts). The good cases are a real
// export the app wrote. The hostile ones are ZIP files built here entry by
// entry, one per rule; each refusal is asserted by its named reason and leaves
// no view behind.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { writeRedlogFile } from '../src/core/redlog-file'
import { importBundleFolder, importRedlogFile, ImportRefused } from '../src/core/bundle-import/import'
import { stageRedlogFile } from '../src/core/bundle-import/archive'
import { IMPORT_LIMITS, type ImportLimits } from '../src/core/bundle-import/limits'
import { verifyBundleDir } from '../src/core/bundle-verify'
import { requires } from './helpers/requires'
import { exportRealBundle, copyBundle, corpusFolder, removeCorpusFolders, editLine } from './helpers/bundle-corpus'

const describeDB = requires('better-sqlite3').ok ? describe : describe.skip

let root = ''
let bundle = ''
let views = ''
let projects = ''
let keysEnv: string | undefined

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-single-'))
  keysEnv = process.env.REDLOG_KEYS_DIR
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
  projects = path.join(root, 'projects')
  views = path.join(root, 'views')
  fs.mkdirSync(projects)
  if (requires('better-sqlite3').ok) bundle = exportRealBundle(path.join(root, 'src'), { loggedBody: 'kept body' }).bundle
}, 60_000)
afterEach(removeCorpusFolders)
afterAll(() => {
  if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR
  else process.env.REDLOG_KEYS_DIR = keysEnv
  fs.rmSync(root, { recursive: true, force: true })
})

/** Every file under `dir` with its SHA-256. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue
    const full = path.join(e.parentPath, e.name)
    out[path.relative(dir, full).replaceAll(path.sep, '/')] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
  }
  return out
}

function packed(dir: string): string {
  const out = path.join(corpusFolder(), 'bundle.redlog')
  writeRedlogFile(dir, out)
  return out
}

/** The list of entries as the format defines it, read without the code under test. */
function listed(file: string): { names: string[]; stamps: Set<number>; extra: number; comments: number; attributes: number; trailing: number } {
  const b = fs.readFileSync(file)
  const end = b.length - 22
  expect(b.readUInt32LE(end)).toBe(0x06054b50)
  const out = { names: [] as string[], stamps: new Set<number>(), extra: 0, comments: b.readUInt16LE(end + 20), attributes: 0, trailing: 0 }
  let at = b.readUInt32LE(end + 16)
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    expect(b.readUInt32LE(at)).toBe(0x02014b50)
    const name = b.readUInt16LE(at + 28), local = b.readUInt32LE(at + 42)
    out.names.push(b.toString('utf8', at + 46, at + 46 + name))
    out.stamps.add(b.readUInt32LE(at + 12)); out.stamps.add(b.readUInt32LE(local + 10))
    out.extra += b.readUInt16LE(at + 30) + b.readUInt16LE(local + 28)
    out.comments += b.readUInt16LE(at + 32)
    out.attributes |= b.readUInt32LE(at + 38)
    at += 46 + name + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32)
  }
  out.trailing = end - at
  return out
}

interface Part { name: string | Buffer; data?: Buffer; raw?: Buffer; method?: number; flags?: number; attributes?: number; extra?: Buffer; size?: number; crc?: number; offset?: number; localName?: string }

/** A ZIP file holding exactly `parts`, each field as asked. */
function zip(parts: Part[], opts: { zip64?: boolean; comment?: string } = {}): string {
  const body: Buffer[] = [], list: Buffer[] = []
  let pos = 0
  for (const p of parts) {
    const data = p.data ?? Buffer.alloc(0), method = p.method ?? 0
    const raw = p.raw ?? (method === 8 ? zlib.deflateRawSync(data) : data)
    const name = Buffer.from(p.name as string), localName = Buffer.from(p.localName ?? p.name as string), extra = p.extra ?? Buffer.alloc(0)
    const shared = Buffer.alloc(22)
    shared.writeUInt16LE(p.flags ?? 0x800, 0); shared.writeUInt16LE(method, 2); shared.writeUInt16LE(0x21, 6)
    shared.writeUInt32LE(p.crc ?? zlib.crc32(data), 8); shared.writeUInt32LE(raw.length, 12); shared.writeUInt32LE(p.size ?? data.length, 16)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); shared.copy(local, 6, 0, 20); local.writeUInt16LE(localName.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(0x031e, 4); central.writeUInt16LE(20, 6); shared.copy(central, 8, 0, 20)
    central.writeUInt16LE(name.length, 28); central.writeUInt16LE(extra.length, 30); central.writeUInt32LE(p.attributes ?? 0, 38); central.writeUInt32LE(p.offset ?? pos, 42)
    body.push(local, localName, raw); list.push(central, name, extra)
    pos += 30 + localName.length + raw.length
  }
  const directory = Buffer.concat(list), tail: Buffer[] = []
  if (opts.zip64) {
    const e = Buffer.alloc(76)
    e.writeUInt32LE(0x06064b50, 0); e.writeBigUInt64LE(44n, 4); e.writeBigUInt64LE(BigInt(parts.length), 24); e.writeBigUInt64LE(BigInt(parts.length), 32)
    e.writeBigUInt64LE(BigInt(directory.length), 40); e.writeBigUInt64LE(BigInt(pos), 48)
    e.writeUInt32LE(0x07064b50, 56); e.writeBigUInt64LE(BigInt(pos + directory.length), 64); e.writeUInt32LE(1, 72)
    tail.push(e)
  }
  const comment = Buffer.from(opts.comment ?? ''), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(opts.zip64 ? 0xffff : parts.length, 8); end.writeUInt16LE(opts.zip64 ? 0xffff : parts.length, 10)
  end.writeUInt32LE(opts.zip64 ? 0xffffffff : directory.length, 12); end.writeUInt32LE(opts.zip64 ? 0xffffffff : pos, 16); end.writeUInt16LE(comment.length, 20)
  const file = path.join(corpusFolder(), 'made.redlog')
  fs.writeFileSync(file, Buffer.concat([...body, directory, ...tail, end, comment]))
  return file
}

const importOf = (file: string, limits: Partial<ImportLimits> = {}, freeBytes?: () => number) =>
  importRedlogFile(file, views, { projectsRoot: projects, limits: { ...IMPORT_LIMITS, ...limits }, freeBytes })

/** The reason the import refuses `file` for, with no view or staging left. */
async function refusedFor(file: string, limits?: Partial<ImportLimits>, freeBytes?: () => number): Promise<string> {
  const before = fs.existsSync(views) ? fs.readdirSync(views).sort() : []
  let caught: unknown
  try { await importOf(file, limits, freeBytes) } catch (e) { caught = e }
  expect(caught, 'the import was not refused').toBeInstanceOf(ImportRefused)
  expect((caught as ImportRefused).stage).toBe('stage')
  expect((caught as ImportRefused).detail).not.toBe('')
  expect(fs.readdirSync(views).sort()).toEqual(before)
  return (caught as ImportRefused).reason
}
const file = (name: string | Buffer, more: Partial<Part> = {}): Part => ({ name, data: Buffer.from('x'), ...more })

describeDB('a real export in one file', () => {
  it('extracts to the folder it was made from, byte for byte, and both give the same verdict', async () => {
    const before = snapshot(bundle)
    const out = path.join(corpusFolder(), 'extracted')
    await stageRedlogFile(packed(bundle), out, IMPORT_LIMITS, null)
    expect(snapshot(out)).toEqual(before)
    expect(snapshot(bundle)).toEqual(before)
    expect(verifyBundleDir(out)).toEqual(verifyBundleDir(bundle))
  })

  it('holds the bundle\'s files and nothing else: one fixed time, no mode, extra field or comment', () => {
    const made = packed(bundle)
    const list = listed(made)
    expect(list.names).toEqual(Object.keys(snapshot(bundle)).sort())
    expect(list.names.some((n) => n.includes('/'))).toBe(true)
    expect([...list.stamps]).toEqual([0x0021 << 16])
    expect({ extra: list.extra, comments: list.comments, attributes: list.attributes, trailing: list.trailing }).toEqual({ extra: 0, comments: 0, attributes: 0, trailing: 0 })
    // The same folder gives the same bytes, wherever and whenever it is packed.
    expect(fs.readFileSync(packed(copyBundle(bundle))).equals(fs.readFileSync(made))).toBe(true)
  })

  it('imports as the same view as the folder', async () => {
    const one = await importOf(packed(bundle)), other = importBundleFolder(bundle, views, { projectsRoot: projects })
    expect(one.verdict.category).toBe('verified')
    const { id: _a, dir: oneDir, ...oneFacts } = one
    const { id: _b, dir: otherDir, ...otherFacts } = other
    expect(oneFacts).toEqual(otherFacts)
    expect(snapshot(path.join(oneDir, 'bundle'))).toEqual(snapshot(path.join(otherDir, 'bundle')))
    expect(fs.existsSync(path.join(oneDir, 'staging'))).toBe(false)
  })

  it('a changed bundle is refused by the verifier, as its folder is', async () => {
    const dir = copyBundle(bundle)
    editLine(dir, 'events.jsonl', 1, { text: fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n')[0].replace('nmap', 'nmaq') })
    await expect(importOf(packed(dir))).rejects.toMatchObject({ stage: 'verify', reason: 'verify-failed' })
  })
})

describe('the writer', () => {
  const folder = (files: Record<string, Buffer>): string => {
    const dir = path.join(corpusFolder(), 'bundle')
    for (const [name, data] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
      fs.writeFileSync(path.join(dir, name), data)
    }
    return dir
  }

  it('round-trips an empty file, one larger than a chunk, and one that compresses past the import\'s limit', async () => {
    const dir = folder({ empty: Buffer.alloc(0), 'a/random.bin': crypto.randomBytes(5 << 20), 'a/text.txt': Buffer.from('line of text\n'.repeat(500_000)), 'zeros.bin': Buffer.alloc(6 << 20) })
    const out = path.join(corpusFolder(), 'extracted')
    await stageRedlogFile(packed(dir), out, IMPORT_LIMITS, null)
    expect(snapshot(out)).toEqual(snapshot(dir))
  })

  it('writes nothing over the import\'s limits', () => {
    const dir = folder({ a: Buffer.from('12345'), b: Buffer.from('12345') }), out = path.join(corpusFolder(), 'x.redlog')
    expect(() => writeRedlogFile(dir, out, { ...IMPORT_LIMITS, totalBytes: 9 })).toThrow('single-file-too-large')
    expect(() => writeRedlogFile(dir, out, { ...IMPORT_LIMITS, files: 1 })).toThrow('single-file-too-large')
    expect(fs.existsSync(out)).toBe(false)
  })
})

describe('what the import refuses in a .redlog file', () => {
  const pkware = Buffer.concat([Buffer.from([0x0d, 0, 20, 0]), Buffer.alloc(12), Buffer.from('/etc/pwd')])
  it.each<[string, string, Part[]]>([
    ['a symbolic link', 'link', [file('a', { attributes: (0xa1ff << 16) >>> 0 })]],
    ['a hard link', 'hard-link', [file('a', { extra: pkware })]],
    ['a device', 'not-a-file', [file('a', { attributes: (0x21ff << 16) >>> 0 })]],
    ['a FIFO', 'not-a-file', [file('a', { attributes: (0x11ff << 16) >>> 0 })]],
    ['a folder that is listed as a file', 'not-a-file', [file('a', { attributes: 0x10 })]],
    ['an absolute path', 'name', [file('/etc/passwd')]],
    ['a drive letter', 'name', [file('C:/x')]],
    ['a parent folder', 'name', [file('a/../../x')]],
    ['a parent folder with backslashes', 'name', [file('a\\..\\..\\x')]],
    ['a Windows device name', 'name', [file('a/NUL.txt')]],
    ['a name that is not UTF-8', 'name', [file(Buffer.from([0x61, 0xff]))]],
    ['the same name twice', 'name-collision', [file('a'), file('a')]],
    ['names that differ in case', 'name-collision', [file('dir/a'), file('DIR/b')]],
    ['names that differ in Unicode form', 'name-collision', [file('\u00e9'), file('e\u0301')]],
    ['names that differ in the separator', 'name-collision', [file('a/b'), file('a\\b')]],
    ['a file that is also a folder', 'name-collision', [file('a'), file('a/b')]],
    ['content past the limit that states less', 'too-large', [file('a', { data: Buffer.from('abcdefgh'.repeat(40)), size: 1 })]],
    ['a file that grows too much', 'expansion', [file('a', { data: Buffer.alloc(1 << 20), method: 8 })]],
    ['content longer than it states', 'archive', [file('a', { data: Buffer.from('abc'), size: 1 })]],
    ['content that does not match its checksum', 'archive', [file('a', { crc: 1 })]],
    ['content that cannot be decompressed', 'archive', [file('a', { method: 8, raw: Buffer.from([0xff, 0xff]), size: 1 })]],
    ['a little left over after the compressed content', 'archive', [file('a', { method: 8, raw: Buffer.concat([zlib.deflateRawSync(Buffer.from('x')), Buffer.alloc(100, 7)]) })]],
    ['a lot left over after the compressed content', 'archive', [file('a', { method: 8, raw: Buffer.concat([zlib.deflateRawSync(Buffer.from('x')), Buffer.alloc(300_000, 7)]) })]],
    ['a path no system could hold', 'name', [file(Array.from({ length: 10 }, () => 'n'.repeat(200)).join('/'))]],
    ['an encrypted file', 'archive', [file('a', { flags: 0x801 })]],
    ['another compression', 'archive', [file('a', { method: 12 })]],
    ['a file listed under another name', 'archive', [file('a', { localName: 'b' })]],
    ['a file outside the archive', 'archive', [file('a', { offset: 0x7fffffff })]],
  ])('%s: %s', async (label, reason, parts) => {
    expect(await refusedFor(zip(parts), label.startsWith('content past') ? { totalBytes: 100 } : {})).toBe(reason)
  })

  it('a second entry cannot point at the bytes of the first', async () => {
    // Each stays under the limit for one entry; sharing the bytes would let
    // many of them grow without the file growing.
    const data = Buffer.concat([crypto.randomBytes(8 << 10), Buffer.alloc(1 << 20)]), raw = zlib.deflateRawSync(data)
    const first = file('a', { data, raw, method: 8 })
    expect(data.length / raw.length).toBeLessThan(200)
    await expect(stageRedlogFile(zip([first]), path.join(corpusFolder(), 'one'), IMPORT_LIMITS, null)).resolves.toMatchObject({ files: ['a'] })
    const bytes = fs.readFileSync(zip([first, file('b', { data, raw: Buffer.alloc(0), method: 8, localName: 'a' })]))
    const second = bytes.readUInt32LE(bytes.length - 6) + 47
    bytes.writeUInt32LE(raw.length, second + 20); bytes.writeUInt32LE(0, second + 42)
    const made = path.join(corpusFolder(), 'overlap.redlog')
    fs.writeFileSync(made, bytes)
    // Its local header names the first entry: read under one name only.
    expect(await refusedFor(made)).toBe('archive')
  })

  it('too many entries, folders they imply included, and too deep a path', async () => {
    expect(await refusedFor(zip([file('a'), file('b'), file('c')]), { files: 2 })).toBe('too-many-files')
    expect(await refusedFor(zip([file('a/b/c')]), { files: 2 })).toBe('too-many-files')
    expect(await refusedFor(zip([file('a/b/c')]), { depth: 1 })).toBe('name')
  })

  it('no room for the copy and the database', async () => {
    expect(await refusedFor(zip([file('a')]), {}, () => 1024)).toBe('no-space')
  })

  it('a file that is not an archive, one cut short, and a link to one', async () => {
    const dir = corpusFolder(), good = zip([file('a'), file('b')])
    const bytes = fs.readFileSync(good)
    for (const [name, content] of [['text', Buffer.from('not an archive, only some text')], ['empty', Buffer.alloc(0)], ['cut', bytes.subarray(0, bytes.length - 1)], ['headless', bytes.subarray(20)]] as const) {
      fs.writeFileSync(path.join(dir, name), content)
      expect(await refusedFor(path.join(dir, name)), name).toBe('archive')
    }
    if (process.platform !== 'win32') {
      fs.symlinkSync(good, path.join(dir, 'link.redlog'))
      expect(await refusedFor(path.join(dir, 'link.redlog'))).toBe('link')
    }
  })

  it('reads what other ZIP tools write: folder entries, a comment, a ZIP64 end record', async () => {
    const parts = [{ name: 'd/', attributes: ((0x41ed << 16) >>> 0) + 0x10 }, file('d/a', { method: 8, attributes: (0x81a4 << 16) >>> 0 })]
    for (const made of [zip(parts, { comment: 'packed again' }), zip(parts, { zip64: true })]) {
      const out = path.join(corpusFolder(), 'extracted')
      await stageRedlogFile(made, out, IMPORT_LIMITS, null)
      expect(Object.keys(snapshot(out))).toEqual(['d/a'])
    }
  })
})
