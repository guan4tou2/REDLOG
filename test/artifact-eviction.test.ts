import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { periodicBudgetBytes, PERIODIC_DEFAULT_MAX_BYTES } from '../src/core/config'

// docs/DESIGN-OPEN-ITEMS §3b. sweepArtifactStore gives casts + screenshots the
// same scope-pinned size-pressure eviction the http-body store already has:
// under a byte budget the coldest UNPINNED file goes first, and a file whose
// referencing event is in scope is pinned and kept. The part that can go wrong
// quietly is the JOIN — matching a .cast / .jpg on disk back to the event that
// references it (by castPath / filePath / filename) and deciding pinned-by-
// scope. Getting it wrong evicts in-scope evidence, the one thing it must not.

let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let insertEvent: typeof import('../src/core/db/events').insertEvent
let sweepArtifactStore: typeof import('../src/core/retention').sweepArtifactStore
let queryEvents: typeof import('../src/core/db/events').queryEvents
let castIndex: typeof import('../src/core/cast-index')

let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const d = await import('../src/core/db/index')
  const e = await import('../src/core/db/events')
  const r = await import('../src/core/retention')
  initDB = d.initDB; closeDB = d.closeDB
  insertEvent = e.insertEvent; queryEvents = e.queryEvents
  sweepArtifactStore = r.sweepArtifactStore
  castIndex = await import('../src/core/cast-index')
  dbAvailable = true
}

const describeDB = dbAvailable ? describe : describe.skip
const OPTS = { engagementId: 'eng', operatorId: 'op' }
let dir: string

/** Write an artifact file of `size` bytes with a given age, return abs path. */
function write(sub: string, name: string, size: number, ageMs = 0): string {
  const d = path.join(dir, sub)
  fs.mkdirSync(d, { recursive: true })
  const full = path.join(d, name)
  fs.writeFileSync(full, Buffer.alloc(size, 1))
  if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(full, t, t) }
  return full
}

/** A shell session_end event that references a .cast by absolute path. */
function seedCast(castPath: string, target: string | null): void {
  insertEvent('shell', {
    subtype: 'session_end',
    castPath,
    castSha256: 'c'.repeat(64)
  }, { ...OPTS, targetId: target ?? undefined })
}

/** A screenshot event that references a .jpg by filePath + filename basename. */
function seedShot(filePath: string, target: string | null): void {
  insertEvent('screenshot', {
    filePath,
    filename: path.basename(filePath),
    sha256: 's'.repeat(64)
  }, { ...OPTS, targetId: target ?? undefined })
}

