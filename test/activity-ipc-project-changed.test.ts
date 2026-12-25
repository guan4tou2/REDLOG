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
import { directActivityRead } from './helpers/direct-activity-read'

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
      readActivity: directActivityRead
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
    expect(call('events:sourceSessions', { projectId: 'eng-1', kind: 'shell' })).toHaveProperty('items')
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

  it('keeps false for the refusals that are not a project change', async () => {
    operator = null
    expect(await call('events:excludeActivityMatches', { projectId: 'eng-1', filter: {} }, 'cmd:nmap')).toBe(false)
    operator = 'op-1'
    expect(await call('events:excludeActivityMatches', { projectId: 'eng-1', filter: {} }, 42)).toBe(false)
  })
})
