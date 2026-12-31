import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { bodySource, cost, escapedResponse, escapeNonAscii, parsed, savedBody, savedResponse } from './helpers/body-index-work'
import { layoutViolations } from './helpers/body-index-layout'
import { openFrozenReader } from './helpers/frozen-export-reader'

const sqlite = requires('better-sqlite3')
let db: typeof import('../src/core/db')
let idx: typeof import('../src/core/http-body-index')
let executeEventQuery: typeof import('../src/core/db/event-queries').executeEventQuery
let ingest: typeof import('../src/core/ingest').ingest
if (sqlite.ok) {
  db = await import('../src/core/db')
  idx = await import('../src/core/http-body-index')
  executeEventQuery = (await import('../src/core/db/event-queries')).executeEventQuery
  ingest = (await import('../src/core/ingest')).ingest
}

const N = 40, SLICE = 5, ROWID_BATCH = 4096
let dir = '', first: ReturnType<typeof savedBody>
const indexFile = (): string => path.join(dir, 'http-body-index.db')
const eventId = (i: number): string => `response-${i}`
const search = (text: string) => executeEventQuery({ parsed: parsed(text), filter: {}, limit: 100 })
const terms = (text: string) => idx.searchHttpBodyTermIds(text, dir).flatMap(group => group.eventIds)

function readIndex<T>(run: (index: Database.Database) => T): T {
  const index = new Database(indexFile(), { readonly: true })
  try { return run(index) } finally { index.close() }
}
function markCount(index: Database.Database): number {
  const mark = index.prepare("SELECT value FROM body_index_meta WHERE key='mark'").get() as { value: string }
  const { tiers } = JSON.parse(mark.value) as { tiers: Array<{ n: number }> }
  return tiers.reduce((sum, tier) => sum + tier.n, 0)
}
const walking = (index: Database.Database) => Boolean(index.prepare("SELECT 1 FROM body_index_meta WHERE key='walk'").get())

function state() {
  return readIndex(index => {
    expect(layoutViolations(index)).toEqual({ stray: 0, missing: 0, textless: 0 })
    const refs = index.prepare('SELECT * FROM body_event_refs ORDER BY event_id,slot').all() as Array<{
      ref: number; event_id: string; status: string; verified_file: string | null; verified_sig: string | null
    }>
    return refs.map(({ ref, verified_file, verified_sig, ...row }) => ({
      ...row, verified_file: verified_file === null ? null : true, verified_sig: verified_sig === null ? null : true
    }))
  })
}
function expectUnbudgetedState(): void {
  const sliced = state()
  idx.closeHttpBodyIndex()
  fs.rmSync(indexFile())
  terms('earlyword')
  expect(state()).toEqual(sliced)
}

function pruneFirst(): void {
  fs.rmSync(path.join(dir, 'http-bodies', first.file))
  idx.pruneHttpBodyIndex(first.sha256, dir)
}

function linkGhost(ref: typeof first): void {
  idx.linkHttpBodyEvent({ id: 'ghost', engagementId: 'project', agentType: 'scanner', data: {
    subtype: 'http_response', response_body_ref: ref
  } }, dir)
}

function start({ inlineMs = 1, inlineRows, onError, now }: { inlineMs?: number; inlineRows?: number; onError?: (error: unknown) => void; now?: () => number } = {}) {
  const queue: Array<() => void> = []
  let t = 0
  idx.startHttpBodyIndexCatchUp(dir, {
    isCurrent: () => true, schedule: run => { queue.push(run) }, now: now ?? (() => t++), sliceMs: SLICE, inlineMs, inlineRows, onError
  })
  return queue
}
function step(queue: Array<() => void>): number {
  expect(queue).toHaveLength(1)
  const { rows } = cost(queue.shift()!)
  expect(rows).toBeLessThanOrEqual(SLICE)
  return rows
}
function drain(queue: Array<() => void>): number {
  let rows = 0
  for (let slices = 0; queue.length && slices <= Math.ceil(N / SLICE) + 1; slices++) rows += step(queue)
  expect(queue).toHaveLength(0)
  return rows
}

