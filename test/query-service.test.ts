import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindDBEngagement, closeDB, getDB, initDB } from '../src/core/db/index'
import { aggregateTargets } from '../src/core/db/event-aggregates'
import { ProjectQueryService } from '../src/main/services/query-service'
import { browserOwnHostCandidates } from '../src/core/http-browser-own'
import { AGGREGATE_TARGETS, BROWSER_OWN_HOSTS } from '../src/main/services/query-protocol'
import { registerEventsIpc } from '../src/main/ipc/events'
import type { IpcContext } from '../src/main/ipc/types'
import { insertFixtureRow } from './helpers/timeline-query-fixture'
import { requires } from './helpers/requires'

function seed(id: string, table: 'events' | 'events_logged', target: string, timestamp: number): void {
  insertFixtureRow({
    id, table, timestamp, agentType: 'shell', subtype: 'command',
    operatorId: 'test-operator', targetId: target, data: { command: 'date' }
  })
}

requires('better-sqlite3').describe('project query service using the built worker (Spec 074 T021–T024)', () => {
  let projectDir: string
  let service: ProjectQueryService
  const request = (generation: number) => service.query({ ...AGGREGATE_TARGETS, params: null, minSeq: 0, generation })
  const open = (generation: number, signal: AbortSignal) =>
    service.start({ projectDir, engagementId: 'eng-1', generation, archived: false }, signal)

  beforeEach(() => {
    service = new ProjectQueryService()
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-query-worker-'))
    initDB(projectDir)
    bindDBEngagement('eng-1')
  })

  afterEach(async () => {
    await service.stop()
    closeDB()
    fs.rmSync(projectDir, { recursive: true, force: true })
  })

  it('matches the direct aggregate and observes new commits on the next read', async () => {
    seed('one', 'events', 'alpha.example', 10)
    seed('two', 'events_logged', 'beta.example', 20)
    open(1, new AbortController().signal)
    expect(await request(1)).toEqual({
      ok: true, value: aggregateTargets(),
      asOf: { seq: 0, chainedMaxRowId: 1, loggedMaxRowId: 1 }, completeness: { kind: 'complete' }
    })
    expect(getDB().pragma('wal_checkpoint(TRUNCATE)')).toEqual([{ busy: 0, log: 0, checkpointed: 0 }])
    seed('three', 'events_logged', 'beta.example', 30)
    expect(await request(1)).toEqual({
      ok: true, value: aggregateTargets(),
      asOf: { seq: 0, chainedMaxRowId: 1, loggedMaxRowId: 2 }, completeness: { kind: 'complete' }
    })
    await vi.waitFor(() => expect(service.health().status).toBe('ready'), { timeout: 5000 })
  })

  it('answers the browser-own hosts kind from the worker and keeps both kinds on the heavy lane', async () => {
    insertFixtureRow({
      id: 'req', table: 'events_logged', timestamp: 10, agentType: 'scanner', subtype: 'http_request_start',
      operatorId: 'test-operator', targetId: 'bg.example',
      data: { host: 'bg.example', request_headers: [['User-Agent', 'Mozilla/5.0 x']] }
    })
    open(1, new AbortController().signal)
    const hosts = service.query({ ...BROWSER_OWN_HOSTS, params: null, minSeq: 0, generation: 1 })
    expect(await hosts).toMatchObject({ ok: true, value: browserOwnHostCandidates() })
    expect(browserOwnHostCandidates()).toEqual([{ host: 'bg.example', requests: 1 }])
    expect(await service.query({ ...BROWSER_OWN_HOSTS, generation: 1, lane: 'interactive', params: null, minSeq: 0 }))
      .toEqual({ ok: false, error: 'bad-request' })
    expect(await service.query({ ...BROWSER_OWN_HOSTS, generation: 1, params: null, minSeq: 1 }))
      .toEqual({ ok: false, error: 'bad-request' })
    expect(await service.query({ kind: 'nope' as never, lane: 'heavy', generation: 1, params: null, minSeq: 0 }))
      .toEqual({ ok: false, error: 'bad-request' })
  })

  it('refuses an old generation before dispatch and settles the first A when A reopens', async () => {
    seed('one', 'events', 'alpha.example', 10)
    const first = new AbortController()
    open(1, first.signal)
    const pending = request(1)
    first.abort()
    const second = new AbortController()
    const otherDir = path.join(projectDir, 'other')
    fs.mkdirSync(otherDir)
    const firstValue = aggregateTargets()
    initDB(otherDir)
    bindDBEngagement('eng-1')
    seed('two', 'events', 'beta.example', 20)
    service.start({ projectDir: otherDir, engagementId: 'eng-1', generation: 2, archived: false }, second.signal)
    expect(await request(2)).toMatchObject({ ok: true, value: aggregateTargets() })
    second.abort()
    open(3, new AbortController().signal)
    expect(await pending).toEqual({ ok: false, error: 'project-changed' })
    expect(await request(1)).toEqual({ ok: false, error: 'project-changed' })
    expect(await request(3)).toMatchObject({ ok: true, value: firstValue })
    await service.stop()
    await service.stop()
    expect(await request(3)).toEqual({ ok: false, error: 'project-changed' })
  })

  it('answers the target IPC with worker results and preserves failures', async () => {
    seed('one', 'events', 'alpha.example', 10)
    let active = true
    const handlers = new Map<string, () => unknown>()
    registerEventsIpc({ handle: (name: string, handler: () => unknown) => handlers.set(name, handler) } as never, {
      getActiveProject: () => active ? { id: 'eng-1' } : null,
      readTargetAggregates: async () => {
        const reply = await request(1)
        if (!reply.ok) throw new Error(reply.error)
        return reply.value
      }
    } as IpcContext)
    const read = handlers.get('events:aggregateTargets')!
    open(1, new AbortController().signal)
    expect(await read()).toEqual(aggregateTargets())
    await service.stop()
    await expect(read()).rejects.toThrow('project-changed')
    active = false
    expect(read()).toEqual([])
  })

  it('bounds requests waiting for worker startup and rejects an incorrect lane', async () => {
    open(1, new AbortController().signal)
    const queued = Array.from({ length: 16 }, () => request(1))
    expect(await service.query({
      ...AGGREGATE_TARGETS, generation: 1, lane: 'interactive', params: null, minSeq: 0
    })).toEqual({ ok: false, error: 'bad-request' })
    expect(await request(1)).toEqual({ ok: false, error: 'busy' })
    await service.stop()
    expect(await Promise.all(queued)).toEqual(Array(16).fill({ ok: false, error: 'project-changed' }))
  })

  it('settles queued reads immediately and closes workers cooperatively during startup', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate')
    try {
      open(1, new AbortController().signal)
      const pending = request(1)
      const closing = service.stop()
      expect(await pending).toEqual({ ok: false, error: 'project-changed' })
      expect(service.health().status).toBe('unavailable')
      await closing
      expect(terminate).not.toHaveBeenCalled()
    } finally {
      terminate.mockRestore()
    }
  })
})
