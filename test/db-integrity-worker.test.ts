// Spec 073 FR-039a: the open-time check in the integrity worker. These run the
// built worker (out/main/integrity-worker.js, built by `pretest`): after
// changing src/, run `npm run build:export-worker`.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { afterEach, beforeEach, expect } from 'vitest'
import { requires } from './helpers/requires'
import type { CheckPhase } from '../src/main/services/integrity-service'

const sqlite = requires('better-sqlite3')
const WORKER = path.resolve(__dirname, '../out/main/integrity-worker.js')
const ENG = 'eng-integrity-worker'
const OP = 'op-integrity-worker'

let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let integrity: typeof import('../src/core/db/integrity')
let service: typeof import('../src/main/services/integrity-service')
let damaging: typeof import('./helpers/db-damage')
let archive: typeof import('../src/core/project-archive')
if (sqlite.ok) {
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  integrity = await import('../src/core/db/integrity')
  service = await import('../src/main/services/integrity-service')
  damaging = await import('./helpers/db-damage')
  archive = await import('../src/core/project-archive')
}

// A read-only handle on a WAL database makes an empty -wal when there is none:
// no content, so an empty file counts as a missing one.
const sha = (file: string): string | null => fs.existsSync(file) && fs.statSync(file).size > 0 ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null

