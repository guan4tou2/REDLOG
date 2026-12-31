// C3.2(a), issue #315 revision 3: importing a bundle as a read-only view, PR A
// (core, no UI). A bundle is hostile input. Every case here is a real export
// the app wrote, changed in one way (test/helpers/bundle-corpus.ts), and each
// refusal is asserted by its named stage and reason.
//
// Keys are generated at run time into a temporary directory; nothing here is a
// real credential.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { importBundleFolder, sweepUnfinishedViews, VIEW_COMPLETE, ImportRefused } from '../src/core/bundle-import/import'
import { IMPORT_LIMITS, type ImportLimits } from '../src/core/bundle-import/limits'
import { ViewFiles } from '../src/core/bundle-import/resolver'
import { readViewSummary, type ViewSummary } from '../src/core/bundle-import/view-summary'
import { keyFingerprint } from '../src/core/signer-keys'
import { bundleText } from '../src/core/bundle-import/sanitize'
import { componentProblem, relativePathProblem, collisionKey } from '../src/core/bundle-import/names'
import { jsonDepth } from '../src/core/bundle-import/build'
import { ARCHIVE_MARKER } from '../src/core/project-archive-marker'
import { initDB, closeDB } from '../src/core/db/index'
import { requires } from './helpers/requires'
import { exportRealBundle, copyBundle, corpusFolder, removeCorpusFolders, editManifest, editLine } from './helpers/bundle-corpus'

const sqlite = requires('better-sqlite3')
const describeDB = sqlite.ok ? describe : describe.skip
const POSIX = process.platform !== 'win32'

let root = ''
let bundle = ''
let markerId = ''
let views = ''
let projects = ''
let keysEnv: string | undefined

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-import-'))
  keysEnv = process.env.REDLOG_KEYS_DIR
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
  projects = path.join(root, 'projects')
  views = path.join(root, 'views')
  fs.mkdirSync(projects)
  const made = exportRealBundle(path.join(root, 'src'))
  bundle = made.bundle; markerId = made.markerId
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
    out[path.relative(dir, full)] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
  }
  return out
}

const importOf = (src: string, opts: { limits?: Partial<ImportLimits>; freeBytes?: () => number | null; _afterOpenDir?: (rel: string, abs: string) => void; _beforeRecheck?: (db: Database.Database) => void } = {}) =>
  importBundleFolder(src, views, { projectsRoot: projects, limits: { ...IMPORT_LIMITS, ...opts.limits }, freeBytes: opts.freeBytes, _afterOpenDir: opts._afterOpenDir, _beforeRecheck: opts._beforeRecheck })

/** The refusal `run` throws, with no view left behind. */
function refusal(run: () => unknown): ImportRefused {
  const before = fs.existsSync(views) ? fs.readdirSync(views).sort() : []
  let caught: unknown
  try { run() } catch (e) { caught = e }
  expect(caught, 'the import was not refused').toBeInstanceOf(ImportRefused)
  expect(fs.existsSync(views) ? fs.readdirSync(views).sort() : []).toEqual(before)
  return caught as ImportRefused
}

const lineOf = (dir: string, file: string, match: (row: Record<string, unknown>) => boolean): number =>
  fs.readFileSync(path.join(dir, file), 'utf8').split('\n').findIndex((l) => l && match(JSON.parse(l) as Record<string, unknown>)) + 1

