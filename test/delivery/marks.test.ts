// Spec 077 T010 — `system:delivery_mark`: the row, its writer, its reader.
//
// The owner ruled on 2026-12-04 (Q14, answer A) that the operator's decision
// about what leaves the app is one permanently chained `system:delivery_mark`
// row, delivered with the bundle (FR-002). This file is the row's contract:
// what the writer puts in the chain, what it refuses to put there, and what the
// reader gives back.
//
// The last block is the point of the slice: a mark written through this writer,
// read back through this reader, and handed to `resolveMarks`/`deliveryOf`,
// withholds a whole command (FR-008) and a `clear` puts it back.
//
// Rows are real: a temp project, the real ingest door, the real query layer.
// Nothing here starts the API server, opens a window or writes outside the
// temp directory.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from '../helpers/requires'

const sqlite = requires('better-sqlite3')

type Marks = typeof import('../../src/core/delivery/marks')
type Queries = typeof import('../../src/core/db/event-queries')
type Ingest = typeof import('../../src/core/ingest')
type Bus = typeof import('../../src/core/event-bus').eventBus
type State = typeof import('../../src/core/delivery/state')
type Selectors = typeof import('../../src/core/delivery/selectors')
type Ev = import('../../src/core/db/events').RedLogEvent

const OP = { engagementId: 'eng-1', operatorId: 'op-1' }
const TARGET = '10.0.0.5'

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}
let M: Marks
let Q: Queries
let I: Ingest
let S: State
let Sel: Selectors
let bus: Bus

/** The project's `system` rows: what a refusal must leave unchanged. */
const systemRows = (): number => Q.countEvents({ filter: { agentType: 'system' } })

/** The stored row, read back from the chain rather than from the writer's return. */
const stored = (id: string): Ev => {
  const row = Q.queryEventById(id)
  expect(row, `${id} is not in the project`).not.toBeNull()
  return row as Ev
}

