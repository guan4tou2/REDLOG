// C3.2(a) PR B2a: opening and closing a bundle view (bundle-view-session.ts),
// and what main serves and refuses while one is open.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BundleViewSession, bundleViewGap, viewMeta, type ViewSessionDeps } from '../src/main/services/bundle-view-session'
import { viewScreenshotResponse } from '../src/main/screenshot-protocol'
import { viewConfig } from '../src/core/config'
import { gapShapeProblem } from '../src/core/gap-contract'
import { VIEW_COMPLETE } from '../src/core/bundle-import/import'
import { ViewFiles } from '../src/core/bundle-import/resolver'

const LIVE = { id: 'live-1', name: 'live', createdAt: 1, lastOpened: 1, path: '/p/live-1' }
/** A failure whose message names a path: none of it may reach the answer. */
const pathError = (code: string) => Object.assign(new Error(`EACCES: permission denied, open '/Users/op/.redlog/secret'`), { code })

const roots: string[] = []
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }) })

/** A views root with one finished view, as an import leaves it. */
function viewsRoot(): { root: string; id: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-views-'))
  roots.push(root)
  const id = crypto.randomUUID()
  fs.mkdirSync(path.join(root, id, 'project'), { recursive: true })
  fs.mkdirSync(path.join(root, id, 'bundle'))
  fs.writeFileSync(path.join(root, id, 'project', 'timeline.db'), '')
  fs.writeFileSync(path.join(root, id, VIEW_COMPLETE), '{}\n')
  return { root, id }
}

function session(root: string, over: Partial<ViewSessionDeps> = {}) {
  const calls: string[] = []
  let s: BundleViewSession | null = null
  const deps: ViewSessionDeps = {
    viewsRoot: root,
    inspect: () => ({ ok: true, files: 'files', engagementId: 'eng-1' }),
    canEnterView: () => { calls.push(`audit:${s!.mode()}`); return { ok: true } },
    importBusy: () => false,
    liveProject: () => LIVE,
    reopenLive: (meta) => { calls.push(`reopen:${s!.mode()}:${meta.id}`) },
    writeLiveGap: () => { calls.push(`gap:${s!.mode()}`) },
    stopProject: () => { calls.push(`stop:${s!.mode()}`) },
    startView: (meta, dir, id, opened) => {
      calls.push(`start:${s!.mode()}:${id}`)
      expect(dir).toBe(path.join(root, id, 'project'))
      expect(meta.path).toBe(dir)
      expect(opened).toEqual({ files: 'files', engagementId: 'eng-1' })
    },
    afterSwitch: () => { calls.push(`switched:${s!.mode()}`) },
    ...over
  }
  s = new BundleViewSession(deps)
  return { s, calls }
}

