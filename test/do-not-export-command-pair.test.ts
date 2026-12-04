// A do-not-export mark covers the whole command, not the row it was set on.
//
// A finished shell command is two rows in `events` — `command_start` and
// `command_end`, same `data.command_id`, both carrying `data.command` — and the
// Timeline draws them as one mark whose anchor is the END row
// (src/renderer/src/lib/timelineIntervals.ts:220). Marking that mark therefore
// marked one row of two, and the other row travelled in every export with the
// command text on it. The reverse leaked too: a command marked while it ran had
// only a `command_start` to mark, and its `command_end` arrived afterwards
// unmarked.
//
// The owner's ruling (2026-12-03) is that both rows are left out. It names
// `command_start` and `command_end` only: nothing here says anything about HTTP
// flows or about derived rows.
//
// The command's output is not part of that ruling. Leaving out the output of a
// marked `command_end` was already the rule; a foreground chunk is written
// during the run (`_payload`, hooks/redlog-relay.py) and only a `command_end`
// ever declares it, so a command marked while it ran — or one whose shell was
// killed and whose end never arrived — exported its output. The same rule is
// applied here before the end arrives.
//
// The table still stores the row the operator pressed on. The command's other
// rows and its chunks are found by `data.command_id` on
// idx_events_shell_command, so the plan case here explains the statements
// production actually prepares rather than a copy of them.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { directScope } from './helpers/delivered-fixtures'

vi.mock('electron', () => ({
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') },
  dialog: { showOpenDialog: vi.fn() }
}))

const sqlite = requires('better-sqlite3')

let dbMod: typeof import('../src/core/db/index')
let dne: typeof import('../src/core/db/do-not-export')
let write: typeof import('../src/core/db/event-write')
let bundle: typeof import('../src/core/bundle-export')
let planMod: typeof import('../src/core/export-plan')
let exportTask: typeof import('../src/core/export-task')
let exportIpc: typeof import('../src/main/ipc/data-export')
let fixture: typeof import('./helpers/timeline-query-fixture')

if (sqlite.ok) {
  dbMod = await import('../src/core/db/index')
  dne = await import('../src/core/db/do-not-export')
  write = await import('../src/core/db/event-write')
  bundle = await import('../src/core/bundle-export')
  planMod = await import('../src/core/export-plan')
  exportTask = await import('../src/core/export-task')
  exportIpc = await import('../src/main/ipc/data-export')
  fixture = await import('./helpers/timeline-query-fixture')
}

