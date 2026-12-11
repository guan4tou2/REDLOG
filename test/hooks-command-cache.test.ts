import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import * as cp from 'child_process'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return {
    ...actual,
    spawnSync: vi.fn(actual.spawnSync),
  }
})

const { detectHooksAsync, getCachedHooks, invalidateHooksCache, invalidateCommandCache } = await import('../src/core/hooks-manager')

describe('hook availability probing stays off the main thread', () => {
  beforeEach(() => {
    ;(cp.spawnSync as unknown as Mock).mockClear()
    invalidateHooksCache()
    invalidateCommandCache()
  })

  it('detectHooksAsync populates the cache', async () => {
    expect(getCachedHooks()).toBeNull()
    const hooks = await detectHooksAsync()
    expect(hooks.length).toBeGreaterThan(0)
    expect(getCachedHooks()).not.toBeNull()
    expect(getCachedHooks()!.length).toBe(hooks.length)
  })

  it('getCachedHooks returns immediately after detectHooksAsync', async () => {
    await detectHooksAsync()
    ;(cp.spawnSync as unknown as Mock).mockClear()
    const cached = getCachedHooks()
    expect(cached).not.toBeNull()
    expect(cached!.length).toBeGreaterThan(0)
  })

  it('invalidateHooksCache clears the cache', async () => {
    await detectHooksAsync()
    expect(getCachedHooks()).not.toBeNull()
    invalidateHooksCache()
    expect(getCachedHooks()).toBeNull()
  })
})

// #97: mitmproxy installed in a terminal while RedLog was open stayed "not
// installed" until a restart, because a miss was kept for the whole session.
describe('a command that was missing is looked for again', () => {
  it('finds a command installed after the first probe, once the miss has aged', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { detectHooks } = await import('../src/core/hooks-manager')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cmdcache-'))
    const oldPath = process.env.PATH
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      process.env.PATH = dir
      if (process.platform === 'win32') process.env.Path = dir
      invalidateHooksCache(); invalidateCommandCache()
      const mitm = (): boolean | undefined => detectHooks().find((h) => h.id === 'mitmproxy')?.available
      expect(mitm()).toBe(false)
      const file = path.join(dir, process.platform === 'win32' ? 'mitmdump.cmd' : 'mitmdump')
      fs.writeFileSync(file, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', { mode: 0o755 })
      invalidateHooksCache()
      expect(mitm()).toBe(false)               // the miss is still fresh
      vi.setSystemTime(Date.now() + 31_000)
      invalidateHooksCache()
      expect(mitm()).toBe(true)
    } finally {
      vi.useRealTimers()
      process.env.PATH = oldPath
      if (process.platform === 'win32') process.env.Path = oldPath
      fs.rmSync(dir, { recursive: true, force: true })
      invalidateHooksCache(); invalidateCommandCache()
    }
  })
})
