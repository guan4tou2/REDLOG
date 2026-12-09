import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { ingestEvent, _resetIngest } from '../src/core/ingest'
import { eventBus } from '../src/core/event-bus'
import { ensurePrimaryOperator, generateToken } from '../src/core/db/operators'
import { verifyChainFullAsync } from '../src/core/chain-anchor'
import { watchExternalCommands, APP_INFERRED_SOURCE, type ExternalCommandWatch } from '../src/core/interrupted-commands'
import { interruptedFold } from '../src/core/export-plan'
import { buildCommandIntervals } from '../src/renderer/src/lib/timelineIntervals'
import type { RedLogEvent } from '../src/core/db/events'

// #857: a command typed in the operator's own terminal whose shell is gone and
// whose result never arrived gets a boundary row the app writes and marks.

const who = { engagementId: 'eng', operatorId: 'operator' }
let root: string
let spool: string
let dead: Set<number>
let watches: ExternalCommandWatch[]
const isAlive = (pid: number): boolean => !dead.has(pid)

function watch(): ExternalCommandWatch {
  const w = watchExternalCommands({ identity: who, spoolDirectory: spool, isAlive })
  watches.push(w)
  return w
}
function start(id: string, extra: Record<string, unknown> = {}): RedLogEvent {
  return ingestEvent('shell', { subtype: 'command_start', source: 'auto-relay', terminalId: 'tty1', command_id: id, command: `sleep ${id}`, shell: 'zsh', pid: 4242, ...extra }, who)!
}
function end(id: string): RedLogEvent {
  return ingestEvent('shell', { subtype: 'command_end', source: 'auto-relay', terminalId: 'tty1', command_id: id, command: `sleep ${id}`, shell: 'zsh', pid: 4242, exit_code: 0, duration_sec: 3 }, who)!
}
function rows(): RedLogEvent[] {
  return (getDB().prepare('SELECT id, agent_type, timestamp, engagement_id, session_id, data FROM events ORDER BY rowid').all() as Array<{ id: string; agent_type: string; timestamp: number; engagement_id: string; session_id: string; data: string }>)
    .map(r => ({ id: r.id, agentType: r.agent_type, timestamp: r.timestamp, engagementId: r.engagement_id, sessionId: r.session_id, data: JSON.parse(r.data) }) as unknown as RedLogEvent)
}
const boundaries = (): RedLogEvent[] => rows().filter(r => r.data.subtype === 'command_boundary')
const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-interrupted-'))
  spool = path.join(root, 'pending')
  fs.mkdirSync(spool)
  dead = new Set()
  watches = []
  eventBus.resume('ui')
  _resetIngest()
  initDB(path.join(root, 'project'))
  ensurePrimaryOperator('operator', 'Operator', generateToken())
})
afterEach(() => {
  for (const w of watches) w.stop()
  closeDB(); _resetIngest(); fs.rmSync(root, { recursive: true, force: true })
})

