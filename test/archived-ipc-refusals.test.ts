// UI v2 §10.2 and Spec 073 FR-032: in an archived project the writes the
// Targets and Screenshots pages can ask for are refused by main, by name, and
// change nothing on disk: the current target (targetContext:set, and "stop
// working on it", which is the same call with null), adding a target to the
// scope (scope:addTarget), and deleting a screenshot's file. The pages disable
// these controls too; this is the layer that holds without them.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, vi } from 'vitest'
import { requires } from './helpers/requires'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-archived-ipc-home-'))
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, default: { ...actual, homedir: () => tmpHome }, homedir: () => tmpHome }
})
vi.mock('electron', () => ({}))

const sqlite = requires('better-sqlite3')

const archive = await import('../src/core/project-archive')
let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let ops: typeof import('../src/core/db/operators')
let ing: typeof import('../src/core/ingest')
let targetContext: typeof import('../src/main/ipc/target-context')
let scopeIpc: typeof import('../src/main/ipc/scope')
let markers: typeof import('../src/main/ipc/markers')
let configStore: typeof import('../src/main/config-store')
if (sqlite.ok) {
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ops = await import('../src/core/db/operators')
  ing = await import('../src/core/ingest')
  targetContext = await import('../src/main/ipc/target-context')
  scopeIpc = await import('../src/main/ipc/scope')
  markers = await import('../src/main/ipc/markers')
  configStore = await import('../src/main/config-store')
}

const ENG = 'eng-archived-ipc'
const OP = 'op-archived-ipc'
const id = { engagementId: ENG, operatorId: OP }
type Handler = (_e: unknown, ...args: unknown[]) => unknown

afterAll(() => { fs.rmSync(tmpHome, { recursive: true, force: true }) })

sqlite.describe('an archived project refuses the Targets and Screenshots writes in main', () => {
  let project = ''
  let shot = ''
  let shotId = ''
  let handlers: Map<string, Handler>
  let commits = 0
  const configPath = (): string => path.join(project, 'config.yaml')
  const rowCount = (): number => (db.getDB().prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-archived-ipc-'))
    fs.writeFileSync(configPath(), `engagement:\n  id: ${ENG}\n  activeTarget: 10.0.0.5\noperator:\n  id: ${OP}\nscope:\n  targets:\n    - 10.0.0.0/24\n`)
    db.initDB(project)
    db.bindDBEngagement(ENG)
    ing._resetIngest()
    ops.createOperator({ id: OP, name: 'P', token: ops.generateToken(), isPrimary: true })
    fs.mkdirSync(path.join(project, 'screenshots'), { recursive: true })
    shot = path.join(project, 'screenshots', 'shot.jpg')
    fs.writeFileSync(shot, Buffer.alloc(64, 7))
    shotId = events.insertEvent('screenshot', { trigger: 'manual', filePath: shot, filename: 'shot.jpg' }, id)!.id
    db.closeDB()
    archive.writeArchiveMarker(project, 'test')
    db.openArchivedProjectDB(project, ENG)

    handlers = new Map()
    const ipc = { handle: (name: string, fn: Handler) => { handlers.set(name, fn) } } as never
    const ctx = {
      getActiveProject: () => ({ id: ENG, name: 'Archived', path: project, createdAt: 1, lastOpened: 1 }),
      getCurrentEngagementId: () => ENG, getCurrentOperatorId: () => OP,
      getSelectedTarget: () => '10.0.0.5',
      getMainWindow: () => ({}), getOverlayWindow: () => null,
      send: () => {}
    } as never
    commits = 0
    targetContext.registerTargetContextIpc(ipc, ctx, { commit: () => { commits++; return true } })
    const store = configStore.createConfigStore({
      projectDir: () => project,
      identity: () => ({ projectId: ENG, engagementId: ENG, operatorId: OP }) as never,
      resolveOperator: (prev) => prev,
      apply: () => { throw new Error('an archived project applies nothing') },
      observeScope: () => { throw new Error('an archived project observes nothing') }
    })
    scopeIpc.registerScopeIpc(ipc, {
      openProjectDir: () => project, hasProject: () => true, scopeIsConfigured: () => true,
      configStore: store, gate: { openProjectId: () => ENG }
    })
  })
  afterEach(() => {
    db.closeDB()
    fs.rmSync(project, { recursive: true, force: true })
  })

  sqlite.it('targetContext:set refuses by name, for a new target and for "stop working on it"', async () => {
    const before = fs.readFileSync(configPath())
    const n = rowCount()
    expect(await handlers.get('targetContext:set')!({}, '10.0.0.9')).toEqual({ ok: false, target: null, error: 'project-archived' })
    expect(await handlers.get('targetContext:set')!({}, null)).toEqual({ ok: false, target: null, error: 'project-archived' })
    expect(commits).toBe(0)
    expect(fs.readFileSync(configPath())).toEqual(before)
    expect(rowCount()).toBe(n)
  })

  sqlite.it('scope:addTarget refuses by name, and a call that names no project is refused as project-changed first', async () => {
    const before = fs.readFileSync(configPath())
    // What TargetView sends: the open project's id.
    expect(await handlers.get('scope:addTarget')!({}, '10.0.1.7', { expectProjectId: ENG })).toEqual({ ok: false, error: 'project-archived' })
    // The identity check runs before the handler: no claim, or another
    // project's, is PROJECT_CHANGED whatever the open project's state.
    expect(await handlers.get('scope:addTarget')!({}, '10.0.1.7')).toEqual({ ok: false, error: 'project-changed' })
    expect(await handlers.get('scope:addTarget')!({}, '10.0.1.7', { expectProjectId: 'other' })).toEqual({ ok: false, error: 'project-changed' })
    expect(fs.readFileSync(configPath())).toEqual(before)
  })

  sqlite.it('deleting a screenshot\'s file is refused and the file and its row stay', () => {
    const n = rowCount()
    expect(markers.deleteScreenshotFile(shotId, shot, id)).toEqual({ ok: false, error: 'project-archived' })
    expect(fs.existsSync(shot)).toBe(true)
    expect(rowCount()).toBe(n)
  })
})
