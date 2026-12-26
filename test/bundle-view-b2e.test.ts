// C3.2(a) PR B2e: the finished views listed for the picker, and one deleted
// (views.ts, bundle-view-session.ts, ipc/bundle-view.ts). A delete removes
// only a UUID-named real directory directly under the views root, outside a
// view, and answers codes only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DELETING_PREFIX, MAX_LISTED_VIEWS, QUARANTINE_PREFIX, REFUSED_SUFFIX, deleteViewFolder, listViews, prepareViewsRoot, sweepDeletingViews } from '../src/core/bundle-import/views'
import { VIEW_COMPLETE } from '../src/core/bundle-import/import'
import { BundleViewSession, type ViewSessionDeps } from '../src/main/services/bundle-view-session'
import { registerBundleViewIpc } from '../src/main/ipc/bundle-view'
import { viewPolicyOf } from '../src/main/ipc/view-policy'

const roots: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }) })
const tmp = (): string => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-b2e-'))); roots.push(d); return d }

/** A finished view, as an import leaves it. */
function addView(root: string, completedAt = 1, id: string = crypto.randomUUID()): string {
  fs.mkdirSync(path.join(root, id, 'project'), { recursive: true })
  fs.writeFileSync(path.join(root, id, 'project', 'timeline.db'), '')
  fs.writeFileSync(path.join(root, id, VIEW_COMPLETE), JSON.stringify({ v: 2, completedAt, category: 'verified', signers: [], rows: 7 }) + '\n')
  return id
}

