// C3.2(a) PR B2b: the content readers in a bundle view. Every file is found
// by a SHA-256 the verified manifest lists (#315 B3), a cast by the one
// `casts/<basename>` entry its row's path names, and the view opens as the
// one engagement its rows carry.

import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import Database from 'better-sqlite3'
import { ViewFiles, castBasenameOk } from '../src/core/bundle-import/resolver'
import { viewEngagement } from '../src/core/bundle-import/view-engagement'
import { inexactRows, withheldStubs, MAX_STUBS } from '../src/core/bundle-import/view-marks'
import { readCastSlice } from '../src/core/cast-slice'
import { prepareCastProjection, withCastProjection } from '../src/core/cast-content-source'

let openFiles: ViewFiles | null = null
vi.mock('../src/core/db/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/db/index')>()),
  viewFiles: () => openFiles,
}))
const { withVerifiedBody, withVerifiedSavedFile, NOT_IN_BUNDLE } = await import('../src/core/body-source')
const { readBody, readViewBody } = await import('../src/core/http-body-store')

const roots: string[] = []
afterEach(() => {
  openFiles = null
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true })
})
const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex')

/** A view folder whose manifest lists `files` (path → bytes), plus `extra`
 *  manifest entries written as given. */
function view(files: Record<string, Buffer>, extra: Array<Record<string, unknown>> = [], manifest: Record<string, unknown> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-view-content-'))
  roots.push(dir)
  fs.mkdirSync(path.join(dir, 'bundle'))
  const entries: Array<Record<string, unknown>> = []
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, 'bundle', ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, body)
    entries.push({ path: rel, sha256: sha(body), bytes: body.length })
  }
  fs.writeFileSync(path.join(dir, 'bundle', 'manifest.json'), JSON.stringify({ ...manifest, files: [...entries, ...extra] }))
  return dir
}

describe('a ref in a view is read by its SHA-256 among the listed files only', () => {
  const body = Buffer.from('HTTP/1.1 200 OK\r\n\r\nlisted body')
  const attachment = Buffer.from('listed attachment')

  it('withVerifiedBody reads the listed file by the ref\'s SHA-256, never by its file name', () => {
    openFiles = ViewFiles.open(view({ 'http-bodies/x.body': body }))
    const ref = { sha256: sha(body), size: body.length, file: '../../../etc/passwd', encoding: 'text' as const }
    expect(withVerifiedBody(ref, (s) => s.read(0, s.bytes).toString())).toBe(body.toString())
  })

  it.each([
    ['/etc/passwd'],
    ['../../x'],
    ['C:\\Windows\\win.ini'],
    ['an unlisted SHA-256'],
  ])('a body ref of %s: missing, not in this bundle', (label) => {
    const dir = view({ 'http-bodies/x.body': body })
    const unlisted = Buffer.from('on disk, not listed')
    fs.writeFileSync(path.join(dir, 'bundle', 'http-bodies', 'y.body'), unlisted)
    openFiles = ViewFiles.open(dir)
    const value = label === 'an unlisted SHA-256' ? sha(unlisted) : label
    const ref = { sha256: value, size: 10, file: value, encoding: 'text' as const }
    expect(() => withVerifiedBody(ref, () => 'read')).toThrow(NOT_IN_BUNDLE)
    expect(() => withVerifiedSavedFile({ field: 'artifact', file: value, sha256: value, size: 10 }, () => 'read')).toThrow(NOT_IN_BUNDLE)
  })

  it('a saved file needs the listed entry of exactly that SHA-256 and size; no prefix of another', () => {
    openFiles = ViewFiles.open(view({ 'artifacts/a.bin': attachment }))
    const ok = { field: 'ai_raw' as const, file: '/anything', sha256: sha(attachment), size: attachment.length }
    expect(withVerifiedSavedFile(ok, (s) => s.bytes)).toBe(attachment.length)
    expect(() => withVerifiedSavedFile({ ...ok, size: 4 }, () => 'read')).toThrow(NOT_IN_BUNDLE)
  })

  it('httpBody:read: the listed body by SHA-256 off the main thread, and never the live store', async () => {
    openFiles = ViewFiles.open(view({ 'http-bodies/x.body': body }))
    const ref = { sha256: sha(body), size: body.length, file: 'x.body', encoding: 'text' as const }
    const pending = readViewBody(openFiles!, ref, 1 << 20)
    expect(pending).toBeInstanceOf(Promise)
    expect(await pending).toBe(body.toString())
    expect(await readViewBody(openFiles!, { ...ref, sha256: '0'.repeat(64) }, 1 << 20)).toBeNull()
    expect(await readViewBody(openFiles!, ref, 4)).toBeNull()
    expect(readBody(ref)).toBeNull()
  })

  it('a listed file over 64 MiB: refused before anything is read', () => {
    const big = Buffer.from('small on disk')
    openFiles = ViewFiles.open(view({}, [{ path: 'artifacts/big.bin', sha256: sha(big), bytes: 64 * 1024 ** 2 + 1 }]))
    fs.mkdirSync(path.join(openFiles!.bundleDir, 'artifacts'), { recursive: true })
    fs.writeFileSync(path.join(openFiles!.bundleDir, 'artifacts', 'big.bin'), big)
    expect(() => withVerifiedSavedFile({ field: 'artifact', file: 'x', sha256: sha(big), size: 64 * 1024 ** 2 + 1 }, () => 'read')).toThrow(/Too large/)
  })

  it('after the open, the opened file must still be the entry\'s (same device and inode)', () => {
    const dir = view({ 'artifacts/a.bin': attachment })
    const files = ViewFiles.open(dir)!
    const entry = files.entry(sha(attachment))!
    const before = fs.statSync(entry.abs, { bigint: true })
    expect(files.confirm(entry, before)).toBe(true)
    fs.writeFileSync(`${entry.abs}.new`, attachment)
    fs.renameSync(`${entry.abs}.new`, entry.abs)
    expect(files.confirm(entry, before)).toBe(false)
  })

  it('a listed file changed after open: refused as it is read', async () => {
    const dir = view({ 'artifacts/a.bin': attachment })
    const files = ViewFiles.open(dir)!
    fs.writeFileSync(path.join(dir, 'bundle', 'artifacts', 'a.bin'), Buffer.from('listed attachmenT'))
    expect(await files.read(sha(attachment))).toBeNull()
  })

  it('hashes with fs.promises and WebCrypto, not on the main thread', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/core/bundle-import/resolver.ts'), 'utf8')
    expect(src).toContain('webcrypto.subtle.digest')
    expect(src).toContain('fs.promises.open')
    expect(src).not.toMatch(/createHash|readFileSync\((?!manifestPath)/)
  })
})

