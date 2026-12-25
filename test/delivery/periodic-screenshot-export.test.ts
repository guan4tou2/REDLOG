// Periodic screenshots leave a planned export only when the operator picked
// them (owner ruling 2026-12-25 §3). Through the real ingest door, the real
// plan and the real writers: a JSON export and a bundle leave the row and its
// file out, the plan's counts say how many were left out, and the inspector's
// switch is the per-item pick: off on a periodic screenshot writes a `deliver`
// mark naming it, on writes `clear`, which puts it back to its default.
//
// Same harness as excluded-toggle.test.ts.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from '../helpers/requires'

vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') }, dialog: {} }))

const sqlite = requires('better-sqlite3')

type Handler = (_event: unknown, ...args: unknown[]) => unknown

const HOST = 'app.target.example'

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}
let handlers: Map<string, Handler>
let active: { id: string; path: string } | null

const call = (name: string, ...args: unknown[]): unknown => handlers.get(name)!({}, ...args)

sqlite.describe('periodic screenshots in a planned export (owner ruling 2026-12-25 §3)', () => {
  let ingestEvent: typeof import('../../src/core/ingest').ingestEvent
  let queryEvents: typeof import('../../src/core/db/event-queries').queryEvents

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-periodic-export-'))
    fs.writeFileSync(path.join(dir, 'config.yaml'),
      ['engagement:', '  id: eng-1', 'scope:', '  targets:', `    - ${HOST}`, '  excludeTargets: []'].join('\n'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    ingestEvent = (await import('../../src/core/ingest')).ingestEvent
    queryEvents = (await import('../../src/core/db/event-queries')).queryEvents
    const { registerDataExportIpc } = await import('../../src/main/ipc/data-export')
    const { ExportPlanRegistry } = await import('../../src/core/export-plan')
    handlers = new Map()
    active = { id: 'eng-1', path: dir }
    registerDataExportIpc(
      { handle: (name: string, fn: Handler) => { handlers.set(name, fn) } } as never,
      { getActiveProject: () => active, getCurrentEngagementId: () => active?.id ?? null, getCurrentOperatorId: () => 'op-1' } as never,
      { planRegistry: new ExportPlanRegistry() }
    )
  })

  afterEach(() => {
    closeBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** A screenshot row with its file in the project's screenshots folder, on
   *  the in-scope target: in scope, a manual one is delivered and a periodic
   *  one is still withheld. */
  const shot = (trigger: string, name: string): string => {
    const shots = path.join(dir, 'screenshots')
    fs.mkdirSync(shots, { recursive: true })
    const bytes = Buffer.from(`jpeg-${name}`)
    const filePath = path.join(shots, name)
    fs.writeFileSync(filePath, bytes)
    const sha256 = require('node:crypto').createHash('sha256').update(bytes).digest('hex') as string
    const row = ingestEvent('screenshot', {
      trigger, filePath, filename: name, size: bytes.length, width: 10, height: 10, sha256, hash: sha256.slice(0, 16)
    }, { engagementId: 'eng-1', operatorId: 'op-1', targetId: HOST, targetVia: 'operator-selected' })
    if (row === null) throw new Error('the screenshot row was not written')
    return row.id
  }

  const resolve = async (format: string, subset: Record<string, unknown> = { kind: 'all' }): Promise<{ id: string; counts: Record<string, number> }> => {
    const resolved = await call('data:resolveExportPlan', { format, subset }) as
      { ok: boolean; error?: string; plan?: { id: string; counts: Record<string, number> } }
    if (!resolved.ok || !resolved.plan) throw new Error(`the plan was not resolved: ${resolved.error}`)
    return resolved.plan
  }

  /** Every file an export wrote, as one string, and the paths under it. */
  const exported = async (format: string, subset?: Record<string, unknown>): Promise<{ text: string; files: string[] }> => {
    const plan = await resolve(format, subset)
    const done = await call('data:executeExportPlan', { planId: plan.id }) as { ok: boolean; error?: string; artifactPath?: string }
    if (!done.ok || !done.artifactPath) throw new Error(`the export failed: ${done.error}`)
    const files: string[] = []
    const walk = (p: string): void => {
      if (fs.statSync(p).isDirectory()) for (const f of fs.readdirSync(p)) walk(path.join(p, f))
      else files.push(p)
    }
    walk(done.artifactPath)
    const text = files.map((f) => fs.readFileSync(f).toString('latin1')).join('\n')
    return { text, files: files.map((f) => path.relative(done.artifactPath as string, f)) }
  }

  it('a JSON export leaves a periodic screenshot out, keeps a manual one, and the plan counts it', async () => {
    const periodic = shot('periodic', '2026-12-25T10-08-00-000Z_periodic.jpg')
    const manual = shot('manual', '2026-12-25T10-07-00-000Z_manual.jpg')
    const plan = await resolve('json')
    expect(plan.counts.automaticScreenshots).toBe(1)
    const out = await exported('json')
    expect(out.text).not.toContain(periodic)
    expect(out.text).not.toContain('2026-12-25T10-08-00-000Z_periodic.jpg')
    expect(out.text).toContain(manual)
  })

  it('a bundle carries neither the periodic row nor its file', async () => {
    const periodic = shot('periodic', '2026-12-25T10-08-00-000Z_periodic.jpg')
    shot('manual', '2026-12-25T10-07-00-000Z_manual.jpg')
    const out = await exported('bundle')
    expect(out.files.some((f) => f.endsWith('2026-12-25T10-08-00-000Z_periodic.jpg'))).toBe(false)
    expect(out.files.some((f) => f.endsWith('2026-12-25T10-07-00-000Z_manual.jpg'))).toBe(true)
    // A chained row withheld leaves a stub in its place (FR-042): its id and
    // reason, none of its data — the file's name is nowhere in the bundle.
    expect(out.text).not.toContain('2026-12-25T10-08-00-000Z_periodic.jpg')
    expect(out.text).toMatch(new RegExp(`"id":"${periodic}"[^\\n]*"withheld":"operator-excluded"|"withheld":"operator-excluded"[^\\n]*"id":"${periodic}"`))
  })

  it('a HAR carries no screenshot at all', async () => {
    shot('periodic', '2026-12-25T10-08-00-000Z_periodic.jpg')
    const out = await exported('har')
    expect(out.text).not.toContain('2026-12-25T10-08-00-000Z_periodic.jpg')
  })

  it('the inspector switch picks one periodic screenshot and puts it back', async () => {
    const one = shot('periodic', '2026-12-25T10-08-00-000Z_periodic.jpg')
    const other = shot('periodic', '2026-12-25T10-09-00-000Z_periodic.jpg')
    expect(call('delivery:isExcluded', one, true)).toEqual({ excluded: true, ruleLocked: false, automatic: true })

    // Off is the pick: a `deliver` mark for this row alone.
    expect(call('delivery:setExcluded', one, false)).toBe(false)
    expect(call('delivery:isExcluded', one, true)).toEqual({ excluded: false, ruleLocked: false, automatic: true })
    expect(call('delivery:isExcluded', other)).toBe(true)
    const marks = queryEvents({ agentType: 'system', limit: 100 }).filter((e) => e.data.subtype === 'delivery_mark')
    expect(marks.map((m) => [m.data.decision, m.data.reason, (m.data.selector as { ids: string[] }).ids])).toEqual([['deliver', 'pick', [one]]])
    expect((await resolve('json')).counts.automaticScreenshots).toBe(1)
    let out = await exported('bundle')
    expect(out.files.some((f) => f.endsWith('2026-12-25T10-08-00-000Z_periodic.jpg'))).toBe(true)
    expect(out.files.some((f) => f.endsWith('2026-12-25T10-09-00-000Z_periodic.jpg'))).toBe(false)

    // On again: `clear`, and the row is back to its default.
    expect(call('delivery:setExcluded', one, true)).toBe(true)
    expect(call('delivery:isExcluded', one)).toBe(true)
    out = await exported('bundle')
    expect(out.files.some((f) => f.endsWith('2026-12-25T10-08-00-000Z_periodic.jpg'))).toBe(false)
  })

  // Security review of C1.5: the bundle copies files with no row as
  // "unattributed". A periodic file has none when the timer wrote it after the
  // export's snapshot, or when the app stopped between the write and the row.
  it('a periodic file no row names stays out of a planned bundle and of the direct writer', async () => {
    shot('manual', '2026-12-25T10-07-00-000Z_manual.jpg')
    const shots = path.join(dir, 'screenshots')
    fs.writeFileSync(path.join(shots, '2026-12-25T10-01-00-000Z_periodic.jpg'), 'jpeg-orphan')
    fs.writeFileSync(path.join(shots, '2026-12-25T10-00-00-000Z_periodic-2.jpg'), 'jpeg-orphan-2')
    fs.writeFileSync(path.join(shots, '2026-12-25T10-02-00-000Z_manual.jpg'), 'jpeg-orphan-manual')
    const planned = await exported('bundle')
    expect(planned.files.filter((f) => f.includes('_periodic'))).toEqual([])
    expect(planned.files.some((f) => f.endsWith('2026-12-25T10-07-00-000Z_manual.jpg'))).toBe(true)

    const { exportBundle } = await import('../../src/core/bundle-export')
    const direct = exportBundle('eng-1', { outRoot: path.join(dir, 'exports-direct') })
    const names = fs.existsSync(path.join(direct.outDir, 'screenshots')) ? fs.readdirSync(path.join(direct.outDir, 'screenshots')) : []
    expect(names.filter((f) => f.includes('_periodic'))).toEqual([])
    // A file of another kind with no row is still carried as unattributed, as before.
    expect(names).toContain('2026-12-25T10-02-00-000Z_manual.jpg')
  })

  it('a periodic frame recorded after the snapshot is not carried by the direct writer', async () => {
    shot('manual', '2026-12-25T10-07-00-000Z_manual.jpg')
    const { getDB } = await import('../../src/core/db/index')
    const max = (t: string): number => (getDB().prepare(`SELECT COALESCE(MAX(rowid), 0) AS n FROM ${t}`).get() as { n: number }).n
    const snapshot = { chainedMaxRowId: max('events'), loggedMaxRowId: max('events_logged'), takenAt: Date.now() }
    const one = shot('periodic', '2026-12-25T10-03-00-000Z_periodic.jpg')
    call('delivery:setExcluded', one, false)
    const { exportBundle } = await import('../../src/core/bundle-export')
    const direct = exportBundle('eng-1', { outRoot: path.join(dir, 'exports-late'), snapshot })
    const names = fs.existsSync(path.join(direct.outDir, 'screenshots')) ? fs.readdirSync(path.join(direct.outDir, 'screenshots')) : []
    expect(names).not.toContain('2026-12-25T10-03-00-000Z_periodic.jpg')
  })

  it('an old on-command-end screenshot is left out and counted like a periodic one', async () => {
    const command = shot('command', '2026-12-25T10-10-00-000Z_command.jpg')
    const idle = shot('idle', '2026-12-25T10-11-00-000Z_idle.jpg')
    shot('manual', '2026-12-25T10-07-00-000Z_manual.jpg')
    expect((await resolve('json')).counts.automaticScreenshots).toBe(2)
    const out = await exported('bundle')
    expect(out.files.some((f) => f.endsWith('2026-12-25T10-10-00-000Z_command.jpg') || f.endsWith('2026-12-25T10-11-00-000Z_idle.jpg'))).toBe(false)
    expect(out.files.some((f) => f.endsWith('2026-12-25T10-07-00-000Z_manual.jpg'))).toBe(true)
    expect(call('delivery:isExcluded', command, true)).toEqual({ excluded: true, ruleLocked: false, automatic: true })
    expect(call('delivery:setExcluded', idle, false)).toBe(false)
    expect((await exported('bundle')).files.some((f) => f.endsWith('2026-12-25T10-11-00-000Z_idle.jpg'))).toBe(true)
  })

  it('an old command or idle file no row names stays out of the direct writer', async () => {
    const shots = path.join(dir, 'screenshots')
    fs.mkdirSync(shots, { recursive: true })
    fs.writeFileSync(path.join(shots, '2026-12-25T10-04-00-000Z_command.jpg'), 'jpeg-x')
    fs.writeFileSync(path.join(shots, '2026-12-25T10-05-00-000Z_idle-2.jpg'), 'jpeg-y')
    fs.writeFileSync(path.join(shots, '2026-12-25T10-06-00-000Z_mcp.jpg'), 'jpeg-z')
    const { exportBundle } = await import('../../src/core/bundle-export')
    const direct = exportBundle('eng-1', { outRoot: path.join(dir, 'exports-old') })
    const names = fs.existsSync(path.join(direct.outDir, 'screenshots')) ? fs.readdirSync(path.join(direct.outDir, 'screenshots')) : []
    expect(names).toEqual([])
  })

  // Security review of 655eecd9 (M1): a question-group answer written before
  // #319, over a periodic frame and another row, does not deliver the frame.
  it('an old group answer over a periodic frame and another row leaves the frame out', async () => {
    const frame = shot('periodic', '2026-12-25T11-00-00-000Z_periodic.jpg')
    const other = shot('manual', '2026-12-25T11-01-00-000Z_manual.jpg')
    const { writeAnswerMarks } = await import('../../src/core/delivery/marks')
    expect(writeAnswerMarks([frame, other], 'deliver', { engagementId: 'eng-1', operatorId: 'op-1' })).toBe(1)
    expect((await resolve('json')).counts.automaticScreenshots).toBe(1)
    const out = await exported('bundle')
    expect(out.files.some((f) => f.endsWith('_periodic.jpg'))).toBe(false)
    expect(out.files.some((f) => f.endsWith('2026-12-25T11-01-00-000Z_manual.jpg'))).toBe(true)
  })

  // Lead decision on #319, with #322's evidence basket: a pin is a pick. The
  // basket leaves as a `picked` export, and an automatic screenshot in it is
  // delivered there, still judged by marks, rules and scope; the same frame in
  // any other export stays out.
  it('a pinned periodic frame leaves in a picked export, and only there', async () => {
    const frame = shot('periodic', '2026-12-25T12-00-00-000Z_periodic.jpg')
    const other = shot('periodic', '2026-12-25T12-01-00-000Z_periodic.jpg')
    const { setPinned } = await import('../../src/core/db/event-pins')
    expect(setPinned([frame], true)).toMatchObject({ ok: true })
    const picked = { kind: 'picked', projectId: 'eng-1', eventIds: [frame] }
    expect((await resolve('bundle', picked)).counts.automaticScreenshots ?? 0).toBe(0)
    const out = await exported('bundle', picked)
    expect(out.files.some((f) => f.endsWith('2026-12-25T12-00-00-000Z_periodic.jpg'))).toBe(true)
    expect(out.files.some((f) => f.endsWith('2026-12-25T12-01-00-000Z_periodic.jpg'))).toBe(false)
    const all = await exported('bundle')
    expect(all.files.some((f) => f.includes('_periodic'))).toBe(false)
    expect(other).toBeTruthy()
  })

  // Security review of 0656674f (low 2): only an id that is pinned now counts
  // as a pin. A picked request naming an automatic frame nobody pinned (a
  // future "export selected as picked") is not a bulk pick.
  it('an automatic frame named in a picked export but not pinned stays out', async () => {
    const frame = shot('periodic', '2026-12-25T12-03-00-000Z_periodic.jpg')
    const manual = shot('manual', '2026-12-25T12-04-00-000Z_manual.jpg')
    const picked = { kind: 'picked', projectId: 'eng-1', eventIds: [frame, manual] }
    expect((await resolve('bundle', picked)).counts.automaticScreenshots).toBe(1)
    const out = await exported('bundle', picked)
    expect(out.files.some((f) => f.includes('_periodic'))).toBe(false)
    expect(out.files.some((f) => f.endsWith('2026-12-25T12-04-00-000Z_manual.jpg'))).toBe(true)
  })

  it('a pinned periodic frame the operator excluded stays out of a picked export', async () => {
    const frame = shot('periodic', '2026-12-25T12-02-00-000Z_periodic.jpg')
    const { setPinned } = await import('../../src/core/db/event-pins')
    setPinned([frame], true)
    expect(call('delivery:setExcluded', frame, false)).toBe(false)
    expect(call('delivery:setExcluded', frame, true)).toBe(true)
    const { writeDeliveryMark } = await import('../../src/core/delivery/marks')
    writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [frame] } }, { engagementId: 'eng-1', operatorId: 'op-1' })
    const out = await exported('bundle', { kind: 'picked', projectId: 'eng-1', eventIds: [frame] })
    expect(out.files.some((f) => f.includes('_periodic'))).toBe(false)
  })

  it('a screenshot someone asked for is not reported as periodic', () => {
    const manual = shot('manual', '2026-12-25T10-07-00-000Z_manual.jpg')
    expect(call('delivery:isExcluded', manual, true)).toEqual({ excluded: false, ruleLocked: false, automatic: false })
  })
})
