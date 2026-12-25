import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))
import { initDB, closeDB, getDB, openArchivedProjectDB } from '../src/core/db/index'
import { getPinnedIds, setPinned, PIN_BATCH_LIMIT, PIN_LIMIT } from '../src/core/db/event-pins'
import { insertEvent } from '../src/core/db/event-write'
import { createOperator, generateToken } from '../src/core/db/operators'
import { writeDeliveryMark } from '../src/core/delivery/marks'
import { normalizeExportRequest, PICKED_EXPORT_LIMIT } from '../src/core/export-plan'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import type { IpcContext } from '../src/main/ipc/types'

// C3.3b: the evidence basket (UI v2 spec section 13.1, DECISIONS 2026-12-25
// section 4 item 3). A pin is local and private, off the chain; the basket
// reaches an export only as an explicit pick that `deliver()` still judges.
// Real SQLite, real chained rows, the real plan and writer through the two
// IPC calls the export dialog makes.

const ENG = 'eng-1'
const WHO = { engagementId: ENG, operatorId: 'op-1' }
const CANARY = 'cnry-pin-0001'
let dir: string
let handlers: Map<string, (_event: unknown, input?: any) => any>

function command(command: string, target = 'in.test'): string {
  const row = insertEvent('shell', { subtype: 'command_end', command, exit_code: 0, duration_sec: 1, target_hint: target }, { ...WHO, targetId: target } as never)
  if (!row) throw new Error('insertEvent refused the fixture row')
  return row.id
}

function chainState(): { chained: number; logged: number; lastHash: string | null } {
  const db = getDB()
  return {
    chained: (db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n,
    logged: (db.prepare('SELECT COUNT(*) AS n FROM events_logged').get() as { n: number }).n,
    lastHash: (db.prepare('SELECT hash FROM events ORDER BY rowid DESC LIMIT 1').get() as { hash: string } | undefined)?.hash ?? null
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pins-'))
  initDB(dir)
  createOperator({ id: 'op-1', name: 'Primary', token: generateToken(), isPrimary: true })
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', `  id: ${ENG}`, 'scope:', '  targets:', '    - in.test', '  excludeTargets: []', '  personalDomains: []',
    'redaction:', '  denylist:', `    - ${CANARY}`, ''].join('\n'))
  const project = { id: ENG, name: 'pins', path: dir, createdAt: 1, lastOpened: 1 }
  handlers = new Map()
  registerDataExportIpc({ handle: (name: string, fn: any) => handlers.set(name, fn) } as never,
    { getActiveProject: () => project, getMainWindow: () => null, getCurrentEngagementId: () => project.id } as IpcContext)
})
afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('pin storage', () => {
  it('pins and unpins stored rows, oldest first, and skips an id no row has', () => {
    const [a, b, c] = [command('id'), command('whoami'), command('uname -a')]
    expect(setPinned([b, a, 'no-such-row'], true)).toEqual({ ok: true, ids: [b, a].sort() })
    expect(setPinned([c], true)).toEqual({ ok: true, ids: [...[b, a].sort(), c] })
    expect(setPinned([a], false)).toEqual({ ok: true, ids: [b, c] })
    // Pinning twice keeps one pin and its first time.
    expect(setPinned([b], true)).toEqual({ ok: true, ids: [b, c] })
    expect(getPinnedIds()).toEqual([b, c])
  })

  it('refuses a malformed request and a batch over the limit, and stores nothing', () => {
    const a = command('id')
    for (const [ids, pinned] of [[a, true], [[a], 'yes'], [[a, 7], true], [[''], true], [['x'.repeat(129)], true],
      [Array.from({ length: PIN_BATCH_LIMIT + 1 }, () => a), true]] as Array<[unknown, unknown]>) {
      expect(setPinned(ids, pinned)).toEqual({ ok: false, error: 'invalid-request' })
    }
    expect(getPinnedIds()).toEqual([])
  })

  it('holds no more than one export pick can carry', () => {
    expect(PIN_LIMIT).toBe(PICKED_EXPORT_LIMIT)
    const ids = Array.from({ length: 3 }, (_, i) => command(`echo ${i}`))
    const fill = getDB().prepare('INSERT INTO event_pins (event_id, created_at) VALUES (?, 0)')
    getDB().transaction(() => { for (let i = 0; i < PIN_LIMIT - 1; i++) fill.run(`gone-${i}`) })()
    expect(setPinned(ids.slice(0, 2), true)).toEqual({ ok: false, error: 'pin-limit' })
    expect(setPinned(ids.slice(0, 1), true).ok).toBe(true)
  })

  it('does not count a pin of a row that is no longer stored', () => {
    const a = command('id')
    setPinned([a], true)
    getDB().prepare('INSERT INTO event_pins (event_id, created_at) VALUES (?, 0)').run('removed-by-retention')
    expect(getPinnedIds()).toEqual([a])
  })

  it('pinning and unpinning change neither the chain row count nor its last hash', () => {
    const ids = [command('id'), command('whoami'), command('uname -a')]
    const before = chainState()
    expect(before.chained).toBeGreaterThan(0)
    expect(before.lastHash).toMatch(/^[0-9a-f]{64}$/)
    setPinned(ids, true)
    setPinned([ids[1]], false)
    setPinned(ids, true)
    expect(chainState()).toEqual(before)
  })
})

