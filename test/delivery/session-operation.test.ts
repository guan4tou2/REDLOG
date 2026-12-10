// Spec 077 FR-008 and FR-022 item 3 — does a withhold on a command reach the
// interactive output recorded for it?
//
// `hooks/redlog-session.py` records an interactive session started from a shell
// command (`ssh admin@<host>`, `nc -lvnp 4444` wrapped by the helper) as three
// kinds of row: `session_start`, one `session_output` per chunk, `session_end`.
// Every one of them carries the command's `command_id`. FR-022 item 3 and R10
// call that whole interaction the output of the command that opened it.
//
// A delivery mark is resolved per operation (`resolveMarks`, `state.ts`), and an
// operation is what `operationKey` (`activity-projection.ts`) says it is. Its
// command arm used to join only `command_start`, `command_end`,
// `command_output` and `command`; a `session_*` row fell to the per-row arm.
// This file measured what that did to a withhold, with the real `ingest()`,
// `writeDeliveryMark`, `loadDeliveryRequest` and `deliver()`.
//
// Two commands, the two cases that differ in their scope answer:
//
//   - `ssh admin@10.0.0.5`, in scope. Since ruling 20 the session rows take the
//     command's target, so on their own they are `deliver` / `in-scope`.
//   - `nc -lvnp 4444`, no target. On their own the session rows are `ask`.
//
// Measured 2026-12-04 and again 2026-12-10, before the change: a withhold on
// the command, by `command_id` or on its `command_end` row, withheld
// `command_start` and `command_end` only. The ssh session's `session_start`,
// `session_output` and `session_end` stayed `deliver` / `in-scope` — everything
// typed and printed in the session left with the export — and the nc
// session's stayed `ask`.
//
// Owner ruling 56 (docs/records/2026-12-10): the session rows are part of the
// command's operation. `operationKey` now says so, and these cases pin it in
// both directions.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { requires } from '../helpers/requires'

const sqlite = requires('better-sqlite3')

type Load = typeof import('../../src/core/delivery/load')
type Marks = typeof import('../../src/core/delivery/marks')
type Queries = typeof import('../../src/core/db/event-queries')
type Ingest = typeof import('../../src/core/ingest')
type Plan = typeof import('../../src/core/export-plan')
type DeliverMod = typeof import('../../src/core/delivery/deliver')
type Groups = typeof import('../../src/core/delivery/groups')
type Selector = import('../../src/core/delivery/selectors').Selector
type Ev = import('../../src/core/db/events').RedLogEvent

const OP = { engagementId: 'eng-1', operatorId: 'op-1' }
const HOST = '10.0.0.5'
const SCOPE = { targets: [HOST], excludeTargets: [] }

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}
let L: Load
let M: Marks
let Q: Queries
let I: Ingest
let P: Plan
let D: DeliverMod
let G: Groups

/** The rows `<command>` and its PTY session send, in the order they arrive:
 *  the shell hook's start, hooks/redlog-session.py's start, two chunks and
 *  end, then the shell hook's end. Shapes as in session-target.test.ts. */
function sessionCommand(command: string, commandId: string): Map<string, Ev> {
  const session = { source: 'external-session', terminalId: `sess-${commandId}`, captured_by: 'redlog-session', command_id: commandId }
  const items: Array<[string, Record<string, unknown>]> = [
    ['command_start', { subtype: 'command_start', command, command_id: commandId, shell: 'zsh', terminalId: 't1', cwd: '/home/op' }],
    ['session_start', { subtype: 'session_start', command, ...session, segmentBytes: 65536, stdout_stderr: 'merged' }],
    ['session_output#1', { subtype: 'session_output', stdout: 'uid=0(root) gid=0(root)\r\n', sequence: 1, bytes: 25, ...session }],
    ['session_output#2', { subtype: 'session_output', stdout: 'cat /root/.ssh/id_rsa\r\n', sequence: 2, bytes: 23, ...session }],
    ['session_end', { subtype: 'session_end', exitCode: 0, ...session }],
    ['command_end', { subtype: 'command_end', command, command_id: commandId, shell: 'zsh', terminalId: 't1', exit_code: 0, duration_sec: 30, cwd: '/home/op' }]
  ]
  const out = new Map<string, Ev>()
  for (const [label, data] of items) {
    const e = I.ingestEvent('shell', data, OP)
    expect(e, `${label} was not written`).not.toBeNull()
    out.set(label, e as Ev)
  }
  return out
}

/** Each labelled row's delivery state after `mark`, as `deliver()` reports it
 *  from the project. A withheld chained row is a stub; `ask` leaves as
 *  `unanswered`. */
