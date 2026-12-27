// UI v2 §13.7: the query layer's cleanup to-do flag and filter. The answer is
// isCleanupTodo, run in SQL through one registered function (marker-category
// registerCleanupTodoFunction), so a filter and a label cannot disagree with
// the cleanup export about which rows are to-dos.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', () => ({}))

import { initDB, closeDB } from '../src/core/db/index'
import { insertEvent, queryEventById, queryEventsPage, cleanupTodoIds, CLEANUP_TODO_IDS_MAX } from '../src/core/db/events'
import { _resetIngest } from '../src/core/ingest'
import { LEGACY_API } from '../src/core/ingest/stamp'
import { registerMarkersIpc } from '../src/main/ipc/markers'
import { amendMarker } from '../src/core/marker-amend'
import { CLEANUP_TODO_SQL_FN, cleanupTodoPredicate, isCleanupTodo, registerCleanupTodoFunction } from '../src/core/marker-category'
import { queryActivityPage } from '../src/core/db/activity-queries'
import { parseQuery } from '../src/core/query/contract'
import { normalizeExportRequest } from '../src/core/export-plan'
import type { IpcContext } from '../src/main/ipc/types'

type Handler = (_e: unknown, ...args: unknown[]) => unknown
type Row = { id: string }

describe('cleanup to-dos in the query layer (UI v2 §13.7)', () => {
  let dir: string
  let create: Handler
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cleanup-query-'))
    fs.writeFileSync(path.join(dir, 'config.yaml'), 'engagement:\n  id: eng-1\noperator:\n  id: op-1\n')
    initDB(dir)
    _resetIngest()
    const handlers = new Map<string, Handler>()
    const ctx = { getSelectedTarget: () => null, getActiveProject: () => ({ id: 'eng-1', name: 'T', path: dir, createdAt: 1, lastOpened: 1 }) } as unknown as IpcContext
    registerMarkersIpc({ handle: (n: string, fn: Handler) => handlers.set(n, fn) } as never, ctx, {} as never)
    create = handlers.get('marker:create')!
  })
  afterEach(() => {
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function seed(): { todo: string; plain: string; forged: string; amendment: string; shell: string } {
    const todo = (create({}, { title: 'Delete shell.php', category: 'cleanup' }) as Row).id
    const plain = (create({}, { title: 'plain' }) as Row).id
    // A row from an outside door that names the category is not a to-do.
    const forged = insertEvent('marker', { title: 'forged', category: 'cleanup' }, { engagementId: 'eng-1', operatorId: 'op-1', entrance: LEGACY_API })!.id
    const amended = amendMarker(todo, { title: 'Delete shell.php and .htaccess' }, { engagementId: 'eng-1', operatorId: 'op-1' })
    if (!amended.ok) throw new Error(amended.error)
    const shell = insertEvent('shell', { subtype: 'command_end', command: 'id', category: 'cleanup' }, { engagementId: 'eng-1', operatorId: 'op-1', entrance: LEGACY_API })!.id
    return { todo, plain, forged, amendment: amended.event.id, shell }
  }

  it('filters to the to-do alone, the same rows isCleanupTodo picks', () => {
    const ids = seed()
    const all = queryEventsPage({ limit: 100 }).items
    const expected = all.filter(e => isCleanupTodo(e)).map(e => e.id)
    expect(expected).toEqual([ids.todo])
    expect(queryEventsPage({ cleanupTodo: true, limit: 100 }).items.map(e => e.id)).toEqual(expected)
    // Off, or anything that is not `true`, narrows nothing.
    expect(queryEventsPage({ cleanupTodo: false, limit: 100 }).items).toHaveLength(all.length)
    expect(queryEventsPage({ cleanupTodo: 'yes' as never, limit: 100 }).items).toHaveLength(all.length)
  })

  it('names the to-dos among the rows asked about, from the stored rows', () => {
    const ids = seed()
    expect(cleanupTodoIds(Object.values(ids))).toEqual([ids.todo])
    expect(cleanupTodoIds([ids.plain, ids.forged])).toEqual([])
    expect(cleanupTodoIds(['no-such-row'])).toEqual([])
    expect(cleanupTodoIds([])).toEqual([])
    // An amended to-do is still a to-do: the type is not amendable.
    expect(isCleanupTodo(queryEventById(ids.todo)!)).toBe(true)
  })

  it('refuses a malformed or oversized lookup', () => {
    for (const bad of [null, 'id', [1], [''], ['x'.repeat(129)], Array.from({ length: CLEANUP_TODO_IDS_MAX + 1 }, (_, i) => `id-${i}`)]) {
      expect(() => cleanupTodoIds(bad), JSON.stringify(bad)?.slice(0, 40)).toThrow('Invalid cleanup to-do lookup')
    }
  })

  it('filters Activities to the to-do', () => {
    const ids = seed()
    const parsed = parseQuery('')
    if (!parsed.ok) throw new Error(parsed.reason)
    const page = queryActivityPage({ projectId: 'eng-1', parsed: parsed.parsed, filter: { cleanupTodo: true }, limit: 25 })
    expect(page.items.map(i => i.anchor.id)).toEqual([ids.todo])
  })
})