describeDB('importing a real export', () => {
  it('opens as verified, from a copy, and leaves the source untouched', () => {
    const before = snapshot(bundle)
    const view = importOf(bundle)
    expect(view.verdict.category, view.verdict.problems.join('\n')).toBe('verified')
    expect(snapshot(bundle)).toEqual(before)
    // R1: a new folder under the views root, read-only, complete.
    expect(path.dirname(view.dir)).toBe(path.resolve(views))
    expect(fs.existsSync(path.join(view.dir, 'project', ARCHIVE_MARKER))).toBe(true)
    expect(fs.existsSync(path.join(view.dir, VIEW_COMPLETE))).toBe(true)
    expect(fs.existsSync(path.join(view.dir, 'staging'))).toBe(false)
    expect(snapshot(path.join(view.dir, 'bundle'))).toEqual(before)
    if (POSIX) expect(fs.statSync(view.dir).mode & 0o777).toBe(0o700)
  })

  it('the database holds the verified rows, the stub apart, and kinds from positions', () => {
    const view = importOf(bundle)
    const db = new Database(path.join(view.dir, 'project', 'timeline.db'), { readonly: true })
    try {
      const kinds = db.prepare("SELECT kind, COUNT(*) AS n FROM bundle_lines WHERE file = 'events.jsonl' GROUP BY kind ORDER BY kind").all()
      expect(kinds).toEqual(expect.arrayContaining([{ kind: 'seal', n: 1 }, { kind: 'stub', n: 1 }, { kind: 'redacted', n: 1 }]))
      // A stub is not a row.
      const stub = db.prepare("SELECT row_id FROM bundle_lines WHERE kind = 'stub'").get() as { row_id: string }
      expect(db.prepare('SELECT COUNT(*) AS n FROM events WHERE id = ?').get(stub.row_id)).toEqual({ n: 0 })
      expect(db.prepare('SELECT COUNT(*) AS n FROM bundle_stubs').get()).toEqual({ n: 1 })
      // A chain row whose subtype claims `seal` is stored as a row.
      expect(db.prepare('SELECT kind FROM bundle_lines WHERE row_id = ?').get(markerId)).toEqual({ kind: 'row' })
      // B1: accepted on purpose, and flagged by path.
      expect(db.prepare('SELECT path, reason FROM bundle_inexact ORDER BY reason').all()).toEqual([
        { path: '/big', reason: 'integer-beyond-2^53' }, { path: '/text', reason: 'lone-surrogate' }
      ])
      expect(view.inexact).toBe(2)
    } finally { db.close() }
  })

  it('B2: a database edited before the mark fails the recheck, and no view remains', () => {
    const r = refusal(() => importOf(bundle, { _beforeRecheck: (db) => {
      // Stands in for a builder that stored a value wrongly: the append-only
      // triggers would refuse this edit, so it lifts them first.
      for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events' AND sql LIKE '%UPDATE%'").all() as Array<{ name: string }>) db.exec(`DROP TRIGGER "${t.name}"`)
      db.prepare("UPDATE events SET hostname = 'edited' WHERE id = ?").run(markerId)
    } }))
    expect([r.stage, r.reason]).toEqual(['recheck', 'recheck-mismatch'])
    expect(r.detail).toContain('events.jsonl')
  })

  it('B2: a stub edited in the database fails the recheck as well', () => {
    const r = refusal(() => importOf(bundle, { _beforeRecheck: (db) => { db.prepare("UPDATE bundle_stubs SET withheld = 'other'").run() } }))
    expect([r.stage, r.reason]).toEqual(['recheck', 'recheck-mismatch'])
  })
})

