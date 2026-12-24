// Spec 077 T100 (FR-119, SC-012) — scope versions and the scope at the time of
// an event.
//
// Four cases, the owner's example first:
//
//   1. 14:00 a scan of 10.0.0.5; 14:30 an in-app save adds 10.0.0.0/24. Now the
//      row is in scope and delivered; at the time it was not; delivering by the
//      scope at the time withholds it; the delivery records the 14:30 version.
//   2. A project created with a scope that is never changed: the first open
//      writes an `observed` version, and the rows after it were in scope then.
//   3. `config.yaml` edited by hand while RedLog was closed: the next open writes
//      one `observed` row, and a row in the gap that the two versions judge
//      differently is `unknown`.
//   4. Only the scope file's contents change: the same as 3.
//
// Rows are real: a temp project, the real config file and scope file, the real
// config store, the real write door. What main/index.ts does at an open
// (`startProject`) and in a save's audit step (`logConfigDiff`) is done here by
// the same core calls, because main/index.ts imports Electron. The clock is
// faked (Date only), so the times are the example's.
//
// The cell that needs delivery by the scope at the time (`scopeBasis`, T103) is
// `it.fails` and names the task that turns it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from '../helpers/requires'
import type { RedLogConfig } from '../../src/core/config'
import type { ProjectContext } from '../../src/core/project-runtime'

const sqlite = requires('better-sqlite3')

type Ev = import('../../src/core/db/events').RedLogEvent

const OP = { engagementId: 'eng-1', operatorId: 'op-1' }
const CTX: ProjectContext = { projectId: 'p', ...OP, generation: 1, signal: new AbortController().signal }
const at = (hhmm: string): number => new Date(`2026-11-13T${hhmm}:00Z`).getTime()

let dir = ''
let C: typeof import('../../src/core/config')
let V: typeof import('../../src/core/scope-version')
let I: typeof import('../../src/core/ingest')
let Q: typeof import('../../src/core/db/event-queries')
let W: typeof import('../../src/core/db/event-write')
let S: typeof import('../../src/main/config-store')
let A: typeof import('../../src/main/config-audit')
let closeDB: () => void = () => {}
let getDB: typeof import('../../src/core/db/index').getDB
let closeBodyIndex: () => void = () => {}

function config(mut: (c: RedLogConfig) => void): RedLogConfig {
  const c = structuredClone(C.DEFAULT_CONFIG)
  c.engagement.id = OP.engagementId
  c.operator.id = OP.operatorId
  mut(c)
  return c
}

/** What `startProject` does with the scope once the database is open. */
function open(): void {
  V.observeEffectiveScope(C.loadConfig(dir), OP)
}

/** The config store, applied the way the save's audit step writes its row
 *  (`logConfigDiff` in main/index.ts). */
function store() {
  return S.createConfigStore({
    projectDir: () => dir,
    identity: () => CTX,
    resolveOperator: (_prev, next) => next,
    observeScope: (disk) => { V.observeEffectiveScope(disk, OP) },
    apply: (request) => {
      if (!request.diskPrev) return
      const changed: Record<string, unknown> = A.diffSecurityConfig(request.diskPrev, request.next)
      const scope = V.scopeEffectiveChange(request.diskPrev, request.next)
      if (scope) changed[V.SCOPE_EFFECTIVE_KEY] = scope
      if (Object.keys(changed).length === 0) return
      W.insertEvent('system', { subtype: 'config_changed', changed, ...(scope ? { basis: 'saved' } : {}) }, OP)
    }
  })
}

/** A command on `target`, at the faked time. */
function scan(id: string, target: string): Ev {
  const e = I.ingestEvent('shell', {
    subtype: 'command_start', command: `nmap -sV ${target} #${id}`, command_id: id, shell: 'zsh', terminalId: 't1'
  }, { ...OP, targetId: target, targetVia: 'explicit' })
  expect(e, 'the command row was not written').not.toBeNull()
  return e as Ev
}

interface Version { id: string; timestamp: number; basis?: string; from: { hash: string } | null; to: { hash: string; targets: string[]; scopeFile: unknown } }