describe('a cast row finds its recording by basename, among exactly one listed entry', () => {
  const cast = Buffer.from('{"version":2,"width":80,"height":24,"timestamp":1}\n[0.1,"o","hi"]\n')
  const part = Buffer.from('[0.2,"o","more"]\n')

  it('the one casts/<basename> entry, from any directory the row names', async () => {
    const files = ViewFiles.open(view({ 'casts/s1.cast': cast }))!
    for (const p of ['/Users/op/.redlog/p/casts/s1.cast', 'C:\\Users\\op\\casts\\s1.cast', 's1.cast']) expect(files.cast(p)?.path).toBe('casts/s1.cast')
    const opened = await files.openCast('/elsewhere/s1.cast')
    expect(opened?.parts.map((p) => path.basename(p.file))).toEqual(['s1.cast'])
    await opened?.close()
  })

  it('two entries that share the basename: not in this bundle', async () => {
    const dir = view({ 'casts/s1.cast': cast }, [{ path: 'casts/s1.cast', sha256: sha(part), bytes: part.length }])
    const files = ViewFiles.open(dir)!
    expect(files.cast('/a/casts/s1.cast')).toBeNull()
    expect(await files.openCast('/b/casts/s1.cast')).toBeNull()
  })

  it('a cast only in a deeper folder is not casts/<basename>: not in this bundle', () => {
    expect(ViewFiles.open(view({ 'casts/sub/s1.cast': cast }))!.cast('/x/sub/s1.cast')).toBeNull()
  })

  it.each([
    ['a NUL', 's1\0.cast'],
    ['a colon', 'C:s1.cast'],
    ['..', '..'],
    ['dots inside', 's1..cast'],
    ['over 255 bytes', `${'é'.repeat(130)}.cast`],
    ['empty', ''],
  ])('a basename with %s: refused', (_label, base) => {
    expect(castBasenameOk(base)).toBe(false)
    expect(ViewFiles.open(view({ 'casts/s1.cast': cast }))!.cast(`/x/${base}`)).toBeNull()
  })

  it('the recording\'s parts: each a listed entry whose bytes match; one unlisted or changed refuses it', async () => {
    const dir = view({ 'casts/s1.cast': cast, 'casts/s1.part000002.cast': part })
    const opened = await ViewFiles.open(dir)!.openCast('s1.cast')
    expect(opened?.parts.map((p) => path.basename(p.file))).toEqual(['s1.cast', 's1.part000002.cast'])
    await opened?.close()
    fs.writeFileSync(path.join(dir, 'bundle', 'casts', 's1.part000003.cast'), part)
    expect(await ViewFiles.open(dir)!.openCast('s1.cast')).toBeNull()
    fs.rmSync(path.join(dir, 'bundle', 'casts', 's1.part000003.cast'))
    fs.appendFileSync(path.join(dir, 'bundle', 'casts', 's1.part000002.cast'), 'x')
    expect(await ViewFiles.open(dir)!.openCast('s1.cast')).toBeNull()
  })

  it('a part numbered with a gap: refused', async () => {
    expect(await ViewFiles.open(view({ 'casts/s1.cast': cast, 'casts/s1.part000003.cast': part }))!.openCast('s1.cast')).toBeNull()
  })

  it('the readers read the opened, checked handles, not whatever the path names later', async () => {
    const dir = view({ 'casts/s1.cast': cast })
    const opened = (await ViewFiles.open(dir)!.openCast('s1.cast'))!
    try {
      // Replaced after the check: a new file at the same path.
      const at = path.join(dir, 'bundle', 'casts', 's1.cast')
      fs.writeFileSync(`${at}.new`, '{"version":2,"width":80,"height":24,"timestamp":1}\n[0.1,"o","swapped"]\n')
      if (process.platform === 'win32') {
        // Windows refuses to replace a file another handle holds open, so the
        // swap cannot happen there: the refusal is the protection itself.
        let code: string | undefined
        try { fs.renameSync(`${at}.new`, at) } catch (e) { code = (e as NodeJS.ErrnoException).code }
        expect(code).toBe('EPERM')
      } else {
        fs.renameSync(`${at}.new`, at)
      }
      const slice = await readCastSlice(opened.parts[0].file, 0, Number.MAX_SAFE_INTEGER, undefined, opened.parts)
      expect(slice?.text).toBe('hi')
      // The projection refuses: the path no longer names the checked file.
      // (On Windows the path still names it, as the swap was refused.)
      if (process.platform !== 'win32') {
        await expect(prepareCastProjection(path.join(dir, 'bundle'), { ref: 'casts/s1.cast', off: 0, len: cast.length }, opened.parts)).rejects.toThrow(/replaced/)
      }
    } finally { await opened.close() }
  })

  it('a projection from the opened handles reads the recording text', async () => {
    const dir = view({ 'casts/s1.cast': cast })
    const opened = (await ViewFiles.open(dir)!.openCast('s1.cast'))!
    const range = { ref: 'casts/s1.cast', off: 0, len: cast.length }
    try { await prepareCastProjection(path.join(dir, 'bundle'), range, opened.parts) } finally { await opened.close() }
    expect(withCastProjection(path.join(dir, 'bundle'), range, (s) => s.read(0, s.bytes).toString())).toBe('hi')
  })
})