describe('opening a bundle view', () => {
  it('audits, writes the live gap, stops the live project, then switches the mode and opens the view', () => {
    const { root, id } = viewsRoot()
    const { s, calls } = session(root)
    expect(s.mode()).toBe('live')
    expect(s.open(id)).toEqual({ ok: true, id })
    expect(calls).toEqual(['audit:live', 'gap:live', 'stop:live', `start:view:${id}`, 'switched:view'])
    expect(s.mode()).toBe('view')
    expect(s.current()?.id).toBe(id)
  })

  it('with no project open there is no gap to write and nothing to stop', () => {
    const { root, id } = viewsRoot()
    const { s, calls } = session(root, { liveProject: () => null })
    expect(s.open(id).ok).toBe(true)
    expect(calls).toEqual(['audit:live', `start:view:${id}`, 'switched:view'])
  })

  it.each([
    ['a name that is not a UUID', '../etc'],
    ['an absolute path', '/etc'],
    ['not a string', 42],
    ['a view that does not exist', crypto.randomUUID()]
  ])('%s: not-found, and nothing runs', (_label, id) => {
    const { root } = viewsRoot()
    const { s, calls } = session(root)
    expect(s.open(id)).toEqual({ ok: false, error: 'not-found' })
    expect(calls).toEqual([])
    expect(s.mode()).toBe('live')
  })

  it.each([
    ['without its completed marker', (dir: string) => fs.rmSync(path.join(dir, VIEW_COMPLETE))],
    ['with staging left behind', (dir: string) => fs.mkdirSync(path.join(dir, 'staging'))],
    ['without a database', (dir: string) => fs.rmSync(path.join(dir, 'project', 'timeline.db'))],
    // A junction: a directory link that needs no privilege on Windows, so this runs everywhere.
    ['whose project folder is a link', (dir: string) => {
      fs.renameSync(path.join(dir, 'project'), path.join(dir, 'elsewhere'))
      fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(dir, 'project'), 'junction')
    }]
  ])('an import that did not finish (%s): not-found', (_label, spoil) => {
    const { root, id } = viewsRoot()
    spoil(path.join(root, id))
    const { s, calls } = session(root)
    expect(s.open(id)).toEqual({ ok: false, error: 'not-found' })
    expect(calls).toEqual([])
  })

  // A file link needs a privilege a Windows runner does not have (skip-baseline.json).
  it.skipIf(process.platform === 'win32')('a view whose database is a link: not-found', () => {
    const { root, id } = viewsRoot()
    const db = path.join(root, id, 'project', 'timeline.db')
    fs.rmSync(db)
    fs.symlinkSync(path.join(root, id, VIEW_COMPLETE), db)
    const { s, calls } = session(root)
    expect(s.open(id)).toEqual({ ok: false, error: 'not-found' })
    expect(calls).toEqual([])
  })

  it('a bundle of several engagements: mixed-engagements, sanitized problem, and nothing stops', () => {
    const { root, id } = viewsRoot()
    const { s, calls } = session(root, { inspect: () => ({ ok: false, error: 'mixed-engagements', problems: ['two engagements \u202Ehere'] }) })
    const r = s.open(id)
    expect(r).toEqual({ ok: false, error: 'mixed-engagements', problems: ['two engagements here'] })
    expect(calls).toEqual([])
    expect(s.mode()).toBe('live')
  })

  it('a view whose files cannot be read: not-found; a throw from inspect answers its code only', () => {
    const { root, id } = viewsRoot()
    expect(session(root, { inspect: () => ({ ok: false, error: 'not-found' }) }).s.open(id)).toEqual({ ok: false, error: 'not-found' })
    const { s, calls } = session(root, { inspect: () => { throw pathError('SQLITE_CORRUPT') } })
    expect(s.open(id)).toEqual({ ok: false, error: 'open-failed', code: 'SQLITE_CORRUPT' })
    expect(calls).toEqual([])
  })

  it('a running import: busy', () => {
    const { root, id } = viewsRoot()
    const { s, calls } = session(root, { importBusy: () => true })
    expect(s.open(id)).toEqual({ ok: false, error: 'busy' })
    expect(calls).toEqual([])
  })

  it('a view already open: busy, and the open one stays', () => {
    const { root, id } = viewsRoot()
    const { s } = session(root)
    expect(s.open(id).ok).toBe(true)
    expect(s.open(id)).toEqual({ ok: false, error: 'busy' })
    expect(s.current()?.id).toBe(id)
  })

  it('the gate audit refuses: the live project keeps running, and the problem lines are sanitized', () => {
    const { root, id } = viewsRoot()
    const problem = `ipcMain: a handler ‮evil‬ for "x"${'y'.repeat(500)}`
    const { s, calls } = session(root, { canEnterView: () => ({ ok: false, problems: [problem, ...Array(300).fill('more')] }) })
    const r = s.open(id)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe('gate')
    expect(r.problems).toHaveLength(200)
    expect(r.problems![0]).not.toMatch(/[‪-‮]/)
    expect(r.problems![0].length).toBeLessThanOrEqual(201)
    expect(calls).toEqual([])
    expect(s.mode()).toBe('live')
  })

  it('a live gap that is not written refuses the view: the live project is not stopped', () => {
    const { root, id } = viewsRoot()
    const { s, calls } = session(root, { writeLiveGap: () => { throw new Error('disk full') } })
    expect(s.open(id)).toEqual({ ok: false, error: 'gap-failed', code: 'UNKNOWN' })
    expect(calls).toEqual(['audit:live'])
    expect(s.mode()).toBe('live')
  })

  it('a view that does not open goes back to live and opens the live project again', () => {
    const { root, id } = viewsRoot()
    const { s, calls } = session(root, { startView: () => { calls.push(`start:${s.mode()}`); throw pathError('EACCES') } })
    const r = s.open(id)
    expect(r).toEqual({ ok: false, error: 'open-failed', code: 'EACCES' })
    expect(JSON.stringify(r)).not.toContain('/Users')
    expect(calls).toEqual(['audit:live', 'gap:live', 'stop:live', 'start:view', 'stop:view', 'reopen:live:live-1', 'switched:live'])
    expect(s.mode()).toBe('live')
    expect(s.current()).toBeNull()
  })

  it('a failure with no errno code answers UNKNOWN, never its message', () => {
    const { root, id } = viewsRoot()
    const { s } = session(root, { startView: () => { throw new Error('archived-schema-outdated: /Users/op/x') } })
    expect(s.open(id)).toEqual({ ok: false, error: 'open-failed', code: 'UNKNOWN' })
  })

  it('the live project\'s stop throws: open-failed with the code only, no view, and the live project opens again', () => {
    const { root, id } = viewsRoot()
    let stops = 0
    const { s, calls } = session(root, { stopProject: () => { stops++; calls.push(`stop:${s.mode()}`); throw pathError('EBUSY') } })
    const r = s.open(id)
    expect(r).toEqual({ ok: false, error: 'open-failed', code: 'EBUSY' })
    expect(calls).toEqual(['audit:live', 'gap:live', 'stop:live', 'reopen:live:live-1'])
    expect(stops).toBe(1)
    expect(s.mode()).toBe('live')
  })

  it('a live project that does not open again is logged, not thrown, and the answer is still open-failed', () => {
    const { root, id } = viewsRoot()
    const log = vi.fn()
    const { s } = session(root, {
      startView: () => { throw pathError('ENOENT') },
      reopenLive: () => { throw pathError('EACCES') },
      log
    })
    expect(s.open(id)).toEqual({ ok: false, error: 'open-failed', code: 'ENOENT' })
    expect(log.mock.calls.flat().join('\n')).toMatch(/did not open again \(EACCES\)/)
    expect(log.mock.calls.flat().join('\n')).not.toContain('/Users')
  })

  it('a gap that is not written answers its code only', () => {
    const { root, id } = viewsRoot()
    const { s } = session(root, { writeLiveGap: () => { throw pathError('ENOSPC') } })
    expect(s.open(id)).toEqual({ ok: false, error: 'gap-failed', code: 'ENOSPC' })
  })
})

