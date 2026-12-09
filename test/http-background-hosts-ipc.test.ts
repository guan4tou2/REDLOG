import { beforeEach, describe, expect, it, vi } from 'vitest'

// The handler's scope filtering, with the project's config stubbed.
let scope: { targets: string[]; excludeTargets: string[]; personalDomains: string[] }
vi.mock('../src/core/config', async (importActual) => {
  const actual = await importActual<typeof import('../src/core/config')>()
  return { ...actual, loadConfig: () => ({ scope }) as never }
})
vi.mock('../src/core/project-manager', async (importActual) => ({
  ...await importActual<typeof import('../src/core/project-manager')>(),
  getProjectDir: () => '/nowhere'
}))
vi.mock('electron', () => ({ clipboard: {}, dialog: {}, ipcMain: {} }))

import { registerEventsIpc } from '../src/main/ipc/events'
import type { IpcContext } from '../src/main/ipc/types'

const candidates = [
  { host: 'work.example', requests: 5 },
  { host: 'barred.example', requests: 4 },
  { host: 'personal.example', requests: 3 },
  { host: 'telemetry.example', requests: 2 },
  { host: '127.0.0.1', requests: 1 }
]

function handler(ctx: Partial<IpcContext>): () => Promise<unknown> {
  const handlers = new Map<string, () => Promise<unknown>>()
  registerEventsIpc({ handle: (name: string, fn: () => Promise<unknown>) => handlers.set(name, fn) } as never, ctx as IpcContext)
  return handlers.get('http:backgroundHosts')!
}
const project = { id: 'eng-1' }
const withHosts = (read: IpcContext['readBrowserOwnHosts'] = async () => candidates): Partial<IpcContext> =>
  ({ getActiveProject: () => project as never, readBrowserOwnHosts: read })

beforeEach(() => { scope = { targets: [], excludeTargets: [], personalDomains: ['127.0.0.1'] } })

describe('http:backgroundHosts', () => {
  it('drops hosts that are in scope, excluded or already non-work, and totals the rest', async () => {
    scope = { targets: ['work.example'], excludeTargets: ['barred.example'], personalDomains: ['personal.example', '127.0.0.1'] }
    expect(await handler(withHosts())()).toEqual({ ok: true, hosts: [{ host: 'telemetry.example', requests: 2 }], requests: 2 })
  })

  it('keeps a candidate when no targets are configured, except what is already non-work', async () => {
    scope = { targets: [], excludeTargets: [], personalDomains: ['personal.example', '127.0.0.1'] }
    expect(await handler(withHosts())()).toEqual({
      ok: true, requests: 11,
      hosts: [{ host: 'work.example', requests: 5 }, { host: 'barred.example', requests: 4 }, { host: 'telemetry.example', requests: 2 }]
    })
  })

  it('answers ok:false when another project is open by the time the read returns', async () => {
    let active = project
    const ctx: Partial<IpcContext> = {
      getActiveProject: () => active as never,
      readBrowserOwnHosts: async () => { active = { id: 'eng-2' }; return candidates }
    }
    expect(await handler(ctx)()).toEqual({ ok: false })
  })

  it('answers ok:false with no project, or when the read fails, and never throws', async () => {
    expect(await handler({ getActiveProject: () => null })()).toEqual({ ok: false })
    expect(await handler(withHosts(async () => { throw new Error('project-changed') }))()).toEqual({ ok: false })
  })
})