sqlite.describe('saved content index catch-up', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-body-catch-up-'))
    db.initDB(dir)
    const source = db.getDB()
    source.transaction(() => {
      for (let i = 0; i < N; i++) {
        const id = eventId(i)
        if (i === N - 2) { escapedResponse(id, 'inlineword'); continue }
        const word = i === 0 ? 'earlyword' : i === N - 1 ? 'lateword' : `payload${i}`
        const ref = savedBody(dir, i % 7 === 2 ? escapeNonAscii(`${word} 新詞`) : word)
        if (i === 0) first = ref
        const table = i < N / 2 ? 'events' : 'events_logged'
        const data = { subtype: 'http_response', url: 'http://local.test/', response_body_ref: ref, ...(i === 3 ? { request_body_ref: ref } : {}) }
        source.prepare(`INSERT INTO ${table} (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at${table === 'events' ? ',hash' : ''})
          VALUES (?,9000000,'project','capture','operator','scanner','http_response','host',?,9000000${table === 'events' ? ",'hash'" : ''})`)
          .run(id, JSON.stringify(data))
      }
    })()
    const old = new Database(indexFile())
    try {
      old.exec(`CREATE VIRTUAL TABLE body_fts USING fts5(content);
        CREATE TABLE body_event_refs(event_id TEXT);
        INSERT INTO body_fts VALUES ('junkword');
        INSERT INTO body_event_refs VALUES ('junk');
        PRAGMA user_version=6;`)
    } finally { old.close() }
  })
  afterEach(() => {
    vi.restoreAllMocks()
    idx.closeHttpBodyIndex()
    db.closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('defers the upgrade and advances a durable watermark in bounded turns', () => {
    const queue = start()
    expect(idx.httpBodyIndexProgress(dir)).toEqual({ rows: 0, total: N })
    readIndex(index => expect(index.pragma('user_version', { simple: true })).toBe(6))
    let slices = 0, seen = 0
    while (queue.length && slices <= Math.ceil(N / SLICE)) {
      step(queue)
      slices++
      readIndex(index => {
        const next = markCount(index)
        expect(next).toBeGreaterThanOrEqual(seen)
        seen = next
        expect(walking(index)).toBe(queue.length === 1)
        if (seen < N) expect(queue).toHaveLength(1)
      })
    }
    expect(slices).toBeGreaterThanOrEqual(Math.ceil(N / SLICE))
    expect(slices).toBeLessThanOrEqual(Math.ceil(N / SLICE) + 1)
    expect(seen).toBe(N)
    expect(queue).toHaveLength(0)
    expect(idx.httpBodyIndexProgress(dir)).toEqual({ rows: 0, total: N })
  })

  it('ends with the same refs and documents per ref as an unbudgeted build', () => {
    drain(start())
    expectUnbudgetedState()
  })

  it('does not spend the slice budget before receiving the first source row', () => {
    let t = 0
    const artifactDirectory = path.join(dir, 'artifacts')
    const lstat = fs.lstatSync
    vi.spyOn(fs, 'lstatSync').mockImplementation((...args) => {
      if (args[0] === artifactDirectory) t += 10 * SLICE
      return lstat(...args)
    })

    expect(step(start({ now: () => t++ }))).toBe(SLICE)
    expect(readIndex(markCount)).toBe(SLICE)
  })

  it('does not start the budget clock when there are no source rows left', () => {
    expect(terms('lateword')).toEqual([eventId(N - 1)])
    const now = vi.fn(() => 0)
    const queue = start({ now })

    expect(step(queue)).toBe(0)
    expect(queue).toHaveLength(0)
    expect(now).not.toHaveBeenCalled()
  })

  it('loads slice rows by primary key from a batch of content-index rowids', () => {
    const prepare = vi.spyOn(Database.prototype, 'prepare')
    idx._syncSlice(dir, N)
    const statements = prepare.mock.calls.map(([sql]) => sql).filter(sql => sql.startsWith('SELECT id,data,agent_type'))
    prepare.mockRestore()

    expect(statements).toHaveLength(2)
    for (const [i, table] of ['events', 'events_logged'].entries()) {
      const details = (db.getDB().prepare(`EXPLAIN QUERY PLAN ${statements[i]}`).all('[]', 0, Number.MAX_SAFE_INTEGER, ROWID_BATCH) as { detail: string }[])
        .map(({ detail }) => detail)
      const primaryKey = `SEARCH ${table} USING INTEGER PRIMARY KEY (rowid=?)`
      const reads = details.filter(detail => /^(SCAN|SEARCH) (events|events_logged)\b/.test(detail))
      expect(reads).toContain(primaryKey)
      expect(reads.some(detail => detail.includes(`USING INDEX idx_${table}_content_refs`))).toBe(true)
      expect(reads.every(detail => detail === primaryKey || detail.includes(`USING INDEX idx_${table}_content_refs`))).toBe(true)
    }
  })

  it('can stop on a superseded transcript row in the next batch and count it without linking it', () => {
    const source = db.getDB(), file = 'agent-transcripts/chat.jsonl'
    const filler = ROWID_BATCH - N / 2
    const ref = savedBody(dir, 'fillerword')
    source.transaction(() => {
      for (let i = 0; i < filler; i++) savedResponse(`filler-${i}`, { response_body_ref: ref })
    })()
    fs.mkdirSync(path.join(dir, 'agent-transcripts'))
    const insert = source.prepare(`INSERT INTO events_logged (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,data,created_at)
      VALUES (?,1,'project','capture','operator','agent','transcript_snapshot','host',?,?)`)
    const prefix = '{"line":"prefixword"}\n'
    const snapshot = (id: string, text: string, created: number): number => Number(insert.run(id, JSON.stringify({
      subtype: 'transcript_snapshot', snapshot_path: file, cumulative_bytes: Buffer.byteLength(text),
      cumulative_sha256: createHash('sha256').update(text).digest('hex')
    }), created).lastInsertRowid)
    const older = snapshot('older-prefix', prefix, 1)
    const full = prefix + '{"line":"latestword"}\n'
    snapshot('latest-prefix', full, 2)
    fs.writeFileSync(path.join(dir, file), full)

    expect(idx._syncSlice(dir, N + filler + 1)).toBe(false)
    readIndex(index => {
      const { value } = index.prepare("SELECT value FROM body_index_meta WHERE key='mark'").get() as { value: string }
      expect(JSON.parse(value).tiers[1]).toEqual({ n: ROWID_BATCH + 1, max: older, idAtMax: 'older-prefix' })
      expect(index.prepare("SELECT event_id FROM body_event_refs WHERE event_id IN ('older-prefix','latest-prefix')").all()).toEqual([])
    })
    drain(start())
    expect(terms('prefixword')).toEqual(['latest-prefix'])
    expectUnbudgetedState()
  })

  it('searches the covered prefix within the inline budget and counts the tail', () => {
    const queue = start()
    step(queue)
    step(queue)
    const early = cost(() => search('earlyword'))
    const late = cost(() => search('lateword'))
    expect(early.result.items.map(e => e.id)).toEqual([eventId(0)])
    expect(late.result.items).toEqual([])
    // Two background slices cover 10 rows. Each search adds one row.
    expect(early.result.bodyCoverage?.behind).toEqual({ rows: N - 11, total: N })
    expect(late.result.bodyCoverage?.behind).toEqual({ rows: N - 12, total: N })
    expect(bodySource(early.result)?.status).toBe('partial')
    expect(idx._extraEvents(dir)).toBe(0)
    expect(early.rows).toBeLessThanOrEqual(1)
    expect(late.rows).toBeLessThanOrEqual(1)
    expect(idx.httpBodyIndexProgress(dir)).toEqual({ rows: N - 12, total: N })
    readIndex(index => expect(markCount(index)).toBe(12))
    drain(queue)
    expect(idx.httpBodyIndexProgress(dir)).toEqual({ rows: 0, total: N })
    const complete = search('lateword')
    expect(complete.items.map(e => e.id)).toEqual([eventId(N - 1)])
    expect(complete.bodyCoverage?.behind).toBeUndefined()
    expect(complete.bodyCoverage?.revision).not.toBe(late.result.bodyCoverage?.revision)
  })

  it('does not report ordinary incremental work after catching up', () => {
    drain(start({ inlineMs: 2 }))
    savedResponse(eventId(N), { response_body_ref: savedBody(dir, 'newcaptureword') })

    expect(idx.httpBodyIndexProgress(dir)).toEqual({ rows: 0, total: N + 1 })
    const result = search('newcaptureword')
    expect(result.items.map(e => e.id)).toEqual([eventId(N)])
    expect(result.bodyCoverage?.behind).toBeUndefined()
  })

  it('looks up transcript snapshots by agent type and subtype in both tiers', () => {
    const prepare = vi.spyOn(Database.prototype, 'prepare')
    start().shift()!()
    const snapshots = prepare.mock.calls.filter(([sql]) => sql.startsWith('WITH versions AS ('))
    expect(snapshots).toHaveLength(1)
    const [[sql]] = snapshots
    prepare.mockRestore()

    const plan = (db.getDB().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) as { detail: string }[])
      .map(({ detail }) => detail)
    for (const tier of ['events', 'events_logged']) {
      expect(plan).toContainEqual(expect.stringContaining(`SEARCH ${tier} USING INDEX idx_${tier}_agent_subtype_ts (agent_type=? AND subtype=?`))
    }
    expect(plan.every(detail => !detail.includes('idx_events_type'))).toBe(true)
  })

  it('allows shell and scanner ingest between slices', () => {
    const queue = start()
    step(queue)
    const shell = ingest({ agentType: 'shell', engagementId: 'project', operatorId: 'operator', data: { subtype: 'command_end', command: 'echo ready' } }).event!
    const response = ingest({ agentType: 'scanner', engagementId: 'project', operatorId: 'operator', data: {
      subtype: 'http_response', url: 'http://local.test/', response_body_ref: savedBody(dir, 'ingestedword')
    } }).event!
    drain(queue)
    const source = new Database(path.join(dir, 'timeline.db'), { readonly: true })
    try {
      expect(source.prepare('SELECT id FROM events WHERE id=? UNION ALL SELECT id FROM events_logged WHERE id=?').all(shell.id, shell.id)).toEqual([{ id: shell.id }])
      expect(source.prepare('SELECT id FROM events WHERE id=? UNION ALL SELECT id FROM events_logged WHERE id=?').all(response.id, response.id)).toEqual([{ id: response.id }])
    } finally { source.close() }
    expect(terms('ingestedword')).toEqual([response.id])
    expectUnbudgetedState()
  })

  it('catches up after prune forgets the watermark between slices', () => {
    const queue = start()
    step(queue)
    pruneFirst()
    drain(queue)
    expect(state().find(ref => ref.event_id === eventId(0))?.status).toBe('missing')
    expectUnbudgetedState()
  })

  it('sweeps unpositioned and out-of-range refs at the end of a walk after rowid reuse', () => {
    expect(terms('lateword')).toEqual([eventId(N - 1)])
    linkGhost(savedBody(dir, 'ghostword'))
    expect(state()).toContainEqual(expect.objectContaining({ event_id: 'ghost', tier: null, row: null, status: 'indexed' }))
    const source = db.getDB()
    const top = source.prepare('SELECT rowid FROM events_logged ORDER BY rowid DESC LIMIT 2').all() as [{ rowid: number }, { rowid: number }]
    source.prepare('DELETE FROM events_logged WHERE rowid IN (?,?)').run(top[0].rowid, top[1].rowid)
    savedResponse('replacement', { response_body_ref: savedBody(dir, 'replacementword') })
    expect(source.prepare("SELECT rowid FROM events_logged WHERE id='replacement'").get()).toEqual(top[1])
    pruneFirst()

    drain(start())
    expect(state().map(ref => ref.event_id)).not.toContain('ghost')
    expect(terms('lateword')).toEqual([])
    expect(terms('inlineword')).toEqual([])
    expect(terms('replacementword')).toEqual(['replacement'])
    expectUnbudgetedState()
  })

  it('a search on an index still behind does not answer from a file deleted without its prune', () => {
    expect(terms('earlyword')).toEqual([eventId(0)])
    fs.rmSync(path.join(dir, 'http-bodies', first.file))
    for (let i = 0; i < 3; i++) savedResponse(`tail-${i}`, { response_body_ref: savedBody(dir, `tail${i}`) })
    start()
    expect(terms('earlyword')).toEqual([])
    expect(idx.bodySearchCoverage().behind?.rows).toBeGreaterThan(0)
  })

  it('a search that cannot write the index does not answer from a file deleted without its prune', () => {
    expect(terms('earlyword')).toEqual([eventId(0)])
    fs.rmSync(path.join(dir, 'http-bodies', first.file))
    const other = new Database(indexFile())
    try {
      other.exec('BEGIN IMMEDIATE')
      expect(terms('earlyword')).toEqual([])
      expect(terms('lateword')).toEqual([eventId(N - 1)])
    } finally { other.exec('ROLLBACK'); other.close() }
  })

  it.each(['incremental', 'the rest of an earlier walk'])('the first catch-up to finish rechecks the files, with no search (%s)', mode => {
    if (mode === 'incremental') terms('earlyword')
    else {
      step(start())
      idx.closeHttpBodyIndex()
      expect(readIndex(walking)).toBe(true)
    }
    const status = () => state().find(ref => ref.event_id === eventId(0))?.status
    expect(status()).toBe('indexed')
    fs.rmSync(path.join(dir, 'http-bodies', first.file))
    const queue = start()
    while (queue.length) queue.shift()!()
    expect(status()).toBe('missing')
  })

  it('a tail within inlineRows is read whole by a search, one past it is not', () => {
    start({ inlineRows: N - 1 })
    expect(terms('lateword')).toEqual([])
    const { rows, total } = idx.bodySearchCoverage().behind!
    expect(total).toBe(N)
    expect(rows).toBe(N - 1)
    // One row was read, so N - 1 are left: within the limit now.
    expect(terms('lateword')).toEqual([eventId(N - 1)])
    expect(idx.bodySearchCoverage().behind).toBeUndefined()
  })

  it.each(['unbudgeted', 'with an inline budget'])('restarts a walk for a missing ghost ref (%s)', mode => {
    expect(terms('lateword')).toEqual([eventId(N - 1)])
    const queue = mode === 'unbudgeted' ? null : start()
    if (queue) drain(queue)
    const missing = savedBody(dir, 'missingghostword')
    fs.rmSync(path.join(dir, 'http-bodies', missing.file))
    linkGhost(missing)
    expect(state()).toContainEqual(expect.objectContaining({ event_id: 'ghost', status: 'missing' }))

    const restarted = cost(() => terms('lateword'))
    if (queue) {
      expect(restarted.result).toEqual([])
      expect(readIndex(markCount)).toBe(1)
      expect(readIndex(walking)).toBe(true)
      expect(idx.bodySearchCoverage().behind).toEqual({ rows: N - 1, total: N })
      drain(queue)
    } else {
      expect(restarted.rows).toBe(N)
      expect(restarted.result).toEqual([eventId(N - 1)])
    }
    expect(state().map(ref => ref.event_id)).not.toContain('ghost')
    expect(terms('lateword')).toEqual([eventId(N - 1)])
    expect(idx.bodySearchCoverage().behind).toBeUndefined()
  })

  it('sweeps a deleted middle row in the slice that covers its position', () => {
    const middle = eventId(N / 2 + 3)
    expect(terms(`payload${N / 2 + 3}`)).toEqual([middle])
    db.getDB().prepare('DELETE FROM events_logged WHERE id=?').run(middle)
    pruneFirst()

    const queue = start()
    for (let i = 0; i <= N / 2 / SLICE; i++) step(queue)
    expect(readIndex(walking)).toBe(true)
    expect(state().map(ref => ref.event_id)).not.toContain(middle)
    drain(queue)
    expectUnbudgetedState()
  })

  it('resumes on reopen without opening already verified bodies', () => {
    const oldQueue = start()
    step(oldQueue)
    step(oldQueue)
    idx.closeHttpBodyIndex()
    const queue = start()
    expect(cost(oldQueue.shift()!).rows).toBe(0)
    expect(oldQueue).toHaveLength(0)
    const open = vi.spyOn(fs, 'openSync')
    try {
      expect(drain(queue)).toBeLessThanOrEqual(N)
      expect(open.mock.calls.filter(([file]) => typeof file === 'string' && file.endsWith('.body')).length).toBeLessThanOrEqual(N - 10)
    } finally { open.mockRestore() }
    expectUnbudgetedState()
  })

  it('lets a frozen reader search the tail without changing the shared index', async () => {
    const queue = start()
    for (let i = 0; i < N / SLICE / 2; i++) step(queue)
    const before = state().length, reader = await openFrozenReader(dir, 'project')
    try {
      const found = await reader.search('lateword')
      expect(found.ids).toEqual([eventId(N - 1)])
      expect(found.rows).toBeGreaterThan(0)
      expect(state()).toHaveLength(before)
    } finally { await reader.close() }
  })

  it('finishes the upgrade in one search with no driver', () => {
    expect(terms('lateword')).toEqual([eventId(N - 1)])
    expect(readIndex(markCount)).toBe(N)
    expect(readIndex(walking)).toBe(false)
    expect(idx.bodySearchCoverage().behind).toBeUndefined()
  })

  it('clears behind on an unexpected slice error and restarts on search', () => {
    const onError = vi.fn(), queue = start({ onError })
    expect(search('lateword').bodyCoverage?.behind).toEqual({ rows: N - 1, total: N })
    const failure = new Error('link failed unexpectedly')
    const prepare = Database.prototype.prepare
    const spy = vi.spyOn(Database.prototype, 'prepare').mockImplementation(function (this: Database.Database, sql: string) {
      if (sql.startsWith('SELECT id,data,agent_type')) throw failure
      return prepare.call(this, sql)
    })
    try { expect(queue.shift()!).not.toThrow() } finally { spy.mockRestore() }
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure)
    expect(queue).toHaveLength(0)
    expect(idx.httpBodyIndexProgress(dir)).toEqual({ rows: 0, total: N })
    // Coverage uses the TEMP read plan again. The tail still has pending refs.
    const coverage = idx.bodySearchCoverage()
    expect(coverage.behind).toBeUndefined()
    expect(coverage.pending).toBeGreaterThan(0)
    expect(terms('earlyword')).toEqual([eventId(0)])
    expect(queue).toHaveLength(1)
    drain(queue)
    expect(terms('lateword')).toEqual([eventId(N - 1)])
  })
})