describe('closing a bundle view', () => {
  it('stops the view and switches back to live', () => {
    const { root, id } = viewsRoot()
    const { s, calls } = session(root)
    s.open(id)
    calls.length = 0
    expect(s.close()).toEqual({ ok: true })
    expect(calls).toEqual(['stop:view', 'switched:live'])
    expect(s.mode()).toBe('live')
  })

  it('is live again when stopping throws, and answers the code only', () => {
    const { root, id } = viewsRoot()
    let fail = false
    const { s } = session(root, { stopProject: () => { if (fail) throw pathError('EIO') } })
    s.open(id)
    fail = true
    expect(s.close()).toEqual({ ok: false, error: 'close-failed', code: 'EIO' })
    expect(s.mode()).toBe('live')
  })

  it('with no view open: false, and nothing runs', () => {
    const { root } = viewsRoot()
    const { s, calls } = session(root)
    expect(s.close()).toEqual({ ok: false })
    expect(calls).toEqual([])
  })
})

describe('what a view opens with: made by RedLog, nothing from the bundle', () => {
  it('the meta names the view, not the bundle, and points at the view\'s project folder', () => {
    const meta = viewMeta({ id: 'abc', dir: '/v/abc', projectDir: '/v/abc/project' })
    expect(meta).toMatchObject({ id: 'view-abc', name: 'Bundle view', path: '/v/abc/project' })
    expect(meta.archivedAt).toBeGreaterThan(0)
  })

  it('the config is the defaults with the engagement the view\'s rows carry, whatever the folder holds', () => {
    const config = viewConfig('eng-from-rows')
    expect(config.engagement.id).toBe('eng-from-rows')
    expect(config.scope?.targets ?? []).toEqual([])
  })

  it('the live project\'s gap row has the gap contract\'s shape', () => {
    const gap = bundleViewGap(1_000)
    expect(gap).toEqual({ subtype: 'capture_gap', gap_contract: 1, source: 'app', reason: 'bundle-view', intentional: true, gap_started_at: 1_000 })
    expect(gapShapeProblem(gap)).toBeNull()
  })
})