sqlite.describe('a delivery mark (Spec 077 T010)', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-marks-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    M = await import('../../src/core/delivery/marks')
    Q = await import('../../src/core/db/event-queries')
    I = await import('../../src/core/ingest')
    S = await import('../../src/core/delivery/state')
    Sel = await import('../../src/core/delivery/selectors')
    bus = (await import('../../src/core/event-bus')).eventBus
  })

  afterEach(() => {
    // Ingesting an HTTP row opens http-body-index.db beside the project
    // database, and closeDB() does not close it. Windows refuses to delete a
    // directory that holds an open file, so the index is closed first
    // (test/delivery/transitional-mask.test.ts does the same).
    if (bus?.paused) bus.resume()
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // ── writer ────────────────────────────────────────────────────────────────

  describe('the writer', () => {
    it('writes one chained row with the four fields the shape names', () => {
      const event = M.writeDeliveryMark(
        { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1', 'e-2'] } },
        OP
      )
      expect(event.agentType).toBe('system')
      expect(event.data.subtype).toBe('delivery_mark')
      expect(event.data.v).toBe(1)
      expect(event.data.decision).toBe('withhold')
      expect(event.data.reason).toBe('operator-excluded')
      expect(event.data.selector).toEqual({ t: 'ids', ids: ['e-1', 'e-2'] })
      // Exactly the five keys the writer put there: no `note`, nothing else.
      // `_ingest` is the receiver's stamp, added by `ingest()` after the writer
      // hands its data over (Spec 071 FR-090), and is not the writer's field.
      expect(Object.keys(event.data).filter((k) => k !== '_ingest').sort())
        .toEqual(['decision', 'reason', 'selector', 'subtype', 'v'])
    })

    it('is in the chained table: it has a hash and a prev_hash, and is not in events_logged', () => {
      const event = M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } }, OP)
      const row = stored(event.id)
      expect(row.tier).toBe('chained')
      expect(typeof row.hash).toBe('string')
      expect((row.hash as string).length).toBe(64)
      expect(row.prevHash === null || typeof row.prevHash === 'string').toBe(true)
      expect(Q.queryEvents({ agentType: 'system', tier: 'logged', limit: 50 })).toEqual([])
    })

    it('is written while recording is paused', () => {
      // The pause is set the way test/tailer-pause-sidecar.test.ts sets it.
      bus.pause()
      const event = M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } }, OP)
      expect(stored(event.id).data.subtype).toBe('delivery_mark')
    })

    it('stores the parsed selector, not the caller\'s object, and does not change the caller\'s', () => {
      const selector = { t: 'ids' as const, ids: ['e-1'], query: 'nmap' }
      const before = JSON.parse(JSON.stringify(selector)) as unknown
      const event = M.writeDeliveryMark({ decision: 'deliver', reason: 'answer', selector }, OP)
      expect(selector).toEqual(before)
      const kept = stored(event.id).data.selector as Record<string, unknown>
      expect(kept).not.toBe(selector)
      expect(kept).toEqual({ t: 'ids', ids: ['e-1'], query: 'nmap' })
    })

    it('refuses a selector it does not understand, and writes nothing', () => {
      const before = systemRows()
      expect(() => M.writeDeliveryMark(
        { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'], extra: 1 } as never },
        OP
      )).toThrow(TypeError)
      expect(systemRows()).toBe(before)
    })

    it('refuses an `ids` selector with no id, and writes nothing', () => {
      const before = systemRows()
      expect(() => M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [] } }, OP))
        .toThrow(RangeError)
      expect(systemRows()).toBe(before)
    })

    it('refuses a `flow_ids` selector with no flow id, and writes nothing', () => {
      const before = systemRows()
      expect(() => M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'flow_ids', flowIds: [] } }, OP))
        .toThrow(RangeError)
      expect(systemRows()).toBe(before)
    })

    it('refuses MAX_MARK_IDS + 1 ids, names the limit, and writes nothing', () => {
      const before = systemRows()
      const ids = Array.from({ length: M.MAX_MARK_IDS + 1 }, (_, i) => `e-${i}`)
      expect(() => M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids } }, OP))
        .toThrow(new RegExp(String(M.MAX_MARK_IDS)))
      expect(systemRows()).toBe(before)
    })

    it('writes MAX_MARK_IDS ids', () => {
      const ids = Array.from({ length: M.MAX_MARK_IDS }, (_, i) => `e-${i}`)
      const event = M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids } }, OP)
      expect((stored(event.id).data.selector as { ids: string[] }).ids.length).toBe(M.MAX_MARK_IDS)
    })

    it('S14: a withhold mark given `ids` with a query is stored without the query', () => {
      const event = M.writeDeliveryMark(
        { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'], query: 'login' } },
        OP
      )
      expect(stored(event.id).data.selector).toEqual({ t: 'ids', ids: ['e-1'] })
    })

    it('S14: a deliver mark and a clear mark keep the query', () => {
      for (const decision of ['deliver', 'clear'] as const) {
        const event = M.writeDeliveryMark(
          { decision, reason: 'answer', selector: { t: 'ids', ids: ['e-1'], query: 'login' } },
          OP
        )
        expect(stored(event.id).data.selector, decision).toEqual({ t: 'ids', ids: ['e-1'], query: 'login' })
      }
    })

    it('S14: a batch id is kept on a withhold mark; only the query goes', () => {
      const event = M.writeDeliveryMark(
        { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'], batch: 'b-1', query: 'q' } },
        OP
      )
      expect(stored(event.id).data.selector).toEqual({ t: 'ids', ids: ['e-1'], batch: 'b-1' })
    })

    it('refuses a decision or reason the reader would not understand, and writes nothing', () => {
      // The types make this unreachable from TypeScript, which is why the guard
      // is the last line rather than the first: a caller that has been through
      // `JSON.parse`, a plugin manifest or an untyped IPC payload can still hand
      // over a word this build does not know, and an unreadable row in an
      // append-only chain cannot be fixed afterwards.
      const before = systemRows()
      expect(() => M.writeDeliveryMark(
        { decision: 'bogus' as never, reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } },
        OP
      )).toThrow(/would not be readable/)
      expect(() => M.writeDeliveryMark(
        { decision: 'withhold', reason: 'bogus' as never, selector: { t: 'ids', ids: ['e-1'] } },
        OP
      )).toThrow(/would not be readable/)
      expect(systemRows()).toBe(before)
    })

    it('throws, and writes nothing, when the project it is asked to write under is not the open one', () => {
      // The suite binds the database to `eng-1`. A `who` naming another project
      // is the one refusal a `system` row can still meet: `ingest` refuses a row
      // for an engagement other than the open database's, before anything is
      // enriched or written. The pause does not apply to `system`
      // (`PAUSE_EXEMPT_AGENT_TYPES`) and the 2-second duplicate window only
      // looks at `shell` and `agent` rows that carry a `command`.
      const before = systemRows()
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(() => M.writeDeliveryMark(
          { decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } },
          { engagementId: 'eng-2', operatorId: 'op-1' }
        )).toThrow(/was not written/)
        // The refusal came from the engagement check, not from somewhere else.
        expect(spy).toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
      expect(systemRows()).toBe(before)
    })

    it('does not check that the rows a selector names exist', () => {
      const event = M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['not-a-row'] } }, OP)
      expect(stored(event.id).data.selector).toEqual({ t: 'ids', ids: ['not-a-row'] })
    })

    // One case per selector type: written, read back, understood, and equal to
    // what `parseSelector` makes of it. The `host` hash is built at run time, so
    // this file holds no 64-character hex literal.
    const SELECTORS: Array<[string, () => Sel.Selector]> = [
      ['ids', () => ({ t: 'ids', ids: ['e-1', 'e-2'] })],
      ['command_id', () => ({ t: 'command_id', commandId: 'cmd-1' })],
      ['terminal', () => ({ t: 'terminal', terminalId: 't-1', from: 1, to: 2 })],
      ['terminal with an open end', () => ({ t: 'terminal', terminalId: 't-1', from: 1, to: null })],
      ['ai_session', () => ({ t: 'ai_session', sessionId: 's-1', from: 1, to: 2 })],
      ['flow_ids', () => ({ t: 'flow_ids', flowIds: ['f-1'] })],
      ['producer', () => ({ t: 'producer', producer: 'in-process', from: 1, to: null })],
      ['host', () => ({ t: 'host', hostSaltedSha256: 'a'.repeat(64), from: 1, to: 2 })]
    ]

    for (const [name, build] of SELECTORS) {
      it('stores a ' + name + ' selector the reader reads back unchanged', () => {
        const selector = build()
        const event = M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector }, OP)
        const want = Sel.parseSelector(selector)
        expect(stored(event.id).data.selector).toEqual(want)
        const read = M.readDeliveryMarks().filter((m) => m.understood).map((m) => m.mark.selector)
        expect(read.some((s) => JSON.stringify(s) === JSON.stringify(want)), name + ' was not read back').toBe(true)
      })
    }
  })
})

