// Spec 077 T013 (a) — `loadDeliveryRequest`: `deliver`'s request, built from the
// project.
//
// Rows are real: a temp project, the real ingest door, the real query layer.
// Nothing here starts the API server, opens a window or writes outside the temp
// directory.
//
// The point of the file is the basis. A delivery worked out at a basis is the
// same delivery later: rows written after it are not in the snapshot, marks made
// after it are not read, and a row asked for that is not in the snapshot leaves
// as `unanswered` rather than as a guess.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from '../helpers/requires'

const sqlite = requires('better-sqlite3')

type Load = typeof import('../../src/core/delivery/load')
type Marks = typeof import('../../src/core/delivery/marks')
type Queries = typeof import('../../src/core/db/event-queries')
type Ingest = typeof import('../../src/core/ingest')
type Plan = typeof import('../../src/core/export-plan')
type Sanitize = typeof import('../../src/core/sanitize')
type DeliverMod = typeof import('../../src/core/delivery/deliver')
type Judging = typeof import('../../src/core/delivery/judging-row')
type Groups = typeof import('../../src/core/delivery/groups')
type Ev = import('../../src/core/db/events').RedLogEvent

const OP = { engagementId: 'eng-1', operatorId: 'op-1' }
const IN = '10.0.0.5'
const OTHER = '10.0.0.9'
const SCOPED = { targets: [IN, OTHER], excludeTargets: [] }

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}
let L: Load
let M: Marks
let Q: Queries
let I: Ingest
let P: Plan
let S: Sanitize
let D: DeliverMod
let J: Judging
let G: Groups

/** Every row the project holds, newest first, both tiers. */
const stored = (): Ev[] => Q.queryEvents({ limit: 100_000 })

const byId = (id: string): Ev => {
  const row = Q.queryEventById(id)
  expect(row, `${id} is not in the project`).not.toBeNull()
  return row as Ev
}

/** A command on `IN`: start, one output chunk, end. Returns the three ids.
 *  Each command's `command` text differs, because the chained tier drops a row
 *  whose (subtype, command, terminal) matches one written in the last 2 s. */
function command(commandId: string, target = IN): string[] {
  const text = `nmap -sV ${commandId}`
  const start = I.ingestEvent('shell', {
    subtype: 'command_start', command: text, command_id: commandId,
    shell: 'zsh', terminalId: 't1', cwd: '/work'
  }, { ...OP, targetId: target, targetVia: 'explicit' })
  const chunk = I.ingestEvent('shell', {
    subtype: 'command_output', command_id: commandId, stdout: 'line\n', sequence: 1,
    shell: 'zsh', terminalId: 't1'
  }, { ...OP, targetId: target, targetVia: 'explicit' })
  const end = I.ingestEvent('shell', {
    subtype: 'command_end', command: text, command_id: commandId, exit_code: 0,
    duration_sec: 1, shell: 'zsh', terminalId: 't1', cwd: '/work',
    completeness: 'complete', output_disposition: 'captured'
  }, { ...OP, targetId: target, targetVia: 'explicit' })
  return [start, chunk, end].map((e) => {
    expect(e, 'a command row was not written').not.toBeNull()
    return (e as Ev).id
  })
}

/** An HTTP exchange on `OTHER`: request and response. */
function exchange(flowId: string): string[] {
  const req = I.ingestEvent('scanner', {
    subtype: 'http_request_start', flow_id: flowId, method: 'GET', url: `https://${OTHER}/`, host: OTHER
  }, { ...OP, targetId: OTHER, targetVia: 'explicit' })
  const res = I.ingestEvent('scanner', {
    subtype: 'http_response', flow_id: flowId, status: 200, url: `https://${OTHER}/`, host: OTHER
  }, { ...OP, targetId: OTHER, targetVia: 'explicit' })
  return [req, res].map((e) => {
    expect(e, 'an HTTP row was not written').not.toBeNull()
    return (e as Ev).id
  })
}

/** An AI tool call. */
function toolCall(): string {
  const e = I.ingestEvent('agent', {
    subtype: 'tool_call', agent: 'claude-code', session_id: 's-1', tool_name: 'Bash', tool_use_id: 'tu-1'
  }, { ...OP, targetId: IN, targetVia: 'explicit' })
  expect(e, 'the tool call was not written').not.toBeNull()
  return (e as Ev).id
}

