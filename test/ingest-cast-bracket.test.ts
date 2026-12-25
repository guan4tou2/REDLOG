import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { CastTimeIndex } from '../src/main/cast-time-index'
import { LEGACY_API, LEGACY_HANDOFF } from '../src/core/ingest/stamp'

// A built-in terminal command's output is the cast between its own start and
// end, wherever its events arrive (#94). PowerShell sends start and end
// together after the command ran; a spooled WSL event arrives a minute late.
// Both used to record 0 bytes, because both ends were read at arrival.

let dbMod: typeof import('../src/core/db/index')
let ingestMod: typeof import('../src/core/ingest')
let ops: typeof import('../src/core/db/operators')
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  dbMod = await import('../src/core/db/index')
  ingestMod = await import('../src/core/ingest')
  ops = await import('../src/core/db/operators')
  dbAvailable = true
}
const describeDB = dbAvailable ? describe : describe.skip

describeDB('ingest brackets built-in terminal output by the command\'s own times', () => {
  let dir = ''
  let op = ''
  // A pane whose cast grows as the test says, answering like getCastPosition.
  let size = 0
  let index: CastTimeIndex
  const write = (atMs: number, bytes: number): void => { index.record(atMs, size, size + bytes); size += bytes }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cast-bracket-'))
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-cast')
    op = ops.ensurePrimaryOperator('op-primary', 'Primary', ops.generateToken()).id
    size = 100
    index = new CastTimeIndex(0, size)
    ingestMod.configureIngest({
      castProbe: (_id, at) => {
        if (!at) return { castPath: '/cast/T1.cast', offset: size, truncated: false }
        const offset = index.offsetAt(at.ms, at.edge)
        return offset === null ? null : { castPath: '/cast/T1.cast', offset, truncated: false }
      }
    })
  })
  afterEach(() => {
    ingestMod._resetIngest()
    try { dbMod.closeDB() } catch { /* */ }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const send = (subtype: 'command_start' | 'command_end', sourceTimestamp: number, extra: Record<string, unknown> = {}) =>
    ingestMod.ingest({ agentType: 'shell', operatorId: op, engagementId: 'eng-cast', data: {
      subtype, terminalId: 'T1', source: 'builtin-terminal', command: 'Write-Output ok', source_timestamp: sourceTimestamp, ...extra
    } })

  it('keeps the output of a command whose start and end arrive together after it ran (PowerShell)', () => {
    const now = Date.now()
    write(now - 900, 20)          // the typed command line
    write(now - 500, 4)           // "ok\r\n"
    // Both events arrive now, before the next prompt is drawn.
    send('command_start', now - 600)
    const end = send('command_end', now - 400, { exit_code: 0 })
    expect(end.event?.data.io).toMatchObject({ off: 120, len: 4 })
  })

  it('keeps the output of a command whose events arrive a minute late (spooled WSL)', () => {
    const t = Date.now() - 60_000
    write(t - 300, 20)            // the typed command line
    write(t + 100, 14)            // its output
    write(t + 2_000, 30)          // the next prompt, after the hook gave up reaching RedLog
    write(t + 5_000, 50)          // later commands
    send('command_start', t)
    const end = send('command_end', t + 200, { exit_code: 0 })
    expect(end.event?.data.io).toMatchObject({ off: 120, len: 14 })
  })

  it('reads the end at arrival when it arrived as the command finished (bash)', () => {
    const now = Date.now()
    send('command_start', now - 50)
    write(now - 40, 7)
    // Output the PTY delivered after the shell's end time is still the command's.
    write(now - 5, 3)
    const end = send('command_end', now - 20, { exit_code: 0 })
    expect(end.event?.data.io).toMatchObject({ off: 100, len: 10 })
  })

  // The shell outbox (#25) delivers command_start after the command has run:
  // by arrival the output and the next prompt are already in the cast, so
  // only the start's own time can place the range. CI caught a range that
  // held the next prompt and none of the echo (e2e/command-io.spec.ts).
  describe('a start that arrives after its output (shell outbox)', () => {
    it('keeps an output frame recorded in the same millisecond as the start', () => {
      const t = Date.now() - 100
      write(t - 30, 20)             // the typed command line
      write(t, 25)                  // the echo's output, the same ms as the start
      write(t + 15, 30)             // the next prompt
      send('command_start', t)
      const end = send('command_end', t + 10, { exit_code: 0 })
      const io = end.event?.data.io as { off: number; len: number }
      expect(io.off).toBe(120)
      expect(io.off + io.len).toBeGreaterThanOrEqual(145)
    })

    it('keeps an output frame recorded a millisecond before the start (the two clocks are read apart)', () => {
      const t = Date.now() - 100
      write(t - 30, 20)
      write(t - 1, 25)
      write(t + 15, 30)
      send('command_start', t)
      const end = send('command_end', t + 10, { exit_code: 0 })
      const io = end.event?.data.io as { off: number; len: number }
      expect(io.off).toBeLessThanOrEqual(120)
      expect(io.off + io.len).toBeGreaterThanOrEqual(145)
    })

    it('keeps an output frame that shares a window with the typed line', () => {
      const t = Date.now() - 100
      write(t - 5, 20)              // typed line, then output 3 ms after the start:
      write(t + 3, 25)              // one window (coalesceMs 10)
      write(t + 40, 30)
      send('command_start', t)
      const end = send('command_end', t + 20, { exit_code: 0 })
      const io = end.event?.data.io as { off: number; len: number }
      expect(io.off).toBeLessThanOrEqual(120)
      expect(io.off + io.len).toBeGreaterThanOrEqual(145)
    })
  })

  // No byte belongs to two commands (#25 review): replay checks delivery only
  // for the command asked for, so an overlap would show a withheld command's
  // bytes inside a delivered one.
  describe('ranges on one terminal never overlap', () => {
    type Range = { off: number; len: number }
    const run = (id: string, startAt: number, endAt: number): Range | undefined => {
      send('command_start', startAt, { command_id: id, command: `cmd ${id}` })
      const end = send('command_end', endAt, { command_id: id, command: `cmd ${id}`, exit_code: 0 })
      return end.event?.data.io as Range | undefined
    }
    const disjoint = (ranges: Range[]): void => {
      const sorted = [...ranges].sort((x, y) => x.off - y.off)
      for (let i = 1; i < sorted.length; i++) {
        expect(sorted[i].off, JSON.stringify(sorted)).toBeGreaterThanOrEqual(sorted[i - 1].off + sorted[i - 1].len)
      }
    }

    it('two commands within 10 ms of each other', () => {
      const t = Date.now() - 100
      write(t - 30, 20)            // A typed
      write(t - 20, 5)             // A's output
      const a = run('A', t - 21, t - 19)!
      write(t - 15, 6)             // B's output, 6 ms after A's
      const b = run('B', t - 16, t - 14)!
      disjoint([a, b])
      expect(b.off + b.len).toBe(131)
    })

    it('a late end read past its own time does not take the next command\'s start', () => {
      const t = Date.now() - 60_000
      write(t - 300, 20)           // A typed
      write(t + 10, 5)             // A's output
      write(t + 100, 8)            // B's output, inside A's END_SETTLE_MS
      // B's start arrives before A's late end (spooled A, live B).
      send('command_start', t, { command_id: 'A', command: 'cmd A' })
      send('command_start', t + 90, { command_id: 'B', command: 'cmd B' })
      const a = send('command_end', t + 20, { command_id: 'A', command: 'cmd A', exit_code: 0 }).event?.data.io as Range
      const b = send('command_end', t + 120, { command_id: 'B', command: 'cmd B', exit_code: 0 }).event?.data.io as Range
      expect(a).toMatchObject({ off: 120, len: 5 })
      expect(b).toMatchObject({ off: 125, len: 8 })
      disjoint([a, b])
    })

    it('an end whose start never arrived does not take another command\'s start', () => {
      const t = Date.now() - 100
      write(t - 50, 20)
      send('command_start', t - 40, { command_id: 'Y', command: 'cmd Y' })
      write(t - 30, 7)             // Y's output
      const x = send('command_end', t - 20, { command_id: 'X', command: 'cmd X', exit_code: 0 }).event?.data.io as Range & { unbracketed?: boolean }
      expect(x).toMatchObject({ unbracketed: true })
      expect(x.off).toBeUndefined()
      const y = send('command_end', t - 10, { command_id: 'Y', command: 'cmd Y', exit_code: 0 }).event?.data.io as Range
      expect(y).toMatchObject({ off: 120, len: 7 })
    })

    it('an end whose start was evicted stays unbracketed', () => {
      const t = Date.now() - 1_000
      write(t - 500, 20)
      send('command_start', t - 400, { command_id: 'OLD', command: 'cmd OLD' })
      for (let k = 0; k < 32; k++) send('command_start', t - 300 + k, { command_id: `F${k}`, command: `cmd F${k}` })
      write(t - 100, 9)
      const old = send('command_end', t - 50, { command_id: 'OLD', command: 'cmd OLD', exit_code: 0 }).event?.data.io as Range & { unbracketed?: boolean }
      expect(old).toMatchObject({ unbracketed: true })
      const last = send('command_end', t - 40, { command_id: 'F31', command: 'cmd F31', exit_code: 0 }).event?.data.io as Range
      expect(last.off).toBe(120)
    })

    it('a forged old source_timestamp cannot reach back into an earlier command', () => {
      const t = Date.now() - 100
      write(t - 50, 20)
      write(t - 40, 5)
      const a = run('A', t - 45, t - 35)!
      write(t - 10, 9)
      const forged = run('F', t - 60, t)!     // a start claiming to be older than A
      disjoint([a, forged])
      expect(forged.off).toBeGreaterThanOrEqual(a.off + a.len)
    })

    // #328 M1: a session row resets the floor with the pane's starts. One sent
    // through the API or the spool must not, or an old start reaches back again.
    for (const [door, entrance] of [['the API', LEGACY_API], ['the spool', LEGACY_HANDOFF]] as const) {
      for (const subtype of ['session_start', 'session_end'] as const) {
        it(`a ${subtype} through ${door} does not clear the floor`, () => {
          const t = Date.now() - 100
          write(t - 50, 20)
          write(t - 40, 5)
          const a = run('A', t - 45, t - 35)!
          ingestMod.ingest({ agentType: 'shell', operatorId: op, engagementId: 'eng-cast', entrance, data: {
            subtype, terminalId: 'T1', source: 'builtin-terminal', source_timestamp: t - 30
          } })
          write(t - 10, 9)
          const forged = run('F', t - 60, t)!
          expect(forged.off).toBeGreaterThanOrEqual(a.off + a.len)
        })
      }
    }
  })

  it('falls back to arrival when the start carries no usable time', () => {
    const now = Date.now()
    write(now - 10, 5)
    send('command_start', -1)
    write(now - 5, 8)
    const end = send('command_end', now, { exit_code: 0 })
    expect(end.event?.data.io).toMatchObject({ off: 105, len: 8 })
  })

  // #328: a session row resets the pane's bracket state. Only the built-in
  // terminal itself writes those, in-process; one sent through the API or the
  // spool with the pane's id must not clear a command's start.
  for (const [door, entrance] of [['the API', LEGACY_API], ['the spool', LEGACY_HANDOFF]] as const) {
    for (const subtype of ['session_start', 'session_end'] as const) {
      it(`keeps a command's start when a ${subtype} for the pane arrives through ${door}`, () => {
        const now = Date.now()
        send('command_start', now)
        write(now + 1, 12)
        ingestMod.ingest({ agentType: 'shell', operatorId: op, engagementId: 'eng-cast', entrance, data: {
          subtype, terminalId: 'T1', source: 'builtin-terminal', source_timestamp: now + 2
        } })
        const end = send('command_end', now + 3, { exit_code: 0 })
        expect(end.event?.data.io).toMatchObject({ off: 100, len: 12 })
      })
    }
  }

  it('lets the terminal\'s own session_end end the pane\'s open command', () => {
    const now = Date.now()
    send('command_start', now)
    write(now + 1, 12)
    ingestMod.ingest({ agentType: 'shell', operatorId: op, engagementId: 'eng-cast', data: {
      subtype: 'session_end', terminalId: 'T1', source: 'builtin-terminal', source_timestamp: now + 2
    } })
    const end = send('command_end', now + 3, { exit_code: 0 })
    expect(end.event?.data.io).toMatchObject({ unbracketed: true })
  })
})
