import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'

// A4: the storage breakdown and the operator's large-sidecar cleanup. The
// cleanup must keep every event (so the timeline and the chain stay), keep
// files an in-scope event points at, never touch a recording whose session
// has not ended or a file written in the last minute, and stay inside what the
// page showed (`upTo`).

let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let insertEvent: typeof import('../src/core/db/events').insertEvent
let queryEvents: typeof import('../src/core/db/events').queryEvents
let retention: typeof import('../src/core/retention')
let castIndex: typeof import('../src/core/cast-index')

let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const d = await import('../src/core/db/index')
  const e = await import('../src/core/db/events')
  initDB = d.initDB; closeDB = d.closeDB
  insertEvent = e.insertEvent; queryEvents = e.queryEvents
  retention = await import('../src/core/retention')
  castIndex = await import('../src/core/cast-index')
  dbAvailable = true
}

const describeDB = dbAvailable ? describe : describe.skip
const OPTS = { engagementId: 'eng', operatorId: 'op' }
const MB = 1024 * 1024
const HOUR = 3_600_000
let dir: string

/** A sparse file of `size` bytes, last written `ageMs` ago. */
function write(sub: string, name: string, size: number, ageMs = HOUR): string {
  const d = path.join(dir, sub)
  fs.mkdirSync(d, { recursive: true })
  const full = path.join(d, name)
  fs.writeFileSync(full, '')
  fs.truncateSync(full, size)
  const t = new Date(Date.now() - ageMs); fs.utimesSync(full, t, t)
  return full
}
const shot = (filePath: string, target: string | null): void => {
  insertEvent('screenshot', { filePath, filename: path.basename(filePath), sha256: 's'.repeat(64) }, { ...OPTS, targetId: target ?? undefined })
}
const castEnd = (castPath: string, target: string | null): void => {
  insertEvent('shell', { subtype: 'session_end', castPath, castSha256: 'c'.repeat(64) }, { ...OPTS, targetId: target ?? undefined })
}

describeDB('storage breakdown and large-file cleanup', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-storage-'))
    initDB(dir)
  })
  afterEach(() => {
    castIndex.closeCastIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('sizes each store and counts only large, unpinned, settled files as removable', () => {
    shot(write('screenshots', 'out.png', 12 * MB), 'other.example')
    shot(write('screenshots', 'in.png', 12 * MB), 'app.example')
    shot(write('screenshots', 'small.png', 1 * MB), 'other.example')
    shot(write('screenshots', 'fresh.png', 12 * MB, 1000), 'other.example')
    write('http-bodies', 'b.body', 20 * MB)
    castEnd(write('casts', 'ended.cast', 15 * MB), 'other.example')
    write('casts', 'live.cast', 15 * MB)

    const u = retention.storageBreakdown(['app.example'])!
    expect(u.database).toBeGreaterThan(0)
    expect(u.screenshots).toBe(37 * MB)
    expect(u.httpBodies).toBe(20 * MB)
    expect(u.casts).toBe(30 * MB)
    // out.png, b.body and ended.cast. Not in.png (in scope), small.png,
    // fresh.png (just written) or live.cast (no session_end).
    expect(u.large).toMatchObject({ count: 3, bytes: 47 * MB })
    expect(u.scoped).toBe(true)
  })

  it('removes those files, keeps every event, and records one summary per store', () => {
    shot(write('screenshots', 'out.png', 12 * MB), 'other.example')
    shot(write('screenshots', 'in.png', 12 * MB), 'app.example')
    castEnd(write('casts', 'ended.cast', 15 * MB), 'other.example')
    write('casts', 'live.cast', 15 * MB)
    const before = queryEvents({ limit: 1000 }).length
    const { newestAt } = retention.storageBreakdown(['app.example'])!.large

    const r = retention.cleanLargeSidecars(['app.example'], newestAt, OPTS)
    expect(r).toEqual({ removed: 2, freedBytes: 27 * MB, failed: 0 })
    expect(fs.existsSync(path.join(dir, 'screenshots', 'out.png'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'casts', 'ended.cast'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'screenshots', 'in.png'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'casts', 'live.cast'))).toBe(true)

    const events = queryEvents({ limit: 1000 })
    // Every earlier event is still there; two summaries were added.
    expect(events.length).toBe(before + 2)
    const summaries = events.filter((e) => e.data.reason === 'operator_large_cleanup')
    expect(summaries.map((e) => e.data.subtype).sort()).toEqual(['cast_evicted', 'screenshot_evicted'])
  })

  it('leaves a file written after what the page showed', () => {
    shot(write('screenshots', 'old.png', 12 * MB, 2 * HOUR), null)
    const shown = retention.storageBreakdown([])!.large
    shot(write('screenshots', 'newer.png', 12 * MB, HOUR), null)
    expect(retention.cleanLargeSidecars([], shown.newestAt, OPTS).removed).toBe(1)
    expect(fs.existsSync(path.join(dir, 'screenshots', 'newer.png'))).toBe(true)
  })

  it('says when there is no scope, because then nothing is pinned', () => {
    shot(write('screenshots', 'any.png', 12 * MB), 'app.example')
    const u = retention.storageBreakdown([])!
    expect(u.scoped).toBe(false)
    expect(u.large.count).toBe(1)
  })
})
