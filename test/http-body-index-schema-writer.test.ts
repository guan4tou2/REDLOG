// The body index has one schema writer: since Spec 074 T045, the heavy
// query worker. Every other connection is a reader (main, the export worker,
// a read-only project). Before, a reader opened the file writable through
// getIndex() and, when its user_version was not this build's, dropped and
// recreated every table: at an upgrade, two writers on one file. A reader
// leaves the file as it is (or absent), and still answers what the writer's
// index answers.
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { bindDBEngagement, closeDB, initDB } from '../src/core/db/index'
import { closeHttpBodyIndex, setHttpBodyIndexWriter } from '../src/core/http-body-index'
import { caughtUp, until } from './helpers/heavy-writer'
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
    // This thread is main: a reader.
    setHttpBodyIndexWriter(false)
    service = new ProjectQueryService()
  })
  const startWriter = () => service.start({ projectDir: dir, engagementId: 'project', generation: 1, archived: false }, new AbortController().signal)
  afterEach(async () => {
    await service.stop()
    setHttpBodyIndexWriter(null)
    closeHttpBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('a reader leaves an index of an older version as it is; the heavy worker upgrades it', async () => {
    const old = new Database(indexFile())
    try { old.exec("CREATE TABLE body_event_refs(event_id TEXT); INSERT INTO body_event_refs VALUES ('junk'); PRAGMA user_version=6;") } finally { old.close() }

    const direct = executeEventQuery(request('RAREBODYWORD'))
    expect(onDisk()).toEqual({ version: 6, tables: ['body_event_refs'] })
    expect(ids(direct).length).toBeGreaterThan(0)
    startWriter()
    await until(() => caughtUp(dir), 30_000, 'the heavy worker to catch up')
    expect(onDisk().version).toBeGreaterThan(6)
    expect(ids(await viaWorker('RAREBODYWORD'))).toEqual(ids(direct))
  })

  it('a reader does not create the index file', () => {
    expect(fs.existsSync(indexFile())).toBe(false)
    expect(ids(executeEventQuery(request('RAREBODYWORD'))).length).toBeGreaterThan(0)
    expect(fs.existsSync(indexFile())).toBe(false)
  })

  // Main's first read (the Activity page at open) can come before the heavy
  // worker's first slice. Once the worker has written the file, main reads
  // it: it does not stay on its empty index for the rest of the session.
  it('a reader that read before the writer wrote the index reads the index once it is there', async () => {
    const early = executeEventQuery(request('RAREBODYWORD'))
    expect(fs.existsSync(indexFile())).toBe(false)
    startWriter()
    await until(() => caughtUp(dir), 30_000, 'the heavy worker to catch up')
    const later = executeEventQuery(request('RAREBODYWORD'))
    const remote = await viaWorker('RAREBODYWORD')
    expect(ids(later)).toEqual(ids(early))
    expect(ids(remote)).toEqual(ids(early))
    // Coverage is the same from either index; only how much the reader reads
    // from its source differs, which this does not see.
    const untimed = (page: EventQueryResult) => JSON.parse(JSON.stringify(page.bodyCoverage, (k, v) => k === 'takenAt' ? undefined : v))
    expect(untimed(later)).toEqual(untimed(remote))
  })
})
