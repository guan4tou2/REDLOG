// #315 gap 3: the gate's own behaviour, and its runtime audit, on a fake ipcMain.
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: {}, app: { prependListener: () => {} } }))

import { EventEmitter } from 'node:events'
import { createGatedIpc, GATE_BREACHED, QUIT_AFTER_BREACH, VIEW_READ_ONLY, type IpcMode } from '../src/main/ipc/gate'
import { listenersByEvent } from '../src/main/ipc/first-sight'
import { IPC_VIEW_POLICY } from '../src/main/ipc/view-policy'

type Fn = (...args: unknown[]) => unknown

function fakeIpcMain() {
  const handlers = new Map<string, Fn>()
  const listeners = new Map<string, Set<Fn>>()
  const onceOf = new Map<Fn, Fn>()
  return {
    handlers,
    listeners,
    real: {
      handle: (c: string, f: Fn) => { handlers.set(c, f) },
      handleOnce: (c: string, f: Fn) => { handlers.set(c, f) },
      removeHandler: (c: string) => { handlers.delete(c) },
      on(c: string, f: Fn) { (listeners.get(c) ?? listeners.set(c, new Set()).get(c)!).add(f); return this },
      // As an EventEmitter does: the listener leaves after it fires once.
      once(c: string, f: Fn) {
        const set = listeners.get(c) ?? listeners.set(c, new Set()).get(c)!
        const fire: Fn = (...a) => { set.delete(fire); return f(...a) }
        onceOf.set(f, fire)
        set.add(fire)
        return this
      },
      removeListener(c: string, f: Fn) { listeners.get(c)?.delete(onceOf.get(f) ?? f); return this }
    }
  }
}

function setup(mode: IpcMode) {
  const fake = fakeIpcMain()
  let current = mode
  const log = vi.fn()
  const ipc = createGatedIpc(fake.real as never, { mode: () => current, log })
  return { ...fake, ipc, log, setMode: (m: IpcMode) => { current = m } }
}

const DENY_INVOKE = 'config:save'
const DENY_MESSAGE = 'terminal:write'
const ALLOW_INVOKE = 'events:query'
const ALLOW_MESSAGE = 'overlay:autosize'