describe('the SQL function agrees with isCleanupTodo', () => {
  it('on every stamp variant the JS rule judges', () => {
    const own = { v: 1, door: 'in-process', producer: 'in-process', auth: 'in-process', credential: null, target_via: 'none', event_id: '01234567-89ab-cdef-0123-456789abcdef' }
    const rows: Array<{ agentType: string; data: unknown }> = [
      { agentType: 'marker', data: { title: 't', category: 'cleanup', _ingest: own } },
      { agentType: 'marker', data: { title: 't', category: 'cleanup', _ingest: { ...own, target_via: 'operator-selected' } } },
      ...[{ ...own, door: 'api' }, { ...own, auth: 'bearer' }, { ...own, credential: 'agent-tools' }, { ...own, extra: 1 }, { ...own, event_id: 'x' }, { ...own, v: 2 }, { producer: 'in-process' }, null, 'in-process']
        .map(s => ({ agentType: 'marker', data: { title: 't', category: 'cleanup', _ingest: s } })),
      { agentType: 'marker', data: { title: 't', _ingest: own } },
      { agentType: 'marker', data: { title: 't', category: 'other', _ingest: own } },
      { agentType: 'marker', data: { subtype: 'amended', category: 'cleanup', _ingest: own } },
      { agentType: 'shell', data: { category: 'cleanup', _ingest: own } },
      { agentType: 'marker', data: [] },
      { agentType: 'marker', data: 'not json' }
    ]
    const db = new Database(':memory:')
    try {
      registerCleanupTodoFunction(db)
      db.exec('CREATE TABLE r (i INTEGER, agent_type TEXT, data TEXT)')
      const put = db.prepare('INSERT INTO r VALUES (?, ?, ?)')
      rows.forEach((row, i) => put.run(i, row.agentType, typeof row.data === 'string' && row.data === 'not json' ? row.data : JSON.stringify(row.data)))
      const sql = db.prepare(`SELECT i, ${CLEANUP_TODO_SQL_FN}(agent_type, data) AS yes FROM r ORDER BY i`).all() as Array<{ i: number; yes: number }>
      rows.forEach((row, i) => {
        const js = row.data !== null && typeof row.data === 'object' && !Array.isArray(row.data) && isCleanupTodo({ agentType: row.agentType, data: row.data as Record<string, unknown> })
        expect(sql[i].yes === 1, JSON.stringify(row).slice(0, 120)).toBe(js)
      })
      expect(sql.filter(r => r.yes === 1).map(r => r.i)).toEqual([0, 1])
      // The predicate the filter and the lookup use: the row with invalid
      // JSON is skipped, not a failed read (#357 review).
      const p = cleanupTodoPredicate(name => name)
      const picked = db.prepare(`SELECT i FROM r WHERE ${p.sql} ORDER BY i`).all(...p.params) as Array<{ i: number }>
      expect(picked.map(r => r.i)).toEqual([0, 1])
    } finally { db.close() }
  })

  it('cannot be called from a schema object, only from a statement RedLog prepares (#357 review)', () => {
    const db = new Database(':memory:')
    try {
      registerCleanupTodoFunction(db)
      db.exec('CREATE TABLE r (agent_type TEXT, data TEXT); CREATE TABLE log (v INTEGER)')
      const viaTrigger = (): void => {
        db.exec(`CREATE TRIGGER t AFTER INSERT ON r BEGIN INSERT INTO log VALUES (${CLEANUP_TODO_SQL_FN}(NEW.agent_type, NEW.data)); END`)
        db.prepare('INSERT INTO r VALUES (?, ?)').run('marker', '{}')
      }
      expect(viaTrigger).toThrow(/unsafe use/)
      expect(() => { db.exec(`CREATE VIEW v AS SELECT ${CLEANUP_TODO_SQL_FN}(agent_type, data) AS yes FROM r`); db.prepare('SELECT * FROM v').all() }).toThrow(/unsafe use/)
      expect(db.prepare('SELECT COUNT(*) AS n FROM log').get()).toEqual({ n: 0 })
      // A direct call still works.
      expect(db.prepare(`SELECT ${CLEANUP_TODO_SQL_FN}('marker', '{}') AS yes`).get()).toEqual({ yes: 0 })
    } finally { db.close() }
  })
})

describe('an export selection filtered to cleanup to-dos', () => {
  it('takes cleanupTodo as a boolean and nothing else', () => {
    const subset = (filter: Record<string, unknown>) => ({ format: 'json' as const, subset: { kind: 'selection' as const, projection: 'events' as const, filter } })
    expect(() => normalizeExportRequest(subset({ cleanupTodo: true }))).not.toThrow()
    for (const bad of ['yes', 1, null]) expect(() => normalizeExportRequest(subset({ cleanupTodo: bad }))).toThrow('Invalid export filter')
  })
})
