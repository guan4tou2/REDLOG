// #179: scope:addTarget names the project it was pressed in. Another project
// open by the time the undo window closes answers PROJECT_CHANGED, and the
// config is neither read nor patched.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { registerScopeIpc } from '../src/main/ipc/scope'
import { PROJECT_CHANGED } from '../src/core/ipc-outcome'

type Handler = (_event: unknown, ...args: unknown[]) => unknown

describe('scope:addTarget', () => {
  let dir: string
  let open: string | null
  let patch: ReturnType<typeof vi.fn>
  let addTarget: Handler

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-179-scope-'))
    open = 'eng-A'
    patch = vi.fn(() => ({ ok: true }))
    const handlers = new Map<string, Handler>()
    registerScopeIpc({ handle: (name: string, fn: Handler) => { handlers.set(name, fn) } } as never, {
      openProjectDir: () => (open ? dir : null),
      hasProject: () => open !== null,
      scopeIsConfigured: () => true,
      configStore: { patch } as never,
      gate: { openProjectId: () => open }
    })
    addTarget = handlers.get('scope:addTarget')!
  })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  it('patches the open project the call names', () => {
    expect(addTarget({}, 'a.example', { expectProjectId: 'eng-A' })).toBe(true)
    expect(patch).toHaveBeenCalledWith(expect.objectContaining({ expectProjectId: 'eng-A' }))
  })

  it('answers PROJECT_CHANGED for another project, for no project and for no claim', () => {
    expect(addTarget({}, 'a.example', { expectProjectId: 'eng-B' })).toEqual(PROJECT_CHANGED)
    expect(addTarget({}, 'a.example')).toEqual(PROJECT_CHANGED)
    open = null
    expect(addTarget({}, 'a.example', { expectProjectId: 'eng-A' })).toEqual(PROJECT_CHANGED)
    expect(patch).not.toHaveBeenCalled()
  })

  it('keeps false for a target that is not one', () => {
    expect(addTarget({}, '  ', { expectProjectId: 'eng-A' })).toBe(false)
    expect(patch).not.toHaveBeenCalled()
  })
})
