// #315 gap 3: the gate's own behaviour, on a fake ipcMain.
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: {} }))

import { createGatedIpc, VIEW_READ_ONLY, type IpcMode } from '../src/main/ipc/gate'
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
