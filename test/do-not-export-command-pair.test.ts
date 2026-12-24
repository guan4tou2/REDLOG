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
// The operator's toggle writes one delivery mark on the row it was pressed on
// (`delivery:setExcluded`, src/main/ipc/data-export.ts), and `isExcluded` reads
// the command back from it. These cases write that mark and ask `isExcluded` of
// every row. The `do_not_export` side table these cases were first written
// against is gone (slice D7b); the sets they expected are kept as they were.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'
import { directScope } from './helpers/delivered-fixtures'
import { excludeRow, excludedAmong } from './helpers/operator-exclusion'

vi.mock('electron', () => ({
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') },
  dialog: { showOpenDialog: vi.fn() }
}))

const sqlite = requires('better-sqlite3')

let dbMod: typeof import('../src/core/db/index')
let write: typeof import('../src/core/db/event-write')
let bundle: typeof import('../src/core/bundle-export')
let planMod: typeof import('../src/core/export-plan')
let exportTask: typeof import('../src/core/export-task')
let exportIpc: typeof import('../src/main/ipc/data-export')
let fixture: typeof import('./helpers/timeline-query-fixture')

if (sqlite.ok) {
  dbMod = await import('../src/core/db/index')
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
    excludeRow('e1')
    expect(excludedAmong(['e1', 's1'])).toEqual(['e1', 's1'])
  })

  it('takes the end row that arrives after the mark was set on a running command', () => {
    start('s2', 'c2', 'sleep 30 &', 1000)
    excludeRow('s2')
    expect(excludedAmong(['s2', 'e2'])).toEqual(['s2'])
    end('e2', 'c2', 'sleep 30 &', 2000)
    expect(excludedAmong(['s2', 'e2'])).toEqual(['e2', 's2'])
  })

  it('withholds a marked command’s output while it runs, and its end when it arrives', () => {
    // Measured leak: the chunk is written during the run (`_payload`,
    // hooks/redlog-relay.py), and no row of the command says so — only a
    // command_end ever declares `output_streamed`. Marking the start while the
    // command ran therefore exported the chunk, and kept exporting it if the
    // shell was killed and no end row ever came.
    start('s14', 'c14', 'nmap -p- 10.0.0.9 &', 1000)
    chunk('ch14', 'c14', 1100, { streamed: true, late: false, seq: 1, stdout: 'open 22\n' })
    excludeRow('s14')
    expect(excludedAmong(['s14', 'ch14'])).toEqual(['ch14', 's14'])

    end('e14', 'c14', 'nmap -p- 10.0.0.9 &', 2000, { output_streamed: true })
    expect(excludedAmong(['s14', 'ch14', 'e14'])).toEqual(['ch14', 'e14', 's14'])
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
    excludeRow('e3')
    excludeRow('m1')
    excludeRow('s5')
    expect(excludedAmong(['s3', 'e3', 's4', 'e4', 'm1', 's5', 'a3', 'ch4'])).toEqual(['e3', 'm1', 's3', 's5'])
  })

  it('carries the background output of a command marked on its start row', () => {
    start('s6', 'c6', 'nmap -p- 10.0.0.5 &', 1000)
    end('e6', 'c6', 'nmap -p- 10.0.0.5 &', 2000, { output_streamed: true })
    chunk('ch6', 'c6', 2100, { streamed: true, seq: 1, stdout: 'open 22\n' })
    excludeRow('s6')
    expect(excludedAmong(['s6', 'e6', 'ch6'])).toEqual(['ch6', 'e6', 's6'])
  })

  it('clears the pair as one: a withhold on either row, a clear on either row', () => {
    // Withheld on the end, cleared from the start: the pair clears.
    start('s9', 'c9', 'whoami', 1000)
    end('e9', 'c9', 'whoami', 1100)
    excludeRow('e9')
    excludeRow('s9', 'clear')
    expect(excludedAmong(['s9', 'e9'])).toEqual([])

    // Withheld again: one write on one row, and both rows are out.
    excludeRow('s9')
    expect(excludedAmong(['s9', 'e9'])).toEqual(['e9', 's9'])

    // Both rows withheld — what two clicks leave — and one clear on either row
    // takes both back.
    start('s10', 'c10', 'sleep 5 &', 1200)
    end('e10', 'c10', 'sleep 5 &', 1300)
    excludeRow('s10')
    excludeRow('e10')
    excludeRow('e10', 'clear')
    expect(excludedAmong(['s10', 'e10'])).toEqual([])
  })

  it('leaves the marked command out of events.jsonl end to end, start row included', async () => {
    // The bundle reads delivery marks through `deliver`, and judges rows by
    // their stamp and the scope it is handed.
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
    // The command that was not marked, the mark itself and the scope version the
    // plan wrote first (system rows always leave; Spec 077 FR-115).
    expect(resolved.plan!.counts.included).toBe(4)
  })
})
