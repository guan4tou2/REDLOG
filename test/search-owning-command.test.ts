import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { initDB, closeDB, getDB, getReadonlyDB } from '../src/core/db/index'
import { matchEventIds, countEvents, executeEventQuery } from '../src/core/db/event-queries'
import { readActivitySnapshot, rowsThrough } from '../src/core/db/dataset-snapshot'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { insertFixtureRow } from './helpers/timeline-query-fixture'
import { parsed } from './helpers/body-index-work'

// #23, measured on Windows 11 with 212k rows
// (docs/records/2026-12-24/WINDOWS-NATIVE-CHECKS.md §10). With text in the
// Timeline's filter box, every batch of rows it admitted asked which of them
// match, and every page asked how many matches lie further back. Each answer
// cost the same whatever was asked: the list of every command whose output
// arrived in rows of its own was built first (every command_end row of the
// tier, read and parsed), and the snapshot was checked by counting a tier's
// rows from the table's own pages. The main process did nothing else for
// seconds at a time, and events posted from outside timed out.
//
// Three reads changed, none in what it answers. The first half of this file
// is that the answers agree; the second is the shape of the work.

describe('a command found by a word only its output rows hold', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-owning-')); initDB(dir) })
  afterEach(() => { closeHttpBodyIndex(); closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

  let at = 0
  const shell = (id: string, subtype: string, data: Record<string, unknown>, table: 'events' | 'events_logged' = 'events'): string => {
    insertFixtureRow({ table, id, timestamp: ++at, agentType: 'shell', subtype, operatorId: 'o', targetId: null, data })
    return id
  }
  const seed = (): string[] => [
    // Output arrived late, in the other tier.
    shell('end-late', 'command_end', { command_id: 'c1', command: 'tool-a', late_output: true }),
    shell('chunk-late', 'command_output', { command_id: 'c1', late: true, seq: 1, stdout: 'needle alpha' }, 'events_logged'),
    shell('start-late', 'command_start', { command_id: 'c1', command: 'tool-a' }),
    // Output streamed, in the same tier.
    shell('end-stream', 'command_end', { command_id: 'c2', command: 'tool-b', output_streamed: true }),
    shell('chunk-stream', 'command_output', { command_id: 'c2', streamed: true, seq: 1, stdout: 'needle beta' }),
    // The command says nothing of output rows: its chunk does not speak for it.
    shell('end-plain', 'command_end', { command_id: 'c3', command: 'tool-c' }),
    shell('chunk-plain', 'command_output', { command_id: 'c3', late: true, seq: 1, stdout: 'needle gamma' }),
    // Holds the word itself.
    shell('end-own', 'command_end', { command_id: 'c4', command: 'tool-d', stdout: 'needle own' }),
    // Its chunk holds another word.
    shell('end-other', 'command_end', { command_id: 'c5', command: 'tool-e', late_output: true }),
    shell('chunk-other', 'command_output', { command_id: 'c5', late: true, seq: 1, stdout: 'haystack' }),
    // Its chunk is neither late nor streamed: an ordinary row, matched as itself.
    shell('end-inline', 'command_end', { command_id: 'c6', command: 'tool-f', late_output: true }),
    shell('chunk-inline', 'command_output', { command_id: 'c6', seq: 1, stdout: 'needle inline' }),
    // A command row in the logged tier, its chunk in the chained one.
    shell('end-logged', 'command_end', { command_id: 'c7', command: 'tool-g', output_streamed: true }, 'events_logged'),
    shell('chunk-logged', 'command_output', { command_id: 'c7', streamed: true, seq: 1, stdout: 'needle delta' })
  ]
  const MATCHING = ['chunk-inline', 'end-late', 'end-logged', 'end-own', 'end-stream']

  const paged = (text: string, snapshot?: ReturnType<typeof readActivitySnapshot>): string[] => {
    const ids: string[] = []
    let cursor: string | null = null
    do {
      const page = executeEventQuery({ parsed: parsed(text), filter: {}, excludeHousekeeping: true, limit: 2, ...(cursor ? { cursor } : {}), ...(snapshot ? { snapshot } : {}) })
      ids.push(...page.items.map((e) => e.id))
      cursor = page.hasMore ? page.nextCursor : null
    } while (cursor)
    return ids.sort()
  }

  it('asked by id, by page and by count, the same rows answer', () => {
    const all = seed()
    const byId = matchEventIds({ ids: all, parsed: parsed('needle'), filter: {}, excludeHousekeeping: true })
    expect([...byId].sort()).toEqual(MATCHING)
    expect(paged('needle')).toEqual(MATCHING)
    expect(countEvents({ parsed: parsed('needle'), filter: {}, excludeHousekeeping: true })).toBe(MATCHING.length)
    // One id at a time, as a single live row is asked about.
    for (const id of all) {
      expect(matchEventIds({ ids: [id], parsed: parsed('needle'), filter: {}, excludeHousekeeping: true }), id)
        .toEqual(MATCHING.includes(id) ? [id] : [])
    }
    // A word nothing holds, and one only a chunk that speaks for nobody holds.
    expect(matchEventIds({ ids: all, parsed: parsed('absentword'), filter: {}, excludeHousekeeping: true })).toEqual([])
    expect(matchEventIds({ ids: all, parsed: parsed('gamma'), filter: {}, excludeHousekeeping: true })).toEqual([])
    expect(paged('gamma')).toEqual([])
  })

  it('a chunk past the snapshot does not speak for its command, by id or by page', () => {
    const all = seed()
    const snapshot = readActivitySnapshot(getReadonlyDB())
    all.push(shell('end-after', 'command_end', { command_id: 'c8', command: 'tool-h', late_output: true }))
    all.push(shell('chunk-for-other', 'command_output', { command_id: 'c5', late: true, seq: 2, stdout: 'needle epsilon' }))
    const byId = matchEventIds({ ids: all, parsed: parsed('needle'), filter: {}, excludeHousekeeping: true, snapshot })
    expect([...byId].sort()).toEqual(MATCHING)
    expect(paged('needle', snapshot)).toEqual(MATCHING)
    // Without the snapshot the new chunk counts, and c5's command with it.
    expect(matchEventIds({ ids: all, parsed: parsed('needle'), filter: {}, excludeHousekeeping: true }).sort())
      .toEqual([...MATCHING, 'end-other'].sort())
  })

  it('puts the test to the rows asked about, and finds commands for a count through their index', () => {
    const all = seed()
    const db = getReadonlyDB()
    const prepare = db.prepare.bind(db)
    const plans: string[] = []
    const explain = (sql: string, params: unknown[]): void => {
      plans.push((prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>).map((r) => r.detail).join(' | '))
    }
    const spy = Object.assign(db, {
      prepare: (sql: string) => {
        const statement = prepare(sql)
        const all = statement.all.bind(statement)
        const get = statement.get.bind(statement)
        return Object.assign(statement, {
          all: (...params: unknown[]) => { explain(sql, params); return all(...params) },
          get: (...params: unknown[]) => { explain(sql, params); return get(...params) }
        })
      }
    })
    try {
      matchEventIds({ ids: all, parsed: parsed('needle'), filter: {}, excludeHousekeeping: true })
      const byId = plans.splice(0)
      expect(byId).toHaveLength(1)
      // No walk over the tier's commands: `cmd` is the alias of that list.
      expect(byId[0]).not.toMatch(/\bcmd\b/)
      expect(byId[0]).toContain('SEARCH e USING INDEX sqlite_autoindex_events_1 (id=?)')

      countEvents({ parsed: parsed('needle'), filter: {}, excludeHousekeeping: true })
      const counted = plans.splice(0)
      expect(counted).toHaveLength(1)
      expect(counted[0]).toContain('SEARCH cmd USING INDEX idx_events_shell_command (<expr>=?')
    } finally {
      Object.assign(spy, { prepare })
    }
  })
})

describe('rowsThrough', () => {
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-through-')); initDB(dir) })
  afterEach(() => { closeHttpBodyIndex(); closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

  const plain = (table: 'events' | 'events_logged', max: number): { max: number; count: number } =>
    getReadonlyDB().prepare(`SELECT COALESCE(MAX(rowid),0) AS max,COUNT(*) AS count FROM ${table} WHERE rowid <= ?`).get(max) as { max: number; count: number }

  it('is the count and last row up to a bound, with rows missing and with none', () => {
    const db = getReadonlyDB()
    for (const table of ['events', 'events_logged'] as const) {
      expect(rowsThrough(db, table)).toEqual({ max: 0, count: 0 })
      expect(rowsThrough(db, table, 5)).toEqual({ max: 0, count: 0 })
      for (let i = 1; i <= 12; i++) {
        insertFixtureRow({ table, id: `${table}-${i}`, timestamp: i, agentType: 'shell', subtype: 'command_end', operatorId: 'o', targetId: null, data: { command: `c${i}` } })
      }
    }
    // Retention removes logged rows; the chained tier only grows.
    getDB().prepare('DELETE FROM events_logged WHERE id IN (?, ?, ?)').run('events_logged-3', 'events_logged-4', 'events_logged-12')
    for (const table of ['events', 'events_logged'] as const) {
      for (const max of [0, 1, 3, 4, 7, 11, 12, 13, 1000]) {
        expect(rowsThrough(db, table, max), `${table} through ${max}`).toEqual(plain(table, max))
      }
      expect(rowsThrough(db, table)).toEqual(plain(table, Number.MAX_SAFE_INTEGER))
    }
    expect(rowsThrough(db, 'events_logged', 12)).toEqual({ max: 11, count: 9 })
  })

  it('still tells a snapshot that lost a row from one that only gained rows', () => {
    for (let i = 1; i <= 6; i++) {
      insertFixtureRow({ table: 'events_logged', id: `l-${i}`, timestamp: i, agentType: 'shell', subtype: 'command_end', operatorId: 'o', targetId: null, data: { command: `c${i}` } })
    }
    const snapshot = readActivitySnapshot(getReadonlyDB())
    insertFixtureRow({ table: 'events_logged', id: 'l-7', timestamp: 7, agentType: 'shell', subtype: 'command_end', operatorId: 'o', targetId: null, data: { command: 'c7' } })
    expect(readActivitySnapshot(getReadonlyDB(), snapshot)).toEqual(snapshot)
    getDB().prepare('DELETE FROM events_logged WHERE id = ?').run('l-2')
    expect(() => readActivitySnapshot(getReadonlyDB(), snapshot)).toThrow(/changed by retention/)
  })
})