sqlite.describe('the open-time check in the integrity worker (FR-039a)', () => {
  let project = ''
  const dbPath = (): string => path.join(project, 'timeline.db')
  const bytes = (): Array<string | null> => ['', '-wal'].map((s) => sha(dbPath() + s))
  const logPath = (): string => path.join(project, integrity.INTEGRITY_LOG)
  const run = (opts: { readOnly?: boolean; holdMs?: number; abortOn?: CheckPhase | number; workerFile?: string } = {}) => {
    const controller = new AbortController()
    const phases: CheckPhase[] = []
    if (typeof opts.abortOn === 'number') setTimeout(() => controller.abort(), opts.abortOn)
    const started = Date.now()
    return service.checkProjectDatabase(
      { projectDir: project, readOnly: opts.readOnly ?? false, holdMs: opts.holdMs ?? 0 },
      {
        signal: controller.signal,
        workerFile: opts.workerFile ?? WORKER,
        onPhase: (phase) => { phases.push(phase); if (opts.abortOn === phase) controller.abort() }
      }
    ).then((outcome) => ({ outcome, phases, ms: Date.now() - started }))
  }

  beforeEach(() => {
    expect(fs.existsSync(WORKER), 'run `npm run build:export-worker`').toBe(true)
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-integrity-worker-'))
    db.initDB(project)
    db.bindDBEngagement(ENG)
    for (let i = 0; i < 400; i++) events.insertEvent('shell', { subtype: 'command_start', command: `row ${i} ${'x'.repeat(600)}` }, { operatorId: OP, engagementId: ENG })
    db.getDB().pragma('wal_checkpoint(TRUNCATE)')
    db.closeDB()
  })
  afterEach(() => {
    db.closeDB()
    fs.rmSync(project, { recursive: true, force: true })
  })

  sqlite.it('passes a sound database and writes nothing', async () => {
    const before = bytes()
    const { outcome, phases } = await run()
    expect(outcome).toEqual({ kind: 'passed', reindexed: false })
    expect(phases).toEqual(['checking'])
    expect(bytes()).toEqual(before)
    expect(fs.existsSync(logPath())).toBe(false)
  })

  sqlite.it('refuses a damaged table with the db-damaged message, writable or archived, and leaves the bytes', async () => {
    damaging.damage(dbPath(), 'events', 5)
    const before = bytes()
    for (const readOnly of [false, true]) {
      const { outcome } = await run({ readOnly })
      expect(outcome.kind).toBe('refused')
      expect(outcome.kind === 'refused' && outcome.message).toContain('[db-damaged]')
      expect(bytes()).toEqual(before)
    }
    expect(fs.existsSync(logPath())).toBe(false)
  })

  sqlite.it('rebuilds a damaged index after asking, logs it, and the open then needs no second check', async () => {
    damaging.damageIndexRepairably(dbPath())
    const { outcome, phases } = await run()
    expect(outcome).toEqual({ kind: 'passed', reindexed: true })
    expect(phases).toEqual(['checking', 'repairing'])
    const log = fs.readFileSync(logPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(log).toEqual([expect.objectContaining({ action: 'reindex', indexes: ['idx_events_ts'], ok: true, after: [] })])
    db.initDB(project, { checked: true })
    expect(integrity.quickCheck(db.getDB())).toEqual([])
    expect((db.getDB().prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n).toBe(400)
  })

  sqlite.it('refuses, never rebuilds, a damaged index of an archived project', async () => {
    damaging.damage(dbPath(), 'idx_events_ts', 0)
    const before = bytes()
    const { outcome, phases } = await run({ readOnly: true })
    expect(outcome.kind).toBe('refused')
    expect(phases).toEqual(['checking'])
    expect(bytes()).toEqual(before)
    expect(fs.existsSync(logPath())).toBe(false)
  })

  // FR-032: an archived project's check opens the file immutable, so it makes
  // no -wal or -shm beside it, and still finds the damage.
  sqlite.it('checks an archived project, sound or damaged, without adding a file beside it', async () => {
    archive.writeArchiveMarker(project, 'test')
    const listing = (): string[] => fs.readdirSync(project).sort()
    const before = listing()
    expect(before).not.toContain('timeline.db-wal')
    expect((await run({ readOnly: true })).outcome).toEqual({ kind: 'passed', reindexed: false })
    expect(listing()).toEqual(before)
    // The damage helper reads the page numbers on a plain read-only handle,
    // which leaves its own -wal and -shm: the listing to keep starts after it.
    damaging.damage(dbPath(), 'events', 5)
    const damaged = listing()
    const damagedBytes = bytes()
    const { outcome } = await run({ readOnly: true })
    expect(outcome.kind === 'refused' && outcome.message).toContain('[db-damaged]')
    expect(listing()).toEqual(damaged)
    expect(bytes()).toEqual(damagedBytes)
  })

  sqlite.it('cancel while checking ends at once, writes nothing, and leaves no log', async () => {
    damaging.damageIndexRepairably(dbPath())
    const before = bytes()
    const { outcome, ms } = await run({ holdMs: 5000, abortOn: 200 })
    expect(outcome).toEqual({ kind: 'cancelled', repaired: false })
    expect(ms).toBeLessThan(2000)
    expect(bytes()).toEqual(before)
    expect(fs.existsSync(logPath())).toBe(false)
  })

  sqlite.it('cancel while rebuilding lets the rebuild and its log line finish, and the open is still not made', async () => {
    damaging.damageIndexRepairably(dbPath())
    const { outcome, phases } = await run({ holdMs: 300, abortOn: 'repairing' })
    expect(outcome).toEqual({ kind: 'cancelled', repaired: true })
    expect(phases).toEqual(['checking', 'repairing'])
    const log = fs.readFileSync(logPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(log).toEqual([expect.objectContaining({ action: 'reindex', ok: true })])
  })

  sqlite.it('a rebuild that does not heal refuses, with the attempt logged', async () => {
    damaging.damage(dbPath(), 'idx_events_ts', 0, 3000)
    const before = bytes()
    const { outcome, phases } = await run()
    expect(outcome.kind).toBe('refused')
    expect(phases).toEqual(['checking', 'repairing'])
    expect(bytes()[0]).toBe(before[0])
    const log = fs.readFileSync(logPath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(log).toEqual([expect.objectContaining({ action: 'reindex', ok: false })])
  })

  sqlite.it('passes a project without a database yet, and reports a worker that cannot start as unavailable', async () => {
    fs.rmSync(dbPath())
    for (const s of ['-wal', '-shm']) fs.rmSync(dbPath() + s, { force: true })
    expect((await run()).outcome).toEqual({ kind: 'passed', reindexed: false })
    expect(fs.existsSync(dbPath())).toBe(false)
    const missing = await run({ workerFile: path.join(project, 'no-such-worker.js') })
    expect(missing.outcome.kind).toBe('unavailable')
  })

  sqlite.it('an already aborted signal starts no worker', async () => {
    const controller = new AbortController()
    controller.abort()
    expect(await service.checkProjectDatabase({ projectDir: project, readOnly: false, holdMs: 0 }, { signal: controller.signal, workerFile: WORKER }))
      .toEqual({ kind: 'cancelled', repaired: false })
  })
})
