import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'

const fake = vi.hoisted(() => ({ panes: [] as Array<{ pid: number; emit: (text: string) => void; exit: (code: number) => void; kill: ReturnType<typeof vi.fn> }> }))
vi.mock('node-pty', () => ({ spawn: vi.fn(() => {
  let data: (text: string) => void = () => {}
  let exit: (value: { exitCode: number }) => void = () => {}
  const pane = { pid: 1000 + fake.panes.length, emit: (text: string) => data(text), exit: (code: number) => exit({ exitCode: code }), kill: vi.fn(), write: vi.fn(), resize: vi.fn(), onData: (fn: typeof data) => { data = fn }, onExit: (fn: typeof exit) => { exit = fn } }
  fake.panes.push(pane)
  return pane
}) }))
vi.mock('electron', () => ({ BrowserWindow: class {} }))
vi.mock('../src/core/cast-index', () => ({ indexCast: vi.fn(async () => undefined) }))
import { getProjectDir, initDB, closeDB, getDB } from '../src/core/db/index'
import { configureIngest, ingestEvent, _resetIngest } from '../src/core/ingest'
import { resetCausesResolver } from '../src/core/causes-resolver'
import { eventBus } from '../src/core/event-bus'
import { verifyChainFullAsync } from '../src/core/chain-anchor'
import { createOperator, ensurePrimaryOperator, generateToken } from '../src/core/db/operators'
import { getCaptureHealth } from '../src/core/capture-health'
import { readTerminalEnrollment, writeTerminalEnrollment } from '../src/core/terminal-enrollment'
import { configureTerminal, detachTerminalRecordings, resumeTerminalRecordings, spawnTerminal, killAllTerminals, getCastPosition, listTerminals, recoverOrphanSessions } from '../src/main/terminal-manager'

let root: string
let homeSpy: ReturnType<typeof vi.spyOn>
function open(name: string, cap = 50000): string {
  const dir = path.join(root, name)
  initDB(dir)
  ensurePrimaryOperator('operator', 'Operator', generateToken())
  configureTerminal({ identity: { projectId: name, engagementId: name, operatorId: 'operator' }, maxCastBytes: cap })
  configureIngest({ castProbe: getCastPosition })
  return dir
}
function rows(): Array<{ id: string; data: Record<string, any> }> {
  return (getDB().prepare('SELECT id, data FROM events ORDER BY rowid').all() as Array<{ id: string; data: string }>).map(row => ({ ...row, data: JSON.parse(row.data) }))
}
function command(subtype: string, id: string): ReturnType<typeof ingestEvent> {
  return ingestEvent('shell', { source: 'builtin-terminal', terminalId: 'pane', subtype, command_id: id, command: `echo ${id}`, pid: 1000, exit_code: 0,
    ...(subtype === 'command_end' ? { completeness: 'full', output_disposition: 'captured', stdout: 'producer buffer spanning A and B' } : {})
  }, { engagementId: current, operatorId: 'operator' })
}
let current = 'A'
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-rotate-'))
  homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(root)
  fake.panes.length = 0
  current = 'A'
  eventBus.resume('ui')
  _resetIngest()
  open('A')
})
afterEach(() => { killAllTerminals(); closeDB(); _resetIngest(); homeSpy.mockRestore(); fs.rmSync(root, { recursive: true, force: true }) })