function statesAfter(rows: Map<string, Ev>, selector: Selector): Record<string, string> {
  M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector }, OP)
  const asked = Q.queryEvents({ limit: 100_000 })
  const request = L.loadDeliveryRequest({ rows: asked, basis: P.takeExportSnapshot(), scope: SCOPE, includeOutOfScope: false })
  const byId = new Map<string, string>()
  for (const item of D.deliver(request)) {
    if (item.kind === 'row') byId.set(item.row.id, `deliver/${item.reason}`)
    else if (item.kind === 'stub') byId.set(item.id, `withhold/${item.withheld}`)
  }
  const out: Record<string, string> = {}
  for (const [label, row] of rows) out[label] = byId.get(row.id) ?? 'missing'
  return out
}

/** The question groups the export would put to the operator afterwards. */
function questionsAfter(): Array<{ key: string; ids: string[] }> {
  const asked = Q.queryEvents({ limit: 100_000 })
  const request = L.loadDeliveryRequest({ rows: asked, basis: P.takeExportSnapshot(), scope: SCOPE, includeOutOfScope: false })
  return G.questionGroups(request).map((g) => ({ key: g.key, ids: g.ids }))
}

const ALL_WITHHELD = (rows: Map<string, Ev>): Record<string, string> =>
  Object.fromEntries([...rows.keys()].map((label) => [label, 'withhold/operator-excluded']))