describeDB('the copy refuses (gap 1)', () => {
  it('a file instead of a folder: not-a-folder', () => {
    const r = refusal(() => importOf(path.join(bundle, 'manifest.json')))
    expect([r.stage, r.reason]).toEqual(['stage', 'not-a-folder'])
  })

  it.runIf(POSIX)('a link inside the bundle pointing outside it: link', () => {
    const dir = copyBundle(bundle)
    fs.symlinkSync('/etc/hosts', path.join(dir, 'screenshots-link'))
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['stage', 'link'])
    expect(r.detail).toContain('screenshots-link')
  })

  it.runIf(POSIX)('the chosen folder is itself a link: link', () => {
    const dir = copyBundle(bundle)
    const link = `${dir}-link`
    fs.symlinkSync(dir, link)
    expect(refusal(() => importOf(link)).reason).toBe('link')
  })

  it.runIf(POSIX)('a hard link: hard-link', () => {
    const dir = copyBundle(bundle)
    fs.linkSync(path.join(dir, 'kinds.json'), path.join(dir, 'kinds-again.json'))
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['stage', 'hard-link'])
  })

  it.runIf(POSIX)('a folder swapped for a link to outside, after it was opened: source-changed', () => {
    const dir = copyBundle(bundle)
    fs.mkdirSync(path.join(dir, 'sub'))
    fs.writeFileSync(path.join(dir, 'sub', 'a.txt'), 'a')
    const outside = corpusFolder()
    fs.writeFileSync(path.join(outside, 'a.txt'), 'secret outside the bundle')
    const r = refusal(() => importOf(dir, {
      _afterOpenDir: (rel, abs) => { if (rel === 'sub') { fs.renameSync(abs, `${abs}-moved`); fs.symlinkSync(outside, abs) } }
    }))
    expect([r.stage, r.reason]).toEqual(['stage', 'source-changed'])
  })

  it.each([
    ['CON.txt', 'a Windows reserved name'],
    ['trailing.', 'a trailing dot or space'],
    ['trailing ', 'a trailing dot or space'],
    ['e\u0301.txt', 'not in Unicode normal form C'],
    ['tab\there', 'a control character']
  ])('a file named %j: name', (name, why) => {
    const dir = copyBundle(bundle)
    try { fs.writeFileSync(path.join(dir, name), 'x') } catch { return } // the file system refused the name itself
    if (!fs.readdirSync(dir).includes(name)) return // stored under another form
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['stage', 'name'])
    expect(r.detail).toContain(why)
  })

  it('two names the same but for case: name-collision (where the file system keeps both)', () => {
    const dir = copyBundle(bundle)
    fs.writeFileSync(path.join(dir, 'Note.txt'), 'a')
    try { fs.writeFileSync(path.join(dir, 'note.txt'), 'b', { flag: 'wx' }) } catch { return } // case-insensitive volume
    expect(refusal(() => importOf(dir)).reason).toBe('name-collision')
  })

  it('more files than the cap: too-many-files', () => {
    const r = refusal(() => importOf(bundle, { limits: { files: 3 } }))
    expect([r.stage, r.reason]).toEqual(['stage', 'too-many-files'])
  })

  it('more bytes than the cap, counted as read: too-large', () => {
    const dir = copyBundle(bundle)
    // A sparse file states its size and reads as zeros: the cap counts reads.
    const fd = fs.openSync(path.join(dir, 'big.bin'), 'w'); fs.ftruncateSync(fd, 8 * 1024 ** 2); fs.closeSync(fd)
    const r = refusal(() => importOf(dir, { limits: { totalBytes: 4 * 1024 ** 2 } }))
    expect([r.stage, r.reason]).toEqual(['stage', 'too-large'])
  })

  it('folders nested past the cap: too-deep', () => {
    const dir = copyBundle(bundle)
    fs.mkdirSync(path.join(dir, 'a', 'b', 'c'), { recursive: true })
    const r = refusal(() => importOf(dir, { limits: { depth: 2 } }))
    expect([r.stage, r.reason]).toEqual(['stage', 'too-deep'])
  })

  it('not enough free space: no-space', () => {
    const r = refusal(() => importOf(bundle, { freeBytes: () => 1024 }))
    expect([r.stage, r.reason]).toEqual(['stage', 'no-space'])
  })
})