describe('listing the finished views', () => {
  it('newest import first, each with what its view-complete.json says', () => {
    const root = tmp()
    const older = addView(root, 100)
    const newer = addView(root, 200)
    const listed = listViews(root)
    expect(listed.map((v) => v.id)).toEqual([newer, older])
    expect(listed[0].summary).toMatchObject({ category: 'verified', completedAt: 200, rows: 7 })
  })

  it('skips .deleting-*, names that are not a view id, links, files and unfinished imports', () => {
    const root = tmp()
    const kept = addView(root)
    const outside = tmp()
    addView(outside, 1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
    fs.symlinkSync(path.join(outside, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), path.join(root, crypto.randomUUID()))
    fs.renameSync(path.join(root, addView(root)), path.join(root, `${DELETING_PREFIX}${crypto.randomUUID()}`))
    addView(root, 1, 'not-a-view')
    fs.writeFileSync(path.join(root, crypto.randomUUID()), '')
    const staging = addView(root)
    fs.mkdirSync(path.join(root, staging, 'staging'))
    const incomplete = addView(root)
    fs.rmSync(path.join(root, incomplete, VIEW_COMPLETE))
    expect(listViews(root).map((v) => v.id)).toEqual([kept])
  })

  it('an entry it cannot lstat is skipped, not a failed list; an unreadable root is []', () => {
    const root = tmp()
    const bad = addView(root, 2)
    const good = addView(root, 1)
    const real = fs.lstatSync
    vi.spyOn(fs, 'lstatSync').mockImplementation(((p: fs.PathLike, o?: never) => {
      if (String(p) === path.join(root, bad)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return real(p, o)
    }) as typeof fs.lstatSync)
    expect(listViews(root).map((v) => v.id)).toEqual([good])
    expect(listViews(path.join(root, 'missing'))).toEqual([])
  })

  it('a view with an unreadable view-complete.json is listed without a summary', () => {
    const root = tmp()
    const id = addView(root)
    fs.writeFileSync(path.join(root, id, VIEW_COMPLETE), 'not json')
    expect(listViews(root)).toEqual([{ id, summary: null }])
  })

  it('at most MAX_LISTED_VIEWS', () => {
    const root = tmp()
    for (let i = 0; i < MAX_LISTED_VIEWS + 3; i++) addView(root, i)
    expect(listViews(root)).toHaveLength(MAX_LISTED_VIEWS)
  })
})

describe('deleting a view\'s folder', () => {
  it('removes the view, and nothing a link inside it points at', async () => {
    const root = tmp()
    const id = addView(root)
    const other = addView(root)
    const outside = tmp()
    fs.writeFileSync(path.join(outside, 'keep'), 'x')
    fs.symlinkSync(outside, path.join(root, id, 'project', 'link'))
    expect(await deleteViewFolder(root, id)).toEqual({ ok: true })
    expect(fs.existsSync(path.join(root, id))).toBe(false)
    expect(fs.readdirSync(root)).toEqual([other])
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('x')
  })

  it.each([
    ['not a view id', '../etc'],
    ['a path', '/tmp'],
    ['not a string', 42],
    ['a view id with nothing there', crypto.randomUUID()],
  ])('%s: not-found, nothing touched', async (_label, id) => {
    const root = tmp()
    const kept = addView(root)
    expect(await deleteViewFolder(root, id)).toEqual({ ok: false, error: 'not-found' })
    expect(fs.readdirSync(root)).toEqual([kept])
  })

  it('a view id that is a link to a folder elsewhere: not-found, and the folder stays', async () => {
    const root = tmp()
    const outside = tmp()
    const target = addView(outside)
    const id = crypto.randomUUID()
    fs.symlinkSync(path.join(outside, target), path.join(root, id))
    expect(await deleteViewFolder(root, id)).toEqual({ ok: false, error: 'not-found' })
    expect(fs.existsSync(path.join(outside, target, VIEW_COMPLETE))).toBe(true)
    expect(fs.lstatSync(path.join(root, id)).isSymbolicLink()).toBe(true)
  })

  it('a views root reached through a link still deletes under its real path', async () => {
    const real = tmp()
    const id = addView(real)
    const linked = path.join(tmp(), 'views')
    fs.symlinkSync(real, linked)
    expect(await deleteViewFolder(linked, id)).toEqual({ ok: true })
    expect(fs.readdirSync(real)).toEqual([])
  })

  const quarantined = (root: string, id: string): string[] => fs.readdirSync(root).filter((n) => n.startsWith(`${QUARANTINE_PREFIX}${id}-`))

  it('swapped for a link after the rename: refused, nothing removed, the link moved out of the sweep\'s reach', async () => {
    const root = tmp()
    const id = addView(root)
    const outside = tmp()
    fs.writeFileSync(path.join(outside, 'keep'), 'x')
    const doomed = path.join(root, `${DELETING_PREFIX}${id}`)
    const result = await deleteViewFolder(root, id, { afterRename: () => {
      fs.renameSync(doomed, path.join(root, 'moved'))
      fs.symlinkSync(outside, doomed)
    } })
    expect(result).toEqual({ ok: false, error: 'failed', code: 'ECHANGED', quarantined: true })
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('x')
    expect(fs.existsSync(doomed)).toBe(false)
    const [q] = quarantined(root, id)
    expect(fs.lstatSync(path.join(root, q)).isSymbolicLink()).toBe(true)
  })

  it('swapped for another directory after the rename: refused (different inode), and the sweep afterwards leaves it (#464 review)', async () => {
    const root = tmp()
    const id = addView(root)
    const doomed = path.join(root, `${DELETING_PREFIX}${id}`)
    const result = await deleteViewFolder(root, id, { afterRename: () => {
      fs.renameSync(doomed, path.join(root, 'moved'))
      fs.mkdirSync(doomed)
      fs.writeFileSync(path.join(doomed, 'other'), 'x')
    } })
    expect(result).toEqual({ ok: false, error: 'failed', code: 'ECHANGED', quarantined: true })
    expect(await sweepDeletingViews(root)).toEqual([])
    const [q] = quarantined(root, id)
    expect(fs.readFileSync(path.join(root, q, 'other'), 'utf8')).toBe('x')
    expect(listViews(root)).toEqual([])
  })

  it('a .deleting-<id> already there: refused, the view stays', async () => {
    const root = tmp()
    const id = addView(root)
    fs.mkdirSync(path.join(root, `${DELETING_PREFIX}${id}`))
    expect(await deleteViewFolder(root, id)).toEqual({ ok: false, error: 'failed', code: 'EEXIST' })
    expect(fs.existsSync(path.join(root, id, VIEW_COMPLETE))).toBe(true)
  })
})

describe('the views root at startup (#464 review)', () => {
  it('a link there is replaced by a private real folder; what it pointed at stays', () => {
    const outside = tmp()
    const target = addView(outside)
    const root = path.join(tmp(), 'views')
    fs.symlinkSync(outside, root)
    expect(prepareViewsRoot(root)).toBe('replaced-link')
    const st = fs.lstatSync(root)
    expect(st.isDirectory() && !st.isSymbolicLink()).toBe(true)
    expect(fs.readdirSync(root)).toEqual([])
    expect(fs.existsSync(path.join(outside, target, VIEW_COMPLETE))).toBe(true)
    if (process.platform !== 'win32') expect(st.mode & 0o777).toBe(0o700)
  })

  it('a real folder is ok, nothing is absent, a file is not a directory', () => {
    const base = tmp()
    expect(prepareViewsRoot(base)).toBe('ok')
    expect(prepareViewsRoot(path.join(base, 'none'))).toBe('absent')
    fs.writeFileSync(path.join(base, 'file'), '')
    expect(prepareViewsRoot(path.join(base, 'file'))).toBe('not-a-directory')
  })
})

describe('the startup sweep of what a delete left', () => {
  it('removes .deleting-<uuid> directories only', async () => {
    const root = tmp()
    const view = addView(root)
    const left = crypto.randomUUID()
    fs.mkdirSync(path.join(root, `${DELETING_PREFIX}${left}`, 'project'), { recursive: true })
    const outside = tmp()
    fs.writeFileSync(path.join(outside, 'keep'), 'x')
    const linkId = crypto.randomUUID()
    fs.symlinkSync(outside, path.join(root, `${DELETING_PREFIX}${linkId}`))
    fs.mkdirSync(path.join(root, `${DELETING_PREFIX}not-a-uuid`))
    expect(await sweepDeletingViews(root)).toEqual([left])
    expect(fs.readdirSync(root).sort()).toEqual([`${DELETING_PREFIX}${linkId}`, `${DELETING_PREFIX}not-a-uuid`, view].sort())
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('x')
    expect(await sweepDeletingViews(path.join(root, 'missing'))).toEqual([])
  })

  it('a .deleting-<id> with a .refused marker beside it is left (the quarantine move failed)', async () => {
    const root = tmp()
    const id = crypto.randomUUID()
    fs.mkdirSync(path.join(root, `${DELETING_PREFIX}${id}`))
    fs.writeFileSync(path.join(root, `${DELETING_PREFIX}${id}${REFUSED_SUFFIX}`), '')
    expect(await sweepDeletingViews(root)).toEqual([])
    expect(fs.existsSync(path.join(root, `${DELETING_PREFIX}${id}`))).toBe(true)
  })

  it('a refused delete whose quarantine move fails leaves the marker, and the sweep then leaves the folder', async () => {
    const root = tmp()
    const id = addView(root)
    const doomed = path.join(root, `${DELETING_PREFIX}${id}`)
    const realRename = fs.renameSync
    const result = await deleteViewFolder(root, id, { afterRename: () => {
      realRename(doomed, path.join(root, 'moved'))
      fs.mkdirSync(doomed)
      vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }) })
    } })
    vi.restoreAllMocks()
    expect(result).toEqual({ ok: false, error: 'failed', code: 'ECHANGED', quarantined: false })
    expect(await sweepDeletingViews(root)).toEqual([])
    expect(fs.existsSync(doomed)).toBe(true)
  })

  it('works under the root\'s real path, and leaves .quarantine-* alone', async () => {
    const real = tmp()
    const left = crypto.randomUUID()
    fs.mkdirSync(path.join(real, `${DELETING_PREFIX}${left}`))
    fs.mkdirSync(path.join(real, `${QUARANTINE_PREFIX}${left}-1`))
    const linked = path.join(tmp(), 'views')
    fs.symlinkSync(real, linked)
    expect(await sweepDeletingViews(linked)).toEqual([left])
    expect(fs.readdirSync(real)).toEqual([`${QUARANTINE_PREFIX}${left}-1`])
  })
})