sqlite.describe('a do-not-export mark covers the command', () => {
  let dir = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-dne-pair-'))
    dbMod.initDB(dir)
  })
  afterEach(() => {
    dbMod.closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** A shell row written straight into `events`, as the fixture helper does. */
  const row = (id: string, subtype: string, ts: number, data: Record<string, unknown>): void =>
    fixture.insertFixtureRow({ table: 'events', id, timestamp: ts, agentType: 'shell', subtype, operatorId: 'op', targetId: null, data })

  const start = (id: string, commandId: string | null, command: string, ts: number): void =>
    row(id, 'command_start', ts, { command, ...(commandId ? { command_id: commandId } : {}) })

  const end = (id: string, commandId: string | null, command: string, ts: number, extra: Record<string, unknown> = {}): void =>
    row(id, 'command_end', ts, { command, exit_code: 0, ...(commandId ? { command_id: commandId } : {}), ...extra })

  const chunk = (id: string, commandId: string, ts: number, data: Record<string, unknown>): void =>
    row(id, 'command_output', ts, { command_id: commandId, ...data })

  it('takes the start row with it when the end row is marked', () => {
    start('s1', 'c1', 'nmap -sV client.example', 1000)
    end('e1', 'c1', 'nmap -sV client.example', 2000)
    dne.toggleDoNotExport('e1')
    const ids = dne.getDoNotExportIds()
    expect(ids.has('e1')).toBe(true)
    expect(ids.has('s1')).toBe(true)
  })

  it('takes the end row that arrives after the mark was set on a running command', () => {
    start('s2', 'c2', 'sleep 30 &', 1000)
    dne.toggleDoNotExport('s2')
    expect(dne.getDoNotExportIds().has('e2')).toBe(false)
    end('e2', 'c2', 'sleep 30 &', 2000)
    expect(dne.getDoNotExportIds().has('e2')).toBe(true)
  })

  it('withholds a marked command’s output while it runs, and its end when it arrives', () => {
    // Measured leak: the chunk is written during the run (`_payload`,
    // hooks/redlog-relay.py), and no row of the command says so — only a
    // command_end ever declares `output_streamed`. Marking the start while the
    // command ran therefore exported the chunk, and kept exporting it if the
    // shell was killed and no end row ever came.
    start('s14', 'c14', 'nmap -p- 10.0.0.9 &', 1000)
    chunk('ch14', 'c14', 1100, { streamed: true, late: false, seq: 1, stdout: 'open 22\n' })
    dne.toggleDoNotExport('s14')
    const running = dne.getDoNotExportIds()
    expect(running.has('s14')).toBe(true)
    expect(running.has('ch14')).toBe(true)

    end('e14', 'c14', 'nmap -p- 10.0.0.9 &', 2000, { output_streamed: true })
    const finished = dne.getDoNotExportIds()
    expect(finished.has('ch14')).toBe(true)
    expect(finished.has('e14')).toBe(true)
  })

  it('pulls in nothing else: not another command, not a marked non-command row, not a row with no command_id', () => {
    start('s3', 'c3', 'whoami', 1000)
    end('e3', 'c3', 'whoami', 1100)
    start('s4', 'c4', 'id', 1200)
    end('e4', 'c4', 'id', 1300)
    fixture.insertFixtureRow({ table: 'events', id: 'm1', timestamp: 1400, agentType: 'marker', subtype: 'marker', operatorId: 'op', targetId: null, data: { title: 'a note' } })
    start('s5', null, 'pwd', 1500)
    // Two rows a widened lookup would swallow if it keyed on `command_id`
    // alone: a non-shell row that carries the marked command's id, and a
    // flagged chunk of a command nobody marked.
    fixture.insertFixtureRow({ table: 'events', id: 'a3', timestamp: 1600, agentType: 'agent', subtype: 'event', operatorId: 'op', targetId: null, data: { command_id: 'c3', note: 'mentions the command' } })
    chunk('ch4', 'c4', 1700, { streamed: true, late: false, seq: 1, stdout: 'id\n' })
    dne.toggleDoNotExport('e3')
    dne.toggleDoNotExport('m1')
    dne.toggleDoNotExport('s5')
    expect([...dne.getDoNotExportIds()].sort()).toEqual(['e3', 'm1', 's3', 's5'])
  })

  it('carries the background output of a command marked on its start row', () => {
    start('s6', 'c6', 'nmap -p- 10.0.0.5 &', 1000)
    end('e6', 'c6', 'nmap -p- 10.0.0.5 &', 2000, { output_streamed: true })
    chunk('ch6', 'c6', 2100, { streamed: true, seq: 1, stdout: 'open 22\n' })
    dne.toggleDoNotExport('s6')
    const ids = dne.getDoNotExportIds()
    expect(ids.has('e6')).toBe(true)
    expect(ids.has('ch6')).toBe(true)
  })

  it('toggles the pair as one: a marked pair clears from either row, an unmarked one marks one row', () => {
    // Marked on the end, toggled from the start: the pair clears.
    start('s9', 'c9', 'whoami', 1000)
    end('e9', 'c9', 'whoami', 1100)
    dne.toggleDoNotExport('e9')
    expect(dne.toggleDoNotExport('s9')).toBe(false)
    expect([...dne.getDoNotExportIds()]).toEqual([])

    // Unmarked: one toggle marks the row it was given, and the set holds both.
    expect(dne.toggleDoNotExport('s9')).toBe(true)
    expect([...dne.getDoNotExportIds()].sort()).toEqual(['e9', 's9'])

    // Both rows marked — the state an older build could leave behind, written
    // here as the table would hold it: one toggle on either row clears both.
    start('s10', 'c10', 'sleep 5 &', 1200)
    end('e10', 'c10', 'sleep 5 &', 1300)
    dne.toggleDoNotExport('s10')
    dbMod.getDB().prepare('INSERT INTO do_not_export (event_id, created_at) VALUES (?, ?)').run('e10', Date.now())
    expect(dne.toggleDoNotExport('e10')).toBe(false)
    expect([...dne.getDoNotExportIds()].sort()).toEqual(['e9', 's9'])
  })

  it('leaves the marked command out of events.jsonl end to end, start row included', async () => {
    // The bundle reads delivery marks through `deliver`, not the side table, and
    // judges rows by their stamp and the scope it is handed.
    const ins = (data: Record<string, unknown>) => write.insertEvent('shell', { _ingest: { target_via: 'explicit' }, ...data },
      { engagementId: 'eng', operatorId: 'op', targetId: 'client.example' })
    ins({ subtype: 'command_start', command: 'id', command_id: 'ctl' })
    ins({ subtype: 'command_end', command: 'id', command_id: 'ctl', exit_code: 0 })
    ins({ subtype: 'command_start', command: 'cat /root/DNE-TOKEN-7f3a.txt', command_id: 'dne' })
    const marked = ins({ subtype: 'command_end', command: 'cat /root/DNE-TOKEN-7f3a.txt', command_id: 'dne', exit_code: 0 })
    const commandsOf = (outDir: string): unknown[] => fs.readFileSync(path.join(outDir, 'events.jsonl'), 'utf8')
      .split('\n').filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { data?: unknown })
      .map((entry) => {
        const data = (typeof entry.data === 'string' ? JSON.parse(entry.data) : entry.data) as Record<string, unknown> | undefined
        return data?.command
      })

    // A side-table mark alone no longer matters to the bundle.
    expect(dne.toggleDoNotExport(marked!.id)).toBe(true)
    expect(commandsOf(bundle.exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'out-side') }).outDir)).toContain('cat /root/DNE-TOKEN-7f3a.txt')

    const { writeDeliveryMark } = await import('../src/core/delivery/marks')
    writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [marked!.id] } }, { engagementId: 'eng', operatorId: 'op' })
    const commands = commandsOf(bundle.exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'out-mark') }).outDir)
    // The control first: it proves the rows are being read at all, so the
    // absence below cannot pass on an empty file.
    expect(commands).toContain('id')
    expect(commands).not.toContain('cat /root/DNE-TOKEN-7f3a.txt')
  })

  it('a withhold delivery mark on one row of a command leaves both rows out of the export plan (FR-008)', async () => {
    // The planned path reads delivery marks, not the side table. The rows carry
    // the stamp and a target the scope covers, so `deliver` answers them.
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - client.example'].join('\n'))
    const stamped = (id: string, subtype: string, ts: number, data: Record<string, unknown>): void =>
      fixture.insertFixtureRow({ table: 'events', id, timestamp: ts, agentType: 'shell', subtype, operatorId: 'op', targetId: 'client.example',
        data: { _ingest: { target_via: 'explicit' }, ...data } })
    stamped('s11', 'command_start', 1000, { command_id: 'c11', command: 'curl https://client.example/status' })
    stamped('e11', 'command_end', 1100, { command_id: 'c11', command: 'curl https://client.example/status', exit_code: 0 })
    stamped('s12', 'command_start', 1200, { command_id: 'c12', command: 'id' })
    stamped('e12', 'command_end', 1300, { command_id: 'c12', command: 'id', exit_code: 0 })
    const { writeDeliveryMark } = await import('../src/core/delivery/marks')
    writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e11'] } }, { engagementId: 'eng-1', operatorId: 'op' })

    const handlers = new Map<string, (...args: never[]) => unknown>()
    exportIpc.registerDataExportIpc(
      { handle: (name: string, fn: (...args: never[]) => unknown) => handlers.set(name, fn) } as never,
      { getActiveProject: () => ({ id: 'eng-1', path: dir }) } as never,
      // The core kernel in-process: production runs it in a worker against a
      // read-only copy, and a Worker cannot see this test's database.
      { planRegistry: new planMod.ExportPlanRegistry(), runTask: async (task) => exportTask.executeExportTask(task) }
    )
    const resolved = await handlers.get('data:resolveExportPlan')!({} as never, { format: 'bundle', subset: { kind: 'all' } } as never) as
      { ok: boolean; plan?: { counts: { operatorExcluded: number; included: number } } }
    expect(resolved.ok).toBe(true)
    expect(resolved.plan!.counts.operatorExcluded).toBe(2)
    // The command that was not marked, and the mark itself (a system row always leaves).
    expect(resolved.plan!.counts.included).toBe(3)
  })

  it('finds the command’s rows and its output on idx_events_shell_command, explaining the statements production prepares', () => {
    start('s13', 'c13', 'nmap -sV client.example', 1000)
    end('e13', 'c13', 'nmap -sV client.example', 1100)
    chunk('ch13', 'c13', 1200, { streamed: true, late: false, seq: 1, stdout: 'open 22\n' })
    dne.toggleDoNotExport('e13')

    const conn = dbMod.getReadonlyDB()
    const seen: string[] = []
    const prepare = conn.prepare.bind(conn)
    const spy = vi.spyOn(conn, 'prepare').mockImplementation(((sql: string) => { seen.push(sql); return prepare(sql) }) as typeof conn.prepare)
    try { dne.getDoNotExportIds() } finally { spy.mockRestore() }

    // Every statement the call prepared that reads an event table, explained as
    // production prepares it. Each binds one value, and the plan does not
    // depend on which: the id is only ever compared with `=`.
    const plans = seen
      .filter((sql) => /\bevents(_logged)?\b/.test(sql))
      .map((sql) => {
        const params = (sql.match(/\?/g) ?? []).map(() => 'c13')
        const detail = (conn.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
          .map((entry) => entry.detail).join(' | ')
        return { sql, detail }
      })
    const allPlans = plans.map((plan) => plan.detail).join(' ;; ')

    // The command's rows by `command_id`: the one statement that names both
    // subtypes and filters on the id (the row-by-id statement names them too).
    const rowsByCommand = plans.filter((plan) =>
      plan.sql.includes('command_start') && plan.sql.includes('command_end') && plan.sql.includes("'$.command_id') = ?"))
    expect(rowsByCommand.length, `plans: ${allPlans}`).toBe(1)
    expect(rowsByCommand[0].detail, `plans: ${allPlans}`).toContain('idx_events_shell_command')

    // The command's output, on the tier shell rows are written to.
    const chunksOnEvents = plans.filter((plan) => plan.sql.includes('command_output') && /\bFROM events\b/.test(plan.sql))
    expect(chunksOnEvents.length, `plans: ${allPlans}`).toBe(1)
    expect(chunksOnEvents[0].detail, `plans: ${allPlans}`).toContain('idx_events_shell_command')

    expect(allPlans).not.toContain('SCAN')
  })
})