describeDB('the verify and build stages refuse (B1)', () => {
  // 6 is a re-export carrying its source's export (B2d-4): a view opens it.
  it.each([4, 7, '5', null])('bundle version %j: version', (v) => {
    const dir = copyBundle(bundle)
    editManifest(dir, (m) => { m.bundleVersion = v })
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['verify', 'version'])
  })

  it.each(['../../etc/passwd', '/etc/passwd', 'C:/Windows/win.ini', 'a/../../b'])('a manifest path %j that leaves the bundle (zip-slip): manifest-path', (p) => {
    const dir = copyBundle(bundle)
    editManifest(dir, (m) => { (m.files as Array<Record<string, unknown>>).push({ path: p, sha256: '0'.repeat(64), bytes: 1 }) })
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['verify', 'manifest-path'])
  })

  it('a row edited after export (a broken chain): verify-failed, naming the event', () => {
    const dir = copyBundle(bundle)
    const n = lineOf(dir, 'events.jsonl', (row) => row.id === markerId)
    const row = JSON.parse(editLine(dir, 'events.jsonl', n, {})) as Record<string, unknown>
    editLine(dir, 'events.jsonl', n, { text: JSON.stringify({ ...row, hostname: 'tampered' }) })
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['verify', 'verify-failed'])
    expect(r.detail).toContain('failed (exit 1)')
    expect(r.detail).toContain(`CHAIN BROKEN at event ${markerId}`)
  })

  it('a row written twice (duplicate ids): verify-failed', () => {
    const dir = copyBundle(bundle)
    editLine(dir, 'events.jsonl', lineOf(dir, 'events.jsonl', (row) => row.id === markerId), { duplicate: true })
    const r = refusal(() => importOf(dir))
    expect(r.reason).toBe('verify-failed')
    expect(r.detail).toContain('duplicate event identity')
  })

  it('a malformed logged line: verify-failed, and the problem quotes none of the line', () => {
    const dir = copyBundle(bundle)
    const abs = path.join(dir, 'events_logged.jsonl')
    fs.appendFileSync(abs, '{"id":"x","note":"SECRET-FROM-BUNDLE" oops}\n')
    // The manifest digest no longer matches either; the problem text is what is checked.
    const r = refusal(() => importOf(dir))
    expect(r.reason).toBe('verify-failed')
    expect(r.detail).not.toContain('SECRET-FROM-BUNDLE')
  })

  it('a malformed chained line: verify-failed, the line number named, none of the line quoted', () => {
    const dir = copyBundle(bundle)
    const abs = path.join(dir, 'events.jsonl')
    const lines = fs.readFileSync(abs, 'utf8').split('\n')
    lines.splice(1, 0, '{"id":"x","note":"SECRET-FROM-BUNDLE" oops}')
    fs.writeFileSync(abs, lines.join('\n'))
    const r = refusal(() => importOf(dir))
    expect(r.reason).toBe('verify-failed')
    expect(r.detail).toContain('malformed events.jsonl at line 2: not JSON')
    expect(r.detail).not.toContain('SECRET-FROM-BUNDLE')
  })

  it('a refusal from the build on a logged line keeps its own reason', () => {
    const dir = copyBundle(bundle)
    const abs = path.join(dir, 'events_logged.jsonl')
    const lines = fs.readFileSync(abs, 'utf8').split('\n')
    const n = lines.findIndex((l) => l.length > 0)
    expect(n, 'the corpus export has a logged row').toBeGreaterThanOrEqual(0)
    lines[n] = JSON.stringify(JSON.parse(lines[n]), null, 1).replace(/\n/g, '')
    fs.writeFileSync(abs, lines.join('\n'))
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['build', 'not-canonical'])
    expect(r.detail).toContain(`events_logged.jsonl line ${n + 1}`)
  })

  it('a key written twice in a line: verify-failed', () => {
    const dir = copyBundle(bundle)
    const n = lineOf(dir, 'events.jsonl', (row) => row.id === markerId)
    const old = editLine(dir, 'events.jsonl', n, {})
    editLine(dir, 'events.jsonl', n, { text: old.replace(/^\{/, '{"hostname":"x",') })
    const r = refusal(() => importOf(dir))
    expect(r.reason).toBe('verify-failed')
    expect(r.detail).toContain('a key is written twice')
  })

  it('a line not in the writer\'s own form: not-canonical, naming the line', () => {
    const dir = copyBundle(bundle)
    const n = lineOf(dir, 'events.jsonl', (row) => row.id === markerId)
    editLine(dir, 'events.jsonl', n, { text: JSON.stringify(JSON.parse(editLine(dir, 'events.jsonl', n, {})), null, 1).replace(/\n/g, '') })
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['build', 'not-canonical'])
    expect(r.detail).toContain(`events.jsonl line ${n}`)
  })

  it('data not in the writer\'s own form: not-canonical', () => {
    const dir = copyBundle(bundle)
    const n = lineOf(dir, 'events.jsonl', (row) => row.id === markerId)
    const row = JSON.parse(editLine(dir, 'events.jsonl', n, {})) as Record<string, unknown>
    editLine(dir, 'events.jsonl', n, { text: JSON.stringify({ ...row, data: JSON.stringify(JSON.parse(row.data as string), null, 1) }) })
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['build', 'not-canonical'])
    expect(r.detail).toContain('data not in the form')
  })

  it('a field that is not a column: unknown-column', () => {
    const dir = copyBundle(bundle)
    const n = lineOf(dir, 'events.jsonl', (row) => row.id === markerId)
    const row = JSON.parse(editLine(dir, 'events.jsonl', n, {})) as Record<string, unknown>
    editLine(dir, 'events.jsonl', n, { text: JSON.stringify({ ...row, evil: 'x' }) })
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['build', 'unknown-column'])
    expect(r.detail).toContain('evil')
  })

  it('a field that is not text, a number or null: not-canonical', () => {
    const dir = copyBundle(bundle)
    const n = lineOf(dir, 'events.jsonl', (row) => row.id === markerId)
    const row = JSON.parse(editLine(dir, 'events.jsonl', n, {})) as Record<string, unknown>
    editLine(dir, 'events.jsonl', n, { text: JSON.stringify({ ...row, source_ip: true }) })
    expect(refusal(() => importOf(dir)).reason).toBe('not-canonical')
  })

  it('invalid UTF-8: not-utf8', () => {
    const dir = copyBundle(bundle)
    const abs = path.join(dir, 'events.jsonl')
    const bytes = fs.readFileSync(abs)
    const at = bytes.indexOf(Buffer.from('claims to be the seal'))
    bytes[at] = 0xff
    fs.writeFileSync(abs, bytes)
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['build', 'not-utf8'])
  })

  it('a line longer than the cap (a huge entry): line-too-long', () => {
    const r = refusal(() => importOf(bundle, { limits: { lineBytes: 64 } }))
    expect([r.stage, r.reason]).toEqual(['build', 'line-too-long'])
  })

  it('more rows than the cap: too-many-rows', () => {
    const r = refusal(() => importOf(bundle, { limits: { rows: 2 } }))
    expect([r.stage, r.reason]).toEqual(['build', 'too-many-rows'])
  })

  it('nesting past the cap: json-too-deep', () => {
    const r = refusal(() => importOf(bundle, { limits: { jsonDepth: 1 } }))
    expect([r.stage, r.reason]).toEqual(['build', 'json-too-deep'])
  })

  // 200,000 levels: deep enough to overflow a recursive parser's stack.
  const DEEP = 200_000
  it('a line nested 200,000 deep: json-too-deep, before any parser recurses', () => {
    const dir = copyBundle(bundle)
    const n = lineOf(dir, 'events.jsonl', (row) => row.id === markerId)
    editLine(dir, 'events.jsonl', n, { text: `{"id":"deep","x":${'['.repeat(DEEP)}${']'.repeat(DEEP)}}` })
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['build', 'json-too-deep'])
    expect(r.detail).toContain(`events.jsonl line ${n} nests deeper`)
  })

  it('data nested 200,000 deep: json-too-deep, before the verifier reads it', () => {
    const dir = copyBundle(bundle)
    const n = lineOf(dir, 'events.jsonl', (row) => row.id === markerId)
    const row = JSON.parse(editLine(dir, 'events.jsonl', n, {})) as Record<string, unknown>
    editLine(dir, 'events.jsonl', n, { text: JSON.stringify({ ...row, data: '['.repeat(DEEP) + ']'.repeat(DEEP) }) })
    const r = refusal(() => importOf(dir))
    expect([r.stage, r.reason]).toEqual(['build', 'json-too-deep'])
    expect(r.detail).toContain('has data nested deeper')
  })

  it('a stack overflow the depth checks did not foresee is refused as json-too-deep too', () => {
    const dir = copyBundle(bundle)
    const n = lineOf(dir, 'events.jsonl', (row) => row.id === markerId)
    const row = JSON.parse(editLine(dir, 'events.jsonl', n, {})) as Record<string, unknown>
    editLine(dir, 'events.jsonl', n, { text: JSON.stringify({ ...row, data: '['.repeat(DEEP) + ']'.repeat(DEEP) }) })
    // With the cap lifted, the depth reaches a recursive reader.
    const r = refusal(() => importOf(dir, { limits: { jsonDepth: Infinity } }))
    expect([r.stage, r.reason]).toEqual(['build', 'json-too-deep'])
    expect(r.detail).toContain('deeper than the import can read')
  })

  it('the defaults are the ones #315 set', () => {
    expect(IMPORT_LIMITS).toEqual({ totalBytes: 2 * 1024 ** 3, files: 200_000, depth: 16, rows: 1_000_000, lineBytes: 64 * 1024 ** 2, jsonDepth: 64, problems: 200 })
  })
})

