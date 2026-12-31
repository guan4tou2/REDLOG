// Spec 074 FR-040, FR-092 (T045): the body index has one writer, the heavy
// query worker. Main reads the index and hands what it used to write
// (ingest's link, retention's prunes) to the worker as derived ops.
//
// Two halves. The source half: only query-worker.ts, in the main process's
// tree, reaches the index's writers, and only it says it is the writer. The
// running half: main, told it is not the writer, does every index call it
// makes and the file is never created; the heavy worker creates it and
// catches it up.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import glob from 'fast-glob'
import { requires } from './helpers/requires'
import { bindDBEngagement, closeDB, getDB, initDB, openArchivedProjectDB } from '../src/core/db/index'
import { closeHttpBodyIndex, eventIdsReferencingBody, httpBodyIndexProgress, setHttpBodyIndexWriter } from '../src/core/http-body-index'
import { applyDerivedOp, setDerivedOpSink } from '../src/core/derived-ops'
import { executeEventQuery } from '../src/core/db/event-queries'
import { ProjectQueryService } from '../src/main/services/query-service'
import { EVENT_QUERY } from '../src/main/services/query-protocol'
import { seedBodySearchProject } from './helpers/body-search-project'
import { parsed, savedBody, savedResponse } from './helpers/body-index-work'
import { caughtUp, heavyRestarting, heavyWorker, indexFile, refStatuses, until } from './helpers/heavy-writer'

const ROOT = path.join(__dirname, '..')
const WRITERS = ['linkHttpBodyEvent', 'pruneHttpBodyIndex', 'pruneSavedFileIndex', 'startHttpBodyIndexCatchUp', 'applyDerivedOp']

describe('the source: one writer of the body index', () => {
  const sources = glob.sync('src/**/*.{ts,tsx}', { cwd: ROOT })
    .filter(file => file !== 'src/core/http-body-index.ts' && file !== 'src/core/derived-ops.ts')
  const text = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')

  it("only the query worker imports the index's writers", () => {
    const importers = sources.filter(file => {
      const imports = text(file).match(/import\s+(?!type\b)\{[^}]*\}\s+from\s+['"][^'"]*(?:http-body-index|derived-ops)['"]/g) ?? []
      return imports.some(line => WRITERS.some(name => new RegExp(`\\b${name}\\b`).test(line)))
    })
    expect(importers).toEqual(['src/main/services/query-worker.ts'])
  })

  it('only the query worker can say it is the writer; main says it is not', () => {
    const calls = sources.flatMap(file => [...text(file).matchAll(/setHttpBodyIndexWriter\(([^)]*)\)/g)].map(m => `${file}: ${m[1]}`))
    expect(calls).toEqual(['src/main/index.ts: false', 'src/main/services/query-worker.ts: writer'])
    expect(text('src/main/services/query-worker.ts')).toContain("const writer = command.lane === 'heavy' && !command.context.archived")
  })
})