describe('the IPC gate', () => {
  it('the channels these tests use have the policy the tests assume', () => {
    expect(IPC_VIEW_POLICY[DENY_INVOKE]).toBe('deny')
    expect(IPC_VIEW_POLICY[DENY_MESSAGE]).toBe('deny')
    expect(IPC_VIEW_POLICY[ALLOW_INVOKE]).toBe('allow')
    expect(IPC_VIEW_POLICY[ALLOW_MESSAGE]).toBe('allow')
  })

  it('outside a view, allow and deny channels both run unchanged', async () => {
    const g = setup('live')
    g.ipc.handle(DENY_INVOKE, (_e, x) => ({ saved: x }))
    g.ipc.handle(ALLOW_INVOKE, () => 'rows')
    expect(await g.handlers.get(DENY_INVOKE)!({}, 1)).toEqual({ saved: 1 })
    expect(await g.handlers.get(ALLOW_INVOKE)!({})).toBe('rows')
    const wrote = vi.fn()
    g.ipc.on(DENY_MESSAGE, wrote)
    for (const f of g.listeners.get(DENY_MESSAGE)!) f({}, 'ls\n')
    expect(wrote).toHaveBeenCalledWith({}, 'ls\n')
  })

  it('in a view, a deny invoke answers view-read-only and its handler does not run', () => {
    const g = setup('view')
    const handler = vi.fn(() => 'wrote')
    g.ipc.handle(DENY_INVOKE, handler)
    expect(g.handlers.get(DENY_INVOKE)!({}, 'x')).toBe(VIEW_READ_ONLY)
    expect(VIEW_READ_ONLY).toEqual({ ok: false, error: 'view-read-only' })
    expect(handler).not.toHaveBeenCalled()
  })

  it('in a view, a deny message is dropped and logged; an allow one runs', () => {
    const g = setup('view')
    const wrote = vi.fn()
    const sized = vi.fn()
    g.ipc.on(DENY_MESSAGE, wrote)
    g.ipc.on(ALLOW_MESSAGE, sized)
    for (const f of g.listeners.get(DENY_MESSAGE)!) f({}, 'rm -rf\n')
    for (const f of g.listeners.get(ALLOW_MESSAGE)!) f({}, 10)
    expect(wrote).not.toHaveBeenCalled()
    expect(g.log).toHaveBeenCalledWith(`[ipc] dropped ${DENY_MESSAGE}: view-read-only`)
    expect(sized).toHaveBeenCalledWith({}, 10)
  })

  it('reads the mode on every call, not at registration', () => {
    const g = setup('live')
    const handler = vi.fn(() => 'ok')
    g.ipc.handle(DENY_INVOKE, handler)
    g.setMode('view')
    expect(g.handlers.get(DENY_INVOKE)!({})).toBe(VIEW_READ_ONLY)
    g.setMode('live')
    expect(g.handlers.get(DENY_INVOKE)!({})).toBe('ok')
  })

  it('refuses to register a channel the table does not name, in every method (fail-closed at startup)', () => {
    const g = setup('live')
    for (const name of ['nope:unlisted', 'constructor', '__proto__', 'hasOwnProperty']) {
      expect(() => g.ipc.handle(name, () => 1)).toThrow(/not in IPC_VIEW_POLICY/)
      expect(() => g.ipc.handleOnce(name, () => 1)).toThrow(/not in IPC_VIEW_POLICY/)
      expect(() => g.ipc.on(name, () => {})).toThrow(/not in IPC_VIEW_POLICY/)
      expect(() => g.ipc.once(name, () => {})).toThrow(/not in IPC_VIEW_POLICY/)
    }
    expect(g.handlers.size + g.listeners.size).toBe(0)
  })

  it('removeListener removes the wrapper it registered for that listener', () => {
    const g = setup('live')
    const a = vi.fn()
    g.ipc.on(ALLOW_MESSAGE, a)
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(1)
    g.ipc.removeListener(ALLOW_MESSAGE, a)
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(0)
  })

  it('the same listener added twice is two wrappers, and two removals remove both', () => {
    const g = setup('live')
    const a = vi.fn()
    g.ipc.on(ALLOW_MESSAGE, a)
    g.ipc.on(ALLOW_MESSAGE, a)
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(2)
    g.ipc.removeListener(ALLOW_MESSAGE, a)
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(1)
    g.ipc.removeListener(ALLOW_MESSAGE, a)
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(0)
    g.ipc.removeListener(ALLOW_MESSAGE, a) // nothing left: a no-op
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(0)
  })

  it('a once wrapper is forgotten when it fires, so a later removal finds the live one', () => {
    const g = setup('live')
    const a = vi.fn()
    g.ipc.on(ALLOW_MESSAGE, a)
    g.ipc.once(ALLOW_MESSAGE, a)
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(2)
    for (const f of [...g.listeners.get(ALLOW_MESSAGE)!]) f({}, 1)
    expect(a).toHaveBeenCalledTimes(2)
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(1) // the once one is gone
    // A stale once wrapper would be the one "removed" here, leaving `on` behind.
    g.ipc.removeListener(ALLOW_MESSAGE, a)
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(0)
  })

  it('a once listener removed before it fires is removed', () => {
    const g = setup('live')
    const a = vi.fn()
    g.ipc.once(ALLOW_MESSAGE, a)
    g.ipc.removeListener(ALLOW_MESSAGE, a)
    expect(g.listeners.get(ALLOW_MESSAGE)!.size).toBe(0)
  })

  it('the table is frozen, so no code can reclassify a channel at run time', () => {
    expect(Object.isFrozen(IPC_VIEW_POLICY)).toBe(true)
  })
})

// The runtime audit: what Electron's own shapes look like, faked with an
// EventEmitter plus the private `_invokeHandlers` map Electron keeps.

class FakeIpcMain extends EventEmitter {
  _invokeHandlers = new Map<string, Fn>()
  constructor() { super(); this.on('error', () => {}) } // as Electron's IpcMainImpl does
  handle(c: string, f: Fn) {
    if (this._invokeHandlers.has(c)) throw new Error(`second handler for ${c}`)
    this._invokeHandlers.set(c, f)
  }
  // Electron's own: a closure of its own around the listener.
  handleOnce(c: string, f: Fn) { this.handle(c, (...a: unknown[]) => { this.removeHandler(c); return f(...a) }) }
  removeHandler(c: string) { this._invokeHandlers.delete(c) }
}

const noop = (): void => {}