describe('project recording rotation without killing the pane', () => {
  it('keeps the PID through picker/B/A; each closed cast and chain owns only its own output', async () => {
    const pid = spawnTerminal('pane', 80, 24).pid
    fake.panes[0].emit('A-only\r\n')
    command('command_start', 'in-flight')
    detachTerminalRecordings()
    const a = rows()
    const aEnd = a.find(row => row.data.subtype === 'session_end')!.data
    expect(aEnd).toMatchObject({ reason: 'project-switched', exitCode: null })
    expect(aEnd.castSha256).toBe(crypto.createHash('sha256').update(fs.readFileSync(aEnd.castPath)).digest('hex'))
    expect(a.some(row => row.data.subtype === 'command_boundary' && row.data._causes?.includes(a.find(row => row.data.subtype === 'command_start')!.id))).toBe(true)
    expect((await verifyChainFullAsync()).ok).toBe(true)
    closeDB(); resetCausesResolver()
    fake.panes[0].emit('picker-never-recorded\r\n')
    expect(listTerminals()[0]).toMatchObject({ pid, recording: false, recordingReason: 'no-project' })
    current = 'B'; open('B'); resumeTerminalRecordings()
    fake.panes[0].emit('B-only\r\n')
    const completion = command('command_end', 'in-flight')!
    expect(completion.data.boundary_from).toMatchObject({ projectId: 'A', recordingId: aEnd.recordingId, commandId: 'in-flight' })
    expect(completion.data._causes).toBeUndefined()
    expect(completion.data.stdout).toBeUndefined()
    expect(completion.data.completeness).toBe('partial')
    expect(completion.data.output_disposition).toBe('project-boundary')
    expect(completion.data.io).toMatchObject({ ref: getCastPosition('pane')!.castPath, unbracketed: true })
    detachTerminalRecordings()
    const b = rows()
    const bEnd = b.find(row => row.data.subtype === 'session_end')!.data
    expect(fs.readFileSync(bEnd.castPath, 'utf8')).toContain('B-only')
    expect(fs.readFileSync(bEnd.castPath, 'utf8')).not.toMatch(/A-only|picker-never-recorded/)
    expect(JSON.stringify(b)).not.toContain(aEnd.castPath)
    expect((await verifyChainFullAsync()).ok).toBe(true)
    closeDB(); resetCausesResolver()
    current = 'A'; open('A')
    expect(recoverOrphanSessions()).toBe(0)
    resumeTerminalRecordings()
    fake.panes[0].emit('A-return-only\r\n')
    expect(spawnTerminal('pane', 80, 24).pid).toBe(pid)
    expect(fake.panes[0].kill).not.toHaveBeenCalled()
    expect(rows().filter(row => row.data.subtype === 'session_start')).toHaveLength(2)
    const latest = rows().filter(row => row.data.subtype === 'session_start')[1].data
    expect(latest.continues).toMatchObject({ projectId: 'B', recordingId: bEnd.recordingId })
    expect(latest.recordingId).not.toBe(aEnd.recordingId)
  })

  it('keeps a failed new recording persistently visible without weakening the old close', () => {
    spawnTerminal('pane', 80, 24)
    fake.panes[0].emit('old-final-bytes')
    detachTerminalRecordings()
    expect(rows().find(row => row.data.subtype === 'session_end')!.data.castSha256).toMatch(/^[a-f0-9]{64}$/)
    closeDB(); resetCausesResolver()
    current = 'B'; const dir = open('B')
    fs.writeFileSync(path.join(dir, 'casts'), 'not a directory')
    resumeTerminalRecordings()
    expect(listTerminals()[0]).toMatchObject({ recording: false, recordingReason: 'recording-failed' })
    fake.panes[0].emit('still usable')
    expect(command('command_start', 'must-not-claim-recorded')).toBeNull()
    expect(rows().some(row => row.data.command === 'echo must-not-claim-recorded')).toBe(false)
    expect(getCaptureHealth(Date.now() + 11 * 60 * 1000).sources.find(source => source.id === 'terminal')!.state).toBe('error')
    expect(fake.panes[0].kill).not.toHaveBeenCalled()
  })

  it('completes a paused outgoing binding, starts a fresh budget, and finalizes once on actual exit', () => {
    spawnTerminal('pane', 80, 24)
    eventBus.pause('ui')
    detachTerminalRecordings()
    expect(rows().filter(row => row.data.subtype === 'session_end')).toHaveLength(1)
    closeDB(); resetCausesResolver()
    current = 'B'; open('B', 350); eventBus.resume('ui'); resumeTerminalRecordings()
    fake.panes[0].emit('x'.repeat(2000))
    expect(listTerminals()[0]).toMatchObject({ recording: true, castTruncated: false })
    expect(fs.readdirSync(path.join(getProjectDir(), 'casts')).filter(name => name.endsWith('.cast')).length).toBeGreaterThan(1)
    detachTerminalRecordings(); closeDB(); resetCausesResolver()
    current = 'C'; open('C'); resumeTerminalRecordings()
    expect(listTerminals()[0]).toMatchObject({ recording: true, castTruncated: false })
    fake.panes[0].exit(7)
    killAllTerminals()
    expect(rows().filter(row => row.data.subtype === 'session_end')).toHaveLength(1)
    expect(rows().find(row => row.data.subtype === 'session_end')!.data).toMatchObject({ reason: 'shell-exited', exitCode: 7 })
  })

  it('rotates ten panes without waiting for their running commands', () => {
    for (let n = 0; n < 10; n++) {
      spawnTerminal(`pane-${n}`, 80, 24)
      ingestEvent('shell', { source: 'builtin-terminal', terminalId: `pane-${n}`, subtype: 'command_start', command: 'sleep 99', command_id: `busy-${n}` }, { engagementId: 'A', operatorId: 'operator' })
    }
    const started = performance.now()
    expect(detachTerminalRecordings()).toBe(10)
    closeDB(); resetCausesResolver(); current = 'B'; open('B')
    expect(resumeTerminalRecordings()).toBe(10)
    // A rotation that waited would wait for `sleep 99`. Five seconds still
    // tells that apart, where one second failed on a loaded Windows runner
    // (1205 ms) while the rotation itself did nothing wrong.
    expect(performance.now() - started).toBeLessThan(5000)
    expect(listTerminals()).toHaveLength(10)
    expect(fake.panes.every(pane => pane.kill.mock.calls.length === 0)).toBe(true)
    expect(rows().filter(row => row.data.subtype === 'session_start').every(row => row.data.rotationPaneCount === 10)).toBe(true)
  })

  // A boundary from the shell hook (its PROMPT_COMMAND was replaced, or the
  // shell is leaving through `exec`) closes the command as an end does. It used
  // to leave the command pending, and closing the pane then wrote a second
  // boundary for the same command (review of #36, 2026-12-10).
  it('closes a command on the hook\'s own boundary, once, under the recording it began in', () => {
    spawnTerminal('pane', 80, 24)
    command('command_start', 'unseen')
    ingestEvent('shell', { source: 'builtin-terminal', terminalId: 'pane', subtype: 'command_boundary', command_id: 'unseen', reason: 'prompt-command-replaced' },
      { engagementId: 'A', operatorId: 'operator' })
    fake.panes[0].exit(0)
    const boundaries = rows().filter(row => row.data.subtype === 'command_boundary')
    expect(boundaries.map(row => row.data.reason)).toEqual(['prompt-command-replaced'])
    // Orphan recovery matches a close by recording, so the hook's row has to name it.
    expect(boundaries[0].data.recordingId).toBe(rows().find(row => row.data.subtype === 'command_start')!.data.recordingId)
    expect(boundaries[0].data.recordingId).toBeTruthy()
  })

  it('recovers each orphan once by its local start, even when the same pane had completed segments', () => {
    spawnTerminal('pane', 80, 24); detachTerminalRecordings()
    const orphan = ingestEvent('shell', { subtype: 'session_start', source: 'builtin-terminal', terminalId: 'pane', recordingId: 'orphan-segment' }, { engagementId: 'A', operatorId: 'operator' })!
    configureTerminal({ identity: { projectId: 'A', engagementId: 'A', operatorId: 'operator' } })
    expect(recoverOrphanSessions()).toBe(1)
    expect(rows().find(row => row.data.reason === 'recovered-orphan')!.data._causes).toEqual([orphan.id])
    expect(recoverOrphanSessions()).toBe(0)
  })

  // #290: after a crash the parts already written are the evidence. The
  // recovered end used to name none of them, so a reader could not tell a
  // two-part recording from an empty one, and a command left running stayed
  // open forever. Hashes taken now are marked as taken at recovery: they
  // prove what is on disk today, not what was written before the crash.
  it('lists the parts a crashed recording left on disk and closes the commands it left open', () => {
    const casts = path.join(getProjectDir(), 'casts')
    fs.mkdirSync(casts, { recursive: true })
    const castPath = path.join(casts, 'crashed.cast')
    const header = JSON.stringify({ version: 2, width: 80, height: 24, timestamp: 1 }) + '\n'
    const first = header + JSON.stringify([0.5, 'o', 'before 中文\r\n']) + '\n'
    const second = header + JSON.stringify([1.25, 'o', 'after\r\n']) + '\n' + '[1.5, "o", "torn mid-wri'
    fs.writeFileSync(castPath, first)
    fs.writeFileSync(path.join(casts, 'crashed.part000002.cast'), second)
    const start = ingestEvent('shell', { subtype: 'session_start', source: 'builtin-terminal', terminalId: 'gone', recordingId: 'crashed', castPath }, { engagementId: 'A', operatorId: 'operator' })!
    const open = ingestEvent('shell', { subtype: 'command_start', source: 'builtin-terminal', terminalId: 'gone', recordingId: 'crashed', command_id: 'tail', command: 'tail -f log' }, { engagementId: 'A', operatorId: 'operator' })!
    ingestEvent('shell', { subtype: 'command_start', source: 'builtin-terminal', terminalId: 'gone', recordingId: 'crashed', command_id: 'done', command: 'id' }, { engagementId: 'A', operatorId: 'operator' })
    ingestEvent('shell', { subtype: 'command_end', source: 'builtin-terminal', terminalId: 'gone', recordingId: 'crashed', command_id: 'done', command: 'id', exit_code: 0 }, { engagementId: 'A', operatorId: 'operator' })
    configureTerminal({ identity: { projectId: 'A', engagementId: 'A', operatorId: 'operator' } })

    expect(recoverOrphanSessions()).toBe(1)
    const end = rows().find(row => row.data.subtype === 'session_end' && row.data.reason === 'recovered-orphan')!.data
    const sha = (text: string): string => crypto.createHash('sha256').update(text).digest('hex')
    expect(end).toMatchObject({
      _causes: [start.id], recovered: true, castSha256: null, castPath,
      castSegments: [
        { path: castPath, bytes: Buffer.byteLength(first), sha256: sha(first) },
        { path: path.join(casts, 'crashed.part000002.cast'), bytes: Buffer.byteLength(second), sha256: sha(second) }
      ],
      castBytes: Buffer.byteLength(first) + Buffer.byteLength(second),
      castSegmentsHashedAt: 'recovery',
      lastFrameSeconds: 1.25,
      castTornBytes: Buffer.byteLength('[1.5, "o", "torn mid-wri')
    })
    const boundaries = rows().filter(row => row.data.subtype === 'command_boundary')
    expect(boundaries.map(row => row.data)).toEqual([expect.objectContaining({ command_id: 'tail', reason: 'recovered-orphan', recordingId: 'crashed', _causes: [open.id] })])
    expect(recoverOrphanSessions()).toBe(0)
  })

  it('recovers an orphan whose recording never opened without inventing parts', () => {
    ingestEvent('shell', { subtype: 'session_start', source: 'builtin-terminal', terminalId: 'gone', recordingId: 'never', castPath: path.join(getProjectDir(), 'casts', 'never.cast') }, { engagementId: 'A', operatorId: 'operator' })
    configureTerminal({ identity: { projectId: 'A', engagementId: 'A', operatorId: 'operator' } })
    expect(recoverOrphanSessions()).toBe(1)
    const end = rows().find(row => row.data.subtype === 'session_end' && row.data.reason === 'recovered-orphan')!.data
    expect(end.castSegments).toEqual([])
    expect(end.castBytes).toBe(0)
    expect(end.lastFrameSeconds).toBeUndefined()
  })

  it('honors a pane stop for raw cast bytes and preserves that choice across project rotation', () => {
    spawnTerminal('pane', 80, 24)
    const state = readTerminalEnrollment(root, 'pane')!
    writeTerminalEnrollment(root, { ...state, recording: false, stoppedReason: 'operator' })
    fake.panes[0].emit('private-while-stopped')
    expect(listTerminals()[0]).toMatchObject({ recording: false, paused: true })
    detachTerminalRecordings()
    const old = rows().find(row => row.data.subtype === 'session_end')!.data
    expect(fs.readFileSync(old.castPath, 'utf8')).not.toContain('private-while-stopped')
    closeDB(); resetCausesResolver(); current = 'B'; open('B'); resumeTerminalRecordings()
    fake.panes[0].emit('still-private-after-switch')
    expect(listTerminals()[0]).toMatchObject({ recording: false, paused: true })
    const next = readTerminalEnrollment(root, 'pane')!
    writeTerminalEnrollment(root, { ...next, recording: true, stoppedReason: undefined })
    fake.panes[0].emit('recording-resumed')
    detachTerminalRecordings()
    const end = rows().find(row => row.data.subtype === 'session_end')!.data
    expect(fs.readFileSync(end.castPath, 'utf8')).not.toContain('still-private-after-switch')
    expect(fs.readFileSync(end.castPath, 'utf8')).toContain('recording-resumed')
  })

  // A tab adopted after the operator leaves the Terminal page and comes back
  // has no event handler of its own, so the main process is what remembers
  // what the pane last did (2026-12-02).
  it('remembers a pane\'s last exit, directory and running command for a re-attached tab', () => {
    spawnTerminal('pane', 80, 24)
    const send = (subtype: string, extra: Record<string, unknown>): void => {
      ingestEvent('shell', { source: 'builtin-terminal', terminalId: 'pane', subtype, command_id: 'c1', ...extra }, { engagementId: 'A', operatorId: 'operator' })
    }
    send('command_start', { command: '  sleep 30  ' })
    expect(listTerminals()[0]).toMatchObject({ running: 'sleep 30' })
    send('command_end', { command: 'sleep 30', exit_code: 130, cwd: '/home/op/acme' })
    expect(listTerminals()[0]).toMatchObject({ lastExit: 130, cwdFull: '/home/op/acme' })
    expect(listTerminals()[0].running).toBeUndefined()
    // A start with no text names nothing, so no command reads as running.
    send('command_start', { command: '   ' })
    expect(listTerminals()[0].running).toBeUndefined()
    // A boundary ends the command; it carries neither an exit code nor a directory.
    send('command_boundary', { command: '   ' })
    expect(listTerminals()[0]).toMatchObject({ lastExit: 130, cwdFull: '/home/op/acme' })
    expect(listTerminals()[0].running).toBeUndefined()
    // An end that reports no directory keeps the one already known.
    send('command_end', { command: 'id', exit_code: 0, cwd: '' })
    expect(listTerminals()[0]).toMatchObject({ lastExit: 0, cwdFull: '/home/op/acme' })
    // An end replaces the exit code, with nothing when it carries none: the
    // live tab drops its badge then, so the remembered state must too, or a
    // re-attached tab shows a badge for a command that is not the last one.
    send('command_end', { command: 'false', exit_code: 1 })
    expect(listTerminals()[0].lastExit).toBe(1)
    send('command_end', { command: 'true' })
    expect(listTerminals()[0].lastExit).toBeUndefined()
    expect('lastExit' in listTerminals()[0]).toBe(false)
    expect(listTerminals()[0].cwdFull).toBe('/home/op/acme')
    // A pause forgets what was running: main drops the command_end that would
    // have cleared it, and the renderer's tab clears it when it is told the
    // pane is paused. Without the same rule here a re-attached tab would claim
    // a command the pane finished while paused.
    send('command_start', { command: 'nmap -sV 10.0.0.1' })
    expect(listTerminals()[0].running).toBe('nmap -sV 10.0.0.1')
    eventBus.pause('ui')
    expect(listTerminals()[0].running).toBeUndefined()
    eventBus.resume('ui')
    expect(listTerminals()[0].running).toBeUndefined()
  })

  it('writes under the operator the project has now, not the one it had when configured', () => {
    // The context's operator changes while the project stays open (Settings).
    createOperator({ id: 'operator-2', name: 'Second', token: generateToken() })
    const identity = { projectId: 'A', engagementId: 'A', operatorId: 'operator' }
    configureTerminal({ identity })
    spawnTerminal('pane', 80, 24)
    identity.operatorId = 'operator-2'
    detachTerminalRecordings()
    const end = getDB().prepare(`SELECT operator_id, engagement_id, data FROM events WHERE agent_type = 'shell' ORDER BY rowid`).all() as Array<{ operator_id: string; engagement_id: string; data: string }>
    const sessionEnd = end.find(row => JSON.parse(row.data).subtype === 'session_end')!
    expect({ operator: sessionEnd.operator_id, engagement: sessionEnd.engagement_id }).toEqual({ operator: 'operator-2', engagement: 'A' })
  })
})
