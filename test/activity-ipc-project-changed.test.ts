// #179: the Activity and source-Session reads name their project, and answer
// PROJECT_CHANGED — not a thrown "…reopen the query" — when it is not the
// open one. excludeActivityMatches answers the same and writes nothing.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { initDB, closeDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { registerEventsIpc } from '../src/main/ipc/events'
import type { IpcContext } from '../src/main/ipc/types'
import type { ProjectMeta } from '../src/core/project-manager'
import type { ActivityPage } from '../src/core/activity-contract'
import { PROJECT_CHANGED } from '../src/core/ipc-outcome'
import { seedTimelineFixture } from './helpers/timeline-query-fixture'
import { parseQuery } from '../src/core/query/contract'
import { directWorkerRead } from './helpers/direct-worker-read'

type Handler = (_event: unknown, ...args: unknown[]) => unknown

describe('Activity IPC when the project changed', () => {
  let dir: string
  let active: ProjectMeta | null
  let operator: string | null
  let handlers: Map<string, Handler>

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-179-ipc-'))
    initDB(dir)
    active = { id: 'eng-1', name: 'Test', path: dir, createdAt: 1, lastOpened: 1 }
    operator = 'op-1'
    handlers = new Map()
    const ipcMain = { handle: (name: string, fn: Handler) => { handlers.set(name, fn) } }
    const ctx = {
      getActiveProject: () => active,
      getCurrentEngagementId: () => active?.id ?? null,
      getCurrentOperatorId: () => operator,
      readQuery: directWorkerRead
    } as unknown as IpcContext
    registerEventsIpc(ipcMain as never, ctx)
    seedTimelineFixture({ total: 20, newestShell: 5 })
  })

  afterEach(() => {
    closeHttpBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const call = (channel: string, ...args: unknown[]): unknown => handlers.get(channel)!({}, ...args)

  it('reads the open project', async () => {
    const parsed = parseQuery(''); if (!parsed.ok) throw new Error('fixture')
    const page = await call('events:activityPage', { projectId: 'eng-1', parsed: parsed.parsed, limit: 10 }) as ActivityPage
    expect(page.items.length).toBeGreaterThan(0)
    expect(await call('events:sourceSessions', { projectId: 'eng-1', kind: 'shell' })).toHaveProperty('items')
  })

  it('answers PROJECT_CHANGED for a request named for another project', () => {
    expect(call('events:activityPage', { projectId: 'eng-2', filter: {} })).toEqual(PROJECT_CHANGED)
    expect(call('events:activityMembers', { projectId: 'eng-2', filter: {} })).toEqual(PROJECT_CHANGED)
    expect(call('events:sourceSessions', { projectId: 'eng-2', kind: 'shell' })).toEqual(PROJECT_CHANGED)
    expect(call('events:excludeActivityMatches', { projectId: 'eng-2', filter: {} }, 'cmd:nmap')).toEqual(PROJECT_CHANGED)
  })

  it('answers PROJECT_CHANGED when no project is open, or the request names none', () => {
    expect(call('events:activityPage', undefined)).toEqual(PROJECT_CHANGED)
    active = null
    expect(call('events:activityPage', { projectId: 'eng-1', filter: {} })).toEqual(PROJECT_CHANGED)
    expect(call('events:sourceSessions', { projectId: 'eng-1', kind: 'shell' })).toEqual(PROJECT_CHANGED)
  })

  it('answers PROJECT_CHANGED for a search whose project closed or was switched during the read', async () => {
    const parsed = parseQuery('nmap'); if (!parsed.ok) throw new Error('fixture')
    const ctx = { getActiveProject: () => active, getCurrentEngagementId: () => active?.id ?? null,
      readQuery: async () => { active = { ...active!, id: 'eng-2' }; throw new Error('project-changed') } } as unknown as IpcContext
    const own = new Map<string, Handler>()
    registerEventsIpc({ handle: (name: string, fn: Handler) => { own.set(name, fn) } } as never, ctx)
    expect(await own.get('events:runQuery')!({}, { parsed: parsed.parsed, limit: 5 })).toEqual(PROJECT_CHANGED)
    // The same project, reopened (the worker's generation moved on): still PROJECT_CHANGED.
    const reopened = { ...ctx, readQuery: async () => { throw new Error('project-changed') } } as unknown as IpcContext
    const again = new Map<string, Handler>()
    registerEventsIpc({ handle: (name: string, fn: Handler) => { again.set(name, fn) } } as never, reopened)
    expect(await again.get('events:runQuery')!({}, { parsed: parsed.parsed, limit: 5 })).toEqual(PROJECT_CHANGED)
    // Any other failure rejects with its message, never an empty page.
    const failing = { ...ctx, readQuery: async () => { throw new Error('Search query changed; refresh the query') } } as unknown as IpcContext
    const third = new Map<string, Handler>()
    registerEventsIpc({ handle: (name: string, fn: Handler) => { third.set(name, fn) } } as never, failing)
    await expect(third.get('events:runQuery')!({}, { parsed: parsed.parsed, limit: 5 })).rejects.toThrow('Search query changed; refresh the query')
  })

  it('keeps false for the refusals that are not a project change', async () => {
    operator = null
    expect(await call('events:excludeActivityMatches', { projectId: 'eng-1', filter: {} }, 'cmd:nmap')).toBe(false)
    operator = 'op-1'
    expect(await call('events:excludeActivityMatches', { projectId: 'eng-1', filter: {} }, 42)).toBe(false)
  })
})