function session(root: string, over: Partial<ViewSessionDeps> = {}) {
  const log: string[] = []
  const s = new BundleViewSession({
    viewsRoot: root,
    inspect: () => ({ ok: true, files: 'files', engagementId: 'eng-1' }),
    canEnterView: () => ({ ok: true }),
    importBusy: () => false,
    liveProject: () => null,
    reopenLive: () => {},
    writeLiveGap: () => {},
    stopProject: () => {},
    startView: () => {},
    log: (line) => { log.push(line) },
    ...over
  })
  return { s, log }
}

describe('the session: delete only outside a view and with no import running', () => {
  it('deletes, logs the id only, and the list no longer has it', async () => {
    const root = tmp()
    const id = addView(root)
    const { s, log } = session(root)
    expect(s.list().map((v) => v.id)).toEqual([id])
    expect(await s.delete(id)).toEqual({ ok: true })
    expect(s.list()).toEqual([])
    expect(log).toEqual([`[bundle-view] deleted ${id}`])
  })

  it('refused while a view is open, and while an import runs', async () => {
    const root = tmp()
    const id = addView(root)
    const other = addView(root)
    let importing = false
    const { s } = session(root, { importBusy: () => importing })
    expect(s.open(other)).toMatchObject({ ok: true })
    expect(await s.delete(id)).toEqual({ ok: false, error: 'in-view' })
    s.close()
    importing = true
    expect(await s.delete(id)).toEqual({ ok: false, error: 'busy' })
    expect(fs.existsSync(path.join(root, id, VIEW_COMPLETE))).toBe(true)
  })

  it('open on an id being deleted is busy, and so is a second delete of it', async () => {
    const root = tmp()
    const id = addView(root)
    const { s } = session(root)
    const first = s.delete(id)
    expect(s.open(id)).toEqual({ ok: false, error: 'busy' })
    expect(await s.delete(id)).toEqual({ ok: false, error: 'busy' })
    expect(await first).toEqual({ ok: true })
    expect(s.open(id)).toEqual({ ok: false, error: 'not-found' })
  })

  it('a failure logs and answers the code only, never a path', async () => {
    const root = tmp()
    const id = addView(root)
    vi.spyOn(fs.promises, 'rm').mockRejectedValue(Object.assign(new Error(`EACCES: permission denied, rmdir '${root}/secret'`), { code: 'EACCES' }))
    const { s, log } = session(root)
    const result = await s.delete(id)
    expect(result).toEqual({ ok: false, error: 'failed', code: 'EACCES' })
    expect(log).toEqual(['[bundle-view] a view was not deleted (EACCES)'])
    expect(JSON.stringify(result) + log.join('')).not.toContain(root)
  })
})

describe('the channels', () => {
  it('list is allowed in a view (reads only); delete is denied there', () => {
    expect(viewPolicyOf('bundleView:list')).toBe('allow')
    expect(viewPolicyOf('bundleView:delete')).toBe('deny')
  })

  it('list and delete go to the session', async () => {
    type Handler = (event: unknown, ...args: unknown[]) => unknown
    const map = new Map<string, Handler>()
    const session = { open: vi.fn(), close: vi.fn(), current: vi.fn(), list: vi.fn(() => [{ id: 'x', summary: null }]), delete: vi.fn(async () => ({ ok: true })) }
    registerBundleViewIpc({ handle: (c: string, fn: Handler) => { map.set(c, fn) } } as never, { getMainWindow: () => null, importer: {} as never, session: session as never })
    expect(map.get('bundleView:list')!({})).toEqual([{ id: 'x', summary: null }])
    expect(await map.get('bundleView:delete')!({}, 'some-id')).toEqual({ ok: true })
    expect(session.delete).toHaveBeenCalledWith('some-id')
  })
})