sqlite.describe('a withhold on a session command reaches its PTY session rows (FR-008, FR-022 item 3)', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-session-op-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    // The bundled tool→target pack, as the plugin host registers it at startup,
    // so `ssh admin@<host>` is filed under the host.
    const extractors = await import('../../src/core/target-extractor')
    const pack = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'plugins', 'builtin-tools', 'plugin.json'), 'utf8')) as
      { contributes?: { targetExtractors?: Array<{ cmd: string; extract?: string; flags?: string; strategy?: string; param?: string }> } }
    extractors.registerTargetExtractors('builtin-tools', pack.contributes?.targetExtractors ?? [], 'bundled')
    L = await import('../../src/core/delivery/load')
    M = await import('../../src/core/delivery/marks')
    Q = await import('../../src/core/db/event-queries')
    I = await import('../../src/core/ingest')
    P = await import('../../src/core/export-plan')
    D = await import('../../src/core/delivery/deliver')
    G = await import('../../src/core/delivery/groups')
  })

  afterEach(async () => {
    (await import('../../src/core/target-extractor')).unregisterTargetExtractors('builtin-tools')
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // The control: with no mark, the two commands answer as ruling 20 and
  // FR-022 say. Without it, the cases below could pass for the wrong reason.
  it('control: no mark, ssh in scope is delivered and nc is asked about', () => {
    const ssh = sessionCommand(`ssh admin@${HOST}`, 'c-ssh')
    const nc = sessionCommand('nc -lvnp 4444', 'c-nc')
    const asked = Q.queryEvents({ limit: 100_000 })
    const request = L.loadDeliveryRequest({ rows: asked, basis: P.takeExportSnapshot(), scope: SCOPE, includeOutOfScope: false })
    const byId = new Map<string, string>()
    for (const item of D.deliver(request)) {
      if (item.kind === 'row') byId.set(item.row.id, `deliver/${item.reason}`)
      else if (item.kind === 'stub') byId.set(item.id, `withhold/${item.withheld}`)
    }
    for (const [label, row] of ssh) expect(byId.get(row.id), `ssh ${label}`).toBe('deliver/in-scope')
    for (const [label, row] of nc) expect(byId.get(row.id), `nc ${label}`).toBe('withhold/unanswered')
    // One question for the nc command and its session, not one for the command
    // and more for the session rows.
    expect(G.questionGroups(request).map((g) => g.ids.length)).toEqual([nc.size])
  })

  it('ssh in scope, withheld by command_id: every row of the session is withheld', () => {
    const ssh = sessionCommand(`ssh admin@${HOST}`, 'c-ssh')
    const got = statesAfter(ssh, { t: 'command_id', commandId: 'c-ssh' })
    expect(got).toEqual(ALL_WITHHELD(ssh))
  })

  it('ssh in scope, withheld on its command_end row: every row of the session is withheld', () => {
    const ssh = sessionCommand(`ssh admin@${HOST}`, 'c-ssh')
    const got = statesAfter(ssh, { t: 'ids', ids: [ssh.get('command_end')!.id] })
    expect(got).toEqual(ALL_WITHHELD(ssh))
  })

  it('nc with no target, withheld by command_id: every row is withheld and none is asked about again', () => {
    const nc = sessionCommand('nc -lvnp 4444', 'c-nc')
    const got = statesAfter(nc, { t: 'command_id', commandId: 'c-nc' })
    const questions = questionsAfter()
    expect(got).toEqual(ALL_WITHHELD(nc))
    expect(questions).toEqual([])
  })

  // The reverse direction: one chunk withholds the whole operation, as a
  // `command_output` chunk does. Before the ruling only the marked chunk was
  // withheld.
  it('a withhold on one chunk of the session withholds the command that opened it', () => {
    const ssh = sessionCommand(`ssh admin@${HOST}`, 'c-ssh')
    const got = statesAfter(ssh, { t: 'ids', ids: [ssh.get('session_output#2')!.id] })
    expect(got).toEqual(ALL_WITHHELD(ssh))
  })

  // What the ruling does not reach. The built-in terminal's recording rows
  // carry no `command_id`: each is a row of its own. Two panes' rows must not
  // fall into one operation for lacking the same id, and a withhold on a
  // command run in a pane leaves its recording rows as they were.
  it('a session row with no command_id is a row of its own', () => {
    const pane = (n: number) => ({ source: 'builtin-terminal', terminalId: `pane-${n}`, recordingId: `rec-${n}` })
    const one = I.ingestEvent('shell', { subtype: 'session_start', ...pane(1) }, OP) as Ev
    const two = I.ingestEvent('shell', { subtype: 'session_start', ...pane(2) }, OP) as Ev
    const start = I.ingestEvent('shell', { subtype: 'command_start', command: 'id', command_id: 'c-id', shell: 'zsh', ...pane(1) }, OP) as Ev
    const end = I.ingestEvent('shell', { subtype: 'command_end', command: 'id', command_id: 'c-id', shell: 'zsh', exit_code: 0, ...pane(1) }, OP) as Ev
    const rows = new Map<string, Ev>([['one', one], ['two', two], ['command_start', start], ['command_end', end]])
    const afterCommand = statesAfter(rows, { t: 'command_id', commandId: 'c-id' })
    expect(afterCommand.command_start).toBe('withhold/operator-excluded')
    expect(afterCommand.command_end).toBe('withhold/operator-excluded')
    expect(afterCommand.one).not.toBe('withhold/operator-excluded')
    expect(afterCommand.two).not.toBe('withhold/operator-excluded')
    const afterOne = statesAfter(rows, { t: 'ids', ids: [one.id] })
    expect(afterOne.one).toBe('withhold/operator-excluded')
    expect(afterOne.two).not.toBe('withhold/operator-excluded')
    expect(afterOne.two).not.toBe('missing')
  })

  // The inspector's toggle reads `exclusionStatus`; a read of one row takes
  // `loadClosureRequest`. Both have to say what the export says, for every row
  // and whichever row the mark reached the operation through. A `terminal`
  // mark is the case that broke: it names a terminal id, and the command's
  // rows and its session's rows carry different ones (review, 2026-12-10).
  it('the inspector and a one-row read agree with the export, whichever row the mark names', () => {
    const selectors = (rows: Map<string, Ev>): Selector[] => [
      { t: 'command_id', commandId: 'c-ssh' },
      { t: 'ids', ids: [rows.get('session_output#1')!.id] },
      { t: 'terminal', terminalId: 'sess-c-ssh', from: 0, to: null },
      { t: 'terminal', terminalId: 't1', from: 0, to: null }
    ]
    const ssh = sessionCommand(`ssh admin@${HOST}`, 'c-ssh')
    for (const selector of selectors(ssh)) {
      const exported = statesAfter(ssh, selector)
      expect(exported, JSON.stringify(selector)).toEqual(ALL_WITHHELD(ssh))
      const basis = P.takeExportSnapshot()
      for (const [label, row] of ssh) {
        expect(L.exclusionStatus(row.id).excluded, `inspector, ${label}, ${selector.t}`).toBe(true)
        const one = L.loadClosureRequest({ rows: [row], basis, scope: SCOPE, includeOutOfScope: false })
        const [item] = [...D.deliver(one)].filter((i) => i.kind === 'row' || i.kind === 'stub')
        expect(item.kind === 'stub' ? `withhold/${item.withheld}` : item.kind, `one-row read, ${label}, ${selector.t}`).toBe('withhold/operator-excluded')
      }
      // Taken back on the command: the whole operation is released, by the
      // same three readers.
      M.writeDeliveryMark({ decision: 'clear', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'c-ssh' } }, OP)
      for (const [label, row] of ssh) expect(L.exclusionStatus(row.id).excluded, `cleared, ${label}, ${selector.t}`).toBe(false)
    }
  })
})