describe('redlog-screenshot:// in a view', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1])
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')
  const files = new Map([[sha(PNG), PNG], [sha(JPEG), JPEG], [sha(Buffer.from('text')), Buffer.from('text')]])
  const resolve = vi.fn(async (h: string) => files.get(h) ?? null)

  it('serves a PNG or JPEG the resolver finds by SHA-256', async () => {
    expect(await viewScreenshotResponse(`redlog-screenshot://${sha(PNG)}`, resolve)).toEqual({ body: PNG, type: 'image/png' })
    expect(await viewScreenshotResponse(`redlog-screenshot://local/${sha(JPEG).toUpperCase()}`, resolve)).toEqual({ body: JPEG, type: 'image/jpeg' })
  })

  it.each([
    'redlog-screenshot://../../.ssh/id_ed25519',
    'redlog-screenshot://shot-1.jpg',
    'redlog-screenshot://view/..%2F..%2Fbundle%2Fmanifest.json',
    `redlog-screenshot://${'0'.repeat(64)}`
  ])('%s: 404', async (url) => {
    expect(await viewScreenshotResponse(url, resolve)).toEqual({ status: 404 })
  })

  it('a listed file that is not an image: 404', async () => {
    expect(await viewScreenshotResponse(`redlog-screenshot://${sha(Buffer.from('text'))}`, resolve)).toEqual({ status: 404 })
  })
})

describe('the view resolver follows no link at any component', () => {
  /** A view folder with one listed file in a subdirectory. */
  function view(): { dir: string; sha: string; body: Buffer } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-view-'))
    roots.push(dir)
    const body = Buffer.from('listed attachment')
    const sha = crypto.createHash('sha256').update(body).digest('hex')
    fs.mkdirSync(path.join(dir, 'bundle', 'attachments'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'bundle', 'attachments', 'a.bin'), body)
    fs.writeFileSync(path.join(dir, 'bundle', 'manifest.json'), JSON.stringify({ files: [{ path: 'attachments/a.bin', sha256: sha, bytes: body.length }] }))
    return { dir, sha, body }
  }
  /** Replace `rel` under `dir` with a link to a copy of it elsewhere: a
   *  junction for a directory (no privilege needed on Windows), a symbolic
   *  link for a file. */
  function linkInstead(dir: string, rel: string): void {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-elsewhere-'))
    roots.push(elsewhere)
    const target = path.join(elsewhere, path.basename(rel))
    const isDir = fs.lstatSync(path.join(dir, rel)).isDirectory()
    fs.cpSync(path.join(dir, rel), target, { recursive: true })
    fs.rmSync(path.join(dir, rel), { recursive: true })
    fs.symlinkSync(target, path.join(dir, rel), isDir ? 'junction' : 'file')
  }

  it('resolves the listed file when every component is plain', async () => {
    const v = view()
    expect((await ViewFiles.open(v.dir)!.read(v.sha))?.equals(v.body)).toBe(true)
  })

  it.each([
    ['a directory on the way', 'bundle/attachments'],
    ['the bundle folder', 'bundle']
  ])('%s replaced by a junction: not in this bundle', async (_label, rel) => {
    const v = view()
    const files = ViewFiles.open(v.dir)
    linkInstead(v.dir, rel)
    // Opened before the swap or after it: nothing is read through the link.
    expect(await files!.read(v.sha)).toBeNull()
    expect(ViewFiles.open(v.dir)?.entry(v.sha) ?? null).toBeNull()
  })

  // A file link needs a privilege a Windows runner does not have (skip-baseline.json).
  it.skipIf(process.platform === 'win32').each([
    ['the manifest', 'bundle/manifest.json'],
    ['the file itself', 'bundle/attachments/a.bin']
  ])('%s replaced by a link: not in this bundle', async (_label, rel) => {
    const v = view()
    const files = ViewFiles.open(v.dir)
    linkInstead(v.dir, rel)
    expect(await files!.read(v.sha)).toBeNull()
    expect(ViewFiles.open(v.dir)?.entry(v.sha) ?? null).toBeNull()
  })
})
