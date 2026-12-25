// Spec 081: a cleanup to-do is a marker with `category: "cleanup"`, written
// only from the app. Acceptance 1–3, 6, 7 and 11 here; the outside doors
// (4, 5) are in test/cleanup-marker-api.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', () => ({}))

import { initDB, closeDB, openArchivedProjectDB } from '../src/core/db/index'
import { insertEvent, queryEventById, getEventCount } from '../src/core/db/events'
import { _resetIngest } from '../src/core/ingest'
import { LEGACY_API } from '../src/core/ingest/stamp'
import { registerMarkersIpc } from '../src/main/ipc/markers'
import { amendMarker } from '../src/core/marker-amend'
import { isCleanupTodo, externalMarkerCategory } from '../src/core/marker-category'
import type { IpcContext } from '../src/main/ipc/types'

type Handler = (_e: unknown, ...args: unknown[]) => unknown
type Row = { id: string; agentType: string; data: Record<string, unknown> }

describe('a cleanup to-do (Spec 081)', () => {
  let dir: string
  let create: Handler
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cleanup-marker-'))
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

  it('is a chained marker row carrying the category, stamped in-process, and the chain verifies (1)', async () => {
    const row = create({}, { title: 'Delete /var/www/html/shell.php', notes: 'uploaded at 14:02', category: 'cleanup' }) as Row
    const stored = queryEventById(row.id)!
    expect(stored.agentType).toBe('marker')
    expect(stored.data.subtype).toBeUndefined()
    expect(stored.data.category).toBe('cleanup')
    expect((stored.data._ingest as Record<string, unknown>).producer).toBe('in-process')
    expect(isCleanupTodo(stored)).toBe(true)
    const chain = await import('../src/core/chain-anchor')
    const result = await chain.verifyChainFullAsync()
    expect(result.ok).toBe(true)
  })

  it('writes a plain marker exactly as before when no type is chosen (2)', () => {
    const row = create({}, { title: 'plain', notes: 'n' }) as Row
    const stored = queryEventById(row.id)!
    expect(Object.keys(stored.data)).not.toContain('category')
    expect(isCleanupTodo(stored)).toBe(false)
  })

  it('refuses any other category and writes nothing (3)', () => {
    const before = getEventCount()
    for (const category of ['other', '', 1, null, ['cleanup']]) {
      expect(() => create({}, { title: 'x', category }), String(category)).toThrow('invalid-category')
    }
    expect(getEventCount()).toBe(before)
  })

  it('believes the category only on a row the core stamped in-process (6)', () => {
    // Stored through the outside door's entrance, as an import or a row from
    // before Spec 081's refusal would have been.
    const forged = insertEvent('marker', { title: 'forged', category: 'cleanup' }, { engagementId: 'eng-1', operatorId: 'op-1', entrance: LEGACY_API })!
    expect(isCleanupTodo(queryEventById(forged.id)!)).toBe(false)
    const legacy = { agentType: 'marker', data: { title: 'x', category: 'cleanup', _ingest: { producer: 'legacy' } } }
    expect(isCleanupTodo(legacy)).toBe(false)
    expect(isCleanupTodo({ agentType: 'marker', data: { subtype: 'amended', category: 'cleanup', _ingest: { producer: 'in-process' } } })).toBe(false)
    expect(isCleanupTodo({ agentType: 'shell', data: { category: 'cleanup', _ingest: { producer: 'in-process' } } })).toBe(false)
    // The whole stamp, not its producer (#331 review): a row that names the
    // in-process producer through another door, or adds a key, is not a to-do.
    const real = create({}, { title: 'real', category: 'cleanup' }) as Row
    const data = queryEventById(real.id)!.data
    const own = data._ingest as Record<string, unknown>
    const as = (s: Record<string, unknown>) => ({ agentType: 'marker', data: { ...data, _ingest: s } })
    expect(isCleanupTodo(as(own))).toBe(true)
    expect(isCleanupTodo(as({ ...own, target_via: 'operator-selected' }))).toBe(true)
    for (const forged of [{ ...own, door: 'api' }, { ...own, auth: 'bearer' }, { ...own, credential: 'agent-tools' }, { ...own, extra: 1 }, { ...own, event_id: 'x' }, { producer: 'in-process' }]) {
      expect(isCleanupTodo(as(forged)), JSON.stringify(forged)).toBe(false)
    }
  })

  it('cannot have its type amended, and keeps its type when its title is amended (7)', () => {
    const row = create({}, { title: 'Remove user tmpadmin', category: 'cleanup' }) as Row
    const refused = amendMarker(row.id, { category: 'cleanup' } as never, { engagementId: 'eng-1', operatorId: 'op-1' })
    expect(refused).toMatchObject({ ok: false, error: 'invalid-changes' })
    const amended = amendMarker(row.id, { title: 'Remove users tmpadmin and tmp2' }, { engagementId: 'eng-1', operatorId: 'op-1' })
    expect(amended.ok).toBe(true)
    expect(isCleanupTodo(queryEventById(row.id)!)).toBe(true)
  })

  it('writes nothing in an archived project (11)', () => {
    create({}, { title: 'before archive' })
    const before = getEventCount()
    closeDB()
    openArchivedProjectDB(dir, 'eng-1', { checked: true })
    for (const input of [{ title: 'x', category: 'cleanup' }, { title: 'plain' }]) expect(() => create({}, input)).toThrow('project-archived')
    expect(getEventCount()).toBe(before)
  })

  it('names any category key on an outside marker as refused, and nothing else', () => {
    expect(externalMarkerCategory('marker', { title: 'x', category: 'cleanup' })).toBe(true)
    expect(externalMarkerCategory('marker', { title: 'x', category: undefined })).toBe(true)
    expect(externalMarkerCategory('marker', { title: 'x' })).toBe(false)
    expect(externalMarkerCategory('shell', { category: 'cleanup' })).toBe(false)
  })
})
