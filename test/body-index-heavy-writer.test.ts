// Spec 074 T045, the two failure paths of a writer in a worker
// (specs/074-query-worker-projections-and-read-contract/body-index-writer.md):
//
// 1. The heavy worker dies in the middle of catch-up. Its slice is one
//    transaction, so nothing of it lands, the write lock is free at once,
//    and the watermark is the last slice that committed. The restarted
//    worker walks on from there and ends where one whole walk ends.
// 2. A derived op is not lost: not to a full heavy queue (it does not join
//    the queue), and not to a worker that dies before taking it (the
//    service sends what was not acknowledged to the next one).
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { bindDBEngagement, closeDB, getDB, initDB } from '../src/core/db/index'
import { closeHttpBodyIndex, httpBodyIndexProgress, setHttpBodyIndexWriter } from '../src/core/http-body-index'
import { setDerivedOpSink } from '../src/core/derived-ops'
import { executeEventQuery } from '../src/core/db/event-queries'
import { ProjectQueryService } from '../src/main/services/query-service'
import { EVENT_QUERY } from '../src/main/services/query-protocol'
import { seedBodySearchProject, type ProjectShape } from './helpers/body-search-project'
import { escapedResponse, parsed, savedBody, savedResponse } from './helpers/body-index-work'
import { caughtUp, heavyRestarting, heavyWorker, indexFile, readIndex, refStatuses, until } from './helpers/heavy-writer'

let dir = ''
let service: ProjectQueryService | null = null
const generation = 1
const search = (text: string) => ({ ...EVENT_QUERY, generation, params: { parsed: parsed(text), filter: {}, limit: 1000 }, minSeq: 0 })
function startService(): ProjectQueryService {
  const started = service = new ProjectQueryService()
  setDerivedOpSink(op => started.derivedOp(op))
  started.start({ projectDir: dir, engagementId: 'project', generation, archived: false }, new AbortController().signal)
  return started
}
/** What the walk leaves behind, row by row. */
const contents = () => readIndex(dir, db => ({
  refs: db.prepare('SELECT event_id,slot,sha256,status,indexed_bytes FROM body_event_refs ORDER BY event_id,slot').all(),
  docs: (db.prepare('SELECT count(*) AS n FROM body_fts').get() as { n: number }).n
}))
const markRows = () => readIndex(dir, db => {
  // The file can be there a moment before its schema is.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='body_index_meta'").get()) return 0
  const row = db.prepare("SELECT value FROM body_index_meta WHERE key='mark'").get() as { value: string } | undefined
  return row ? (JSON.parse(row.value) as { tiers: Array<{ n: number }> }).tiers.reduce((n, t) => n + t.n, 0) : 0
})

function open(shape: ProjectShape): void {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-heavy-writer-'))
  initDB(dir)
  bindDBEngagement('project')
  seedBodySearchProject(shape)
}
beforeEach(() => { setHttpBodyIndexWriter(false) })
afterEach(async () => {
  await service?.stop()
  service = null
  setDerivedOpSink(null)
  setHttpBodyIndexWriter(null)
  closeHttpBodyIndex()
  closeDB()
  fs.rmSync(dir, { recursive: true, force: true })
})