describe('a read-only project (archived, or a bundle opened to read)', () => {
  it('reads the pins and refuses every change, writing nothing', () => {
    const [a, b] = [command('id'), command('whoami')]
    setPinned([a], true)
    closeDB()
    // The database and its WAL, as test/project-archive-readonly.test.ts reads
    // them; the -shm index is SQLite's reader bookkeeping, not data.
    const files = (): string[] => ['timeline.db', 'timeline.db-wal'].filter((f) => fs.existsSync(path.join(dir, f)))
      .map((f) => `${f}:${fs.readFileSync(path.join(dir, f)).toString('base64')}`)
    const bytes = files()
    openArchivedProjectDB(dir, ENG, { checked: true })
    expect(getPinnedIds()).toEqual([a])
    expect(setPinned([b], true)).toEqual({ ok: false, error: 'project-read-only' })
    expect(setPinned([a], false)).toEqual({ ok: false, error: 'project-read-only' })
    expect(getPinnedIds()).toEqual([a])
    closeDB()
    expect(files()).toEqual(bytes)
    initDB(dir)
  })

  it('an archived project from before the pin table reads as no pins', () => {
    command('id')
    getDB().exec('DROP TABLE event_pins')
    closeDB()
    openArchivedProjectDB(dir, ENG, { checked: true })
    expect(getPinnedIds()).toEqual([])
    expect(setPinned(['x'], true)).toEqual({ ok: false, error: 'project-read-only' })
    closeDB()
    initDB(dir)
  })
})

