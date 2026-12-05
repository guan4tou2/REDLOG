// Spec 077 ruling 31 (slice D9): an old project's do_not_export marks move onto
// the chain when the project opens.
//
// The table is made here with raw SQL in the schema builds v0.16.0 to v0.19.0
// gave it; nothing in `src/` creates it any more. A case then puts ids in it,
// carries over, and asks `isExcluded` of the rows the D7b cases froze. The sets
// below are those cases' literals: what the side table withheld, which the mark
// the carry-over writes must still withhold (FR-008).
//
// Rows are real: a temp project, the real ingest door, the real chain. Nothing
// here starts the API server or a window. Cases that ingest an HTTP row would
// close the body index first; none of these does, and afterEach closes it
// anyway.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requires } from '../helpers/requires'

const sqlite = requires('better-sqlite3')

const WHO = { engagementId: 'eng-1', operatorId: 'op' }

type Db = typeof import('../../src/core/db/index')
type Carry = typeof import('../../src/core/delivery/carry-over')
type Marks = typeof import('../../src/core/delivery/marks')
type Write = typeof import('../../src/core/db/event-write')
type Queries = typeof import('../../src/core/db/event-queries')
type Fixture = typeof import('../helpers/timeline-query-fixture')
type Exclusion = typeof import('../helpers/operator-exclusion')

let dir = ''
let dbMod: Db
let carry: Carry
let marks: Marks
let write: Write
let queries: Queries
let fixture: Fixture
let exclusion: Exclusion
let closeBodyIndex: () => void = () => {}

if (sqlite.ok) {
  dbMod = await import('../../src/core/db/index')
  carry = await import('../../src/core/delivery/carry-over')
  marks = await import('../../src/core/delivery/marks')
  write = await import('../../src/core/db/event-write')
  queries = await import('../../src/core/db/event-queries')
  fixture = await import('../helpers/timeline-query-fixture')
  exclusion = await import('../helpers/operator-exclusion')
  closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
}