requires('better-sqlite3').describe('the heavy worker as the body index writer', () => {
  it('a worker that dies mid catch-up leaves the lock free and its last commit; the next one finishes the walk', async () => {
    // Every response body escaped, so every one is a source row: about a
    // hundred 30 ms slices on a laptop.
    open({ shell: 0, responses: 3_000, escapedEvery: 1, missing: 0, rareEvery: 500 })
    // One whole walk, by a writer on this thread, is what the worker must end with.
    setHttpBodyIndexWriter(null)
    executeEventQuery({ parsed: parsed('RAREBODYWORD'), filter: {}, limit: 1000 })
    const whole = contents()
    closeHttpBodyIndex()
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(indexFile(dir) + suffix, { force: true })
    setHttpBodyIndexWriter(false)

    const started = startService()
    const total = httpBodyIndexProgress().total
    await until(() => fs.existsSync(indexFile(dir)) && markRows() > 0, 30_000, 'a first committed slice')
    const worker = heavyWorker(started)
    await worker.terminate()
    // The write lock is free at once: the dead slice rolled back with its connection.
    const other = new Database(indexFile(dir), { timeout: 0 })
    try { other.exec('BEGIN IMMEDIATE'); other.exec('ROLLBACK') } finally { other.close() }
    const atDeath = markRows()
    expect(atDeath).toBeGreaterThan(0)
    expect(atDeath).toBeLessThan(total)
    // No ref above the watermark: what is there, a slice committed with its mark.
    expect(contents().refs.length).toBeLessThanOrEqual(whole.refs.length)

    await until(() => heavyRestarting(started), 5_000, 'the heavy lane to restart')
    await until(() => caughtUp(dir), 60_000, 'the restarted worker to catch up')
    expect(markRows()).toBeGreaterThanOrEqual(atDeath)
    expect(contents()).toEqual(whole)
    const remote = await started.query(search('RAREBODYWORD'))
    if (!remote.ok) throw new Error(remote.error)
    expect(remote.value.items.map(e => e.id).sort()).toEqual(executeEventQuery({ parsed: parsed('RAREBODYWORD'), filter: {}, limit: 1000 }).items.map(e => e.id).sort())
  }, 120_000)

  it('a prune sent while the heavy queue is full lands, and every queued read is answered', async () => {
    open({ shell: 10, responses: 40, escapedEvery: 2, missing: 0, rareEvery: 10 })
    const ref = savedBody(dir, '{"v":"PRUNEWORD"}')
    savedResponse('saved-1', { response_body_ref: ref })
    const started = startService()
    await until(() => caughtUp(dir), 30_000, 'catch-up')
    expect(refStatuses(dir, ref.sha256)).toEqual(['indexed'])

    const reads = Array.from({ length: 17 }, () => started.query(search('RAREBODYWORD')))
    expect(await started.query(search('RAREBODYWORD'))).toEqual({ ok: false, error: 'busy' }) // one running, sixteen queued
    fs.rmSync(path.join(dir, 'http-bodies', ref.file))
    started.derivedOp({ op: 'prune-body', projectDir: dir, sha256: ref.sha256 })
    const answers = await Promise.all(reads)
    expect(answers.map(a => a.ok)).toEqual(Array(17).fill(true))
    await until(() => refStatuses(dir, ref.sha256).join() === 'missing', 30_000, 'the prune')
    expect(refStatuses(dir, ref.sha256)).toEqual(['missing'])
  }, 60_000)

  it('a prune sent while the heavy worker is down lands on the next one', async () => {
    open({ shell: 10, responses: 40, escapedEvery: 2, missing: 0, rareEvery: 10 })
    const ref = savedBody(dir, '{"v":"PRUNEWORD"}')
    savedResponse('saved-1', { response_body_ref: ref })
    const started = startService()
    await until(() => caughtUp(dir), 30_000, 'catch-up')
    expect(refStatuses(dir, ref.sha256)).toEqual(['indexed'])

    await heavyWorker(started).terminate()
    await until(() => heavyRestarting(started), 5_000, 'the heavy lane to restart')
    fs.rmSync(path.join(dir, 'http-bodies', ref.file))
    started.derivedOp({ op: 'prune-body', projectDir: dir, sha256: ref.sha256 })
    // Read the file, not a search: a search's recheck would find the missing
    // file by itself and hide a lost op.
    await until(() => !heavyRestarting(started) && refStatuses(dir, ref.sha256).join() === 'missing', 30_000, 'the prune after restart')
    expect(refStatuses(dir, ref.sha256)).toEqual(['missing'])
  }, 60_000)

  /** Index a body, then lose its prune: the worker is down and the project closes. */
  async function losePrune(): Promise<string> {
    const ref = savedBody(dir, '{"v":"PRUNEWORD"}')
    savedResponse('saved-1', { response_body_ref: ref })
    const started = startService()
    await until(() => caughtUp(dir), 30_000, 'catch-up')
    expect(refStatuses(dir, ref.sha256)).toEqual(['indexed'])
    await heavyWorker(started).terminate()
    await until(() => heavyRestarting(started), 5_000, 'the heavy lane to restart')
    fs.rmSync(path.join(dir, 'http-bodies', ref.file))
    started.derivedOp({ op: 'prune-body', projectDir: dir, sha256: ref.sha256 })
    await started.stop()
    expect(refStatuses(dir, ref.sha256)).toEqual(['indexed'])
    return ref.sha256
  }

  it('a prune lost when the project closed is made up by the next open, with no search', async () => {
    open({ shell: 10, responses: 40, escapedEvery: 2, missing: 0, rareEvery: 10 })
    const sha256 = await losePrune()
    startService()
    await until(() => refStatuses(dir, sha256).join() === 'missing', 10_000, 'the opening recheck')
  }, 60_000)

  it('a search while the index is behind does not answer from a body whose prune was lost', async () => {
    open({ shell: 0, responses: 40, escapedEvery: 1, missing: 0, rareEvery: 10 })
    await losePrune()
    // Past the 5,000 rows a search catches up inline (FR-036).
    getDB().transaction(() => { for (let i = 0; i < 6_000; i++) escapedResponse(`new-${i}`, `word${i}`) })()
    const answer = await startService().query(search('PRUNEWORD'))
    if (!answer.ok) throw new Error(answer.error)
    expect(answer.value.bodyCoverage?.behind?.rows).toBeGreaterThan(0)
    expect(answer.value.items.map(e => e.id)).toEqual([])
  }, 60_000)

  it('a tail of up to 5,000 rows is caught up by the search: complete, and its next page answers', async () => {
    open({ shell: 0, responses: 3_000, escapedEvery: 1, missing: 0, rareEvery: 100 })
    const ref = savedBody(dir, '{"v":"SAVEDONLY"}')
    savedResponse('saved-1', { response_body_ref: ref })
    const started = startService()
    const saved = await started.query(search('SAVEDONLY'))
    if (!saved.ok) throw new Error(saved.error)
    expect(saved.value.items.map(e => e.id)).toEqual(['saved-1'])
    expect(saved.value.bodyCoverage?.behind).toBeUndefined()
    const page = (cursor?: string) => started.query({ ...EVENT_QUERY, generation, params: { parsed: parsed('RAREBODYWORD'), filter: {}, limit: 5, ...(cursor ? { cursor } : {}) }, minSeq: 0 })
    const first = await page()
    if (!first.ok) throw new Error(first.error)
    const second = await page(first.value.nextCursor ?? undefined)
    if (!second.ok) throw new Error(second.error)
    expect(second.value.items).toHaveLength(5)
  }, 60_000)
})
