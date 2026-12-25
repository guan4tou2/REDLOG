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