describeDB('the view and its files (R1, B3, gap 6)', () => {
  it('never replaces an open project database', () => {
    const open = path.join(root, 'open-project')
    fs.mkdirSync(open)
    const viewCount = fs.readdirSync(views).length
    initDB(open)
    try {
      expect(() => importOf(bundle)).toThrow(/a project database is open/)
      expect(fs.readdirSync(views).length).toBe(viewCount)
    } finally { closeDB() }
  })

  it('is never made inside the projects root', () => {
    expect(() => importBundleFolder(bundle, path.join(projects, 'views'), { projectsRoot: projects })).toThrow(/inside the projects root/)
    expect(() => importBundleFolder(bundle, projects, { projectsRoot: projects })).toThrow(/inside the projects root/)
  })

  it('records the banner facts at import: the verdict, its date and each key the bundle carries (B2c)', () => {
    const view = importOf(bundle)
    const written = JSON.parse(fs.readFileSync(path.join(view.dir, VIEW_COMPLETE), 'utf8')) as ViewSummary
    expect(written).toMatchObject({ v: 2, category: 'verified', inexact: view.inexact })
    expect(written.rows).toBe(Object.values(view.lines).reduce((n, x) => n + x, 0))
    const operators = JSON.parse(fs.readFileSync(path.join(bundle, 'operators.json'), 'utf8')) as Array<{ id: string; signerPubKey?: string; signerKeys?: Array<{ publicKey: string }> }>
    const expected = operators.flatMap((o) => (o.signerKeys?.map((k) => k.publicKey) ?? (o.signerPubKey ? [o.signerPubKey] : [])).map((k) => ({ fingerprint: keyFingerprint(k), operatorId: o.id })))
    expect(expected.length).toBeGreaterThan(0)
    expect(written.signers).toEqual(expected)
    // Read back as the banner reads it: the same facts.
    expect(readViewSummary(view.dir, VIEW_COMPLETE)).toEqual(written)
  })

  it('resolves a file by a SHA-256 the verified manifest lists, and nothing else', async () => {
    const view = importOf(bundle)
    const manifest = JSON.parse(fs.readFileSync(path.join(view.dir, 'bundle', 'manifest.json'), 'utf8')) as { files: Array<{ path: string; sha256: string }>; engagementId: string }
    const kinds = manifest.files.find((f) => f.path === 'kinds.json')!
    const files = ViewFiles.open(view.dir)!
    expect(files.manifestEngagement).toBe(manifest.engagementId)
    expect((await files.read(kinds.sha256))?.equals(fs.readFileSync(path.join(bundle, 'kinds.json')))).toBe(true)
    // Refs a row could carry: never joined, never opened.
    for (const ref of ['/etc/passwd', '../../x', 'C:\\Windows\\win.ini', 'kinds.json', '0'.repeat(64), null, 42]) expect(await files.read(ref)).toBeNull()
    // A file under the view that the manifest does not list.
    const extra = Buffer.from('not in the manifest')
    fs.writeFileSync(path.join(view.dir, 'bundle', 'extra.txt'), extra)
    expect(await files.read(crypto.createHash('sha256').update(extra).digest('hex'))).toBeNull()
    // A listed file changed after the import: checked again as it is read.
    fs.appendFileSync(path.join(view.dir, 'bundle', 'kinds.json'), ' ')
    expect(await files.read(kinds.sha256)).toBeNull()
  })

  it('a startup sweep deletes unfinished views, keeps finished ones, and touches nothing not named as a view', () => {
    const sweepRoot = path.join(root, 'sweep')
    const done = importBundleFolder(bundle, sweepRoot, { projectsRoot: projects })
    const crashed = crypto.randomUUID(), half = crypto.randomUUID()
    fs.mkdirSync(path.join(sweepRoot, crashed, 'staging'), { recursive: true })
    fs.mkdirSync(path.join(sweepRoot, half))
    fs.writeFileSync(path.join(sweepRoot, half, VIEW_COMPLETE), '{}')
    fs.mkdirSync(path.join(sweepRoot, half, 'staging'))
    // Not a view's name: left alone, complete or not.
    fs.mkdirSync(path.join(sweepRoot, 'notes', 'staging'), { recursive: true })
    const upper = crypto.randomUUID().toUpperCase()
    fs.mkdirSync(path.join(sweepRoot, upper), { recursive: true })
    expect(sweepUnfinishedViews(sweepRoot).sort()).toEqual([crashed, half].sort())
    expect(fs.readdirSync(sweepRoot).sort()).toEqual([done.id, upper, 'notes'].sort())
  })

  it('takes the id the caller chose, and refuses one that is not a UUID', () => {
    const id = crypto.randomUUID()
    expect(importBundleFolder(bundle, path.join(root, 'chosen'), { projectsRoot: projects, id }).id).toBe(id)
    expect(() => importBundleFolder(bundle, path.join(root, 'chosen'), { projectsRoot: projects, id: '../escape' })).toThrow(/not a UUID/)
    expect(fs.readdirSync(path.join(root, 'chosen'))).toEqual([id])
  })
})

