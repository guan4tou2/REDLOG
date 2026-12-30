// C3.2(a) PR B2c, main and preload side: the banner facts as read back, the
// gate's refusals turned into rejections, the info channel and the query
// worker's view files (#315 B3 for body search in a view).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gateRefusal, refusingInvoke } from '../src/core/gate-refusal'
import { readViewSummary, MAX_SUMMARY_ITEMS } from '../src/core/bundle-import/view-summary'
import { openReadonlyProjectDB } from '../src/core/db/index'
import { registerBundleViewIpc } from '../src/main/ipc/bundle-view'

const ROOT = path.join(__dirname, '..')
const roots: string[] = []
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }) })
const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-b2c-')); roots.push(d); return d }
const FP = 'ab'.repeat(32)

describe('the gate\'s refusals reach the renderer as rejections (#315 item 9)', () => {
  it.each(['view-read-only', 'ipc-gate-breached'])('%s rejects with its name', async (error) => {
    const invoke = refusingInvoke(async () => ({ ok: false, error }))
    await expect(invoke('config:save')).rejects.toThrow(error)
  })

  it.each([
    [{ ok: false, error: 'busy' }],
    [{ ok: false, error: 'view-read-only', code: 'x' }],
    [{ ok: true, error: 'view-read-only' }],
    [null], [[]], ['view-read-only'], [{ events: [] }],
  ])('any other answer passes through unchanged: %j', async (answer) => {
    expect(gateRefusal(answer)).toBeNull()
    expect(await refusingInvoke(async () => answer)('x')).toBe(answer)
  })

  it('both preloads route every invoke through it, and the toast says a refusal plainly', () => {
    const gated = fs.readFileSync(path.join(ROOT, 'src/preload/gated-ipc.ts'), 'utf8')
    expect(gated).toContain('invoke: refusingInvoke(')
    expect(gated.match(/electronIpc\.invoke\(/g)).toHaveLength(1)
    // Electron's own ipcRenderer is reachable only under another name, and
    // only gatedIpc() calls it (the main window's preload and the overlay's).
    for (const [file, line] of [
      ['src/preload/index.ts', "import { contextBridge, ipcRenderer as electronIpc, webUtils } from 'electron'"],
      ['src/preload/overlay.ts', "import { contextBridge, ipcRenderer as electronIpc } from 'electron'"],
    ]) {
      const preload = fs.readFileSync(path.join(ROOT, file), 'utf8')
      expect(preload, file).toContain(line)
      expect(preload, file).toContain('const ipcRenderer = gatedIpc(electronIpc)')
      expect(preload.match(/electronIpc\b/g), file).toHaveLength(2)
    }
    const preloads = fs.readdirSync(path.join(ROOT, 'src/preload')).filter((f) => /\.tsx?$/.test(f) && f !== 'gated-ipc.ts')
    for (const f of preloads) expect(fs.readFileSync(path.join(ROOT, 'src/preload', f), 'utf8'), f).not.toMatch(/ipcRenderer\s*\}\s*from 'electron'|ipcRenderer,.*from 'electron'/)
    const app = fs.readFileSync(path.join(ROOT, 'src/renderer/src/App.tsx'), 'utf8')
    expect(app).toContain("installRejectionToast(() => t('common.unexpectedError'), () => t('bundleView.notInView'))")
  })
})

describe('the preload announces a breach to the page', () => {
  it('fires GATE_BREACHED_EVENT on ipc-gate-breached only, and still rejects', async () => {
    const { GATE_BREACHED_EVENT } = await import('../src/core/gate-refusal')
    const { gatedIpc } = await import('../src/preload/gated-ipc')
    const target = new EventTarget()
    vi.stubGlobal('window', target)
    try {
      const seen = vi.fn()
      target.addEventListener(GATE_BREACHED_EVENT, seen)
      let answer: unknown = { ok: false, error: 'view-read-only' }
      const ipc = gatedIpc({ invoke: async () => answer } as never)
      await expect(ipc.invoke('config:save')).rejects.toThrow('view-read-only')
      expect(seen).not.toHaveBeenCalled()
      answer = { ok: false, error: 'ipc-gate-breached' }
      await expect(ipc.invoke('events:query')).rejects.toThrow('ipc-gate-breached')
      expect(seen).toHaveBeenCalledOnce()
    } finally { vi.unstubAllGlobals() }
  })
})

describe('closing a view, from the banner or the top bar', () => {
  it('goes through bundleView:close, before and without the live project\'s leave question', () => {
    const app = fs.readFileSync(path.join(ROOT, 'src/renderer/src/App.tsx'), 'utf8')
    const close = app.slice(app.indexOf('const closeProject = async'), app.indexOf('await leaveProject(t, () => flushSync(() => setProject(null)))'))
    expect(close.indexOf('await closeView(); return')).toBeGreaterThan(0)
    expect(close.indexOf('await closeView(); return')).toBeLessThan(close.indexOf('confirmLeaveProject('))
    expect(app).toContain("const closed = await window.redlog.bundleView.close()")
    expect(app).toContain('<BundleViewBanner onClose={closeView} />')
    expect(app).toContain('<GateBreachedBanner />')
  })
})