describeDB('artifact store size-pressure eviction', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-artifact-'))
    initDB(dir)
  })
  afterEach(() => {
    castIndex.closeCastIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('does nothing when unbounded (budget 0)', () => {
    const c = write('casts', 'a.cast', 1000)
    seedCast(c, null)
    const r = sweepArtifactStore('cast', { retention: { casts: { maxBytes: 0 } } }, OPTS)
    expect(r.evicted).toBe(0)
    expect(fs.existsSync(c)).toBe(true)
  })

  it('evicts the coldest unpinned cast to get under budget', () => {
    const cold = write('casts', 'cold.cast', 800, 60_000)
    const warm = write('casts', 'warm.cast', 800, 1_000)
    seedCast(cold, null)
    seedCast(warm, null)
    const r = sweepArtifactStore('cast', { retention: { casts: { maxBytes: 1000 } } }, OPTS)
    expect(r.evicted).toBe(1)
    expect(fs.existsSync(cold)).toBe(false)
    expect(fs.existsSync(warm)).toBe(true)
  })

  it('never evicts an in-scope cast — scope is the pin', () => {
    // The in-scope recording is colder AND bigger, so a scope-blind planner
    // would take it first. It must survive; the out-of-scope one goes instead.
    const inScope = write('casts', 'inscope.cast', 900, 60_000)
    const outScope = write('casts', 'outscope.cast', 900, 1_000)
    seedCast(inScope, '10.10.11.24')
    seedCast(outScope, '8.8.8.8')
    const r = sweepArtifactStore(
      'cast',
      { retention: { casts: { maxBytes: 1000 } }, scope: { targets: ['10.10.11.24'] } },
      OPTS
    )
    expect(fs.existsSync(inScope), 'in-scope recording was evicted').toBe(true)
    expect(fs.existsSync(outScope)).toBe(false)
    expect(r.evicted).toBe(1)
  })

  it('honours a wildcard scope pattern for screenshots', () => {
    const inScope = write('screenshots', 'sub.jpg', 900, 60_000)
    const outScope = write('screenshots', 'other.jpg', 900, 1_000)
    seedShot(inScope, 'api.target.com')
    seedShot(outScope, 'evil.example')
    sweepArtifactStore(
      'screenshot',
      { retention: { screenshots: { maxBytes: 1000 } }, scope: { targets: ['*.target.com'] } },
      OPTS
    )
    expect(fs.existsSync(inScope)).toBe(true)
    expect(fs.existsSync(outScope)).toBe(false)
  })

  it('reports a shortfall and keeps pinned files when the scope set alone is over budget', () => {
    const p1 = write('casts', 'p1.cast', 800); const p2 = write('casts', 'p2.cast', 800)
    seedCast(p1, '10.10.11.24'); seedCast(p2, '10.10.11.24')
    const cold = write('casts', 'cold.cast', 400, 60_000); seedCast(cold, null)
    const r = sweepArtifactStore(
      'cast',
      { retention: { casts: { maxBytes: 1000 } }, scope: { targets: ['10.10.11.24'] } },
      OPTS
    )
    expect(fs.existsSync(p1)).toBe(true)
    expect(fs.existsSync(p2)).toBe(true)
    expect(fs.existsSync(cold)).toBe(false)
    expect(r.shortfallBytes).toBe(600)  // 1600 pinned − 1000 budget
  })

  it('writes a cast_evicted / screenshot_evicted audit so shrinking evidence is on record', () => {
    const c = write('casts', 'a.cast', 2000, 60_000); seedCast(c, null)
    sweepArtifactStore('cast', { retention: { casts: { maxBytes: 500 } } }, OPTS)
    const castAudit = queryEvents({ limit: 100 })
      .filter((e) => e.agentType === 'system' && e.data?.subtype === 'cast_evicted')
    expect(castAudit.length).toBe(1)
    expect(castAudit[0].data.count).toBe(1)
    expect(castAudit[0].data.freed_bytes).toBe(2000)

    const s = write('screenshots', 'a.jpg', 2000, 60_000); seedShot(s, null)
    sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 500 } } }, OPTS)
    const shotAudit = queryEvents({ limit: 100 })
      .filter((e) => e.agentType === 'system' && e.data?.subtype === 'screenshot_evicted')
    expect(shotAudit.length).toBe(1)
    expect(shotAudit[0].data.count).toBe(1)
  })

  it('leaves the event and its attestation intact after eviction', () => {
    // The whole safety argument: the file goes, the event stays, so the chain
    // still proves what the recording was.
    const c = write('casts', 'a.cast', 2000, 60_000); seedCast(c, null)
    sweepArtifactStore('cast', { retention: { casts: { maxBytes: 500 } } }, OPTS)
    expect(fs.existsSync(c)).toBe(false)
    const ev = queryEvents({ limit: 100 }).find(
      (e) => e.agentType === 'shell' && e.data?.subtype === 'session_end'
    )
    expect(ev).toBeTruthy()
    expect(ev?.data.castSha256).toBe('c'.repeat(64))  // attestation survives
  })

  it('is a no-op without an operator id — every event needs attribution', () => {
    const c = write('casts', 'a.cast', 2000, 60_000); seedCast(c, null)
    const r = sweepArtifactStore('cast', { retention: { casts: { maxBytes: 500 } } }, { engagementId: 'e', operatorId: '' })
    expect(r.evicted).toBe(0)
    expect(fs.existsSync(c)).toBe(true)
  })

  it('tolerates a missing directory', () => {
    expect(() => sweepArtifactStore('cast', { retention: { casts: { maxBytes: 1 } } }, OPTS)).not.toThrow()
    expect(() => sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 1 } } }, OPTS)).not.toThrow()
  })

  it('takes an evicted recording out of the search index too', async () => {
    // Same "an index that outlives its file is a lie" rule the age-based sweep
    // follows — eviction must not leave the transcript searchable after the
    // .cast is gone.
    const castsDir = path.join(dir, 'casts')
    fs.mkdirSync(castsDir, { recursive: true })
    const cast = path.join(castsDir, 'old.cast')
    fs.writeFileSync(
      cast,
      JSON.stringify({ version: 2, width: 80, height: 24, timestamp: 1_700_000_000 }) + '\n' +
      JSON.stringify([0.1, 'o', 'EVICTION-CANARY-9317\r\n']) + '\n'
    )
    await castIndex.indexCast(cast, dir)
    expect(castIndex.searchCasts('EVICTION-CANARY-9317', 10, dir).length).toBe(1)
    // Age it so it is the coldest, and seed an out-of-scope ref so nothing pins it.
    fs.utimesSync(cast, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    seedCast(cast, null)

    const r = sweepArtifactStore('cast', { retention: { casts: { maxBytes: 1 } } }, OPTS)
    expect(r.evicted).toBe(1)
    expect(fs.existsSync(cast)).toBe(false)
    expect(castIndex.searchCasts('EVICTION-CANARY-9317', 10, dir).length).toBe(0)
  })
  // Owner ruling 2026-12-25 §3, lead decision on #319: periodic screenshots
  // never push out deliverable ones. Under the cap the periodic frames go
  // first, oldest first, and only then the existing coldest-first order. A
  // periodic frame is not pinned by its target either: it leaves an export
  // only when picked, so scope does not make it evidence.
  it('evicts periodic screenshots before a manual one with no target, even an older manual one', () => {
    const MIN = 60_000
    const manual = write('screenshots', '2026-12-25T10-07-00-000Z_manual.jpg', 1000, 100 * MIN)
    seedShot(manual, null)
    const periodicShot = (name: string, age: number, target: string | null = null): void => {
      const p = write('screenshots', name, 1000, age)
      insertEvent('screenshot', { trigger: 'periodic', filePath: p, filename: name, sha256: 's'.repeat(64) }, { ...OPTS, targetId: target ?? undefined })
    }
    // The cap is full: four periodic frames and the manual one.
    periodicShot('2026-12-25T10-12-00-000Z_periodic.jpg', 90 * MIN, 'in.example')
    periodicShot('2026-12-25T10-13-00-000Z_periodic.jpg', 80 * MIN)
    periodicShot('2026-12-25T10-14-00-000Z_periodic.jpg', 70 * MIN)
    periodicShot('2026-12-25T10-15-00-000Z_periodic.jpg', 60 * MIN)
    const cfg = { retention: { screenshots: { maxBytes: 5000 } }, scope: { targets: ['in.example'] } }
    expect(sweepArtifactStore('screenshot', cfg, OPTS).evicted).toBe(0)
    // Two more periodic frames.
    periodicShot('2026-12-25T10-16-00-000Z_periodic.jpg', 2 * MIN)
    periodicShot('2026-12-25T10-17-00-000Z_periodic-2.jpg', 1 * MIN)
    const r = sweepArtifactStore('screenshot', cfg, OPTS)
    expect(r.evicted).toBe(2)
    const left = fs.readdirSync(path.join(dir, 'screenshots')).sort()
    expect(left).toContain('2026-12-25T10-07-00-000Z_manual.jpg')
    expect(left).toEqual(['2026-12-25T10-07-00-000Z_manual.jpg', '2026-12-25T10-14-00-000Z_periodic.jpg', '2026-12-25T10-15-00-000Z_periodic.jpg', '2026-12-25T10-16-00-000Z_periodic.jpg', '2026-12-25T10-17-00-000Z_periodic-2.jpg'])
  })

  // Owner ruling on #319: old automatic shots (command, idle) go first too.
  // C3.4, lead decision: the unpicked periodic frames have their own budget
  // (1 GiB by default), oldest first. Nothing else is a candidate in it.
  it('keeps unpicked periodic frames under their own budget, touching no other screenshot', () => {
    const MIN = 60_000
    const manual = write('screenshots', '2026-12-25T10-07-00-000Z_manual.jpg', 1000, 100 * MIN)
    seedShot(manual, null)
    const command = write('screenshots', '2026-12-25T10-08-00-000Z_command.jpg', 1000, 99 * MIN)
    insertEvent('screenshot', { trigger: 'command', filePath: command, filename: path.basename(command), sha256: 'c'.repeat(64) }, OPTS)
    const periodicShot = (name: string, age: number): void => {
      const p = write('screenshots', name, 1000, age)
      insertEvent('screenshot', { trigger: 'periodic', filePath: p, filename: name, sha256: 's'.repeat(64) }, OPTS)
    }
    periodicShot('2026-12-25T10-12-00-000Z_periodic.jpg', 90 * MIN)
    periodicShot('2026-12-25T10-13-00-000Z_periodic.jpg', 80 * MIN)
    periodicShot('2026-12-25T10-14-00-000Z_periodic.jpg', 70 * MIN)
    periodicShot('2026-12-25T10-15-00-000Z_periodic-2.jpg', 60 * MIN)
    // The store itself is unbounded (the default); the periodic budget holds 2 frames.
    const r = sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 0 } }, periodicMaxBytes: 2000 }, OPTS)
    expect(r).toEqual({ evicted: 2, freedBytes: 2000, shortfallBytes: 0 })
    expect(fs.readdirSync(path.join(dir, 'screenshots')).sort()).toEqual([
      '2026-12-25T10-07-00-000Z_manual.jpg', '2026-12-25T10-08-00-000Z_command.jpg',
      '2026-12-25T10-14-00-000Z_periodic.jpg', '2026-12-25T10-15-00-000Z_periodic-2.jpg'
    ])
    const audit = queryEvents({ limit: 100 }).filter((e) => e.agentType === 'system' && e.data?.subtype === 'screenshot_evicted')
    expect(audit).toHaveLength(1)
    expect(audit[0].data).toMatchObject({ budget: 'periodic', count: 2, budget_bytes: 2000, freed_bytes: 2000 })
    // Under the budget now: nothing more goes.
    expect(sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 0 } }, periodicMaxBytes: 2000 }, OPTS).evicted).toBe(0)
  })

  it('then applies the store cap to what is left, and a 0 periodic budget is unbounded', () => {
    const MIN = 60_000
    const manual = write('screenshots', '2026-12-25T10-07-00-000Z_manual.jpg', 1000, 100 * MIN)
    seedShot(manual, null)
    for (const [name, age] of [['2026-12-25T10-12-00-000Z_periodic.jpg', 90], ['2026-12-25T10-13-00-000Z_periodic.jpg', 80], ['2026-12-25T10-14-00-000Z_periodic.jpg', 70]] as const) {
      const p = write('screenshots', name, 1000, age * MIN)
      insertEvent('screenshot', { trigger: 'periodic', filePath: p, filename: name, sha256: 's'.repeat(64) }, OPTS)
    }
    expect(sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 0 } }, periodicMaxBytes: 0 }, OPTS).evicted).toBe(0)
    // Periodic budget 2 frames, then a store cap of 2 files over the 3 left.
    const r = sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 2000 } }, periodicMaxBytes: 2000 }, OPTS)
    expect(r.evicted).toBe(2)
    expect(fs.readdirSync(path.join(dir, 'screenshots')).sort()).toEqual(['2026-12-25T10-07-00-000Z_manual.jpg', '2026-12-25T10-14-00-000Z_periodic.jpg'])
  })

  // Review of #440, low 2: the project-open sweep passes the whole config, with
  // no periodicMaxBytes; the budget is read from screenshot.periodic there.
  it('applies the periodic budget at project open, from the whole config', () => {
    const MIN = 60_000
    for (const [name, age] of [['2026-12-25T10-12-00-000Z_periodic.jpg', 90], ['2026-12-25T10-13-00-000Z_periodic.jpg', 80], ['2026-12-25T10-14-00-000Z_periodic.jpg', 70]] as const) {
      const p = write('screenshots', name, 1000, age * MIN)
      insertEvent('screenshot', { trigger: 'periodic', filePath: p, filename: name, sha256: 's'.repeat(64) }, OPTS)
    }
    const r = sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 0 } }, screenshot: { periodic: { maxBytes: 2000 } } }, OPTS)
    expect(r.evicted).toBe(1)
    expect(fs.readdirSync(path.join(dir, 'screenshots')).sort()).toEqual(['2026-12-25T10-13-00-000Z_periodic.jpg', '2026-12-25T10-14-00-000Z_periodic.jpg'])
  })

  // Review of #440, low 1: a value that is not a usable size is the default,
  // never unbounded.
  it('reads a negative, NaN, infinite or non-number budget as the 1 GiB default', () => {
    for (const v of [-1, -Infinity, Infinity, Number.NaN, '5', null, undefined]) expect(periodicBudgetBytes(v), String(v)).toBe(PERIODIC_DEFAULT_MAX_BYTES)
    expect(periodicBudgetBytes(0)).toBe(0)
    expect(periodicBudgetBytes(2000)).toBe(2000)
  })

  it('evicts unpicked command and idle shots before a manual one with no target', () => {
    const MIN = 60_000
    const manual = write('screenshots', '2026-12-25T10-07-00-000Z_manual.jpg', 1000, 100 * MIN)
    seedShot(manual, null)
    const auto = (name: string, trigger: string, age: number): void => {
      const p = write('screenshots', name, 1000, age)
      insertEvent('screenshot', { trigger, filePath: p, filename: name, sha256: 's'.repeat(64) }, OPTS)
    }
    auto('2026-12-25T10-19-00-000Z_command.jpg', 'command', 90 * MIN)
    auto('2026-12-25T10-20-00-000Z_idle.jpg', 'idle', 80 * MIN)
    auto('2026-12-25T10-21-00-000Z_command-2.jpg', 'command', 70 * MIN)
    auto('2026-12-25T10-22-00-000Z_periodic.jpg', 'periodic', 60 * MIN)
    auto('2026-12-25T10-23-00-000Z_periodic.jpg', 'periodic', 1 * MIN)
    auto('2026-12-25T10-24-00-000Z_periodic.jpg', 'periodic', 1 * MIN)
    const r = sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 5000 } } }, OPTS)
    expect(r.evicted).toBe(2)
    const left = fs.readdirSync(path.join(dir, 'screenshots')).sort()
    expect(left).toEqual(['2026-12-25T10-07-00-000Z_manual.jpg', '2026-12-25T10-21-00-000Z_command-2.jpg', '2026-12-25T10-22-00-000Z_periodic.jpg', '2026-12-25T10-23-00-000Z_periodic.jpg', '2026-12-25T10-24-00-000Z_periodic.jpg'])
  })

  // Security review of 0656674f (low 1): a frame that is only pinned in the
  // evidence basket is picked too, and is not evicted first.
  it('keeps a pinned-only periodic frame while an unpinned one is evicted', async () => {
    const { setPinned } = await import('../src/core/db/event-pins')
    const MIN = 60_000
    const periodicShot = (name: string, age: number): string => {
      const p = write('screenshots', name, 1000, age)
      return insertEvent('screenshot', { trigger: 'periodic', filePath: p, filename: name, sha256: 's'.repeat(64) }, OPTS).id
    }
    const manual = write('screenshots', '2026-12-25T09-00-00-000Z_manual.jpg', 1000, 100 * MIN)
    seedShot(manual, null)
    const pinnedId = periodicShot('2026-12-25T09-01-00-000Z_periodic.jpg', 95 * MIN)
    periodicShot('2026-12-25T09-02-00-000Z_periodic.jpg', 90 * MIN)
    periodicShot('2026-12-25T09-03-00-000Z_periodic.jpg', 2 * MIN)
    expect(setPinned([pinnedId], true)).toMatchObject({ ok: true })
    const r = sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 3000 } } }, OPTS)
    expect(r.evicted).toBe(1)
    expect(fs.readdirSync(path.join(dir, 'screenshots')).sort()).toEqual([
      '2026-12-25T09-00-00-000Z_manual.jpg', '2026-12-25T09-01-00-000Z_periodic.jpg', '2026-12-25T09-03-00-000Z_periodic.jpg'
    ])
  })

  // Lead decision on #319: a periodic frame the operator picked (a deliver
  // mark with reason pick naming its id, as delivery:setExcluded writes) is
  // deliverable evidence, ordered like a manual shot.
  it('keeps a picked periodic frame while unpicked ones are evicted', async () => {
    const { writeDeliveryMark } = await import('../src/core/delivery/marks')
    const MIN = 60_000
    const periodicShot = (name: string, age: number): string => {
      const p = write('screenshots', name, 1000, age)
      return insertEvent('screenshot', { trigger: 'periodic', filePath: p, filename: name, sha256: 's'.repeat(64) }, OPTS).id
    }
    const manual = write('screenshots', '2026-12-25T10-07-00-000Z_manual.jpg', 1000, 100 * MIN)
    seedShot(manual, null)
    const pickedId = periodicShot('2026-12-25T10-12-00-000Z_periodic.jpg', 95 * MIN)
    periodicShot('2026-12-25T10-13-00-000Z_periodic.jpg', 80 * MIN)
    periodicShot('2026-12-25T10-14-00-000Z_periodic.jpg', 70 * MIN)
    periodicShot('2026-12-25T10-15-00-000Z_periodic.jpg', 60 * MIN)
    writeDeliveryMark({ decision: 'deliver', reason: 'pick', selector: { t: 'ids', ids: [pickedId] } }, OPTS)
    periodicShot('2026-12-25T10-16-00-000Z_periodic.jpg', 2 * MIN)
    periodicShot('2026-12-25T10-18-00-000Z_periodic.jpg', 1 * MIN)
    const r = sweepArtifactStore('screenshot', { retention: { screenshots: { maxBytes: 5000 } } }, OPTS)
    expect(r.evicted).toBe(2)
    const left = fs.readdirSync(path.join(dir, 'screenshots')).sort()
    expect(left).toEqual(['2026-12-25T10-07-00-000Z_manual.jpg', '2026-12-25T10-12-00-000Z_periodic.jpg', '2026-12-25T10-15-00-000Z_periodic.jpg', '2026-12-25T10-16-00-000Z_periodic.jpg', '2026-12-25T10-18-00-000Z_periodic.jpg'])
  })
})
