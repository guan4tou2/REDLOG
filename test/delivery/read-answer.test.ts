// Spec 077 T016 — `read-answer.ts`: what an API read hands `deliver` and takes
// back. Real rows in a temp project, the real ingest door; no port, no window.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { requires } from '../helpers/requires'

const sqlite = requires('better-sqlite3')

type Answer = typeof import('../../src/core/delivery/read-answer')
type DeliverMod = typeof import('../../src/core/delivery/deliver')
type Marks = typeof import('../../src/core/delivery/marks')
type Queries = typeof import('../../src/core/db/event-queries')
type Ingest = typeof import('../../src/core/ingest')
type Ev = import('../../src/core/db/events').RedLogEvent

const OP = { engagementId: 'eng-1', operatorId: 'op-1' }
const IN = '10.0.0.5'
const SCOPE = { targets: [IN], excludeTargets: [], personalDomains: [] }

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}
let A: Answer
let D: DeliverMod
let M: Marks
let Q: Queries
let I: Ingest

/** A command on `IN`: one command_start row. */
function command(commandId: string): string {
  const e = I.ingestEvent('shell', {
    subtype: 'command_start', command: `nmap -sV ${commandId}`, command_id: commandId,
    shell: 'zsh', terminalId: 't1', cwd: '/work'
  }, { ...OP, targetId: IN, targetVia: 'explicit' })
  expect(e, 'a command row was not written').not.toBeNull()
  return (e as Ev).id
}

const answerFor = (rows: Ev[]): ReturnType<Answer['collectDelivery']> => {
  const loaded = A.requestForRows(rows, SCOPE)
  return A.collectDelivery(loaded, D.deliver(loaded))
}

sqlite.describe('read-answer (Spec 077 T016)', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-read-answer-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    A = await import('../../src/core/delivery/read-answer')
    D = await import('../../src/core/delivery/deliver')
    M = await import('../../src/core/delivery/marks')
    Q = await import('../../src/core/db/event-queries')
    I = await import('../../src/core/ingest')
  })

  afterEach(() => {
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('does not return a withheld row, counts it in excluded, and says so in delivery.result', () => {
    const kept = command('cmd-keep')
    const dropped = command('cmd-drop')
    M.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids: [dropped] } }, OP)

    const answer = answerFor(Q.queryEvents({ limit: 1000 }))

    expect(answer.rows.map((r) => r.id)).toContain(kept)
    expect(answer.rows.map((r) => r.id)).not.toContain(dropped)
    expect(answer.excluded).toBe(1)
    const { result } = answer.delivery
    expect(result.withheld.chained.operatorExcluded + result.withheld.logged.operatorExcluded).toBe(1)
    expect(result.delivered.chained + result.delivered.logged).toBe(answer.rows.length)
  })

  it('names the last chained row at the snapshot as the basis head', () => {
    command('cmd-1')
    command('cmd-2')
    const rows = Q.queryEvents({ limit: 1000 })
    const lastChained = rows.filter((r) => r.tier === 'chained').sort((a, b) => (a.rowId ?? 0) - (b.rowId ?? 0)).pop()!

    const answer = answerFor(rows)

    expect(answer.delivery.basis.chainHead).toEqual({ id: lastChained.id, hash: lastChained.hash })
    expect(answer.delivery.basis.includeOutOfScope).toBe(false)
  })

  it('takes the snapshot after the rows were read: a row read before it is answered, not unanswered', () => {
    const rows = [command('cmd-1')].map((id) => Q.queryEventById(id)!)
    // Written after the read and before the request is built: the snapshot
    // includes it, the rows asked for do not.
    command('cmd-2')

    const answer = answerFor(rows)

    expect(answer.rows.map((r) => r.id)).toEqual([rows[0].id])
    expect(answer.excluded).toBe(0)
  })

  it('does not ask about a row written after the read, and does not count it', () => {
    const rows = [command('cmd-1')].map((id) => Q.queryEventById(id)!)
    const loaded = A.requestForRows(rows, SCOPE)
    const late = command('cmd-late')

    const answer = A.collectDelivery(loaded, D.deliver(loaded))

    expect(answer.rows.map((r) => r.id)).not.toContain(late)
    expect(answer.excluded).toBe(0)
    // The head stays where the snapshot was taken, before `late`.
    const lateRow = Q.queryEventById(late)!
    expect(answer.delivery.basis.chainHead?.id).not.toBe(lateRow.id)
  })
})
