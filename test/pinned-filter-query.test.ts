// UI v2 §9.3 and §13.1: "Pinned N" filters the Feed to the evidence basket.
// The request carries one flag, `filter.pinned`; main reads its own pins table
// (db/event-pins.ts) for the ids, so no id list crosses the bridge and the
// basket's bound is the table's (PIN_LIMIT). Real SQLite, real chained rows.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'

vi.mock('electron', () => ({}))

import { initDB, closeDB, getDB, openArchivedProjectDB } from '../src/core/db/index'
import { insertEvent } from '../src/core/db/event-write'
import { queryEventsPage } from '../src/core/db/events'
import { setPinned } from '../src/core/db/event-pins'
import { createOperator, generateToken } from '../src/core/db/operators'
import { queryActivityPage } from '../src/core/db/activity-queries'
import { parseQuery } from '../src/core/query/contract'
import { normalizeExportRequest } from '../src/core/export-plan'
import { writeArchiveMarker } from '../src/core/project-archive'

const ENG = 'eng-pinned'
const WHO = { engagementId: ENG, operatorId: 'op-1' }
let dir: string

function command(text: string): string {
  const row = insertEvent('shell', { subtype: 'command_end', command: text, exit_code: 0, duration_sec: 1 }, WHO)
  if (!row) throw new Error('insertEvent refused the fixture row')
  return row.id
}
const chain = (): { n: number; last: string | null } => ({
  n: (getDB().prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n,
  last: (getDB().prepare('SELECT hash FROM events ORDER BY rowid DESC LIMIT 1').get() as { hash: string } | undefined)?.hash ?? null
})
const emptyQuery = (): ReturnType<typeof parseQuery> & { ok: true } => {
  const parsed = parseQuery('')
  if (!parsed.ok) throw new Error(parsed.reason)
  return parsed
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pinned-filter-'))
  fs.writeFileSync(path.join(dir, 'config.yaml'), `engagement:\n  id: ${ENG}\noperator:\n  id: op-1\n`)
  initDB(dir)
  createOperator({ id: 'op-1', name: 'Primary', token: generateToken(), isPrimary: true })
})
afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('the pinned filter', () => {
  it('reads only the pinned rows, and a pin changes neither the chain nor the other rows', () => {
    const ids = ['id', 'whoami', 'uname -a', 'hostname', 'ls'].map(command)
    const before = chain()
    expect(setPinned([ids[0], ids[2], ids[4]], true).ok).toBe(true)
    expect(chain()).toEqual(before)
    expect(queryEventsPage({ pinned: true, limit: 100 }).items.map((e) => e.id).sort()).toEqual([ids[0], ids[2], ids[4]].sort())
    // Off, or anything that is not `true`, narrows nothing.
    expect(queryEventsPage({ limit: 100 }).items).toHaveLength(5)
    expect(queryEventsPage({ pinned: false, limit: 100 }).items).toHaveLength(5)
    expect(queryEventsPage({ pinned: 'yes' as never, limit: 100 }).items).toHaveLength(5)
    // An unpin is read at once: there is no cached answer.
    expect(setPinned([ids[2]], false).ok).toBe(true)
    expect(queryEventsPage({ pinned: true, limit: 100 }).items.map((e) => e.id).sort()).toEqual([ids[0], ids[4]].sort())
  })

  it('narrows the Activities read, and an empty basket reads nothing', () => {
    const ids = ['id', 'whoami', 'uname -a'].map(command)
    const parsed = emptyQuery()
    expect(queryActivityPage({ projectId: ENG, parsed: parsed.parsed, filter: { pinned: true }, limit: 25 }).items).toEqual([])
    setPinned([ids[1]], true)
    const page = queryActivityPage({ projectId: ENG, parsed: parsed.parsed, filter: { pinned: true }, limit: 25 })
    expect(page.items.map((i) => i.anchor.id)).toEqual([ids[1]])
    // With another condition both apply.
    expect(queryActivityPage({ projectId: ENG, parsed: parsed.parsed, filter: { pinned: true, agentType: 'marker' }, limit: 25 }).items).toEqual([])
  })

  it('matches nothing, and does not fail, in an archived project from before the pins table', () => {
    command('id')
    closeDB()
    // The table dropped as an older project never had it; archived, it is never migrated.
    const db = new Database(path.join(dir, 'timeline.db'))
    db.exec('DROP TABLE IF EXISTS event_pins')
    db.close()
    writeArchiveMarker(dir, 'test')
    openArchivedProjectDB(dir, ENG)
    expect(queryEventsPage({ limit: 100 }).items).toHaveLength(1)
    expect(queryEventsPage({ pinned: true, limit: 100 }).items).toEqual([])
  })

  it('is not an export filter: the plan refuses it, and the basket is exported as a pick', () => {
    expect(() => normalizeExportRequest({ format: 'json', subset: { kind: 'selection', projection: 'events', filter: { pinned: true } as never } })).toThrow()
  })
})