/** A `system` row. */
function systemRow(subtype: string): string {
  const e = I.ingestEvent('system', { subtype }, OP)
  expect(e, `the ${subtype} row was not written`).not.toBeNull()
  return (e as Ev).id
}

sqlite.describe('loadDeliveryRequest (Spec 077 T013 (a))', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-load-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    L = await import('../../src/core/delivery/load')
    M = await import('../../src/core/delivery/marks')
    Q = await import('../../src/core/db/event-queries')
    I = await import('../../src/core/ingest')
    P = await import('../../src/core/export-plan')
    S = await import('../../src/core/sanitize')
    D = await import('../../src/core/delivery/deliver')
    J = await import('../../src/core/delivery/judging-row')
    G = await import('../../src/core/delivery/groups')
  })

  afterEach(() => {
    // Ingesting an HTTP row opens http-body-index.db beside the project
    // database, and closeDB() does not close it. Windows refuses to delete a
    // directory that holds an open file, so the index is closed first.
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // ── 1. the request, built from the project ───────────────────────────────

  it('builds the snapshot, the marks and the rest from the project as it stood', () => {
    const cmd = command('cmd-1')
    const http = exchange('f-1')
    const tool = toolCall()
    const sys = systemRow('session_start')
    const all = [...cmd, ...http, tool, sys]

    const basis = P.takeExportSnapshot()
    const rows = stored()
    expect(rows.length, 'the project should hold the rows just written').toBe(all.length)

    const request = L.loadDeliveryRequest({
      rows,
      basis,
      scope: SCOPED,
      includeOutOfScope: false
    })

    // Every stored row, cut down to what the judging code reads.
    expect(request.snapshot.length).toBe(rows.length)
    const cut = new Map(request.snapshot.map((r) => [r.id, r]))
    for (const row of rows) expect(cut.get(row.id), `${row.id} is not in the snapshot`).toEqual(J.judgingRow(row))

    // The marks, read at the same basis.
    expect(request.marks).toEqual(M.readDeliveryMarks(basis))

    // The rest is what was handed in, untouched.
    expect(request.rows).toBe(rows)
    expect(request.scope).toBe(SCOPED)
    expect(request.includeOutOfScope).toBe(false)
    expect(request.isCleared(rows[0].id)).toBe(false)
    expect(request.replacementsOf(rows[0].id)).toEqual({})
  })

  it('delivers the same stream as the whole stored rows would', () => {
    const cmd = command('cmd-1')
    exchange('f-1')
    toolCall()
    systemRow('session_start')
    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'cmd-1' } }, OP)

    const basis = P.takeExportSnapshot()
    const rows = stored()
    const request = L.loadDeliveryRequest({ rows, basis, scope: SCOPED, includeOutOfScope: false })

    const fromLoad = [...D.deliver(request)]
    const fromWhole = [...D.deliver({ ...request, snapshot: rows })]
    expect(fromLoad).toEqual(fromWhole)

    // Not an empty comparison: the command is withheld and the rest is delivered.
    const stubs = fromLoad.filter((i): i is D.Stub => i.kind === 'stub')
    expect(stubs.map((s) => s.id).sort()).toEqual([...cmd].sort())
    expect(fromLoad.filter((i) => i.kind === 'row').length).toBeGreaterThan(0)
  })

  // ── 2. a frozen basis gives the same delivery later ──────────────────────

  it('gives the same delivery at the same basis after more rows and more marks', () => {
    const cmd = command('cmd-1')
    exchange('f-1')
    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'cmd-1' } }, OP)

    const basis = P.takeExportSnapshot()
    const asked = stored()
    const first = [...D.deliver(L.loadDeliveryRequest({ rows: asked, basis, scope: SCOPED, includeOutOfScope: false }))]
    expect(first.filter((i): i is D.Stub => i.kind === 'stub').map((s) => s.id).sort()).toEqual([...cmd].sort())

    // More rows, including another chunk of the same command; a `clear` for the
    // command; a `withhold` on the HTTP flow.
    I.ingestEvent('shell', {
      subtype: 'command_output', command_id: 'cmd-1', stdout: 'late\n', sequence: 2,
      shell: 'zsh', terminalId: 't1'
    }, { ...OP, targetId: IN, targetVia: 'explicit' })
    systemRow('session_end')
    M.writeDeliveryMark({ decision: 'clear', reason: 'answer', selector: { t: 'command_id', commandId: 'cmd-1' } }, OP)
    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'flow_ids', flowIds: ['f-1'] } }, OP)

    const again = [...D.deliver(L.loadDeliveryRequest({ rows: asked, basis, scope: SCOPED, includeOutOfScope: false }))]
    expect(again).toEqual(first)

    // And at a fresh basis it differs, so the comparison above is not empty.
    const fresh = [...D.deliver(L.loadDeliveryRequest({
      rows: stored(), basis: P.takeExportSnapshot(), scope: SCOPED, includeOutOfScope: false
    }))]
    expect(fresh).not.toEqual(first)
    const stubs = fresh.filter((i): i is D.Stub => i.kind === 'stub')
    // The command is delivered now; the HTTP exchange is withheld. The exchange
    // is a logged-tier row, and a withheld logged row leaves no stub (FR-042
    // item 5): it is counted in the summary and nowhere else.
    expect(stubs.some((s) => cmd.includes(s.id))).toBe(false)
    const summary = fresh[fresh.length - 1] as D.DeliverySummary
    expect(summary.withheld.operatorExcluded).toBe(2)
    expect(summary.tiers.logged.withheld.operatorExcluded).toBe(2)
  })

  // ── 3. the marks at or before the basis ──────────────────────────────────

  it('reads only the marks at or before the basis, with the same order each has without it', () => {
    command('cmd-1')
    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } }, OP)
    const basis = P.takeExportSnapshot()
    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-2'] } }, OP)

    const all = M.readDeliveryMarks()
    const atBasis = M.readDeliveryMarks(basis)
    expect(all.length).toBe(2)
    expect(atBasis.length).toBe(1)
    expect(atBasis[0]).toEqual(all[0])
  })

  // ── 4. a row written after the basis ─────────────────────────────────────

  it('leaves a row written after the basis unanswered, and counts it', () => {
    command('cmd-1')
    const basis = P.takeExportSnapshot()
    const late = command('cmd-2')

    const items = [...D.deliver(L.loadDeliveryRequest({
      rows: stored(), basis, scope: SCOPED, includeOutOfScope: false
    }))]
    const stubs = items.filter((i): i is D.Stub => i.kind === 'stub')
    expect(stubs.map((s) => s.id).sort()).toEqual([...late].sort())
    expect(stubs.every((s) => s.withheld === 'unanswered')).toBe(true)
    const summary = items[items.length - 1] as D.DeliverySummary
    expect(summary.withheld.unanswered).toBe(late.length)
  })

  // ── 5. a sanitized value ─────────────────────────────────────────────────

  it('carries the sanitized replacement, and counts the row as redacted', () => {
    const [start] = command('cmd-1')
    // A span on the row's own `command`, as a producer attaches one: `sanitize`
    // masks only fields a row carries a span for.
    const withSpan = I.ingestEvent('shell', {
      subtype: 'command_start', command: 'grep -r SAMPLEWORD /work/notes', command_id: 'cmd-span',
      shell: 'zsh', terminalId: 't2', cwd: '/work',
      redactions: [{ field: 'command', start: 8, end: 18, pattern: 'denylist', hint: 'custom' }]
    }, { ...OP, targetId: IN, targetVia: 'explicit' })
    expect(withSpan, 'the row with a span was not written').not.toBeNull()
    S.sanitize({
      eventIds: [(withSpan as Ev).id],
      fields: ['command'],
      operatorId: OP.operatorId,
      engagementId: OP.engagementId
    })

    const items = [...D.deliver(L.loadDeliveryRequest({
      rows: stored(), basis: P.takeExportSnapshot(), scope: SCOPED, includeOutOfScope: false
    }))]
    const delivered = items.find((i): i is D.DeliveredRow<Ev> => i.kind === 'row' && i.row.id === (withSpan as Ev).id)
    expect(delivered, 'the sanitized row was not delivered').toBeDefined()
    expect(delivered!.row.data.command).toBe(`grep -r ${'•'.repeat(10)} /work/notes`)
    expect(delivered!.redacted).toBe(true)
    expect((items[items.length - 1] as D.DeliverySummary).redacted).toBe(1)
    // The unsanitized command is untouched.
    const plain = items.find((i): i is D.DeliveredRow<Ev> => i.kind === 'row' && i.row.id === start)
    expect(plain!.redacted).toBe(false)
  })

  // ── 6. the read does not finish ──────────────────────────────────────────

  it('throws when the snapshot read says there is more and hands back no cursor', () => {
    command('cmd-1')
    const basis = P.takeExportSnapshot()
    // The page size is 512, so a project of a few rows never pages. The read is
    // made to claim more without a cursor, which is the shape a broken page has.
    const spy = vi.spyOn(Q, 'queryEventsPage').mockReturnValue({ items: [], hasMore: true, nextCursor: null })
    try {
      expect(() => L.loadDeliveryRequest({ rows: [], basis, scope: SCOPED, includeOutOfScope: false }))
        .toThrow('loadDeliveryRequest: the read did not finish')
    } finally {
      spy.mockRestore()
    }
  })

  it('throws when the marks read says there is more and hands back no cursor', () => {
    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: ['e-1'] } }, OP)
    const spy = vi.spyOn(Q, 'queryEventsPage').mockReturnValue({ items: [], hasMore: true, nextCursor: null })
    try {
      expect(() => M.readDeliveryMarks()).toThrow('readDeliveryMarks: the read did not finish')
    } finally {
      spy.mockRestore()
    }
  })

  it('throws when the snapshot read says there is more and hands back the same cursor', () => {
    command('cmd-1')
    const basis = P.takeExportSnapshot()
    // Finite: a loop that no longer checks the cursor ends on the third page
    // and nothing throws, so the case fails instead of hanging.
    const spy = vi.spyOn(Q, 'queryEventsPage')
      .mockReturnValueOnce({ items: [], hasMore: true, nextCursor: 'c-1' })
      .mockReturnValueOnce({ items: [], hasMore: true, nextCursor: 'c-1' })
      .mockReturnValue({ items: [], hasMore: false, nextCursor: null })
    try {
      expect(() => L.loadDeliveryRequest({ rows: [], basis, scope: SCOPED, includeOutOfScope: false }))
        .toThrow('loadDeliveryRequest: the read did not finish')
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
  })

  it('throws when the marks read says there is more and hands back the same cursor', () => {
    const spy = vi.spyOn(Q, 'queryEventsPage')
      .mockReturnValueOnce({ items: [], hasMore: true, nextCursor: 'c-1' })
      .mockReturnValueOnce({ items: [], hasMore: true, nextCursor: 'c-1' })
      .mockReturnValue({ items: [], hasMore: false, nextCursor: null })
    try {
      expect(() => M.readDeliveryMarks()).toThrow('readDeliveryMarks: the read did not finish')
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
  })

  // ── 7. more rows than one page ───────────────────────────────────────────

  it('pages past 512 rows: the snapshot is every stored row, not one page', () => {
    // 600 `system` rows through the real ingest door. The page size is 512, so
    // without the paging loop the snapshot would hold 512 of them and 88 rows
    // would leave as `unanswered` — silently, since a short snapshot is a
    // plausible-looking answer.
    const ids: string[] = []
    for (let i = 0; i < 600; i += 1) ids.push(systemRow('session_start'))

    const basis = P.takeExportSnapshot()
    const rows = stored()
    expect(rows.length).toBe(600)

    const request = L.loadDeliveryRequest({ rows, basis, scope: SCOPED, includeOutOfScope: false })
    expect(request.snapshot.length).toBe(600)
    expect(request.snapshot.map((r) => r.id).sort()).toEqual([...ids].sort())
  })

  // ── 8. the chain head (T022) ─────────────────────────────────────────────

  it('carries the last chained row at the basis as the head: its id and its hash', () => {
    command('cmd-1')
    exchange('f-1')
    systemRow('session_start')

    const basis = P.takeExportSnapshot()
    const rows = stored()
    const request = L.loadDeliveryRequest({ rows, basis, scope: SCOPED, includeOutOfScope: false })

    // The head is the row whose chain position is the basis's bound, and the
    // hash is that row's own — the value a verifier recomputes, not a digest of
    // the head taken here.
    const head = Q.queryEventById(request.chainHead!.id) as Ev
    expect(head.tier).toBe('chained')
    expect(head.rowId).toBe(basis.chainedMaxRowId)
    expect(request.chainHead).toEqual({ id: head.id, hash: head.hash })
  })

  it('a basis taken before any chained row has a null head', () => {
    const basis = P.takeExportSnapshot()
    expect(basis.chainedMaxRowId).toBe(0)
    const request = L.loadDeliveryRequest({ rows: [], basis, scope: SCOPED, includeOutOfScope: false })
    expect(request.chainHead).toBeNull()
  })

  it('the head does not move when rows are written after the basis', () => {
    command('cmd-1')
    const basis = P.takeExportSnapshot()
    const rows = stored()
    const first = L.loadDeliveryRequest({ rows, basis, scope: SCOPED, includeOutOfScope: false })

    command('cmd-2')
    systemRow('session_start')
    const second = L.loadDeliveryRequest({ rows: stored(), basis, scope: SCOPED, includeOutOfScope: false })
    expect(second.chainHead).toEqual(first.chainHead)
  })

  it('the head is the last chained row by chain position, not the newest by timestamp', () => {
    command('cmd-1')
    // Written last and dated an hour earlier (`occurredAt` lands in
    // `timestamp`): the snapshot is read newest first by timestamp, so this row
    // comes out last, and it is still the head.
    const last = I.ingestEvent('system', { subtype: 'session_start' }, {
      ...OP, occurredAt: Date.now() - 60 * 60 * 1000
    })
    expect(last, 'the backdated row was not written').not.toBeNull()

    const basis = P.takeExportSnapshot()
    const rows = stored()
    const request = L.loadDeliveryRequest({ rows, basis, scope: SCOPED, includeOutOfScope: false })

    // The premise: by timestamp another row is newer.
    expect(rows[0].id).not.toBe((last as Ev).id)
    expect(request.chainHead!.id).toBe((last as Ev).id)
  })

  it('the head is a chained row: a logged row with the same rowid is not it', () => {
    // The two tiers number their rows separately, so a logged row can carry the
    // rowid the basis names for the chained tier. The exchanges are written
    // first, so those rows are older and are read after the head.
    exchange('f-1')
    exchange('f-2')
    exchange('f-3')
    exchange('f-4')
    command('cmd-1')

    const basis = P.takeExportSnapshot()
    const rows = stored()
    // The premise: a logged row has the rowid the basis names for the chain.
    expect(rows.some((r) => r.tier === 'logged' && r.rowId === basis.chainedMaxRowId)).toBe(true)

    const request = L.loadDeliveryRequest({ rows, basis, scope: SCOPED, includeOutOfScope: false })
    const head = Q.queryEventById(request.chainHead!.id) as Ev
    expect(head.tier).toBe('chained')
    expect(head.rowId).toBe(basis.chainedMaxRowId)
  })

  it('a basis that names a chained row the project does not hold throws', () => {
    command('cmd-1')
    const basis = { ...P.takeExportSnapshot(), chainedMaxRowId: 9999 }
    expect(() => L.loadDeliveryRequest({ rows: stored(), basis, scope: SCOPED, includeOutOfScope: false }))
      .toThrow(/basis names no chained row/)
  })

  // ── the question groups of a loaded request (T031) ───────────────────────

  it('the question groups of a loaded request: the key reads the whole row, the hint the cut-down snapshot', () => {
    const write = (data: Record<string, unknown>, target?: string): Ev => {
      const e = I.ingestEvent('shell', { shell: 'zsh', terminalId: 't1', ...data }, target ? { ...OP, targetId: target, targetVia: 'explicit' } : OP)
      expect(e, 'a row was not written').not.toBeNull()
      return e as Ev
    }
    // A command with no target and its output, then a command on `IN` in the same terminal.
    const bare = write({ subtype: 'command_start', command: 'sudo whoami', command_id: 'c-bare', cwd: '/work' })
    const out = write({ subtype: 'command_output', command_id: 'c-bare', stdout: 'root\n', sequence: 1 })
    write({ subtype: 'command_start', command: 'nmap -sV x', command_id: 'c-in', cwd: '/work' }, IN)

    const basis = P.takeExportSnapshot()
    const request = L.loadDeliveryRequest({ rows: stored(), basis, scope: SCOPED, includeOutOfScope: false })

    // The premise: the snapshot's copy of the command does not carry `command`.
    const cut = request.snapshot.find((r) => r.id === bare.id)
    expect(cut && 'command' in cut.data).toBe(false)

    // `stored()` is newest first, so the output comes before its command.
    expect(G.questionGroups(request)).toEqual([{ key: 'cmd:whoami', ids: [out.id, bare.id], sessions: 1, hint: IN }])
  })
})
