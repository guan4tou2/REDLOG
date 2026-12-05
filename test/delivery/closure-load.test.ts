// Spec 077 T016, slice D5b — the SQL read of the closure returns the pure
// closure, and `deliver` over it equals `deliver` over `loadDeliveryRequest`.
//
// A temp project is seeded through the real door with one of each kind the
// closure follows: a shell command (start, an output chunk with and without
// `terminalId`, end), an HTTP flow (logged tier), an AI tool call, a derived row
// whose source is a command, a derived row whose source is a marker, and rows
// that belong to none of them. The rows asked about are chosen so that each of
// (a), (b) and (c) of `closure.ts` adds rows. A row written after the basis that
// shares an operation with an asked row must not be in the snapshot.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { requires } from '../helpers/requires'

const sqlite = requires('better-sqlite3')

type Ev = import('../../src/core/db/events').RedLogEvent
const OP = { engagementId: 'eng-1', operatorId: 'op-1' }
const IN = '10.0.0.5'
const OUT = '10.9.9.9'
const SCOPE = { targets: [IN], excludeTargets: [], personalDomains: [] }

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}

sqlite.describe('the closure read (Spec 077 T016, D5b)', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-closure-load-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
  })

  afterEach(() => {
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('loads the asked rows, their sources and their operations, and nothing else; deliver agrees with the whole read', async () => {
    const { ingest, ingestEvent } = await import('../../src/core/ingest')
    const { loadClosureRequest, loadDeliveryRequest } = await import('../../src/core/delivery/load')
    const { deliver } = await import('../../src/core/delivery/deliver')
    const { writeDeliveryMark } = await import('../../src/core/delivery/marks')
    const { takeExportSnapshot } = await import('../../src/core/export-plan')
    const { queryEventById } = await import('../../src/core/db/event-queries')
    const { deliveryClosure } = await import('../../src/core/delivery/closure')
    const { judgingRow } = await import('../../src/core/delivery/judging-row')

    const put = (agentType: string, data: Record<string, unknown>, targetId = IN): Ev => {
      const e = ingestEvent(agentType, data, { ...OP, targetId, targetVia: 'explicit' })
      expect(e, `${agentType} ${String(data.subtype)} was not written`).not.toBeNull()
      return e as Ev
    }
    const shell = (subtype: string, commandId: string, extra: Record<string, unknown> = {}, target = IN): Ev =>
      put('shell', { subtype, command_id: commandId, shell: 'zsh', command: `nmap ${commandId}`, ...extra }, target)

    // Command A: asked through its first output chunk. Its other rows come in by (c); its end is written after the basis.
    const aStart = shell('command_start', 'cmd-a', { terminalId: 't1' })
    const aOut = shell('command_output', 'cmd-a', { terminalId: 't1' })
    const aOutNoTerminal = shell('command_output', 'cmd-a')
    // Command B: only its derived row is asked; B's start comes in by (b), B's end by (c).
    const bStart = shell('command_start', 'cmd-b', { terminalId: 't2' }, OUT)
    const bEnd = shell('command_end', 'cmd-b', { terminalId: 't2', exit_code: 0 }, OUT)
    const derivedOfB = ingest({
      agentType: 'loot', data: { subtype: 'loot', _causes: [bStart.id] }, ...OP, targetId: OUT, targetVia: 'command', derived: true
    }).event as Ev
    expect(derivedOfB, 'the derived row was not written').not.toBeNull()
    // A derived row whose source is a marker: the judging code refuses to follow it, the closure still carries it.
    const marker = put('marker', { subtype: 'marker', title: 'note' })
    const derivedOfMarker = ingest({
      agentType: 'loot', data: { subtype: 'loot', _causes: [marker.id] }, ...OP, targetId: IN, targetVia: 'command', derived: true
    }).event as Ev
    // An HTTP flow (logged): asked through its request row; response and chunk come in by (c).
    const flow = (subtype: string, flowId: string): Ev => put('scanner', { subtype, flow_id: flowId, method: 'GET', url: `https://${IN}/${flowId}`, status: 200 })
    const f1Req = flow('http_request_start', 'flow-1')
    const f1Res = flow('http_response', 'flow-1')
    const f1Chunk = flow('http_response_chunk', 'flow-1')
    const f2Req = flow('http_request_start', 'flow-2')
    // An AI tool call: asked through the call; the result comes in by (c).
    const tool = (subtype: string): Ev => put('agent', { subtype, agent: 'claude', session_id: 'sess-1', tool_use_id: 'tu-1' })
    const toolCall = tool('tool_call')
    const toolResult = tool('tool_result')
    // Rows that belong to none of the above.
    const plain = put('browser', { subtype: 'page', url: 'https://example.test' })
    const otherCommand = shell('command_start', 'cmd-z', { terminalId: 't9' })

    // Marks of two kinds: one on a command, one on rows by id.
    writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'command_id', commandId: 'cmd-a' } }, OP)
    writeDeliveryMark({ decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids: [f1Req.id, toolCall.id, derivedOfB.id, bStart.id] } }, OP)

    const basis = takeExportSnapshot()
    // After the basis, in an asked row's operation, and in a flow it follows.
    const late = shell('command_end', 'cmd-a', { terminalId: 't1', exit_code: 0 })
    const lateChunk = flow('http_response_chunk', 'flow-1')

    const askedIds = [aOut.id, derivedOfB.id, derivedOfMarker.id, f1Req.id, toolCall.id]
    const asked = askedIds.map((id) => queryEventById(id) as Ev)
    expect(asked.every((r) => r !== null)).toBe(true)
    const input = { rows: asked, basis, scope: SCOPE, includeOutOfScope: false }

    const small = loadClosureRequest(input)
    const whole = loadDeliveryRequest(input)

    // The loaded snapshot is exactly the pure closure, computed over the whole read.
    const wholeRows = whole.snapshot as ReturnType<typeof judgingRow>[]
    const expected = deliveryClosure(asked.map((r) => judgingRow(r)), {
      rowsById: (ids) => wholeRows.filter((r) => ids.includes(r.id)),
      rowsOfOperations: (refs) => wholeRows.filter((r) => {
        const d = r.data
        return (typeof d.command_id === 'string' && refs.commandIds.includes(d.command_id))
          || (typeof d.flow_id === 'string' && refs.flowIds.includes(d.flow_id))
          || (typeof d.tool_use_id === 'string' && refs.toolUseIds.includes(d.tool_use_id))
      })
    })
    const ids = (rows: readonly { id: string }[]): string[] => rows.map((r) => r.id).sort()
    expect(ids(small.snapshot)).toEqual(ids(expected))

    // Each of (a), (b), (c) added rows, and the rows outside it are not here.
    const inSnapshot = new Set(small.snapshot.map((r) => r.id))
    for (const row of [aOut, derivedOfB, derivedOfMarker, f1Req, toolCall]) expect(inSnapshot.has(row.id), `(a) ${row.id}`).toBe(true)
    for (const row of [bStart, marker]) expect(inSnapshot.has(row.id), `(b) ${row.id}`).toBe(true)
    for (const row of [aStart, aOutNoTerminal, bEnd, f1Res, f1Chunk, toolResult]) expect(inSnapshot.has(row.id), `(c) ${row.id}`).toBe(true)
    for (const row of [f2Req, plain, otherCommand]) expect(inSnapshot.has(row.id), `outside ${row.id}`).toBe(false)
    // Written after the basis: not in it, though it shares an operation with an asked row.
    for (const row of [late, lateChunk]) expect(inSnapshot.has(row.id), `after the basis ${row.id}`).toBe(false)
    expect(inSnapshot.size).toBeLessThan(wholeRows.length)

    // The rest of the request is the whole read's.
    expect(small.chainHead).toEqual(whole.chainHead)
    expect(small.marks).toEqual(whole.marks)

    // `deliver` over the one equals `deliver` over the other.
    const shape = (request: typeof small) => {
      const items = [...deliver(request)]
      const summary = items.find((i) => i.kind === 'summary')
      if (summary?.kind !== 'summary') throw new Error('no summary')
      const { marks, ...rest } = summary
      const { selectorsUnresolvable: _unresolvable, ...markCounts } = marks
      return {
        items: items.filter((i) => i.kind !== 'summary').map((i) => i.kind === 'row'
          ? { kind: i.kind, id: i.row.id, reason: i.reason, redacted: i.redacted } : i),
        rest, markCounts
      }
    }
    const answered = shape(small)
    expect(answered).toEqual(shape(whole))
    // Not an empty comparison: the command's withhold took its output chunk, the ids mark delivered the others.
    const byId = new Map(answered.items.map((i) => [(i as { id: string }).id, i as { kind: string; reason?: string }]))
    expect(byId.get(aOut.id)).toMatchObject({ kind: 'stub' })
    expect(byId.get(f1Req.id)).toMatchObject({ kind: 'row', reason: 'answer' })
  })

  it('throws, as the whole read does, when the basis names no chained row', async () => {
    const { loadClosureRequest } = await import('../../src/core/delivery/load')
    const { takeExportSnapshot } = await import('../../src/core/export-plan')
    const { ingestEvent } = await import('../../src/core/ingest')
    const e = ingestEvent('shell', { subtype: 'command_start', command_id: 'c', shell: 'zsh', terminalId: 't' }, { ...OP, targetId: IN, targetVia: 'explicit' })
    expect(e).not.toBeNull()
    const basis = { ...takeExportSnapshot(), chainedMaxRowId: 99999 }
    expect(() => loadClosureRequest({ rows: [], basis, scope: SCOPE, includeOutOfScope: false })).toThrow('the basis names no chained row')
  })
})
