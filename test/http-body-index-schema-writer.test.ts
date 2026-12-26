// The body index has one schema writer: the connection whose source
// (timeline.db) it may write, which today is main's. A reader whose source
// is read-only — the query worker since #366, the export worker, a
// read-only project — opened the index file writable through getIndex() and,
// when its user_version was not this build's, dropped and recreated every
// table: at an upgrade, two writers on one file, one of them in a worker.
// Such a reader must leave the file as it is (or absent), and still answer
// what main answers.
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { bindDBEngagement, closeDB, initDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { executeEventQuery, type EventQueryRequest, type EventQueryResult } from '../src/core/db/event-queries'
import { parseQuery } from '../src/core/query/contract'
import { ProjectQueryService } from '../src/main/services/query-service'
import { EVENT_QUERY } from '../src/main/services/query-protocol'
import { seedBodySearchProject } from './helpers/body-search-project'

const SHAPE = { shell: 30, responses: 60, escapedEvery: 3, missing: 3, rareEvery: 20 }
let dir = ''
let service: ProjectQueryService
const indexFile = () => path.join(dir, 'http-body-index.db')
const request = (text: string): EventQueryRequest => {
  const outcome = parseQuery(text)
  if (!outcome.ok) throw new Error(outcome.reason)
  return { parsed: outcome.parsed, filter: {}, limit: 1000 }
}
const ids = (page: EventQueryResult) => page.items.map(e => e.id).sort()
async function viaWorker(text: string): Promise<EventQueryResult> {
  const result = await service.query({ ...EVENT_QUERY, generation: 1, params: request(text), minSeq: 0 })
  if (!result.ok) throw new Error(`worker read failed: ${result.error} ${result.message ?? ''}`)
  return result.value
}
/** user_version and table names, read through a connection of its own. */
function onDisk(): { version: number; tables: string[] } {
  const index = new Database(indexFile(), { readonly: true })
  try {
    const tables = (index.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]).map(t => t.name)
    return { version: index.pragma('user_version', { simple: true }) as number, tables }
  } finally { index.close() }
}

requires('better-sqlite3').describe('the body index schema has one writer', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-index-schema-'))
    initDB(dir)
    bindDBEngagement('project')
    seedBodySearchProject(SHAPE)
    service = new ProjectQueryService()
    service.start({ projectDir: dir, engagementId: 'project', generation: 1 }, new AbortController().signal)
  })
  afterEach(async () => {
    await service.stop()
    closeHttpBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('a worker search leaves an index of an older version as it is', async () => {
    const old = new Database(indexFile())
    try { old.exec("CREATE TABLE body_event_refs(event_id TEXT); INSERT INTO body_event_refs VALUES ('junk'); PRAGMA user_version=6;") } finally { old.close() }

    const remote = await viaWorker('RAREBODYWORD')
    expect(onDisk()).toEqual({ version: 6, tables: ['body_event_refs'] })
    // The answer is main's all the same: rows the index does not vouch for are read from their source.
    const direct = executeEventQuery(request('RAREBODYWORD'))
    expect(ids(remote)).toEqual(ids(direct))
    expect(ids(direct).length).toBeGreaterThan(0)
    // Main is the writer: its search upgraded the file.
    expect(onDisk().version).toBeGreaterThan(6)
  })

  it('a worker search does not create the index file', async () => {
    expect(fs.existsSync(indexFile())).toBe(false)
    const remote = await viaWorker('RAREBODYWORD')
    expect(fs.existsSync(indexFile())).toBe(false)
    expect(ids(remote)).toEqual(ids(executeEventQuery(request('RAREBODYWORD'))))
  })

  // The worker's first read can come before main's first catch-up slice (the
  // Activity page loads at open). Once main has written the file, the worker
  // reads it: it does not stay on its empty index for the rest of the session.
  it('a worker that read before main wrote the index reads the index once it is there', async () => {
    const early = await viaWorker('RAREBODYWORD')
    expect(fs.existsSync(indexFile())).toBe(false)
    const direct = executeEventQuery(request('RAREBODYWORD'))
    const later = await viaWorker('RAREBODYWORD')
    expect(ids(early)).toEqual(ids(direct))
    expect(ids(later)).toEqual(ids(direct))
    // Coverage is the same from either index; only how much the worker reads
    // from its source differs, which this does not see.
    const untimed = (page: EventQueryResult) => JSON.parse(JSON.stringify(page.bodyCoverage, (k, v) => k === 'takenAt' ? undefined : v))
    expect(untimed(later)).toEqual(untimed(direct))
  })

  it('a worker search reads a current index main wrote', async () => {
    const direct = executeEventQuery(request('RAREBODYWORD'))
    const before = onDisk()
    const remote = await viaWorker('RAREBODYWORD')
    expect(ids(remote)).toEqual(ids(direct))
    expect(onDisk()).toEqual(before)
  })
})