sqlite.describe('an old project\'s do-not-export marks move onto the chain (ruling 31)', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-carry-over-'))
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
  })
  afterEach(() => {
    closeBodyIndex()
    dbMod.closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** The table as builds v0.16.0 to v0.19.0 created it. */
  const makeOldTable = (): void => {
    dbMod.getDB().exec('CREATE TABLE do_not_export (event_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL)')
  }
  const markOld = (...ids: string[]): void => {
    const insert = dbMod.getDB().prepare('INSERT INTO do_not_export (event_id, created_at) VALUES (?, ?)')
    dbMod.getDB().transaction(() => { ids.forEach((id, i) => insert.run(id, 1000 + i)) })()
  }
  const tableExists = (): boolean =>
    dbMod.getDB().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'do_not_export'`).get() !== undefined
  const oldRows = (): number =>
    (dbMod.getDB().prepare('SELECT COUNT(*) AS n FROM do_not_export').get() as { n: number }).n
  const systemRows = (): number => queries.countEvents({ filter: { agentType: 'system' } })
  const understood = () => marks.readDeliveryMarks().map((entry) => {
    if (!entry.understood) throw new Error('a mark row was not understood')
    return entry.mark
  })

  // ── the D7b floors, through the carry-over ───────────────────────────────

  describe('what the side table withheld is still withheld', () => {
    const row = (id: string, subtype: string, ts: number, data: Record<string, unknown>): void =>
      fixture.insertFixtureRow({ table: 'events', id, timestamp: ts, agentType: 'shell', subtype, operatorId: 'op', targetId: null, data })
    const start = (id: string, commandId: string, command: string, ts: number): void =>
      row(id, 'command_start', ts, { command, command_id: commandId })
    const end = (id: string, commandId: string, command: string, ts: number): void =>
      row(id, 'command_end', ts, { command, exit_code: 0, command_id: commandId })

    it('end row marked: the start row goes with it (command-pair case 1)', () => {
      start('s1', 'c1', 'nmap -sV client.example', 1000)
      end('e1', 'c1', 'nmap -sV client.example', 2000)
      makeOldTable()
      markOld('e1')
      expect(carry.carryOverDoNotExport(WHO)).toEqual({ ids: 1, marks: 1, skipped: 0 })
      expect(exclusion.excludedAmong(['e1', 's1'])).toEqual(['e1', 's1'])
    })

    it('mark set on a running command: the end that arrives later goes too (command-pair case 2)', () => {
      start('s2', 'c2', 'sleep 30 &', 1000)
      makeOldTable()
      markOld('s2')
      carry.carryOverDoNotExport(WHO)
      expect(exclusion.excludedAmong(['s2', 'e2'])).toEqual(['s2'])
      end('e2', 'c2', 'sleep 30 &', 2000)
      expect(exclusion.excludedAmong(['s2', 'e2'])).toEqual(['e2', 's2'])
    })

    /** Rows written the way the shell hook writes them, through insertEvent. */
    const ins = (data: Record<string, unknown>): string => {
      const event = write.insertEvent('shell', data, { engagementId: 'eng-1', operatorId: 'op' })
      expect(event, JSON.stringify(data)).not.toBeNull()
      return event!.id
    }
    /** The old table marks `markedId`; the frozen `floor` is all excluded. */
    const floor = (markedId: string, frozen: string[]): void => {
      makeOldTable()
      markOld(markedId)
      carry.carryOverDoNotExport(WHO)
      expect(exclusion.excludedAmong(frozen)).toEqual([...frozen].sort())
    }

    it('a command marked on its end row: start, end and output (operation-key case 1)', () => {
      const s = ins({ subtype: 'command_start', command: 'nmap -sV client.example', command_id: 'c1', shell: 'zsh', terminalId: 't1' })
      const e = ins({ subtype: 'command_end', command: 'nmap -sV client.example', command_id: 'c1', shell: 'zsh', terminalId: 't1', exit_code: 0 })
      const o = ins({ subtype: 'command_output', command_id: 'c1', streamed: true, seq: 1, stdout: 'open 22\n' })
      floor(e, [s, e, o])
    })

    it('a command marked while it ran: the start and the output written before the end (operation-key case 2)', () => {
      const s = ins({ subtype: 'command_start', command: 'nmap -p- 10.0.0.9 &', command_id: 'c2', shell: 'zsh', terminalId: 't1' })
      const o = ins({ subtype: 'command_output', command_id: 'c2', streamed: true, seq: 1, stdout: 'open 22\n' })
      floor(s, [s, o])
    })

    it('an output row that names no terminal: the start and the output (operation-key case 3)', () => {
      const s = ins({ subtype: 'command_start', command: 'cat /root/secret.txt', command_id: 'c3', shell: 'zsh', terminalId: 't1' })
      const o = ins({ subtype: 'command_output', command_id: 'c3', streamed: true, seq: 1, stdout: 'token\n' })
      floor(s, [s, o])
    })

    it('a command row with no command_id: that row alone (operation-key case 4)', () => {
      const s = ins({ subtype: 'command_start', command: 'pwd', shell: 'zsh', terminalId: 't1' })
      floor(s, [s])
    })
  })

  // ── the rows written ─────────────────────────────────────────────────────

  describe('the marks written', () => {
    it('one table row is one mark: withhold, operator-excluded, an ids selector with nothing else', () => {
      makeOldTable()
      markOld('e-1')
      const before = systemRows()
      expect(carry.carryOverDoNotExport(WHO)).toEqual({ ids: 1, marks: 1, skipped: 0 })
      expect(systemRows()).toBe(before + 1)
      expect(understood()).toEqual([
        { order: 0, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } }
      ])
      const stored = queries.queryEvents({ filter: { agentType: 'system' }, limit: 10 }).find((e) => e.data.subtype === 'delivery_mark')!
      expect(Object.keys(stored.data).filter((k) => k !== '_ingest').sort()).toEqual(['decision', 'reason', 'selector', 'subtype', 'v'])
      expect(Object.keys(stored.data.selector as object).sort()).toEqual(['ids', 't'])
    })

    it('MAX_MARK_IDS + 1 table rows are two marks, ids in rowid order, one batch on both', () => {
      const ids = Array.from({ length: marks.MAX_MARK_IDS + 1 }, (_, i) => `id-${String(i).padStart(5, '0')}`)
      makeOldTable()
      // Inserted newest-name-first, so rowid order and name order differ.
      markOld(...[...ids].reverse())
      expect(carry.carryOverDoNotExport(WHO)).toEqual({ ids: marks.MAX_MARK_IDS + 1, marks: 2, skipped: 0 })
      const written = understood()
      expect(written).toHaveLength(2)
      const reversed = [...ids].reverse()
      const [a, b] = written.map((m) => m.selector as { t: 'ids'; ids: string[]; batch?: string })
      expect(a.ids).toEqual(reversed.slice(0, marks.MAX_MARK_IDS))
      expect(b.ids).toEqual(reversed.slice(marks.MAX_MARK_IDS))
      expect(typeof a.batch).toBe('string')
      expect(a.batch).toBe(b.batch)
      for (const m of written) {
        expect(m.decision).toBe('withhold')
        expect(m.reason).toBe('operator-excluded')
      }
    })
  })

  // ── once ─────────────────────────────────────────────────────────────────

  it('moves the marks once: the table is gone, and a second call writes nothing', () => {
    makeOldTable()
    markOld('e-1', 'e-2')
    expect(carry.carryOverDoNotExport(WHO)).toEqual({ ids: 2, marks: 1, skipped: 0 })
    expect(tableExists()).toBe(false)
    const before = systemRows()
    expect(carry.carryOverDoNotExport(WHO)).toBeNull()
    expect(systemRows()).toBe(before)
  })

  it('drops an empty table and writes nothing', () => {
    makeOldTable()
    const before = systemRows()
    expect(carry.carryOverDoNotExport(WHO)).toEqual({ ids: 0, marks: 0, skipped: 0 })
    expect(tableExists()).toBe(false)
    expect(systemRows()).toBe(before)
  })

  it('a project with no table: null, nothing written', () => {
    const before = systemRows()
    expect(carry.carryOverDoNotExport(WHO)).toBeNull()
    expect(systemRows()).toBe(before)
  })

  // ── a failed write keeps the table ───────────────────────────────────────

  describe('a failed write keeps the table', () => {
    it('another project\'s who: it throws, no mark is left, the table is whole, and the right who then carries over', async () => {
      makeOldTable()
      markOld('e-1', 'e-2', 'e-3')
      const before = systemRows()
      expect(() => carry.carryOverDoNotExport({ engagementId: 'other-project', operatorId: 'op' })).toThrow()
      expect(systemRows()).toBe(before)
      expect(tableExists()).toBe(true)
      expect(oldRows()).toBe(3)

      expect(carry.carryOverDoNotExport(WHO)).toEqual({ ids: 3, marks: 1, skipped: 0 })
      expect(tableExists()).toBe(false)
      expect(systemRows()).toBe(before + 1)
      const chain = await import('../../src/core/chain-anchor')
      expect((await chain.verifyChainFullAsync()).ok).toBe(true)
    })

    it('the second chunk fails at the database: the first chunk is rolled back with it, the table keeps every row, and the chain still verifies after the retry', async () => {
      // A TEMP trigger refuses the second mark row, so chunk 1 is written
      // before the throw. No mock: the database says no.
      const ids = Array.from({ length: marks.MAX_MARK_IDS + 1 }, (_, i) => `id-${i}`)
      makeOldTable()
      markOld(...ids)
      dbMod.getDB().exec(`
        CREATE TEMP TRIGGER fail_second_mark BEFORE INSERT ON main.events
        WHEN NEW.subtype = 'delivery_mark' AND (SELECT count(*) FROM main.events WHERE subtype = 'delivery_mark') >= 1
        BEGIN SELECT RAISE(ABORT, 'test: second mark refused'); END`)
      const before = systemRows()
      expect(() => carry.carryOverDoNotExport(WHO)).toThrow(/second mark refused/)
      expect(systemRows(), 'the first chunk stayed in the chain').toBe(before)
      expect(tableExists()).toBe(true)
      expect(oldRows()).toBe(marks.MAX_MARK_IDS + 1)

      dbMod.getDB().exec('DROP TRIGGER fail_second_mark')
      expect(carry.carryOverDoNotExport(WHO)).toEqual({ ids: marks.MAX_MARK_IDS + 1, marks: 2, skipped: 0 })
      expect(systemRows()).toBe(before + 2)
      const chain = await import('../../src/core/chain-anchor')
      expect((await chain.verifyChainFullAsync()).ok).toBe(true)
    })
  })

  // ── ids that name no row ─────────────────────────────────────────────────

  describe('ids no selector can hold are skipped and counted', () => {
    it('an empty id and a NULL id: the real ids are carried, the mark names only them', () => {
      // Rows that exist, so `isExcluded` has something to answer about.
      for (const id of ['e-1', 'e-2']) {
        fixture.insertFixtureRow({ table: 'events', id, timestamp: 1000, agentType: 'shell', subtype: 'command_end', operatorId: 'op', targetId: null, data: { command: 'id' } })
      }
      makeOldTable()
      markOld('e-1', '', 'e-2')
      dbMod.getDB().prepare('INSERT INTO do_not_export (event_id, created_at) VALUES (NULL, 1)').run()
      expect(carry.carryOverDoNotExport(WHO)).toEqual({ ids: 2, marks: 1, skipped: 2 })
      expect(tableExists()).toBe(false)
      expect(exclusion.excludedAmong(['e-1', 'e-2'])).toEqual(['e-1', 'e-2'])
      expect(understood().map((m) => m.selector)).toEqual([{ t: 'ids', ids: ['e-1', 'e-2'] }])
    })

    it('a table holding only an empty id is dropped and writes nothing', () => {
      makeOldTable()
      markOld('')
      const before = systemRows()
      expect(carry.carryOverDoNotExport(WHO)).toEqual({ ids: 0, marks: 0, skipped: 1 })
      expect(tableExists()).toBe(false)
      expect(systemRows()).toBe(before)
    })
  })

  // ── the chain, and the export ────────────────────────────────────────────

  it('the chain verifies after a carry-over', async () => {
    write.insertEvent('shell', { subtype: 'command_end', command: 'id', command_id: 'cv', exit_code: 0 }, { engagementId: 'eng-1', operatorId: 'op' })
    makeOldTable()
    markOld('e-1')
    carry.carryOverDoNotExport(WHO)
    write.insertEvent('shell', { subtype: 'command_end', command: 'pwd', command_id: 'cw', exit_code: 0 }, { engagementId: 'eng-1', operatorId: 'op' })
    const chain = await import('../../src/core/chain-anchor')
    const result = await chain.verifyChainFullAsync()
    expect(result.ok).toBe(true)
    expect(result.walked).toBe(3)
  })

  it('an export plan leaves a carried command out: withheld, counted as the operator\'s, not selected', async () => {
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - client.example'].join('\n'))
    const ins = (data: Record<string, unknown>): string => {
      const event = write.insertEvent('shell', { _ingest: { target_via: 'explicit' }, ...data },
        { engagementId: 'eng-1', operatorId: 'op', targetId: 'client.example' })
      expect(event).not.toBeNull()
      return event!.id
    }
    const s1 = ins({ subtype: 'command_start', command: 'curl https://client.example/status', command_id: 'k1' })
    const e1 = ins({ subtype: 'command_end', command: 'curl https://client.example/status', command_id: 'k1', exit_code: 0 })
    const s2 = ins({ subtype: 'command_start', command: 'id', command_id: 'k2' })
    const e2 = ins({ subtype: 'command_end', command: 'id', command_id: 'k2', exit_code: 0 })

    const { buildExportPlan } = await import('../../src/core/export-planning')
    const plan = () => buildExportPlan({ id: 'eng-1', name: 'p', path: dir, createdAt: 1, lastOpened: 1 } as never, { format: 'json' })
    const control = plan()
    expect(control.selectedEventIds, 'the control: nothing is marked yet, so the rows are selected').toEqual(expect.arrayContaining([s1, e1, s2, e2]))

    makeOldTable()
    markOld(e1)
    carry.carryOverDoNotExport(WHO)
    const carried = plan()
    expect(carried.counts.operatorExcluded).toBe(2)
    expect(carried.selectedEventIds).not.toContain(s1)
    expect(carried.selectedEventIds).not.toContain(e1)
    expect(carried.selectedEventIds).toEqual(expect.arrayContaining([s2, e2]))
  })
})