/** The scope versions on the chain, read straight from the rows. */
function versions(): Version[] {
  return Q.queryEvents({ limit: 10_000 })
    .filter((e) => e.agentType === 'system' && e.data.subtype === 'config_changed')
    .sort((a, b) => (a.rowId ?? 0) - (b.rowId ?? 0))
    .flatMap((e) => {
      const change = (e.data.changed as Record<string, { from: Version['from']; to: Version['to'] }> | undefined)?.['scope.effective']
      return change ? [{ id: e.id, timestamp: e.timestamp, basis: e.data.basis as string | undefined, from: change.from, to: change.to }] : []
    })
}

/** The scope at the time of `row`, replayed from the chain (T102). */
async function scopeAtEvent(row: Ev): Promise<string> {
  const H = await import('../../src/core/delivery/scope-history')
  return H.scopeAtEvent(row as never, H.replayScopeVersions(V.readScopeVersions()))
}

sqlite.describe('scope versions and the scope at the time of an event (Spec 077 T100)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(at('13:50'))
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-scope-history-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    getDB = dbMod.getDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement(OP.engagementId)
    C = await import('../../src/core/config')
    V = await import('../../src/core/scope-version')
    I = await import('../../src/core/ingest')
    Q = await import('../../src/core/db/event-queries')
    W = await import('../../src/core/db/event-write')
    S = await import('../../src/main/config-store')
    A = await import('../../src/main/config-audit')
    const { eventBus } = await import('../../src/core/event-bus')
    if (eventBus.paused) eventBus.resume()
  })

  afterEach(() => {
    vi.useRealTimers()
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // ── 1. the owner's example ───────────────────────────────────────────────

  describe('14:00 a scan of 10.0.0.5, 14:30 10.0.0.0/24 added to the scope', () => {
    let row: Ev
    beforeEach(() => {
      C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.1.0/24'] }))
      open()
      vi.setSystemTime(at('14:00'))
      row = scan('c-1', '10.0.0.5')
      vi.setSystemTime(at('14:30'))
      const disk = C.loadConfig(dir)
      const result = store().patch({ ops: [{ path: ['scope', 'targets'], value: ['10.0.1.0/24', '10.0.0.0/24'], base: disk.scope.targets }] })
      expect(result.ok).toBe(true)
    })

    it('the 14:30 save writes a saved version on its own audit row, from the version the open wrote', () => {
      const all = versions()
      expect(all.map((v) => v.basis)).toEqual(['observed', 'saved'])
      const [opened, saved] = all
      expect(saved.timestamp).toBe(at('14:30'))
      expect(saved.from?.hash).toBe(opened.to.hash)
      expect(saved.to.targets).toEqual(['10.0.1.0/24', '10.0.0.0/24'])
      expect(saved.to.hash).not.toBe(opened.to.hash)
    })

    it('at the time of the scan it was out of scope', async () => {
      expect(await scopeAtEvent(row)).toBe('no')
    })

    it('the reader\'s first line adds 「當時範圍外」: in scope now, out of scope then (FR-016)', async () => {
      const { activitySelectionStatus } = await import('../../src/core/delivery/load')
      expect(activitySelectionStatus([row.id])?.scopeThen).toBe('out-of-scope-then')
    })

    it('by the scope now it is delivered, and the delivery names the 14:30 version with its scope hash (FR-116)', async () => {
      const { deliverWholeProject } = await import('../../src/core/export-planning')
      const { takeExportSnapshot } = await import('../../src/core/export-plan')
      const { exportScopePolicy } = await import('../../src/core/export-config')
      const direct = deliverWholeProject(takeExportSnapshot(), exportScopePolicy(C.snapshotScope(C.loadConfig(dir))))
      expect(direct.ids.has(row.id)).toBe(true)
      const saved = versions().at(-1)!
      expect(saved.timestamp).toBe(at('14:30'))
      expect(direct.scopeVersion).toEqual({ id: saved.id, scopeHash: saved.to.hash })
    })

    it.fails('T103: delivered by the scope at the time (scopeBasis at-event), it is withheld as out of scope', async () => {
      const { deliver } = await import('../../src/core/delivery/deliver')
      const { loadDeliveryRequest } = await import('../../src/core/delivery/load')
      const { takeExportSnapshot } = await import('../../src/core/export-plan')
      const { exportScopePolicy } = await import('../../src/core/export-config')
      const loaded = loadDeliveryRequest({
        rows: [row], basis: takeExportSnapshot(), scope: exportScopePolicy(C.snapshotScope(C.loadConfig(dir))),
        includeOutOfScope: false, scopeBasis: 'at-event'
      } as never)
      const stub = [...deliver(loaded)].find((item) => item.kind === 'stub' && item.id === row.id)
      expect(stub).toMatchObject({ withheld: 'out-of-scope' })
    })
  })

  // ── 2. created with a scope, never changed ───────────────────────────────

  describe('a project created with a scope that is never changed', () => {
    let row: Ev
    beforeEach(() => {
      // `project:create` writes the file and applies nothing (config-store `create`).
      store().commit(dir, config((c) => { c.scope.targets = ['10.0.0.0/24'] }), { reason: 'create' })
      expect(versions()).toEqual([])
      open()
      vi.setSystemTime(at('14:00'))
      row = scan('c-1', '10.0.0.5')
    })

    it('the first open writes one observed version from nothing; a second open writes none', () => {
      const [first, ...rest] = versions()
      expect(rest).toEqual([])
      expect(first.basis).toBe('observed')
      expect(first.from).toBeNull()
      expect(first.to.targets).toEqual(['10.0.0.0/24'])
      expect(first.to.scopeFile).toBeNull()
      open()
      expect(versions()).toHaveLength(1)
    })

    it('a row after it was in scope at the time', async () => {
      expect(await scopeAtEvent(row)).toBe('yes')
    })

    it('then and now agree, so the reader adds no word', async () => {
      const { activitySelectionStatus } = await import('../../src/core/delivery/load')
      const status = activitySelectionStatus([row.id])
      expect(status).not.toBeNull()
      expect(status).not.toHaveProperty('scopeThen')
    })
  })

  // ── 3. config.yaml edited by hand while closed ───────────────────────────

  describe('config.yaml edited by hand while RedLog was closed', () => {
    let same: Ev
    let differs: Ev
    beforeEach(() => {
      C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/24'] }))
      open()
      vi.setSystemTime(at('14:00'))
      same = scan('c-1', '10.0.0.5')
      differs = scan('c-2', '10.0.9.9')
      // Closed; the file is edited outside RedLog; opened again.
      vi.setSystemTime(at('15:00'))
      C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/16'] }))
      open()
    })

    it('the next open writes one observed version, from the last one on the chain', () => {
      const all = versions()
      expect(all.map((v) => v.basis)).toEqual(['observed', 'observed'])
      expect(all[1].from?.hash).toBe(all[0].to.hash)
      expect(all[1].to.targets).toEqual(['10.0.0.0/16'])
      expect(all[1].timestamp).toBe(at('15:00'))
    })

    it('in the gap, a row both versions judge alike keeps its answer and one they judge differently is unknown', async () => {
      expect(await scopeAtEvent(same)).toBe('yes')
      expect(await scopeAtEvent(differs)).toBe('unknown')
    })

    it('the reader adds 「當時無法確認」 to the row in the gap, and nothing to the one judged alike', async () => {
      const { activitySelectionStatus } = await import('../../src/core/delivery/load')
      expect(activitySelectionStatus([differs.id])?.scopeThen).toBe('unknown-then')
      expect(activitySelectionStatus([same.id])).not.toHaveProperty('scopeThen')
    })
  })

  // ── 4. only the scope file's contents change ─────────────────────────────

  describe('only the scope file\'s contents change', () => {
    let same: Ev
    let differs: Ev
    let file = ''
    beforeEach(() => {
      file = path.join(dir, 'scope.txt')
      fs.writeFileSync(file, '10.0.0.0/24\n')
      C.saveConfig(dir, config((c) => { c.scope.targets = []; c.scope.scopeFile = file }))
      open()
      vi.setSystemTime(at('14:00'))
      same = scan('c-1', '10.0.0.5')
      differs = scan('c-2', '10.0.9.9')
      vi.setSystemTime(at('15:00'))
      fs.writeFileSync(file, '10.0.0.0/16\n')
      open()
    })

    it('the next open writes one observed version; the file\'s hash is in it', () => {
      const all = versions()
      expect(all.map((v) => v.basis)).toEqual(['observed', 'observed'])
      expect(all[1].from?.hash).toBe(all[0].to.hash)
      expect(all[1].to.targets).toEqual(['10.0.0.0/16'])
      const files = all.map((v) => v.to.scopeFile as { path: string; sha256: string; entries: number })
      expect(files[0]).toMatchObject({ path: file, entries: 1 })
      expect(files[1].sha256).not.toBe(files[0].sha256)
    })

    it('in the gap, a row the two versions judge differently is unknown', async () => {
      expect(await scopeAtEvent(same)).toBe('yes')
      expect(await scopeAtEvent(differs)).toBe('unknown')
    })
  })

  // ── a row older than the first version (ruling (B)) ──────────────────────

  it('a row recorded before the first version is unknown at the time, and the reader adds no word (ruling (B), 2026-12-25)', async () => {
    // An existing project: rows recorded by a build with no scope versions, then
    // the first open of this one writes the first version.
    C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/24'] }))
    vi.setSystemTime(at('14:00'))
    const old = scan('c-1', '10.9.9.9')
    vi.setSystemTime(at('15:00'))
    open()
    expect(await scopeAtEvent(old)).toBe('unknown')
    const { activitySelectionStatus } = await import('../../src/core/delivery/load')
    const status = activitySelectionStatus([old.id])
    expect(status).not.toBeNull()
    expect(status).not.toHaveProperty('scopeThen')
  })

  // ── the version a delivery names (FR-116) ────────────────────────────────

  describe('the version a delivery names (FR-116)', () => {
    const scopeOf = () => C.snapshotScope(C.loadConfig(dir))
    const maxRowId = (): number => (getDB().prepare('SELECT coalesce(max(rowid),0) AS m FROM events').get() as { m: number }).m

    it('is null with no version on the chain, and a file delivery is refused', () => {
      C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/24'] }))
      expect(V.scopeVersionAt(maxRowId(), scopeOf())).toBeNull()
      expect(() => V.requireScopeVersion(null)).toThrow('scope-not-on-chain')
    })

    it('is the last version with its scope hash, and null once the scope on disk moves', () => {
      C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/24'] }))
      open()
      const [first] = versions()
      expect(V.scopeVersionAt(maxRowId(), scopeOf())).toEqual({ id: first.id, scopeHash: first.to.hash })
      // Edited by hand, not yet observed: the lookup does not write a version.
      C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/16'] }))
      expect(V.scopeVersionAt(maxRowId(), scopeOf())).toBeNull()
      expect(versions()).toHaveLength(1)
    })

    it('is the version in force at the basis: a later version is not used', () => {
      C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/24'] }))
      open()
      const basis = maxRowId()
      const before = scopeOf()
      C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/16'] }))
      open()
      const [first, second] = versions()
      expect(V.scopeVersionAt(basis, before)).toEqual({ id: first.id, scopeHash: first.to.hash })
      expect(V.scopeVersionAt(basis, scopeOf())).toBeNull()
      expect(V.scopeVersionAt(maxRowId(), scopeOf())).toEqual({ id: second.id, scopeHash: second.to.hash })
    })
  })

  // ── the other doors ──────────────────────────────────────────────────────

  it('a save that changes nothing about the scope writes no version, and a save after a hand edit observes it first', () => {
    C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/24'] }))
    open()
    C.saveConfig(dir, config((c) => { c.scope.targets = ['10.0.0.0/16'] }))
    const disk = C.loadConfig(dir)
    expect(store().patch({ ops: [{ path: ['network', 'checkInterval'], value: 45, base: disk.network.checkInterval }] }).ok).toBe(true)
    const all = versions()
    expect(all.map((v) => v.basis)).toEqual(['observed', 'observed'])
    expect(all[1].to.targets).toEqual(['10.0.0.0/16'])
  })
})