describe('the basket in an export: an explicit pick deliver() still judges', () => {
  async function exportPicked(eventIds: string[], format = 'json') {
    const resolved = await handlers.get('data:resolveExportPlan')!({}, { format, subset: { kind: 'picked', projectId: ENG, eventIds } })
    expect(resolved.ok, JSON.stringify(resolved)).toBe(true)
    const executed = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
    expect(executed.ok, JSON.stringify(executed)).toBe(true)
    const text = fs.readFileSync(executed.artifactPath, 'utf8')
    const rows = (JSON.parse(text) as { events: Array<{ id: string }> }).events
    return { resolved, text, ids: rows.map((r) => r.id) }
  }

  it('exports exactly the three pinned rows, masked as every export is', async () => {
    const ids = [command(`curl -H 'k: ${CANARY}' http://in.test/`), command('whoami'), command('uname -a')]
    const other = command('not pinned')
    setPinned(ids, true)
    const { resolved, text, ids: exported } = await exportPicked(getPinnedIds())
    expect(exported.sort()).toEqual([...ids].sort())
    expect(exported).not.toContain(other)
    expect(resolved.plan.counts.included).toBe(3)
    expect(text).not.toContain(CANARY)
    expect(resolved.plan.counts.redacted).toBeGreaterThan(0)
  })

  it('"do not deliver" wins over a pin: the marked row stays out', async () => {
    const ids = [command('id'), command('whoami'), command('uname -a')]
    setPinned(ids, true)
    writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [ids[1]] } }, WHO)
    // The mark does not unpin: the basket still holds three.
    expect(getPinnedIds()).toHaveLength(3)
    const { resolved, ids: exported } = await exportPicked(getPinnedIds())
    expect(exported.sort()).toEqual([ids[0], ids[2]].sort())
    expect(resolved.plan.counts.operatorExcluded).toBe(1)
  })

  it('an evidence bundle of the pick carries the delivered pinned rows and no other', async () => {
    const ids = [command('echo excluded-by-mark'), command('echo pinned-two'), command('echo pinned-three')]
    command('echo never-pinned')
    setPinned(ids, true)
    writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [ids[0]] } }, WHO)
    const resolved = await handlers.get('data:resolveExportPlan')!({}, { format: 'bundle', subset: { kind: 'picked', projectId: ENG, eventIds: getPinnedIds() } })
    expect(resolved.ok, JSON.stringify(resolved)).toBe(true)
    expect(resolved.plan.counts.included).toBe(2)
    const executed = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
    expect(executed.ok, JSON.stringify(executed)).toBe(true)
    const manifest = JSON.parse(fs.readFileSync(path.join(executed.artifactPath, 'manifest.json'), 'utf8')) as { exportPlan?: { request?: { subset?: unknown } } }
    expect(manifest.exportPlan?.request?.subset).toEqual({ kind: 'picked', projectId: ENG, eventIds: [...ids].sort() })
    const lines = ['events.jsonl', 'events_logged.jsonl'].map((f) => path.join(executed.artifactPath, f)).filter((f) => fs.existsSync(f))
      .map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    expect(lines).toContain('pinned-two')
    expect(lines).toContain('pinned-three')
    expect(lines).not.toContain('excluded-by-mark')
    expect(lines).not.toContain('never-pinned')
  })

  it('a pinned row out of scope is withheld as in any export', async () => {
    const inScope = command('id')
    const outOfScope = command('nmap other.test', 'other.test')
    setPinned([inScope, outOfScope], true)
    const { resolved, ids: exported } = await exportPicked(getPinnedIds())
    expect(exported).toEqual([inScope])
    expect(resolved.plan.counts.outOfScope).toBe(1)
  })

  it('a picked id of a row another engagement wrote is not exported', async () => {
    const mine = command('echo mine')
    getDB().prepare(`INSERT INTO events (id, timestamp, engagement_id, session_id, operator_id, agent_type, subtype, hostname, source_ip, target_id, data, created_at, hash, prev_hash, signature)
      VALUES ('foreign-1', 5, 'eng-other', 's', 'op', 'shell', 'command_end', '', '', 'in.test', '{"subtype":"command_end","command":"echo foreign-row"}', 5, 'h', 'p', 's')`).run()
    const { text, ids: exported } = await exportPicked([mine, 'foreign-1'])
    expect(exported).toEqual([mine])
    expect(text).not.toContain('foreign-row')
  })

  it('the plan does not depend on pin order', async () => {
    const ids = [command('id'), command('whoami')]
    const a = await handlers.get('data:resolveExportPlan')!({}, { format: 'json', subset: { kind: 'picked', projectId: ENG, eventIds: ids } })
    const b = await handlers.get('data:resolveExportPlan')!({}, { format: 'json', subset: { kind: 'picked', projectId: ENG, eventIds: [...ids].reverse() } })
    expect(a.plan.request.subset.eventIds).toEqual([...ids].sort())
    expect(b.plan.request).toEqual(a.plan.request)
    expect(b.plan.selectedEvidenceDigest).toBe(a.plan.selectedEvidenceDigest)
  })

  it('refuses a pick for another project, an empty or oversized pick, and a format a pick cannot be', async () => {
    const a = command('id')
    const refused = async (request: unknown) => (await handlers.get('data:resolveExportPlan')!({}, request)).ok
    expect(await refused({ format: 'json', subset: { kind: 'picked', projectId: 'eng-other', eventIds: [a] } })).toBe(false)
    expect(await refused({ format: 'json', subset: { kind: 'picked', projectId: ENG, eventIds: [] } })).toBe(false)
    for (const format of ['har', 'timeline']) expect(await refused({ format, subset: { kind: 'picked', projectId: ENG, eventIds: [a] } })).toBe(false)
    expect(() => normalizeExportRequest({ format: 'json', subset: { kind: 'picked', projectId: ENG, eventIds: Array.from({ length: PICKED_EXPORT_LIMIT + 1 }, (_, i) => `e${i}`) } })).toThrow('Invalid picked export')
    expect(() => normalizeExportRequest({ format: 'json', subset: { kind: 'picked', projectId: ENG, eventIds: [7 as never] } })).toThrow('Invalid picked export')
    // Refused before the copy: structuredClone would throw DataCloneError on a function.
    const uncloneable = Array.from({ length: PICKED_EXPORT_LIMIT + 1 }, () => (() => {}) as never)
    expect(() => normalizeExportRequest({ format: 'json', subset: { kind: 'picked', projectId: ENG, eventIds: uncloneable } })).toThrow('Invalid picked export')
  })
})