describe('a command left open by an earlier run (the app was gone)', () => {
  it('gets one boundary, naming its start, marked as the app, with no exit code', () => {
    const s = start('a')
    dead.add(4242)
    const w = watch()
    expect(w.sweep()).toBe(1)
    const [b] = boundaries()
    expect(b.data).toMatchObject({
      subtype: 'command_boundary', source: APP_INFERRED_SOURCE, reason: 'shell-exited',
      terminalId: 'tty1', command_id: 'a', _causes: [s.id]
    })
    expect(b.data).not.toHaveProperty('exit_code')
    expect(b.data).not.toHaveProperty('exitCode')
  })

  it('writes one however many times it runs, and from a second watch of the same record', () => {
    start('a')
    dead.add(4242)
    const w = watch()
    expect(w.sweep()).toBe(1)
    expect(w.sweep()).toBe(0)
    expect(watch().sweep()).toBe(0)
    expect(boundaries()).toHaveLength(1)
  })

  it('writes none for a command that has an end, or that the hook already closed', () => {
    start('a'); end('a')
    start('b')
    ingestEvent('shell', { subtype: 'command_boundary', source: 'auto-relay', terminalId: 'tty1', command_id: 'b', reason: 'shell-exited' }, who)
    dead.add(4242)
    expect(watch().sweep()).toBe(0)
    expect(boundaries()).toHaveLength(1)
    expect(boundaries()[0].data.source).toBe('auto-relay')
  })

  it('waits while the shell is alive, and writes once it is gone', () => {
    start('a')
    const w = watch()
    expect(w.sweep()).toBe(0)
    dead.add(4242)
    expect(w.sweep()).toBe(1)
  })

  it('does not decide for a command the built-in terminal records, a WSL pid, or a start with no pid', () => {
    start('a', { source: 'builtin-terminal' })
    start('b', { wsl_distro: 'Ubuntu' })
    start('c', { pid: undefined })
    dead.add(4242)
    expect(watch().sweep()).toBe(0)
    expect(boundaries()).toHaveLength(0)
  })
})

describe('the terminal window is closed while the app runs', () => {
  it('follows a start that lands after the watch began, and closes it when the pid is gone', async () => {
    const w = watch()
    const s = start('a')
    await tick()
    expect(w.sweep()).toBe(0)
    dead.add(4242)
    expect(w.sweep()).toBe(1)
    expect(boundaries()[0].data._causes).toEqual([s.id])
  })

  it('re-reads the record before writing: an end the bus has not delivered yet still stops it', () => {
    start('a')
    const w = watch()
    end('a')
    dead.add(4242)
    expect(w.sweep()).toBe(0)
    expect(boundaries()).toHaveLength(0)
  })

  it('stops following a command once its end lands', async () => {
    const w = watch()
    start('a'); end('a')
    await tick()
    dead.add(4242)
    expect(w.sweep()).toBe(0)
  })
})

describe('a hook whose pids are not this machine\'s (a container, a forwarded port)', () => {
  it('a start that arrives as it is sent, from a pid that is not running here, is never judged, nor is the rest of its terminal', async () => {
    const w = watch()
    dead.add(777)
    start('earlier', { pid: 777, terminalId: 'far' })
    await tick()
    start('now', { pid: 777, terminalId: 'far', source_timestamp: Date.now() })
    await tick()
    start('later', { pid: 777, terminalId: 'far' })
    await tick()
    expect(w.sweep()).toBe(0)
    expect(boundaries()).toHaveLength(0)
  })

  it('a start replayed long after it was sent proves nothing about the machine and is judged by its pid', async () => {
    const w = watch()
    dead.add(778)
    start('replayed', { pid: 778, terminalId: 'near', source_timestamp: Date.now() - 60_000 })
    await tick()
    expect(w.sweep()).toBe(1)
    expect(boundaries()[0].data).toMatchObject({ command_id: 'replayed', source: APP_INFERRED_SOURCE })
  })

  it('a start that arrives as it is sent from a live pid is followed as before', async () => {
    const w = watch()
    start('here', { pid: 779, terminalId: 'near', source_timestamp: Date.now() })
    await tick()
    expect(w.sweep()).toBe(0)
    dead.add(779)
    expect(w.sweep()).toBe(1)
  })
})