/** A webContents as Electron 45 hands it to web-contents-created: `_init`'s
 *  own listeners (none on the IPC events: IPC is dispatched natively), an
 *  ipc, one frame, and a session whose protocol handles nothing. */
function fakeContents(id = 1, handled: Set<string> = new Set()) {
  const wc = new EventEmitter() as EventEmitter & Record<string, unknown>
  for (const e of ['-will-add-new-contents', '-add-new-contents', '-run-dialog', '-cancel-dialogs', 'newListener', 'removeListener']) wc.on(e, () => {})
  const frame = { ipc: new FakeIpcMain(), url: 'app://x' }
  const session = { protocol: { isProtocolHandled: (s: string) => handled.has(s) } }
  Object.assign(wc, { id, ipc: new FakeIpcMain(), mainFrame: { framesInSubtree: [frame] }, session, isDestroyed: () => false })
  return { wc: wc as never, frame, raw: wc, handled }
}

/** What BrowserWindow and the app add in the task that creates the main
 *  window (windows.ts, context-menu.ts, window-show.ts, index.ts, overlay.ts). */
function asCreated(raw: EventEmitter): void {
  for (const e of ['unresponsive', 'responsive', 'destroyed']) raw.on(e, () => {})
  raw.on('will-navigate', () => {})
  raw.on('context-menu', () => {})
  raw.on('before-input-event', () => {})
  raw.on('before-input-event', () => {})
  raw.once('did-finish-load', () => {})
}

function audited(mode: IpcMode = 'live', setup?: (real: FakeIpcMain) => void, extra: Partial<Parameters<typeof createGatedIpc>[1]> = {}) {
  const real = new FakeIpcMain()
  setup?.(real) // what Electron registers before the gate exists
  let current = mode
  const breaches: string[][] = []
  const deferred: Array<() => void> = []
  const ipc = createGatedIpc(real as never, { mode: () => current, log: () => {}, onBreach: (p) => { breaches.push(p) }, defer: (fn) => { deferred.push(fn) }, ...extra })
  ipc.handle(ALLOW_INVOKE, () => 'rows')
  ipc.handle(DENY_INVOKE, () => 'saved')
  ipc.on(ALLOW_MESSAGE, () => {})
  ipc.once(DENY_MESSAGE, () => {})
  /** End the creating task: watchContents records what was added in it. */
  const endTask = (): void => { deferred.splice(0).forEach((fn) => fn()) }
  /** Electron creates a contents; the window and the app add theirs in the same task. */
  const created = (id = 1, handled?: Set<string>) => {
    const c = fakeContents(id, handled)
    ipc.watchContents(c.wc)
    asCreated(c.raw)
    endTask()
    return c
  }
  return { real, ipc, breaches, endTask, created, setMode: (m: IpcMode) => { current = m } }
}