describe('a view opens as the one engagement its rows carry', () => {
  function project(events: Array<string | null>, logged: Array<string | null> = []): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-view-eng-'))
    roots.push(dir)
    const db = new Database(path.join(dir, 'timeline.db'))
    db.exec('CREATE TABLE events(id TEXT, engagement_id TEXT); CREATE TABLE events_logged(id TEXT, engagement_id TEXT)')
    events.forEach((e, i) => db.prepare('INSERT INTO events VALUES (?, ?)').run(`e${i}`, e))
    logged.forEach((e, i) => db.prepare('INSERT INTO events_logged VALUES (?, ?)').run(`l${i}`, e))
    db.close()
    return dir
  }

  it('one id across both tables, the one the manifest names: that id', () => {
    expect(viewEngagement(project(['eng-1', 'eng-1'], ['eng-1']), 'eng-1', 'view-x')).toEqual({ ok: true, engagementId: 'eng-1' })
  })

  it.each([
    ['two ids in events', ['eng-1', 'eng-2'], [], 'eng-1'],
    ['one in each table', ['eng-1'], ['eng-2'], 'eng-1'],
    ['rows that are not the manifest\'s', ['eng-2'], [], 'eng-1'],
    ['rows with no id while the manifest names one', [null], [], 'eng-1'],
    ['rows and no manifest id', ['eng-1'], [], null],
    ['a manifest id outside the allowed form', ['eng/1'], [], 'eng/1'],
    ['an id with ..', ['a..b'], [], 'a..b'],
    ['an id with a leading .', ['.eng'], [], '.eng'],
    ['an id with a leading :', [':eng'], [], ':eng'],
  ] as Array<[string, Array<string | null>, Array<string | null>, string | null]>)('%s: mixed-engagements', (_label, events, logged, named) => {
    expect(viewEngagement(project(events, logged), named, 'view-x')).toEqual({ ok: false, error: 'mixed-engagements' })
  })

  it('no rows at all: a view with no events, as the manifest\'s engagement or the view\'s own', () => {
    expect(viewEngagement(project([]), 'eng-1', 'view-x')).toEqual({ ok: true, engagementId: 'eng-1' })
    expect(viewEngagement(project([]), null, 'view-x')).toEqual({ ok: true, engagementId: 'view-x' })
  })
})

