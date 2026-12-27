import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'

// A watcher that fails is a gap with two ends, not silence (#4,
// docs/domain/SPEC-capture-source-lifecycle.md "Not recording is recorded").
// chokidar is replaced by an emitter, so the test decides when it errors and
// when a rebuilt watcher is ready: synthetic, no real file-system failure.

type Fake = EventEmitter & { close: () => Promise<void> }
const watchers: Fake[] = []
let throwOnWatch = 0
vi.mock('chokidar', () => ({
  watch: () => {
    if (throwOnWatch > 0) { throwOnWatch--; throw Object.assign(new Error('too many open files'), { code: 'EMFILE' }) }
    const w = new EventEmitter() as Fake
    w.close = async () => {}
    watchers.push(w)
    return w
  }
}))

const { configureFileWatcher, stopFileWatcher } = await import('../src/main/services/file-watcher')
const { initDB, closeDB } = await import('../src/core/db/index')
const { ensurePrimaryOperator, generateToken } = await import('../src/core/db/operators')
const { queryEvents } = await import('../src/core/db/events')
const { _resetIngest } = await import('../src/core/ingest')
const { intervalProjection } = await import('../src/core/projections/intervals')
const { isContentFreeGap } = await import('../src/core/gap-contract')

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
/** The watcher at `index` once it waits for 'ready', then ready. Timers are
 *  fake here, so this turns the loop by hand. */
const ready = async (index: number): Promise<void> => {
  for (let i = 0; i < 100 && !(watchers[index]?.listenerCount('ready') > 0); i++) await tick()
  expect(watchers[index]?.listenerCount('ready'), `watcher ${index} never waited for ready`).toBeGreaterThan(0)
  watchers[index].emit('ready')
  await tick()
}
/** In event order: timestamp, then insert order. Re-sorting the newest-first
 *  read by timestamp alone kept two rows from one millisecond newest-first, so
 *  an up row came before its down row and the fold read two spans. */
const sourceRows = () => queryEvents({ agentType: 'system', limit: 50, order: 'oldest' })
  .filter((e) => e.data.source === 'file-watcher')

describe('file watcher: a failure is a recorded gap', () => {
  let projectDir: string
  let operatorId: string
  const identity = () => ({ projectId: 'fw-gap', engagementId: 'fw-gap-engagement', operatorId })

  beforeEach(() => {
    watchers.length = 0
    throwOnWatch = 0
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-fw-gap-'))
    initDB(projectDir)
    operatorId = ensurePrimaryOperator('fw-op', 'File watcher', generateToken()).id
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    stopFileWatcher()
    vi.useRealTimers()
    _resetIngest()
    try { closeDB() } catch { /* already closed */ }
    fs.rmSync(projectDir, { recursive: true, force: true })
  })

  it('writes one down row per episode and an up row once a rebuilt watcher is ready', async () => {
    const started = configureFileWatcher({ enabled: true, watchPaths: [projectDir], identity: identity() })
    await ready(0)
    await started
    expect(sourceRows()).toEqual([])

    watchers[0].emit('error', Object.assign(new Error('watch failed'), { code: 'ENOSPC' }))
    watchers[0].emit('error', new Error('again, same episode, at /Users/someone/loot'))
    const downRows = sourceRows()
    expect(downRows.map((e) => e.data.subtype)).toEqual(['capture_source_down'])
    expect(downRows[0].data).toMatchObject({ gap_contract: 1, reason: 'failed', intentional: false, error: 'ENOSPC', watch_paths: 1 })
    // A message can name a path; only a code is kept.
    expect(isContentFreeGap('system', downRows[0].data)).toBe(true)

    // The rebuild waits, then the new watcher reaches ready.
    expect(watchers).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_000)
    await ready(1)
    const rows = sourceRows()
    expect(rows.map((e) => e.data.subtype)).toEqual(['capture_source_down', 'capture_source_up'])
    expect(rows[1].data).toMatchObject({ reason: 'failed', why: 'recovered', down_since: expect.any(Number) })
    expect(isContentFreeGap('system', rows[1].data)).toBe(true)
  })

  it('keeps retrying with a longer wait while the watcher cannot be built', async () => {
    throwOnWatch = 2
    await configureFileWatcher({ enabled: true, watchPaths: [projectDir], identity: identity() })
    expect(sourceRows().map((e) => e.data.subtype)).toEqual(['capture_source_down'])
    expect(sourceRows()[0].data.error).toBe('EMFILE')
    await vi.advanceTimersByTimeAsync(2_000) // second build throws too
    expect(watchers).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(3_999)
    expect(watchers).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    await ready(0)
    expect(sourceRows().map((e) => e.data.subtype)).toEqual(['capture_source_down', 'capture_source_up'])
  })

  it('ends an open episode as stopped when the watcher is turned off', async () => {
    const started = configureFileWatcher({ enabled: true, watchPaths: [projectDir], identity: identity() })
    await ready(0)
    await started
    watchers[0].emit('error', new Error('gone'))
    await configureFileWatcher({ enabled: false })
    expect(sourceRows().map((e) => [e.data.subtype, e.data.why ?? null])).toEqual([
      ['capture_source_down', null], ['capture_source_up', 'stopped']
    ])
    // No rebuild after off.
    await vi.advanceTimersByTimeAsync(120_000)
    expect(watchers).toHaveLength(1)
  })

  it('reads back as one source-down interval with its reason', async () => {
    const started = configureFileWatcher({ enabled: true, watchPaths: [projectDir], identity: identity() })
    await ready(0)
    await started
    watchers[0].emit('error', new Error('gone'))
    await vi.advanceTimersByTimeAsync(2_000)
    await ready(1)

    const db = new Database(':memory:')
    intervalProjection.createSchema(db)
    intervalProjection.apply(db, sourceRows())
    const spans = [...intervalProjection.read(db)].filter((s) => s.interval === 'source-down')
    db.close()
    const [down, up] = sourceRows()
    expect(spans).toEqual([expect.objectContaining({
      key: 'source:file-watcher', start_id: down.id, end_id: up.id, end_basis: 'observed', value: 'failed'
    })])
  })

  it('reads back as one interval when the down and up rows share a millisecond', async () => {
    // The clock does not move, so both rows carry one timestamp and only the
    // insert order says which came first.
    vi.spyOn(Date, 'now').mockReturnValue(1_798_212_734_475)
    try {
      const started = configureFileWatcher({ enabled: true, watchPaths: [projectDir], identity: identity() })
      await ready(0)
      await started
      watchers[0].emit('error', new Error('gone'))
      await vi.advanceTimersByTimeAsync(2_000)
      await ready(1)
    } finally {
      vi.mocked(Date.now).mockRestore()
    }
    const rows = sourceRows()
    expect(rows[0].timestamp).toBe(rows[1].timestamp)
    expect(rows.map((e) => e.data.subtype)).toEqual(['capture_source_down', 'capture_source_up'])
    const db = new Database(':memory:')
    intervalProjection.createSchema(db)
    intervalProjection.apply(db, rows)
    const spans = [...intervalProjection.read(db)].filter((s) => s.interval === 'source-down')
    db.close()
    expect(spans).toEqual([expect.objectContaining({ start_id: rows[0].id, end_id: rows[1].id, end_basis: 'observed' })])
  })
})
