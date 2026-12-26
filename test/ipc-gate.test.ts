// #315 gap 3: the gate's own behaviour, and its runtime audit, on a fake ipcMain.
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: {} }))

import { EventEmitter } from 'node:events'
import { createGatedIpc, GATE_BREACHED, VIEW_READ_ONLY, type IpcMode } from '../src/main/ipc/gate'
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

/** A webContents as Electron hands it over: its own listeners on the
 *  renderer-traffic events already there, an ipc and one frame. */
function fakeContents(id = 1) {
  const wc = new EventEmitter() as EventEmitter & Record<string, unknown>
  for (const e of ['-ipc-message', '-ipc-message-sync', '-ipc-invoke', '-ipc-ports']) wc.on(e, () => {})
  const frame = { ipc: new FakeIpcMain(), url: 'app://x' }
  Object.assign(wc, { id, ipc: new FakeIpcMain(), mainFrame: { framesInSubtree: [frame] }, isDestroyed: () => false })
  return { wc: wc as never, frame, raw: wc }
}

function audited(mode: IpcMode = 'live', setup?: (real: FakeIpcMain) => void, extra: Partial<Parameters<typeof createGatedIpc>[1]> = {}) {
  const real = new FakeIpcMain()
  setup?.(real) // what Electron registers before the gate exists
  let current = mode
  const breaches: string[][] = []
  const ipc = createGatedIpc(real as never, { mode: () => current, log: () => {}, onBreach: (p) => { breaches.push(p) }, defer: (fn) => fn(), ...extra })
  ipc.handle(ALLOW_INVOKE, () => 'rows')
  ipc.handle(DENY_INVOKE, () => 'saved')
  ipc.on(ALLOW_MESSAGE, () => {})
  ipc.once(DENY_MESSAGE, () => {})
  return { real, ipc, breaches, setMode: (m: IpcMode) => { current = m } }
}

describe('the gate audit (runtime check for IPC registered around the gate)', () => {
  it('finds nothing when every registration went through the gate, and accepts what Electron had registered first', () => {
    const a = audited('live', (r) => { r._invokeHandlers.set('IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN', () => {}) })
    const c = fakeContents()
    a.ipc.watchContents(c.wc)
    expect(a.ipc.audit([c.wc])).toEqual([])
    expect(a.ipc.canEnterView([c.wc])).toEqual({ ok: true })
    expect(a.breaches).toEqual([])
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

  it('a once wrapper that fired and was removed by Electron leaves the counts equal', () => {
    const a = audited()
    a.real.emit(DENY_MESSAGE, {}) // fires the once wrapper; EventEmitter drops it
    expect(a.ipc.audit()).toEqual([])
  })

  it('a listener added later on any renderer-traffic event of a webContents is a breach', () => {
    for (const event of ['-ipc-message', '-ipc-message-sync', '-ipc-invoke', '-ipc-ports', 'ipc-message', 'ipc-message-sync', 'console-message']) {
      const a = audited()
      const c = fakeContents()
      a.ipc.watchContents(c.wc)
      c.raw.on(event, () => {})
      expect(a.ipc.audit([c.wc]).join('\n'), event).toMatch(new RegExp(`'${event}' listener\\(s\\) added`))
    }
  })

  it('a listener replacing one of Electron\'s on a renderer-traffic event is a breach, though the count is the same', () => {
    const a = audited()
    const c = fakeContents()
    a.ipc.watchContents(c.wc)
    c.raw.removeAllListeners('-ipc-invoke')
    c.raw.on('-ipc-invoke', () => {})
    expect(a.ipc.audit([c.wc]).join('\n')).toMatch(/'-ipc-invoke' listener\(s\) added/)
  })

  it('more listeners on any other event than at first sight is a breach, beyond the app\'s own events', () => {
    const a = audited()
    const c = fakeContents()
    c.raw.on('page-title-updated', () => {}) // the window's, in the same task: in the baseline
    a.ipc.watchContents(c.wc)
    c.raw.on('will-navigate', () => {}) // windows.ts: allowed, up to one
    c.raw.on('did-start-loading', () => {}) // ipc/runtime.ts: lifecycle
    expect(a.ipc.audit([c.wc])).toEqual([])
    c.raw.on('page-title-updated', () => {})
    expect(a.ipc.audit([c.wc]).join('\n')).toMatch(/'page-title-updated' has 2 listener\(s\), 1 when first seen/)
    const b = audited()
    const d = fakeContents()
    b.ipc.watchContents(d.wc)
    d.raw.on('before-input-event', () => {})
    d.raw.on('before-input-event', () => {})
    expect(b.ipc.audit([d.wc]).join('\n')).toMatch(/'before-input-event' has 2/)
  })

  it('takes the count baseline after the current task, so the window\'s and the app\'s own listeners are in it', () => {
    const deferred: Array<() => void> = []
    const a = audited('live', undefined, { defer: (fn) => { deferred.push(fn) } })
    const c = fakeContents()
    a.ipc.watchContents(c.wc) // web-contents-created
    c.raw.on('page-title-updated', () => {}) // BrowserWindow, same task
    c.raw.on('ipc-message', () => {}) // not a count: renderer events are by identity from now
    deferred.splice(0).forEach((fn) => fn())
    expect(a.breaches.flat().join('\n')).toMatch(/'ipc-message' listener\(s\) added/)
    expect(a.breaches.flat().join('\n')).not.toMatch(/page-title-updated/)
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
    const c = fakeContents()
    a.ipc.watchContents(c.wc)
    expect(a.breaches).toHaveLength(0)
    c.frame.ipc.on('late:listener', () => {})
    c.raw.emit('did-frame-finish-load')
    expect(a.breaches).toHaveLength(1)
    expect(a.breaches[0].join(' ')).toMatch(/per-frame: ipc registration \(late:listener\)/)
  })

  it('a destroyed webContents is skipped', () => {
    const a = audited()
    const c = fakeContents()
    a.ipc.watchContents(c.wc)
    c.raw.on('ipc-message', () => {})
    c.raw.isDestroyed = () => true
    expect(a.ipc.audit([c.wc])).toEqual([])
  })

  it('a handled scheme that is not allowlisted is a breach; the allowlisted one is not', () => {
    const handled = new Set(['redlog-screenshot'])
    const protocol = { isProtocolHandled: (s: string) => handled.has(s) }
    const a = audited('live', undefined, { protocol, schemes: ['redlog-screenshot', 'redlog', 'app'] })
    expect(a.ipc.audit()).toEqual([])
    handled.add('app')
    expect(a.ipc.audit().join('\n')).toMatch(/'app' is handled and not allowlisted/)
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
    const c = fakeContents()
    a.ipc.watchContents(c.wc)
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