describe('the operator switches to another project while a command runs (#857)', () => {
  it('writes one project-switched boundary per open command, naming its start, with no exit code, while the shell is alive', async () => {
    const w = watch()
    const a = start('a')
    const b = start('b', { terminalId: 'tty2', pid: 4343 })
    await tick()
    expect(w.closeForProjectSwitch()).toBe(2)
    const written = boundaries()
    expect(written).toHaveLength(2)
    for (const [row, startRow, id, terminalId] of [[written[0], a, 'a', 'tty1'], [written[1], b, 'b', 'tty2']] as const) {
      expect(row.agentType).toBe('shell')
      expect(row.data).toMatchObject({ subtype: 'command_boundary', source: APP_INFERRED_SOURCE, reason: 'project-switched', command_id: id, terminalId, _causes: [startRow.id] })
      expect(row.data.exit_code).toBeUndefined()
    }
  })

  it('writes nothing when the app quits: stop() alone leaves the command open for the next open to decide by its pid', async () => {
    const w = watch()
    start('a')
    await tick()
    w.stop()
    expect(boundaries()).toHaveLength(0)
    dead.add(4242)
    expect(watch().sweep()).toBe(1)
    expect(boundaries()[0].data.reason).toBe('shell-exited')
  })

  it('writes none for a command that already ended or was already closed', async () => {
    const w = watch()
    start('a'); end('a')
    start('b')
    await tick()
    ingestEvent('shell', { subtype: 'command_boundary', source: 'auto-relay', terminalId: 'tty1', command_id: 'b', reason: 'hook' }, who)
    await tick()
    expect(w.closeForProjectSwitch()).toBe(0)
    expect(boundaries()).toHaveLength(1)
  })

  it('writes one however many times it runs, and none from a second watch of the same record', async () => {
    const w = watch()
    start('a')
    await tick()
    expect(w.closeForProjectSwitch()).toBe(1)
    expect(w.closeForProjectSwitch()).toBe(0)
    expect(watch().closeForProjectSwitch()).toBe(0)
    expect(boundaries()).toHaveLength(1)
  })

  it('writes none for a terminal the watch marked as not this machine\'s', async () => {
    const w = watch()
    const sentNow = Date.now()
    dead.add(4242)
    start('a', { source_timestamp: sentNow })
    await tick()
    expect(w.closeForProjectSwitch()).toBe(0)
    expect(boundaries()).toHaveLength(0)
  })

  it('the chain verifies with the rows in it', async () => {
    const w = watch()
    start('a')
    await tick()
    w.closeForProjectSwitch()
    expect((await verifyChainFullAsync()).ok).toBe(true)
  })
})

describe('a result that may still be replayed', () => {
  it('writes nothing while a spooled file names the command', () => {
    start('a')
    dead.add(4242)
    const file = path.join(spool, '1.json')
    fs.writeFileSync(file, JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_end', command_id: 'a' } }))
    const w = watch()
    expect(w.sweep()).toBe(0)
    fs.rmSync(file)
    expect(w.sweep()).toBe(1)
  })
})

describe('a late command_end after the boundary', () => {
  it('is stored, the chain verifies, and the readers show the real end', async () => {
    const s = start('a')
    dead.add(4242)
    watch().sweep()
    const e = end('a')
    expect(e.data).toMatchObject({ subtype: 'command_end', exit_code: 0 })
    expect(rows().map(r => r.data.subtype)).toEqual(['command_start', 'command_boundary', 'command_end'])
    expect((await verifyChainFullAsync()).ok).toBe(true)
    const set = buildCommandIntervals(rows())
    expect(set.intervals).toHaveLength(1)
    expect(set.intervals[0]).toMatchObject({ endBasis: 'observed', endId: e.id, supersededById: null, exitCode: 0, startId: s.id })
    // The boundary row stays in the record and on the Timeline as a dot of its own.
    expect(set.claimed.has(boundaries()[0].id)).toBe(false)
  })

  it('without the end, the readers show the command as cut off by the boundary', () => {
    start('a')
    dead.add(4242)
    watch().sweep()
    const set = buildCommandIntervals(rows())
    expect(set.intervals[0]).toMatchObject({ endBasis: 'superseded', supersededById: boundaries()[0].id, exitCode: null })
  })
})

describe('the export count', () => {
  it('counts the app-inferred boundary as an interrupted command', () => {
    start('a')
    dead.add(4242)
    watch().sweep()
    const fold = interruptedFold()
    for (const r of rows()) fold.add(r)
    expect(fold.done()).toEqual({ recordings: 0, commands: 1 })
  })
})
