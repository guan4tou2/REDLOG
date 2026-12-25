import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'

// The HUD's relay-node list, read from the shell's command rows (#176,
// decision 2026-12-25 §1). A foreground tunnel that exits must leave the list
// and stay off it however much the operator types afterwards; the same command
// run again must come back; a backgrounded tool stays, marked as having no
// recorded end. DB-backed, so it rides the native-module guard. Synthetic rows.
let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let ingestMod: typeof import('../src/core/ingest')
let ops: typeof import('../src/core/db/operators')
let pivots: typeof import('../src/main/active-pivots')
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const dbMod = await import('../src/core/db/index')
  initDB = dbMod.initDB; closeDB = dbMod.closeDB
  ingestMod = await import('../src/core/ingest')
  ops = await import('../src/core/db/operators')
  pivots = await import('../src/main/active-pivots')
  dbAvailable = true
}

const describeDB = dbAvailable ? describe : describe.skip

describeDB('readActivePivots', () => {
  let tmpDir: string
  const base = { operatorId: '', engagementId: 'eng-1', sessionId: 'sess-1' }
  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pivots-'))
    initDB(tmpDir)
    base.operatorId = ops.ensurePrimaryOperator('op-primary', 'Primary', ops.generateToken()).id
  })
  afterAll(() => {
    try { closeDB() } catch { /* */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* */ }
  })
  afterEach(() => ingestMod._resetIngest())

  let seq = 0
  /** One command: its start, and its end unless `end` is null. */
  const run = (command: string, terminal: string, end: { duration_sec: number; exit_code: number } | null, shell = 'zsh'): string => {
    const id = `cmd-${++seq}`
    const data = { command, command_id: id, terminalId: terminal, shell }
    ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'command_start', ...data } })
    if (end) ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'command_end', ...data, ...end } })
    return id
  }
  const start = (command: string, terminal: string, shell = 'zsh'): string => run(command, terminal, null, shell)
  const endOf = (id: string, command: string, terminal: string): void => {
    ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'command_end', command, command_id: id, terminalId: terminal, shell: 'zsh', duration_sec: 30, exit_code: 0 } })
  }
  const listed = (): ReturnType<typeof pivots.readActivePivots> => pivots.readActivePivots()
  const vias = (): string[] => listed().map(p => p.via)

  it('lists a foreground tunnel until its command ends, and keeps it off after many more commands', () => {
    const tunnel = 'ssh -D 1080 user@10.0.0.9'
    const id = start(tunnel, 't1')
    expect(listed().find(p => p.via === 'user@10.0.0.9')).toMatchObject({ tool: 'ssh', end: 'running' })
    endOf(id, tunnel, 't1')
    expect(vias()).not.toContain('user@10.0.0.9')
    for (let i = 0; i < 61; i++) run(`echo ${i}`, 't1', { duration_sec: 0, exit_code: 0 })
    expect(vias()).not.toContain('user@10.0.0.9')
  })

  it('shows the same tunnel again when it is opened again after it was closed', () => {
    const tunnel = 'ssh -L 8081:10.0.0.5:80 user@10.0.0.10'
    run(tunnel, 't2', { duration_sec: 30, exit_code: 0 })
    expect(vias()).not.toContain('user@10.0.0.10')
    start(tunnel, 't3')
    expect(vias()).toContain('user@10.0.0.10')
  })

  it('keeps a backgrounded tunnel whose command returned at once, and says its end is not recorded', () => {
    run('ssh -fN -D 1082 user@10.0.0.11', 't4', { duration_sec: 0, exit_code: 0 })
    expect(listed().find(p => p.via === 'user@10.0.0.11')).toMatchObject({ tool: 'ssh', end: 'background' })
    run('sshuttle -D -r user@10.0.0.12 172.16.0.0/16', 't4', { duration_sec: 0, exit_code: 0 })
    expect(listed().find(p => p.via === 'user@10.0.0.12')).toMatchObject({ tool: 'sshuttle', end: 'background', route: '172.16.0.0/16' })
  })

  it('ends a tunnel only by the end of the same command in the same terminal', () => {
    const tunnel = 'chisel client 10.0.0.13:8000 R:socks'
    start(tunnel, 't5')
    // The same command line, ended in another terminal: a different command.
    run(tunnel, 't6', { duration_sec: 30, exit_code: 0 })
    expect(listed().find(p => p.via === '10.0.0.13:8000')).toMatchObject({ tool: 'chisel', end: 'running' })
  })

  it('lists nothing for a command that opens no tunnel or cannot be read literally', () => {
    start('ssh user@10.0.0.14', 't7')
    start('ssh -L "$PORT":10.0.0.5:80 user@10.0.0.15', 't7')
    start('echo ssh -L 8080:h:80 user@10.0.0.16', 't7')
    expect(vias().filter(v => /10\.0\.0\.1[456]/.test(v))).toEqual([])
  })

  it('finds a program name split by quoting', () => {
    start('s"s"h -R 9001:127.0.0.1:22 user@10.0.0.17', 't8')
    expect(vias()).toContain('user@10.0.0.17')
  })

  it('drops a tunnel opened more than 30 minutes ago, and caps the list at five', () => {
    start('ssh -D 1090 user@10.0.0.18', 't9')
    expect(pivots.readActivePivots(Date.now() + 31 * 60 * 1000).map(p => p.via)).not.toContain('user@10.0.0.18')
    for (let i = 0; i < 7; i++) start(`ssh -D ${1100 + i} user@10.0.1.${i}`, 't10')
    expect(listed()).toHaveLength(5)
    expect(listed()[0].via).toBe('user@10.0.1.6')
  })

  it('does not read the legacy pivot rows', () => {
    ingestMod.ingest({ ...base, agentType: 'pivot', data: { subtype: 'opened', via: '10.0.0.19', tool: 'ssh', command: 'ssh -D 1 x' } })
    expect(vias()).not.toContain('10.0.0.19')
  })
})