describe('the banner facts as read back from view-complete.json', () => {
  const write = (content: unknown): string => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'view-complete.json'), typeof content === 'string' ? content : JSON.stringify(content))
    return dir
  }

  it('sanitizes every bundle string and drops a malformed fingerprint', () => {
    const dir = write({ v: 2, completedAt: 5, category: 'verified', rows: 3, stubs: 1, inexact: 0, signersMore: 0, keyChangesMore: 0, keyChanges: [],
      signers: [{ fingerprint: FP, operatorId: 'op‮evil\u0007' }, { fingerprint: 'not-hex', operatorId: 'x' }, { fingerprint: FP, operatorId: 'x'.repeat(500) }] })
    const s = readViewSummary(dir, 'view-complete.json')!
    expect(s.signers).toHaveLength(2)
    expect(s.signers[0]).toEqual({ fingerprint: FP, operatorId: 'opevil' })
    expect([...s.signers[1].operatorId].length).toBe(200)
  })

  it('the logged rows withheld are a count; a file without one (before it was recorded) reads 0', () => {
    expect(readViewSummary(write({ v: 2, category: 'verified', loggedWithheld: 6 }), 'view-complete.json')!.loggedWithheld).toBe(6)
    expect(readViewSummary(write({ v: 2, category: 'verified' }), 'view-complete.json')!.loggedWithheld).toBe(0)
    expect(readViewSummary(write({ v: 2, category: 'verified', loggedWithheld: -1 }), 'view-complete.json')!.loggedWithheld).toBe(0)
  })

  it('caps the lists', () => {
    const many = Array.from({ length: MAX_SUMMARY_ITEMS + 10 }, () => ({ fingerprint: FP, operatorId: 'op' }))
    expect(readViewSummary(write({ v: 2, category: 'verified', signers: many }), 'view-complete.json')!.signers).toHaveLength(MAX_SUMMARY_ITEMS)
  })

  it('a v1 file (before B2c) gives the category and date only', () => {
    expect(readViewSummary(write({ v: 1, completedAt: 7, category: 'notAuthenticated' }), 'view-complete.json')).toMatchObject({ v: 1, completedAt: 7, category: 'notAuthenticated', signers: [] })
  })

  it.each([
    ['a verdict a view does not open with', { v: 2, category: 'failed' }],
    ['not JSON', '{'],
    ['not an object', '"verified"'],
  ])('%s: null', (_label, content) => {
    expect(readViewSummary(write(content), 'view-complete.json')).toBeNull()
  })

  it('a link in place of the file: null', () => {
    const dir = tmp()
    const target = path.join(tmp(), 'elsewhere.json')
    fs.writeFileSync(target, JSON.stringify({ v: 2, category: 'verified' }))
    try { fs.symlinkSync(target, path.join(dir, 'view-complete.json')) } catch { return }
    expect(readViewSummary(dir, 'view-complete.json')).toBeNull()
  })
})

describe('bundleView:info', () => {
  type Handler = (event: unknown, ...args: unknown[]) => unknown
  const handlers = (current: () => { id: string; dir: string; projectDir: string } | null) => {
    const map = new Map<string, Handler>()
    registerBundleViewIpc({ handle: (c: string, fn: Handler) => { map.set(c, fn) } } as never,
      { getMainWindow: () => null, importer: {} as never, session: { open: vi.fn(), close: vi.fn(), current } as never })
    return map
  }

  it('the open view\'s id and facts; null outside a view', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'view-complete.json'), JSON.stringify({ v: 2, completedAt: 1, category: 'verified', signers: [] }))
    expect(handlers(() => ({ id: 'abc', dir, projectDir: path.join(dir, 'project') })).get('bundleView:info')!({})).toMatchObject({ id: 'abc', summary: { category: 'verified' } })
    expect(handlers(() => null).get('bundleView:info')!({})).toBeNull()
  })
})

describe('the query worker reads a view\'s bodies through the view\'s files (#315 B3)', () => {
  it('a view opened in the worker without its files is refused, before anything opens', () => {
    expect(() => openReadonlyProjectDB(tmp(), 'eng', { archived: true, view: true })).toThrow('view-files-unreadable')
  })

  it('main passes the view folder, and the worker opens the view\'s files from it', () => {
    const index = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8')
    expect(index).toContain("archived: true, ...(files ? { viewDir: files.viewDir } : {}) }")
    const worker = fs.readFileSync(path.join(ROOT, 'src/main/services/query-worker.ts'), 'utf8')
    expect(worker).toContain('viewFiles: ViewFiles.open(command.context.viewDir) ?? undefined, view: true')
  })
})
