// #179: the one wrapper for IPC handlers of the open project, and the one
// answer it gives when that project is not the one the call was for.
import { describe, expect, it, vi } from 'vitest'
import { handle, projectGate, type ProjectGate } from '../src/main/ipc/handle'
import { PROJECT_CHANGED, isProjectChanged, unlessProjectChanged } from '../src/core/ipc-outcome'

type Handler = (event: unknown, ...args: unknown[]) => unknown

function registry(): { ipcMain: { handle: (channel: string, fn: Handler) => void }; call: (channel: string, ...args: unknown[]) => unknown } {
  const handlers = new Map<string, Handler>()
  return {
    ipcMain: { handle: (channel, fn) => { handlers.set(channel, fn) } },
    call: (channel, ...args) => handlers.get(channel)!({}, ...args)
  }
}

function openGate(initial: string | null): ProjectGate & { open: string | null } {
  const gate = { open: initial, openProjectId: () => gate.open }
  return gate
}

describe('handle with needsProject', () => {
  it('runs the handler for the open project and hands it that project', () => {
    const { ipcMain, call } = registry()
    const gate = openGate('eng-a')
    handle(ipcMain, 'x:read', { needsProject: true, gate }, (c, n: number) => ({ projectId: c.projectId, n }))
    expect(call('x:read', 2)).toEqual({ projectId: 'eng-a', n: 2 })
  })

  it('answers PROJECT_CHANGED when no project is open, without running the handler', () => {
    const { ipcMain, call } = registry()
    const fn = vi.fn()
    handle(ipcMain, 'x:read', { needsProject: true, gate: openGate(null) }, fn)
    expect(call('x:read')).toBe(PROJECT_CHANGED)
    expect(fn).not.toHaveBeenCalled()
  })

  it('answers PROJECT_CHANGED when the call names another project, and reads the claim defensively', () => {
    const { ipcMain, call } = registry()
    const fn = vi.fn(() => 'ran')
    const claimedProject = (args: unknown[]): unknown => (args[0] as { projectId?: unknown } | undefined)?.projectId
    handle(ipcMain, 'x:read', { needsProject: true, gate: openGate('eng-a'), claimedProject }, fn)
    expect(call('x:read', { projectId: 'eng-b' })).toBe(PROJECT_CHANGED)
    expect(call('x:read', undefined)).toBe(PROJECT_CHANGED)
    expect(call('x:read', { projectId: 42 })).toBe(PROJECT_CHANGED)
    expect(fn).not.toHaveBeenCalled()
    expect(call('x:read', { projectId: 'eng-a' })).toBe('ran')
  })

  it('discards an async answer when the project changed before it settled', async () => {
    const { ipcMain, call } = registry()
    const gate = openGate('eng-a')
    handle(ipcMain, 'x:read', { needsProject: true, gate }, async () => { gate.open = 'eng-b'; return 'stale' })
    expect(await call('x:read')).toBe(PROJECT_CHANGED)
    gate.open = 'eng-a'
    handle(ipcMain, 'x:read2', { needsProject: true, gate }, async () => 'fresh')
    expect(await call('x:read2')).toBe('fresh')
  })

  it('keeps a write answer with recheck: false, and the handler can ask isCurrent itself', async () => {
    const { ipcMain, call } = registry()
    const gate = openGate('eng-a')
    const seen: boolean[] = []
    handle(ipcMain, 'x:write', { needsProject: true, gate, recheck: false }, async (c) => {
      seen.push(c.isCurrent())
      gate.open = 'eng-b'
      seen.push(c.isCurrent())
      return 'written'
    })
    expect(await call('x:write')).toBe('written')
    expect(seen).toEqual([true, false])
  })

  it('refuses invalid arguments with the channel\'s own answer, after the project check', () => {
    const { ipcMain, call } = registry()
    const gate = openGate('eng-a')
    const fn = vi.fn((_c: unknown, s: string) => s.length)
    handle(ipcMain, 'x:len', {
      needsProject: true, gate,
      validate: (args): [string] | null => (typeof args[0] === 'string' ? [args[0]] : null),
      invalid: -1
    }, fn)
    expect(call('x:len', 7)).toBe(-1)
    expect(call('x:len', 'abc')).toBe(3)
    gate.open = null
    expect(call('x:len', 7)).toBe(PROJECT_CHANGED)
  })

  it('lets a handler error reject as before', () => {
    const { ipcMain, call } = registry()
    handle(ipcMain, 'x:boom', { needsProject: true, gate: openGate('eng-a') }, () => { throw new Error('boom') })
    expect(() => call('x:boom')).toThrow('boom')
  })
})

describe('handle without needsProject', () => {
  it('validates and runs without a project', () => {
    const { ipcMain, call } = registry()
    handle(ipcMain, 'x:echo', {
      needsProject: false,
      validate: (args): [number] | null => (typeof args[0] === 'number' ? [args[0]] : null),
      invalid: null
    }, (n: number) => n * 2)
    expect(call('x:echo', 4)).toBe(8)
    expect(call('x:echo', 'x')).toBeNull()
  })
})

describe('projectGate', () => {
  it('is the engagement id while a project is open, and null otherwise', () => {
    let project: { id: string } | null = { id: 'p' }
    const gate = projectGate({ getActiveProject: () => project as never, getCurrentEngagementId: () => 'eng-a' })
    expect(gate.openProjectId()).toBe('eng-a')
    project = null
    expect(gate.openProjectId()).toBeNull()
  })
})

describe('the project-changed outcome', () => {
  it('is one frozen envelope that survives a structured clone', () => {
    expect(PROJECT_CHANGED).toEqual({ ok: false, error: 'project-changed' })
    expect(Object.isFrozen(PROJECT_CHANGED)).toBe(true)
    expect(isProjectChanged(structuredClone(PROJECT_CHANGED))).toBe(true)
    expect(isProjectChanged({ ok: false, error: 'busy' })).toBe(false)
    expect(isProjectChanged(null)).toBe(false)
    expect(isProjectChanged(false)).toBe(false)
  })

  it('unlessProjectChanged passes a value through and throws on the outcome', () => {
    expect(unlessProjectChanged({ items: [] })).toEqual({ items: [] })
    expect(() => unlessProjectChanged(structuredClone(PROJECT_CHANGED))).toThrow('project-changed')
  })
})