describe('names and strings from a bundle (gap 1, gap 5)', () => {
  it('refuses unsafe components and paths, and keys collisions', () => {
    for (const bad of ['', '.', '..', 'a:b', 'a\\b', 'a/b', 'NUL', 'com1.log', 'x.', 'x ', 'e\u0301', '\u0000', 'x'.repeat(256)]) expect(componentProblem(bad), JSON.stringify(bad)).not.toBeNull()
    for (const device of ['CONIN$', 'conout$.txt', 'COM\u00b9', 'com\u00b2.log', 'LPT\u00b3', 'lpt\u00b9.txt']) expect(componentProblem(device), device).toBe('a Windows reserved name')
    expect(componentProblem('CONINX')).toBeNull()
    expect(componentProblem('com10')).toBeNull()
    expect(componentProblem('2026-12-25T10-12-00-000Z_manual.jpg')).toBeNull()
    for (const bad of ['/abs', 'c:/x', 'a/../b', 'a//b']) expect(relativePathProblem(bad, 16), bad).not.toBeNull()
    expect(relativePathProblem('a/b/c', 1)).toContain('folder levels')
    expect(collisionKey('Straße.txt')).toBe(collisionKey('STRASSE.TXT'))
    expect(collisionKey('e\u0301')).toBe(collisionKey('\u00e9'))
  })

  it('a 10,000-character key with bidi and a lone surrogate is stripped, capped and made well-formed', () => {
    const shown = bundleText(`\u202ekey\u2066${'k'.repeat(10_000)}\ud800\u0007`)
    expect([...shown]).toHaveLength(200)
    expect(shown.endsWith('\u2026')).toBe(true)
    expect(shown).not.toMatch(/[\u202a-\u202e\u2066-\u2069\u0007]/)
    expect(bundleText('a\ud800b')).toBe('a\ufffdb')
    expect(bundleText('plain')).toBe('plain')
    // Invisible characters that hide or join text.
    for (const c of ['\u061c', '\u200b', '\u200c', '\u200d', '\ufeff', '\u180e', '\u{e0000}', '\u{e0041}', '\u{e007f}',
      // Blank or invisible look-alikes (#463 review).
      '\u2060', '\u2061', '\u2062', '\u2063', '\u2064', '\u00ad', '\u034f', '\u3164', '\uffa0', '\u115f', '\u1160', '\u2800', '\u17b4', '\u17b5', '\ufe0f']) {
      expect(bundleText(`a${c}b`), `U+${c.codePointAt(0)!.toString(16)}`).toBe('ab')
    }
    // Combining marks: four per character are kept, the rest dropped.
    const zalgo = `e${'\u0301'.repeat(50)}x`
    expect(bundleText(zalgo)).toBe(`e${'\u0301'.repeat(4)}x`)
    expect(bundleText(`e\u0301\u0302`)).toBe('e\u0301\u0302')
  })

  it('measures JSON nesting outside strings only', () => {
    expect(jsonDepth('{"a":[{"b":"[[[{{{"}]}')).toBe(3)
    expect(jsonDepth('"\\"{"')).toBe(0)
  })
})