requires('better-sqlite3').describe('running: main reads, the heavy worker writes', () => {
  let dir = ''
  let service: ProjectQueryService | null = null
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-single-writer-'))
    initDB(dir)
    bindDBEngagement('project')
    seedBodySearchProject({ shell: 20, responses: 60, escapedEvery: 2, missing: 2, rareEvery: 15 })
    setHttpBodyIndexWriter(false)
  })
  afterEach(async () => {
    await service?.stop()
    service = null
    setDerivedOpSink(null)
    setHttpBodyIndexWriter(null)
    closeHttpBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('main, not the writer, never creates or writes the index file', () => {
    const ref = savedBody(dir, '{"v":"SAVEDWORD"}')
    savedResponse('saved-1', { response_body_ref: ref })
    // Every index call main makes, with no worker to hand ops to.
    const search = executeEventQuery({ parsed: parsed('RAREBODYWORD'), filter: {}, limit: 1000 })
    expect(search.items.length).toBeGreaterThan(0)
    expect(httpBodyIndexProgress().total).toBeGreaterThan(0)
    // A row the writer has not linked yet is read from its source.
    expect(eventIdsReferencingBody(ref.sha256)).toEqual(['saved-1'])
    applyDerivedOp({ op: 'link-body', projectDir: dir, event: { id: 'saved-1', engagementId: 'project', agentType: 'scanner', data: { subtype: 'http_response', response_body_ref: ref } } })
    applyDerivedOp({ op: 'prune-body', projectDir: dir, sha256: ref.sha256 })
    applyDerivedOp({ op: 'prune-saved', projectDir: dir, file: path.join(dir, 'http-bodies', ref.file) })
    expect(fs.existsSync(indexFile(dir))).toBe(false)
  })

  it('the heavy worker creates the index, catches it up and answers as main does', async () => {
    service = new ProjectQueryService()
    setDerivedOpSink(op => service!.derivedOp(op))
    service.start({ projectDir: dir, engagementId: 'project', generation: 1, archived: false }, new AbortController().signal)
    await until(() => caughtUp(dir), 30_000, 'the heavy worker to catch up')
    const direct = executeEventQuery({ parsed: parsed('RAREBODYWORD'), filter: {}, limit: 1000 })
    const remote = await service.query({ ...EVENT_QUERY, generation: 1, params: { parsed: parsed('RAREBODYWORD'), filter: {}, limit: 1000 }, minSeq: 0 })
    if (!remote.ok) throw new Error(remote.error)
    expect(remote.value.items.map(e => e.id).sort()).toEqual(direct.items.map(e => e.id).sort())
    // A saved body main links through the worker is found by main's reader.
    const ref = savedBody(dir, '{"v":"LINKEDWORD"}')
    savedResponse('saved-2', { response_body_ref: ref })
    service.derivedOp({ op: 'link-body', projectDir: dir, event: { id: 'saved-2', engagementId: 'project', agentType: 'scanner', data: { subtype: 'http_response', response_body_ref: ref } } })
    // The index file itself: main's reader finds the row from its source before the link lands.
    await until(() => refStatuses(dir, ref.sha256).length > 0, 30_000, 'the link to land')
    expect(eventIdsReferencingBody(ref.sha256)).toEqual(['saved-2'])
  })

  it('an archived project writes no index, and holds no op its worker would never acknowledge', async () => {
    service = new ProjectQueryService()
    service.start({ projectDir: dir, engagementId: 'project', generation: 1, archived: true }, new AbortController().signal)
    // The status poll sends one of these for as long as rows are waiting.
    for (let i = 0; i < 3; i++) service.derivedOp({ op: 'wake', projectDir: dir })
    const answer = await service.query({ ...EVENT_QUERY, generation: 1, params: { parsed: parsed('RAREBODYWORD'), filter: {}, limit: 1000 }, minSeq: 0 })
    expect(answer.ok).toBe(true)
    expect((service as unknown as { open: { ops: unknown[] } }).open.ops).toEqual([])
    expect(fs.existsSync(indexFile(dir))).toBe(false)
    // Nothing will index these rows, so none is reported as waiting.
    closeDB()
    openArchivedProjectDB(dir, 'project', { checked: true })
    expect(httpBodyIndexProgress(dir).rows).toBe(0)
  })

  it('a body with one linked event and one not yet linked names both', async () => {
    const ref = savedBody(dir, '{"v":"SHARED"}')
    savedResponse('first', { response_body_ref: ref })
    service = new ProjectQueryService()
    service.start({ projectDir: dir, engagementId: 'project', generation: 1, archived: false }, new AbortController().signal)
    await until(() => caughtUp(dir), 30_000, 'the heavy worker to catch up')
    // Recorded after the watermark, and its link op not sent.
    savedResponse('second', { response_body_ref: ref })
    expect(refStatuses(dir, ref.sha256)).toHaveLength(1)
    expect(eventIdsReferencingBody(ref.sha256).sort()).toEqual(['first', 'second'])
  })

  it('a row that took the rowid of a deleted one is still counted as a reference', async () => {
    const ref = savedBody(dir, '{"v":"REUSED"}')
    const chained = { subtype: 'http_response', response_body_ref: ref }
    getDB().prepare(`INSERT INTO events (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at,hash)
      VALUES ('chained',1,'project','capture','operator','scanner','http_response','host',?,1,'hash')`).run(JSON.stringify(chained))
    service = new ProjectQueryService()
    service.start({ projectDir: dir, engagementId: 'project', generation: 1, archived: false }, new AbortController().signal)
    await until(() => caughtUp(dir), 30_000, 'the heavy worker to catch up')
    // A retention sweep takes the logged tier's newest rows; SQLite gives their rowids out again.
    getDB().prepare('DELETE FROM events_logged').run()
    savedResponse('reused', { response_body_ref: ref })
    expect(eventIdsReferencingBody(ref.sha256).sort()).toEqual(['chained', 'reused'])
  })

  it('a lane that has given up holds no ops; a healthy one never drops a prune', async () => {
    service = new ProjectQueryService()
    service.start({ projectDir: dir, engagementId: 'project', generation: 1, archived: false }, new AbortController().signal)
    await until(() => caughtUp(dir), 30_000, 'the heavy worker to catch up')
    const open = (service as unknown as { open: { ops: unknown[]; lanes: { heavy: { worker: unknown; retry: unknown; failures: number[] } } } }).open
    // Acknowledgements cannot arrive during this loop.
    for (let i = 0; i < 10_050; i++) service.derivedOp({ op: 'prune-body', projectDir: dir, sha256: i.toString(16).padStart(64, '0') })
    expect(open.ops).toHaveLength(10_050)
    open.lanes.heavy.failures = Array(4).fill(Date.now())
    await heavyWorker(service).terminate()
    await until(() => open.lanes.heavy.worker === null, 5_000, 'the lane to give up')
    expect(heavyRestarting(service)).toBe(false)
    service.derivedOp({ op: 'prune-body', projectDir: dir, sha256: 'f'.repeat(64) })
    expect(open.ops).toEqual([])
  })
})