describe('the Feed and Timeline marks come from the view\'s own tables, sanitized', () => {
  function marks(): Database.Database {
    const db = new Database(':memory:')
    db.exec(`CREATE TABLE bundle_lines(file TEXT, line INTEGER, kind TEXT, row_id TEXT, keys TEXT, PRIMARY KEY (file, line));
      CREATE TABLE bundle_stubs(id TEXT, hash TEXT, prev_hash TEXT, withheld TEXT);
      CREATE TABLE bundle_inexact(file TEXT, line INTEGER, path TEXT, reason TEXT)`)
    const line = db.prepare('INSERT INTO bundle_lines VALUES (?, ?, ?, ?, ?)')
    line.run('events.jsonl', 1, 'row', 'r1', '[]')
    line.run('events.jsonl', 2, 'stub', 's1', '[]')
    line.run('events.jsonl', 3, 'row', 'r2', '[]')
    line.run('events_logged.jsonl', 1, 'row', 'g1', '[]')
    db.prepare('INSERT INTO bundle_stubs VALUES (?, ?, ?, ?)').run('s1', 'h', 'p', JSON.stringify('client \u202Erequest'))
    db.prepare('INSERT INTO bundle_inexact VALUES (?, ?, ?, ?)').run('events.jsonl', 3, '$.n', 'integer-beyond-2^53')
    db.prepare('INSERT INTO bundle_inexact VALUES (?, ?, ?, ?)').run('events_logged.jsonl', 1, '$.s', 'lone-surrogate')
    db.prepare('INSERT INTO bundle_inexact VALUES (?, ?, ?, ?)').run('events.jsonl', 1, '$.x', 'something-else')
    return db
  }

  it('each stub at its place in the chain, with the exporter\'s reason sanitized', () => {
    expect(withheldStubs(marks())).toEqual({ total: 1, stubs: [{ line: 2, id: 's1', after: 'r1', reason: 'client request' }] })
  })

  it('at most MAX_STUBS stubs are listed, and all of them are counted', () => {
    const db = marks()
    const line = db.prepare('INSERT INTO bundle_lines VALUES (?, ?, ?, ?, ?)')
    db.transaction(() => { for (let i = 0; i < MAX_STUBS + 5; i++) line.run('events.jsonl', 100 + i, 'stub', `x${i}`, '[]') })()
    const answer = withheldStubs(db)
    expect(answer.total).toBe(MAX_STUBS + 6)
    expect(answer.stubs).toHaveLength(MAX_STUBS)
    expect(answer.stubs[1]).toMatchObject({ id: 'x0', after: 'r2', reason: 'no reason given' })
  })

  it('the asked-for rows that hold a flagged value, with the two known reasons only', () => {
    expect(inexactRows(marks(), ['r1', 'r2', 'g1', 'nope', 7])).toEqual({ r2: ['integer-beyond-2^53'], g1: ['lone-surrogate'] })
    expect(inexactRows(marks(), 'r2')).toEqual({})
  })
})