describe('the gate audit (runtime check for IPC registered around the gate)', () => {
  it('finds nothing when every registration went through the gate, and accepts what Electron had registered first', () => {
    const a = audited('live', (r) => { r._invokeHandlers.set('IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN', () => {}) })
    const c = a.created()
    expect(a.ipc.audit([c.wc])).toEqual([])
    expect(a.ipc.canEnterView([c.wc])).toEqual({ ok: true })
    expect(a.breaches).toEqual([])
  })

  it('blocks Electron\'s shared-texture handler in a view and passes it through outside one', () => {
    const electrons = vi.fn(() => 'released')
    const a = audited('live', (r) => { r._invokeHandlers.set('IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN', electrons) })
    const handler = a.real._invokeHandlers.get('IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN') as Fn
    expect(handler({}, 'tex')).toBe('released')
    a.setMode('view')
    expect(handler({}, 'tex')).toBe(VIEW_READ_ONLY)
    expect(electrons).toHaveBeenCalledTimes(1)
    // The wrapper is what the audit accepts, in either mode.
    expect(a.ipc.audit([a.created().wc])).toEqual([])
  })

  it('accepts Electron\'s own by identity, not by name: the same name registered later is a finding', () => {
    const a = audited()
    a.real._invokeHandlers.set('IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN', () => {})
    expect(a.ipc.audit().join('\n')).toMatch(/IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN/)
    const b = audited()
    b.real.on('error', () => {}) // a second error listener, after the gate
    expect(b.ipc.audit().join('\n')).toMatch(/"error"/)
    // Present at creation but not under one of Electron's names: not accepted.
    const c = audited('live', (r) => { r.on('a:b', () => {}); r._invokeHandlers.set('evil:early', () => 1) })
    const found = c.ipc.audit().join('\n')
    expect(found).toMatch(/"a:b"/)
    expect(found).toMatch(/evil:early/)
  })

  it('handleOnce is built in the gate, so the handler on ipcMain is the gate\'s own and runs once', () => {
    const a = audited()
    const fn = vi.fn(() => 'once')
    a.ipc.handleOnce('app:cliPath', fn)
    expect(a.ipc.audit()).toEqual([]) // Electron's handleOnce closure would be a finding here
    expect(a.real._invokeHandlers.get('app:cliPath')!({})).toBe('once')
    expect(a.real._invokeHandlers.has('app:cliPath')).toBe(false)
    expect(fn).toHaveBeenCalledOnce()
    expect(a.ipc.audit()).toEqual([]) // fired and gone is not "removed outside the gate"
  })

  it('a listener added straight to ipcMain is a breach, and view mode is refused from then on', () => {
    const a = audited()
    a.real.on(ALLOW_MESSAGE, () => {}) // e.g. an electron[name] the ratchet could not see
    const problems = a.ipc.audit()
    expect(problems.join('\n')).toMatch(/not registered through the gate/)
    expect(a.breaches).toHaveLength(1)
    expect(a.ipc.canEnterView([])).toMatchObject({ ok: false })
    // Live keeps running; a view gets nothing, allow channels included.
    expect(a.real._invokeHandlers.get(ALLOW_INVOKE)!({})).toBe('rows')
    a.setMode('view')
    expect(a.real._invokeHandlers.get(ALLOW_INVOKE)!({})).toBe(GATE_BREACHED)
    expect(a.real._invokeHandlers.get(DENY_INVOKE)!({})).toBe(GATE_BREACHED)
  })

  it('after a breach in a view, app:quit still runs and every other message, bundleView:close included, is dropped (#463 review)', () => {
    const a = audited()
    const quit = vi.fn()
    const close = vi.fn(() => ({ ok: true }))
    a.ipc.on(QUIT_AFTER_BREACH, quit)
    a.ipc.handle('bundleView:close', close)
    const other = vi.fn()
    a.ipc.on('overlay:moveToCorner', other)
    a.real.on(ALLOW_MESSAGE, () => {})
    expect(a.ipc.audit().length).toBeGreaterThan(0)
    a.setMode('view')
    a.real.emit(QUIT_AFTER_BREACH, {})
    a.real.emit('overlay:moveToCorner', {})
    expect(quit).toHaveBeenCalledOnce()
    expect(other).not.toHaveBeenCalled()
    expect(a.real._invokeHandlers.get('bundleView:close')!({})).toBe(GATE_BREACHED)
    expect(close).not.toHaveBeenCalled()
  })

  it('a listener on a channel nobody registered, and a foreign or replaced handler, are each a breach', () => {
    for (const poke of [
      (r: FakeIpcMain) => { r.on('evil:channel', () => {}) },
      (r: FakeIpcMain) => { r._invokeHandlers.set('evil:invoke', () => 1) },
      (r: FakeIpcMain) => { r._invokeHandlers.set(ALLOW_INVOKE, () => 'replaced') }
    ]) {
      const a = audited()
      poke(a.real)
      expect(a.ipc.audit().length, poke.toString()).toBeGreaterThan(0)
    }
  })

  it('a gated listener or handler removed on ipcMain behind the gate is a breach; removed through the gate it is not', () => {
    const a = audited()
    a.real.removeAllListeners(ALLOW_MESSAGE)
    expect(a.ipc.audit().join('\n')).toMatch(new RegExp(`listener\\(s\\) on "${ALLOW_MESSAGE}" removed outside the gate`))
    const b = audited()
    b.real.removeHandler(DENY_INVOKE)
    expect(b.ipc.audit().join('\n')).toMatch(new RegExp(`handler for "${DENY_INVOKE}" was removed or replaced outside the gate`))
    const c = audited()
    c.ipc.removeHandler(DENY_INVOKE)
    expect(c.ipc.audit()).toEqual([])
  })

  it('a once wrapper that fired and was removed by Electron leaves the counts equal', () => {
    const a = audited()
    a.real.emit(DENY_MESSAGE, {}) // fires the once wrapper; EventEmitter drops it
    expect(a.ipc.audit()).toEqual([])
  })

  it('no listener on a renderer-traffic event is accepted, later or before the gate\'s first sight', () => {
    const events = ['-ipc-message', '-ipc-message-sync', '-ipc-invoke', '-ipc-ports', 'ipc-message', 'ipc-message-sync', 'console-message']
    for (const event of events) {
      const a = audited()
      const c = a.created()
      c.raw.on(event, () => {})
      expect(a.ipc.audit([c.wc]).join('\n'), event).toMatch(new RegExp(`'${event}' listener\\(s\\); none may be registered`))
    }
    // The pre-gate hook probe: a web-contents-created listener that runs before
    // the gate's first sight (a dependency's, at import time) attaches them.
    for (const event of events) {
      const a = audited()
      const c = fakeContents()
      c.raw.on(event, () => {}) // there before first sight
      a.ipc.watchContents(c.wc)
      asCreated(c.raw)
      a.endTask()
      expect(a.breaches.flat().join('\n'), event).toMatch(new RegExp(`'${event}'`))
    }
  })

  it('the pre-gate hook probe through first sight: what ipc/first-sight.ts recorded is the baseline, the renderer pins still hold', () => {
    const c = fakeContents()
    c.raw.on('ipc-message', () => {}) // a hook that prepended itself before first-sight.ts
    c.raw.on('page-title-updated', () => {}) // Electron's own, say
    const recorded = listenersByEvent(c.raw as never)
    const a = audited('live', undefined, { firstSight: (wc) => (wc === c.wc ? recorded : undefined) })
    c.raw.on('page-title-updated', () => {}) // added before the gate watches it: not first sight
    a.ipc.watchContents(c.wc)
    asCreated(c.raw)
    a.endTask()
    const found = a.breaches.flat().join('\n')
    expect(found).toMatch(/'ipc-message' listener\(s\); none may be registered/)
    expect(found).toMatch(/1 'page-title-updated' listener\(s\) added as it was created, at most 0/)
  })

  it('a webContents first sight has no record of is a finding (fail closed), not a fresh baseline', () => {
    const a = audited('live', undefined, { firstSight: () => undefined })
    const c = fakeContents()
    a.ipc.watchContents(c.wc)
    asCreated(c.raw)
    a.endTask()
    expect(a.breaches.flat().join('\n')).toMatch(/webContents 1: first sight has no record of it being created/)
    // With a record, the same contents is clean.
    const d = fakeContents(2)
    const recorded = listenersByEvent(d.raw as never)
    const b = audited('live', undefined, { firstSight: (wc) => (wc === d.wc ? recorded : undefined) })
    b.ipc.watchContents(d.wc)
    asCreated(d.raw)
    b.endTask()
    expect(b.breaches).toEqual([])
    expect(b.ipc.audit([d.wc])).toEqual([])
  })

  it('watchContents reports first sight displaced, at once and on each load, and not while it is first', () => {
    let first = true
    const a = audited('live', undefined, { firstSightIsFirst: () => first })
    const c = a.created()
    expect(a.breaches).toEqual([])
    first = false // code loaded later prepended ahead of it
    const d = fakeContents(2)
    a.ipc.watchContents(d.wc)
    expect(a.breaches.flat().join('\n')).toMatch(/first sight's listener is no longer the first on web-contents-created/)
    const n = a.breaches.length
    c.raw.emit('did-finish-load')
    expect(a.breaches.length).toBe(n + 1)
    expect(a.breaches.at(-1)!.join('\n')).toMatch(/no longer the first/)
    // A full audit, and so canEnterView, says it too.
    expect(a.ipc.audit([c.wc]).join('\n')).toMatch(/no longer the first/)
    expect(a.ipc.canEnterView([c.wc])).toMatchObject({ ok: false })
  })

  it('more listeners in the creating task than the window and the app add is a breach', () => {
    // One more than the window and the app add, on each of their events; one on any other.
    for (const event of ['will-navigate', 'context-menu', 'before-input-event', 'did-finish-load', 'page-title-updated']) {
      const a = audited()
      const c = fakeContents()
      a.ipc.watchContents(c.wc)
      asCreated(c.raw)
      c.raw.on(event, () => {})
      a.endTask()
      expect(a.breaches.flat().join('\n'), event).toMatch(new RegExp(`'${event}' listener\\(s\\) added as it was created`))
    }
  })

  it('swapping an app listener for another is a breach, though the count is the same (identity, not counts)', () => {
    for (const event of ['context-menu', 'will-navigate', 'before-input-event', 'destroyed', 'newListener']) {
      const a = audited()
      const c = a.created()
      expect(a.ipc.audit([c.wc])).toEqual([])
      const n = c.raw.listenerCount(event)
      c.raw.removeAllListeners(event)
      for (let i = 0; i < n; i++) c.raw.on(event, () => {})
      if (LATER.includes(event)) {
        // destroyed: up to 7 may come later (dependency installs); an 8th is a breach.
        for (let i = 0; i < 7; i++) c.raw.on(event, noop.bind(null))
      }
      expect(a.ipc.audit([c.wc]).join('\n'), event).toMatch(new RegExp(`'${event}' listener\\(s\\) added after it was created`))
    }
  })

  it('the lifecycle listeners ipc/runtime.ts adds may come and go, at most 7 at once', () => {
    for (const event of LATER) {
      const a = audited()
      const c = a.created()
      const added = Array.from({ length: 7 }, () => () => {})
      for (const l of added) c.raw.once(event, l)
      expect(a.ipc.audit([c.wc]), event).toEqual([])
      for (const l of added) c.raw.removeListener(event, l)
      c.raw.once(event, () => {})
      expect(a.ipc.audit([c.wc]), event).toEqual([])
      for (let i = 0; i < 7; i++) c.raw.on(event, () => {})
      expect(a.ipc.audit([c.wc]).join('\n'), event).toMatch(new RegExp(`8 '${event}' listener\\(s\\) added after it was created, at most 7`))
    }
  })

  it('Electron 45\'s navigation events get no listener after creation (its loadURL is native and adds none)', () => {
    for (const event of ['did-start-navigation', 'did-redirect-navigation', 'did-fail-load', 'did-navigate-in-page', 'did-stop-loading', 'did-finish-load', 'will-redirect']) {
      const a = audited()
      const c = a.created()
      c.raw.on(event, () => {})
      expect(a.ipc.audit([c.wc]).join('\n'), event).toMatch(new RegExp(`1 '${event}' listener\\(s\\) added after it was created, at most 0`))
    }
  })

  it('per-contents and per-frame ipc may hold only Electron\'s one error listener', () => {
    const pokes: Array<(c: ReturnType<typeof fakeContents>) => void> = [
      (c) => { (c.raw.ipc as FakeIpcMain).on('a:b', () => {}) },
      (c) => { (c.raw.ipc as FakeIpcMain).handle('a:b', () => 1) },
      (c) => { (c.raw.ipc as FakeIpcMain).on('error', () => {}) },
      (c) => { c.frame.ipc.on('a:b', () => {}) },
      (c) => { c.frame.ipc.handle('a:b', () => 1) }
    ]
    for (const poke of pokes) {
      const a = audited()
      const c = fakeContents()
      poke(c) // even before the first audit
      expect(a.ipc.audit([c.wc]).length, poke.toString()).toBeGreaterThan(0)
    }
  })

  it('watchContents audits again on each page and frame load', () => {
    const a = audited()
    const c = a.created()
    expect(a.breaches).toHaveLength(0)
    c.frame.ipc.on('late:listener', () => {})
    c.raw.emit('did-frame-finish-load')
    expect(a.breaches).toHaveLength(1)
    expect(a.breaches[0].join(' ')).toMatch(/per-frame: ipc registration \(late:listener\)/)
  })

  it('a destroyed webContents is skipped', () => {
    const a = audited()
    const c = a.created()
    c.raw.on('ipc-message', () => {})
    c.raw.isDestroyed = () => true
    expect(a.ipc.audit([c.wc])).toEqual([])
  })

  it('a handled scheme that is not allowlisted, or an intercepted http, https or file, is a breach, on any session', () => {
    const handled = new Set(['redlog-screenshot'])
    const protocol = { isProtocolHandled: (s: string) => handled.has(s) }
    const a = audited('live', undefined, { protocol, schemes: ['redlog-screenshot', 'redlog', 'app'] })
    const c = a.created()
    expect(a.ipc.audit([c.wc])).toEqual([])
    handled.add('app')
    expect(a.ipc.audit([c.wc]).join('\n')).toMatch(/'app' is handled on the default session and not allowlisted/)
    handled.delete('app')
    handled.add('file')
    expect(a.ipc.audit([c.wc]).join('\n')).toMatch(/'file' is intercepted on the default session/)
    handled.delete('file')
    // A contents on another session: its own protocol is asked too.
    c.handled.add('https')
    expect(a.ipc.audit([c.wc]).join('\n')).toMatch(/'https' is intercepted on session 1/)
  })

  it('in a view, a gated message that carries ports is dropped, on an allow channel too', () => {
    const a = audited('view')
    const seen = vi.fn()
    a.ipc.on('overlay:autosize', seen)
    const port = {}
    a.real.emit('overlay:autosize', { ports: [port] }, 1)
    expect(seen).not.toHaveBeenCalled()
    a.real.emit('overlay:autosize', { ports: [] }, 2)
    expect(seen).toHaveBeenCalledTimes(1)
    a.setMode('live')
    a.real.emit('overlay:autosize', { ports: [port] }, 3)
    expect(seen).toHaveBeenCalledTimes(2)
  })

  it('reauditIfView audits only while a view is open; canEnterView needs the contents', () => {
    const a = audited()
    const c = a.created()
    c.raw.on('console-message', () => {})
    expect(a.ipc.reauditIfView([c.wc])).toEqual([])
    expect(a.breaches).toHaveLength(0)
    a.setMode('view')
    expect(a.ipc.reauditIfView([c.wc]).join('\n')).toMatch(/console-message/)
    expect(a.ipc.canEnterView([c.wc])).toMatchObject({ ok: false })
    // @ts-expect-error: the contents list is required
    expect(() => a.ipc.canEnterView()).toThrow()
  })

  it('an e2e fixture through overrideForTest replaces the handler and passes the audit; it keeps the channel\'s policy', () => {
    const a = audited('live', undefined, { testOverrides: true })
    a.ipc.overrideForTest(DENY_INVOKE, () => 'fixture')
    expect(a.ipc.audit()).toEqual([])
    expect(a.real._invokeHandlers.get(DENY_INVOKE)!({})).toBe('fixture')
    a.setMode('view')
    expect(a.real._invokeHandlers.get(DENY_INVOKE)!({})).toEqual(VIEW_READ_ONLY)
    expect(() => a.ipc.overrideForTest('not:classified', () => 1)).toThrow(/IPC_VIEW_POLICY/)
  })

  it('overrideForTest throws on a channel that is not an invoke channel, and adds no handler', () => {
    const a = audited('live', undefined, { testOverrides: true })
    expect(() => a.ipc.overrideForTest(ALLOW_MESSAGE, () => 'fixture')).toThrow(/not an invoke channel/)
    expect(() => a.ipc.overrideForTest(DENY_MESSAGE, () => 'fixture')).toThrow(/not an invoke channel/)
    expect(a.real._invokeHandlers.has(ALLOW_MESSAGE)).toBe(false)
    expect(a.real._invokeHandlers.has(DENY_MESSAGE)).toBe(false)
    // A handleOnce channel is an invoke channel, after it has fired too.
    a.ipc.handleOnce('app:cliPath', () => 'once')
    a.real._invokeHandlers.get('app:cliPath')!({})
    a.ipc.overrideForTest('app:cliPath', () => 'fixture')
    expect(a.real._invokeHandlers.get('app:cliPath')!({})).toBe('fixture')
    expect(a.ipc.audit()).toEqual([])
  })

  it('overrideForTest throws outside an e2e launch', () => {
    const a = audited('live')
    expect(() => a.ipc.overrideForTest(DENY_INVOKE, () => 'fixture')).toThrow(/e2e launch only/)
    expect(a.real._invokeHandlers.get(DENY_INVOKE)!({})).toBe('saved')
  })

  it('a raw removeHandler + handle on ipcMain is still a breach, with test overrides on', () => {
    const a = audited('live', undefined, { testOverrides: true })
    a.real.removeHandler(ALLOW_INVOKE)
    a.real.handle(ALLOW_INVOKE, () => 'fixture') // what the e2e specs did before
    expect(a.ipc.audit().join('\n')).toMatch(new RegExp(`the handler for "${ALLOW_INVOKE}" was not registered through the gate`))
    expect(a.breaches).toHaveLength(1)
  })
})

const LATER = ['did-start-loading', 'destroyed', 'render-process-gone']
