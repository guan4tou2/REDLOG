// Spec 073 FR-039a: project:open waits for the integrity worker. Nothing of the
// project starts (startProject is where the database, API, hooks and capture
// start) until the check has passed; a refusal, a cancel, or a second open
// leave it unstarted. The worker itself is test/db-integrity-worker.test.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest'

type Outcome = import('../src/main/services/integrity-service').CheckOutcome
type Handler = (...args: unknown[]) => unknown

const h = vi.hoisted(() => ({
  checks: [] as Array<{ job: { projectDir: string; readOnly: boolean }; signal: AbortSignal; onPhase?: (p: 'checking' | 'repairing') => void; settle: (o: Outcome) => void }>,
  archived: new Set<string>(),
  opened: [] as string[]
}))

vi.mock('electron', () => ({ dialog: { showOpenDialog: vi.fn() } }))
vi.mock('../src/main/services/integrity-service', () => ({
  checkProjectDatabase: (job: { projectDir: string; readOnly: boolean }, options: { signal: AbortSignal; onPhase?: (p: 'checking' | 'repairing') => void }) =>
    new Promise<Outcome>((settle) => {
      h.checks.push({ job, signal: options.signal, onPhase: options.onPhase, settle })
      options.onPhase?.('checking')
      options.signal.addEventListener('abort', () => settle({ kind: 'cancelled', repaired: false }))
    })
}))
vi.mock('../src/core/project-archive', async (real) => ({ ...(await real<object>()), isProjectArchived: (dir: string) => h.archived.has(dir) }))
vi.mock('../src/core/project-manager', async (real) => ({
  ...(await real<object>()),
  listProjectEntries: () => [{ id: 'a', name: 'Alpha', path: '/projects/a', createdAt: 1, lastOpened: 1 }, { id: 'b', name: 'Beta', path: '/projects/b', createdAt: 1, lastOpened: 1 }],
  openProject: (id: string) => { h.opened.push(id); return { id, name: id === 'a' ? 'Alpha' : 'Beta', path: `/projects/${id}`, createdAt: 1, lastOpened: 2 } }
}))

const { registerProjectIpc } = await import('../src/main/ipc/project')

describe('project:open and the integrity worker (FR-039a)', () => {
  let handlers: Map<string, Handler>
  let started: Array<{ id: string; options: unknown }>
  let sent: unknown[]
  let current: string | null
  const open = (id: string) => handlers.get('project:open')!({}, id) as Promise<unknown>
  const tick = () => new Promise((r) => setTimeout(r, 0))

  beforeEach(() => {
    h.checks.length = 0
    h.opened.length = 0
    h.archived.clear()
    handlers = new Map()
    started = []
    sent = []
    current = null
    const win = { isDestroyed: () => false, webContents: { send: (channel: string, payload: unknown) => sent.push([channel, payload]) } }
    registerProjectIpc({ handle: (n: string, fn: Handler) => handlers.set(n, fn) } as never, {
      runtime: { current: () => null, project: () => current ? { id: current } : null, renameProject: () => {} } as never,
      configStore: { commit: () => {} } as never,
      startProject: (project, options) => { started.push({ id: project.id, options }) },
      stopProject: () => {},
      getMainWindow: () => win as never
    })
  })

  it('starts nothing until the check passes, then opens without a second check', async () => {
    const result = open('a')
    await tick()
    expect(h.checks).toHaveLength(1)
    expect(h.checks[0].job).toMatchObject({ projectDir: '/projects/a', readOnly: false })
    expect(started).toEqual([])
    expect(h.opened).toEqual([])
    expect(sent).toEqual([['project:openCheck', { id: 'a', phase: 'checking', bytes: 0 }]])
    h.checks[0].settle({ kind: 'passed', reindexed: false })
    expect(await result).toMatchObject({ id: 'a', readOnly: false })
    expect(started).toEqual([{ id: 'a', options: { checked: true } }])
  })

  it('a refusal throws its message and starts nothing', async () => {
    const result = open('a')
    await tick()
    h.checks[0].settle({ kind: 'refused', message: '[db-damaged] timeline.db failed its integrity check: x' })
    await expect(result).rejects.toThrow('[db-damaged]')
    expect(started).toEqual([])
    expect(h.opened).toEqual([])
  })

  it('Cancel ends the check and starts nothing; with nothing waiting it answers false', async () => {
    expect(await handlers.get('project:cancelOpen')!({})).toBe(false)
    const result = open('a')
    await tick()
    expect(await handlers.get('project:cancelOpen')!({})).toBe(true)
    expect(await result).toEqual({ cancelled: true, repaired: false })
    expect(started).toEqual([])
    expect(h.opened).toEqual([])
  })

  it('a second open ends the first one\'s check', async () => {
    const first = open('a')
    await tick()
    const second = open('b')
    await tick()
    expect(await first).toEqual({ cancelled: true, repaired: false })
    h.checks[1].settle({ kind: 'passed', reindexed: true })
    await second
    expect(started).toEqual([{ id: 'b', options: { checked: true } }])
  })

  it('an archived project is checked read-only', async () => {
    h.archived.add('/projects/b')
    const result = open('b')
    await tick()
    expect(h.checks[0].job.readOnly).toBe(true)
    h.checks[0].settle({ kind: 'passed', reindexed: false })
    await result
  })

  it('a worker that cannot check leaves the check to the open, in-process', async () => {
    const result = open('a')
    await tick()
    h.checks[0].settle({ kind: 'unavailable', reason: 'worker exit 1' })
    await result
    expect(started).toEqual([{ id: 'a', options: { checked: false } }])
  })

  it('reopening the open project checks in-process: its database is in use', async () => {
    current = 'a'
    await open('a')
    expect(h.checks).toEqual([])
    expect(started).toEqual([{ id: 'a', options: { checked: false } }])
  })

  it('an unknown project is null, with no check', async () => {
    expect(await open('zzz')).toBeNull()
    expect(h.checks).toEqual([])
  })
})