// ── reader ──────────────────────────────────────────────────────────────────

sqlite.describe('a delivery mark (Spec 077 T010): the reader', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-marks-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    M = await import('../../src/core/delivery/marks')
    Q = await import('../../src/core/db/event-queries')
    I = await import('../../src/core/ingest')
    S = await import('../../src/core/delivery/state')
    Sel = await import('../../src/core/delivery/selectors')
    bus = (await import('../../src/core/event-bus')).eventBus
  })

  afterEach(() => {
    if (bus?.paused) bus.resume()
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const withhold = (ids: string[]): Ev =>
    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids } }, OP)

  /** The mark's position in the chain, whichever way it was read. */
  const orderOf = (m: Sel.ParsedMark): number => (m.understood ? m.mark.order : m.order)

  it('returns the marks oldest first, with strictly increasing order', () => {
    const first = withhold(['e-1'])
    const second = withhold(['e-2'])
    const third = withhold(['e-3'])
    const marks = M.readDeliveryMarks()
    expect(marks.length).toBe(3)
    expect(marks.map(orderOf)).toEqual([0, 1, 2])
    const ids = marks.map((m) => (m.understood ? (m.mark.selector as { ids: string[] }).ids[0] : null))
    expect(ids).toEqual([['e-1'], ['e-2'], ['e-3']].map((x) => x[0]))
    expect([first.id, second.id, third.id].length).toBe(3)
  })

  it('returns a row it does not understand as understood: false, with its selector, and still returns the marks around it', () => {
    const before = withhold(['e-1'])
    const odd = I.ingestEvent('system', {
      subtype: 'delivery_mark', v: 2, decision: 'withhold', reason: 'operator-excluded',
      selector: { t: 'ids', ids: ['e-9'] }
    }, OP)
    expect(odd).not.toBeNull()
    const after = withhold(['e-2'])

    const marks = M.readDeliveryMarks()
    expect(marks.length).toBe(3)
    expect(marks[0].understood).toBe(true)
    expect(marks[1].understood).toBe(false)
    expect(marks[1].understood === false && marks[1].selector).toEqual({ t: 'ids', ids: ['e-9'] })
    expect(marks[2].understood).toBe(true)
    // The order counts every mark, understood or not: it is the chain position.
    expect(marks.map(orderOf)).toEqual([0, 1, 2])
    expect([before.id, odd!.id, after.id].length).toBe(3)
  })

  it('returns a row whose selector is not understood as understood: false with selector: null', () => {
    I.ingestEvent('system', {
      subtype: 'delivery_mark', v: 1, decision: 'withhold', reason: 'operator-excluded',
      selector: { t: 'ids', ids: ['e-1'], unknown_field: true }
    }, OP)
    const marks = M.readDeliveryMarks()
    expect(marks.length).toBe(1)
    expect(marks[0].understood).toBe(false)
    expect(marks[0].understood === false && marks[0].selector).toBeNull()
  })

  it('does not return other system rows or markers', () => {
    withhold(['e-1'])
    I.ingestEvent('system', { subtype: 'recording_paused', description: 'paused', source: 'ui' }, OP)
    I.ingestEvent('system', { subtype: 'scope_recomputed', in_scope: 1, flagged: 0 }, OP)
    I.ingestEvent('marker', { subtype: 'marker', title: 'note' }, OP)
    const marks = M.readDeliveryMarks()
    expect(marks.length).toBe(1)
    expect(marks[0].understood && (marks[0].mark.selector as { ids: string[] }).ids).toEqual(['e-1'])
  })

  it('returns every mark when there are more than one page of them', () => {
    // `queryEventsPage` pages at 200 rows by default. Store more than that, so a
    // reader that stopped at the first page would lose the oldest marks.
    const total = 205
    for (let i = 0; i < total; i += 1) withhold([`e-${i}`])
    const marks = M.readDeliveryMarks()
    expect(marks.length).toBe(total)
    expect(marks[0].understood && (marks[0].mark.selector as { ids: string[] }).ids).toEqual(['e-0'])
    expect(marks[total - 1].understood && (marks[total - 1].mark.selector as { ids: string[] }).ids).toEqual([`e-${total - 1}`])
    expect(marks.map(orderOf)).toEqual(Array.from({ length: total }, (_, i) => i))
  })

  it('returns nothing for a project with no marks', () => {
    expect(M.readDeliveryMarks()).toEqual([])
  })

  /** What the reader returned before it asked for one subtype: every chained
   *  `system` row, paged 200 at a time, the marks kept, sorted, parsed. A local
   *  copy, so the new read is held to the old answer and not to itself. */
  const pagedMarks = (basis?: import('../../src/core/export-plan').ExportSnapshot): Sel.ParsedMark[] => {
    const rows: Ev[] = []
    let cursor: string | null = null
    for (;;) {
      const page = Q.queryEventsPage({ agentType: 'system', tier: 'chained', cursor, snapshot: basis })
      for (const row of page.items) if (Sel.isDeliveryMark(row)) rows.push(row)
      if (!page.hasMore) break
      cursor = page.nextCursor
    }
    rows.sort((a, b) => (a.rowId ?? 0) - (b.rowId ?? 0))
    return rows.map((row, order) => Sel.parseMark(row.data, order))
  }

  /** `count` chained `system` rows that are not marks, and a row of two other kinds. */
  const noise = (count: number): void => {
    for (let i = 0; i < count; i += 1) I.ingestEvent('system', { subtype: 'scope_recomputed', in_scope: i, flagged: 0 }, OP)
    I.ingestEvent('marker', { subtype: 'marker', title: 'note' }, OP)
    I.ingestEvent('shell', { subtype: 'command_start', command: 'id', command_id: 'c-noise', shell: 'zsh', terminalId: 't1' }, OP)
  }

  it('returns the marks the paged read returned, with many other system rows between them', async () => {
    const { takeExportSnapshot } = await import('../../src/core/export-plan')
    withhold(['e-1'])
    noise(250)
    // A mark this build cannot read sits among them, and is still returned.
    I.ingestEvent('system', { subtype: 'delivery_mark', v: 2, decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-9'] } }, OP)
    withhold(['e-2'])
    const basis = takeExportSnapshot()
    noise(250)
    withhold(['e-3'])
    noise(30)

    const now = M.readDeliveryMarks()
    expect(now.length).toBe(4)
    expect(now.map((m) => m.understood)).toEqual([true, false, true, true])
    expect(now).toEqual(pagedMarks())
    const atBasis = M.readDeliveryMarks(basis)
    expect(atBasis.length).toBe(3)
    expect(atBasis).toEqual(pagedMarks(basis))
  })

  it('asks the database one statement on the events table, and that statement is not a scan', async () => {
    // Not a timing: the number of statements the read prepares against `events`
    // does not grow with the project's `system` rows (the paged read prepared one
    // per 200 of them), and the one it prepares is answered by an index.
    withhold(['e-1'])
    noise(450)
    withhold(['e-2'])
    const db = (await import('../../src/core/db/index')).getReadonlyDB()
    const real = db.prepare.bind(db)
    const seen: string[] = []
    const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => { seen.push(sql); return real(sql) }) as never)
    let marks: Sel.ParsedMark[]
    try {
      marks = M.readDeliveryMarks()
    } finally {
      spy.mockRestore()
    }
    expect(marks.length).toBe(2)
    const onEvents = seen.filter((sql) => /\bFROM\s+events\b/i.test(sql))
    expect(onEvents).toHaveLength(1)
    const params = (onEvents[0].match(/\?/g) ?? []).map((_, i) => (i === 0 ? 'system' : 'delivery_mark'))
    const plan = (real(`EXPLAIN QUERY PLAN ${onEvents[0]}`).all(...params) as Array<{ detail: string }>).map((r) => r.detail).join(' | ')
    expect(plan, 'the statement must be answered by an index').toMatch(/USING (COVERING )?INDEX/)
    expect(plan, 'the index must be searched on the kind and the subtype').toMatch(/agent_type=\? AND subtype=\?/)
    expect(plan, 'the statement must not scan the events table').not.toMatch(/\bSCAN\b/)
  })

  // The chain's order is the row's position in it, not the clock's. A host whose
  // time is corrected, or a source's own clock, can step backwards between two
  // marks; ordering by time then puts the earlier decision last, and "the latest
  // mark wins" picks the wrong one. `rowId` is insertion order in the chained
  // table, so it is the order the operator decided in whatever the clock did.
  it('orders marks by their position in the chain when the clock steps back', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-04T10:00:00Z'))
      const first = withhold(['e-1'])
      vi.setSystemTime(new Date('2026-12-04T09:00:00Z'))
      const second = M.writeDeliveryMark({ decision: 'clear', reason: 'answer', selector: { t: 'ids', ids: ['e-1'] } }, OP)

      // The stored clock really did step back, so this case is about the order
      // and not about two rows that happen to share a timestamp.
      expect(stored(second.id).createdAt).toBeLessThan(stored(first.id).createdAt)

      const marks = M.readDeliveryMarks()
      expect(marks.length).toBe(2)
      expect(marks.map((m) => (m.understood ? m.mark.decision : null))).toEqual(['withhold', 'clear'])
      expect(marks.map(orderOf)).toEqual([0, 1])
      // Every row the reader used was a chained row with a numeric position.
      for (const id of [first.id, second.id]) {
        const row = stored(id)
        expect(typeof row.rowId).toBe('number')
        expect(row.tier).toBe('chained')
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

// ── round trip with the state function ──────────────────────────────────────
//
// This is the point of the slice: a mark written by this writer, read by this
// reader, and handed to the state function withholds a whole command (FR-008:
// the unit is the operation), and a `clear` puts it back.

sqlite.describe('a delivery mark (Spec 077 T010): through deliveryOf', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-marks-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    M = await import('../../src/core/delivery/marks')
    Q = await import('../../src/core/db/event-queries')
    I = await import('../../src/core/ingest')
    S = await import('../../src/core/delivery/state')
    Sel = await import('../../src/core/delivery/selectors')
    bus = (await import('../../src/core/event-bus')).eventBus
  })

  afterEach(() => {
    if (bus?.paused) bus.resume()
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** A context built the way test/delivery/state.test.ts builds one, with the
   *  marks and rows this project really stored. */
  const contextOf = (rows: readonly Sel.SelectorRow[], marks: readonly Sel.ParsedMark[]): S.DeliveryContext => ({
    scope: { targets: [TARGET], excludeTargets: [] },
    includeOutOfScope: false,
    isCleared: () => false,
    marks: S.resolveMarks(marks, rows),
    sourceOf: (id) => rows.find((r) => r.id === id)
  })

  /** One shell command: a start and an end sharing a `command_id`. */
  const storeCommand = (): { start: Ev; end: Ev; rows: Ev[] } => {
    const start = I.ingestEvent('shell', {
      subtype: 'command_start', command: 'nmap -sV 10.0.0.5', command_id: 'cmd-1', shell: 'zsh', terminalId: 't-1'
    }, { ...OP, targetId: TARGET }) as Ev
    const end = I.ingestEvent('shell', {
      subtype: 'command_end', command: 'nmap -sV 10.0.0.5', command_id: 'cmd-1', shell: 'zsh', terminalId: 't-1', exit_code: 0
    }, { ...OP, targetId: TARGET }) as Ev
    return { start, end, rows: [start, end] }
  }

  it('a withhold on one row of a command withholds both rows (FR-008)', () => {
    const { start, end, rows } = storeCommand()
    const before = contextOf(rows, [])
    expect(S.deliveryOf(start, before)).toEqual({ state: 'deliver', reason: 'in-scope' })
    expect(S.deliveryOf(end, before)).toEqual({ state: 'deliver', reason: 'in-scope' })

    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [start.id] } }, OP)

    const after = contextOf(rows, M.readDeliveryMarks())
    expect(S.deliveryOf(start, after)).toEqual({ state: 'withhold', reason: 'operator-excluded' })
    expect(S.deliveryOf(end, after)).toEqual({ state: 'withhold', reason: 'operator-excluded' })
  })

  it('a clear with the same selector puts both rows back to what they were', () => {
    const { start, end, rows } = storeCommand()
    const before = contextOf(rows, [])
    const was = { start: S.deliveryOf(start, before), end: S.deliveryOf(end, before) }

    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [start.id] } }, OP)
    const withheld = contextOf(rows, M.readDeliveryMarks())
    expect(S.deliveryOf(end, withheld)).toEqual({ state: 'withhold', reason: 'operator-excluded' })

    M.writeDeliveryMark({ decision: 'clear', reason: 'answer', selector: { t: 'ids', ids: [start.id] } }, OP)
    const cleared = contextOf(rows, M.readDeliveryMarks())
    expect(S.deliveryOf(start, cleared)).toEqual(was.start)
    expect(S.deliveryOf(end, cleared)).toEqual(was.end)
  })

  // Spec Edge Cases: a `system:delivery_mark` row is always delivered. It is the
  // operator's decision itself, it copies none of the content, and a recipient
  // who cannot see it cannot check what was withheld. So no mark changes a
  // mark's own state, whatever selector names it.
  it('a mark row is delivered, and stays delivered when another mark names it', () => {
    const mark = M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } }, OP)
    const rows = [mark]
    const alone = contextOf(rows, M.readDeliveryMarks())
    expect(S.deliveryOf(mark, alone)).toEqual({ state: 'deliver', reason: 'in-scope' })

    // A second mark whose ids selector names the first mark's row. A mark is a
    // `system:*` row, so only an id selector may cover it — and this one does,
    // and the first mark is still delivered.
    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [mark.id] } }, OP)
    const named = contextOf(rows, M.readDeliveryMarks())
    expect(S.deliveryOf(mark, named)).toEqual({ state: 'deliver', reason: 'in-scope' })
  })

  // The same rule, from the other side: a mark that is not understood still
  // covers rows by its `ids`, and still cannot touch a mark row.
  it('a mark it does not understand cannot withhold a mark row either', () => {
    const mark = M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } }, OP)
    const odd = I.ingestEvent('system', {
      subtype: 'delivery_mark', v: 2, decision: 'withhold', reason: 'operator-excluded',
      selector: { t: 'ids', ids: [mark.id] }
    }, OP) as Ev
    expect(odd).not.toBeNull()
    const context = contextOf([mark], M.readDeliveryMarks())
    expect(S.deliveryOf(mark, context)).toEqual({ state: 'deliver', reason: 'in-scope' })
  })

  // The clock is not the order. A `withhold` written after a `deliver` wins even
  // when the host's clock stepped back between them, because "the latest mark"
  // is the one furthest along the chain.
  it('a withhold written after a deliver wins even when the clock stepped back between them', () => {
    const start = I.ingestEvent('shell', {
      subtype: 'command_start', command: 'nmap -sV 10.0.0.5', command_id: 'cmd-1', shell: 'zsh', terminalId: 't-1'
    }, { ...OP, targetId: TARGET }) as Ev
    const rows = [start]

    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-04T10:00:00Z'))
      M.writeDeliveryMark({ decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: [start.id] } }, OP)
      vi.setSystemTime(new Date('2026-12-04T09:00:00Z'))
      M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [start.id] } }, OP)
    } finally {
      vi.useRealTimers()
    }

    const context = contextOf(rows, M.readDeliveryMarks())
    expect(S.deliveryOf(start, context)).toEqual({ state: 'withhold', reason: 'operator-excluded' })
  })

  it('deliveryMarkSince is true only for a mark written after the basis', async () => {
    const { takeExportSnapshot } = await import('../../src/core/export-plan')
    const first = I.ingestEvent('shell', { subtype: 'command_end', command: 'a' }, { ...OP, targetId: TARGET } as never)
    expect(first).not.toBeNull()
    const basis = takeExportSnapshot()
    expect(M.deliveryMarkSince(basis)).toBe(false)

    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [first!.id] } }, OP)
    expect(M.deliveryMarkSince(basis)).toBe(true)
    // A basis taken after the mark does not see it as new.
    expect(M.deliveryMarkSince(takeExportSnapshot())).toBe(false)
  })
})

// ── outside doors ───────────────────────────────────────────────────────────

describe('a delivery mark (Spec 077 T010): no outside door may write one', () => {
  it('refuses a well-formed mark from both external producer classes', async () => {
    const { isKindAllowed } = await import('../../src/core/external-event-policy')
    const data = {
      subtype: 'delivery_mark', v: 1, decision: 'withhold', reason: 'operator-excluded',
      selector: { t: 'ids', ids: ['e-1'] }
    }
    expect(isKindAllowed('legacy', 'system', data)).toBe(false)
    expect(isKindAllowed('legacy-handoff', 'system', data)).toBe(false)
  })
})
