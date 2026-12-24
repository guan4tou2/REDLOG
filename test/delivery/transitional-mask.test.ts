// Spec 077 T013 (slice 4b), plan D33 — `applyReplacements`: what `deliver` does
// to a delivered row until the masking engine of Phase 4 replaces it.
//
// Rows are hand-built, so the file says what the function does without a
// database. The last block holds it on rows a real project database stored.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyReplacements } from '../../src/core/delivery/transitional-mask'
import { BODY_REF_FOR } from '../../src/core/delivery/body-refs'
import { requires } from '../helpers/requires'

const sqlite = requires('better-sqlite3')

type Row = { id: string; data: Record<string, unknown>; rowId?: number }

const mk = (data: Record<string, unknown>, rowId?: number): Row =>
  ({ id: 'r1', data, ...(rowId === undefined ? {} : { rowId }) })

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key])
    Object.freeze(value)
  }
  return value
}

describe('no replacements', () => {
  it('a row without a rowId is the same object, and not changed', () => {
    const r = mk({ command: 'id' })
    const out = applyReplacements(r, {})
    expect(out.row).toBe(r)
    expect(out.changed).toBe(false)
  })

  it('a row with a rowId leaves without it, its data the same object, and is not changed', () => {
    const r = mk({ command: 'id' }, 9)
    const out = applyReplacements(r, {})
    expect(out.row).not.toBe(r)
    expect('rowId' in out.row).toBe(false)
    expect(out.row).toEqual({ id: 'r1', data: { command: 'id' } })
    expect(out.row.data).toBe(r.data)
    expect(out.changed).toBe(false)
  })
})

describe('a replacement', () => {
  it('is assigned on a copy of data; the input is untouched', () => {
    const r = mk({ command: 'curl -u a:b x', cwd: '/tmp' })
    const out = applyReplacements(r, { command: 'curl -u a:[x] x' })
    expect(out.row.data).toEqual({ command: 'curl -u a:[x] x', cwd: '/tmp' })
    expect(out.row.data).not.toBe(r.data)
    expect(r.data.command).toBe('curl -u a:b x')
    expect(out.changed).toBe(true)
  })

  it('for a field the row does not have is added', () => {
    const r = mk({ command: 'id' })
    const out = applyReplacements(r, { output: '[x]' })
    expect(out.row.data).toEqual({ command: 'id', output: '[x]' })
    expect(out.changed).toBe(true)
  })

  it('drops the rowId of a row it changed', () => {
    const out = applyReplacements(mk({ command: 'id' }, 3), { command: 'x' })
    expect('rowId' in out.row).toBe(false)
    expect(out.changed).toBe(true)
  })
})

describe('the body-store pointer of a replaced field goes with it', () => {
  const allRefs = [...new Set(Object.values(BODY_REF_FOR))]

  it.each(Object.entries(BODY_REF_FOR))('replacing %s deletes %s and keeps the other pointers', (field, ref) => {
    const data: Record<string, unknown> = { [field]: 'raw' }
    for (const k of allRefs) data[k] = `sha-${k}`
    const out = applyReplacements(mk(data), { [field]: 'masked' })
    // `output_body` is replaced and then deleted with its pointer, by rule 4.
    if (field !== 'output_body') expect(out.row.data[field]).toBe('masked')
    expect(ref in out.row.data).toBe(false)
    const others = allRefs.filter((k) => k !== ref && !(
      // `output_body_ref` goes with any replaced output field (the next cases), whichever pointer the table names for that field.
      (['stdout', 'stderr', 'output_body'].includes(field) && k === 'output_body_ref')
    ))
    for (const k of others) expect(out.row.data[k], k).toBe(`sha-${k}`)
  })

  it.each(['stdout', 'stderr', 'output_body'])('replacing %s also deletes output_body and output_body_ref', (field) => {
    const out = applyReplacements(mk({ [field]: 'raw', output_body: 'b', output_body_ref: 'sha' }), { [field]: 'masked' })
    expect('output_body_ref' in out.row.data).toBe(false)
    expect('output_body' in out.row.data).toBe(false)
  })

  it('replacing command does not', () => {
    const out = applyReplacements(mk({ command: 'id', output_body: 'b', output_body_ref: 'sha' }), { command: 'x' })
    expect(out.row.data).toEqual({ command: 'x', output_body: 'b', output_body_ref: 'sha' })
  })

  it('a replaced field whose pointer is not on the row throws nothing and deletes nothing else', () => {
    const out = applyReplacements(mk({ response_body: 'raw', other: 1 }), { response_body: 'masked' })
    expect(out.row.data).toEqual({ response_body: 'masked', other: 1 })
  })
})

describe('more than one replaced field', () => {
  const orders: Array<[string, (o: Record<string, string>) => Record<string, string>]> = [
    ['in the given key order', (o) => o],
    ['in the reverse key order', (o) => Object.fromEntries(Object.entries(o).reverse())]
  ]

  it.each(orders)('every replacement is assigned, %s', (_name, order) => {
    const out = applyReplacements(
      mk({ command: 'raw-c', cwd: '/tmp', request_body: 'raw-q' }),
      order({ command: 'm-c', request_body: 'm-q' })
    )
    expect(out.row.data).toEqual({ command: 'm-c', cwd: '/tmp', request_body: 'm-q' })
  })

  it.each(orders)('every replaced field loses its own pointer, and an unreplaced field keeps its, %s', (_name, order) => {
    const out = applyReplacements(
      mk({ request_body: 'q', request_body_ref: 'sha-q', response_body: 'r', response_body_ref: 'sha-r', ws_body: 'w', ws_body_ref: 'sha-w' }),
      order({ request_body: 'm-q', response_body: 'm-r' })
    )
    expect('request_body_ref' in out.row.data).toBe(false)
    expect('response_body_ref' in out.row.data).toBe(false)
    expect(out.row.data.ws_body_ref).toBe('sha-w')
  })

  it.each(orders)('an output field that is not the first replacement still takes output_body with it, %s', (_name, order) => {
    const out = applyReplacements(
      mk({ command: 'raw-c', stdout: 'raw-o', output_body: 'b', output_body_ref: 'sha' }),
      order({ command: 'm-c', stdout: 'm-o' })
    )
    expect('output_body' in out.row.data).toBe(false)
    expect('output_body_ref' in out.row.data).toBe(false)
    expect(out.row.data.command).toBe('m-c')
    expect(out.row.data.stdout).toBe('m-o')
  })
})

describe('purity', () => {
  it('deeply frozen row, data and replacements: no throw, and the result is right', () => {
    const r = deepFreeze(mk({ stdout: 'raw', stdout_ref: 's', output_body: 'b', output_body_ref: 'o' }, 5))
    const repl = deepFreeze({ stdout: 'masked' })
    const out = applyReplacements(r, repl)
    expect(out.row.data).toEqual({ stdout: 'masked' })
    expect(out.changed).toBe(true)
  })
})

sqlite.describe('on rows a project stored', () => {
  let dir = ''
  let closeDB: () => void
  let closeBodyIndex: () => void
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-tmask-')) })
  afterEach(() => {
    // Ingesting an HTTP row opens http-body-index.db beside the project
    // database, and closeDB() does not close it. Windows refuses to delete a
    // directory that holds an open file, so the index is closed first.
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('takes the rowId off every row, swaps the sanitized values in, and leaves an unsanitized row as it was', async () => {
    const dbMod = await import('../../src/core/db/index')
    const { ingest } = await import('../../src/core/ingest')
    const { sanitize } = await import('../helpers/manual-replacements')
    const { manualReplacementsOf: getSanitizedFields } = await import('../../src/core/delivery/replacements')
    type Ev = import('../../src/core/db/events').RedLogEvent
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    const OP = { engagementId: 'eng-1', operatorId: 'op-1' }
    const TARGET = '10.9.8.7'

    const stored = (agentType: string, data: Record<string, unknown>): Ev => {
      const r = ingest({ agentType, data, targetId: TARGET, ...OP })
      expect(r.event, JSON.stringify(data)).not.toBeNull()
      return r.event as Ev
    }
    const cmd = stored('shell', {
      subtype: 'command_end', command: 'curl http://10.9.8.7/login', command_id: 'c1',
      stdout: 'token=AKIAIOSFODNN7EXAMPLE ok', output_body_ref: 'sha-out',
      redactions: [{ field: 'stdout', start: 6, end: 26, pattern: 'entropy', hint: '' }]
    })
    const http = stored('scanner', {
      subtype: 'http_response', flow_id: 'f1', response_body: 'Bearer SECRETSECRETSECRET', response_body_ref: 'sha-resp',
      request_body_ref: 'sha-req',
      redactions: [{ field: 'response_body', start: 7, end: 25, pattern: 'entropy', hint: '' }]
    })
    const plain = stored('shell', { subtype: 'command_start', command: 'id', command_id: 'c2' })

    // The command row goes through the real sanitize(), from its own redaction
    // spans. An HTTP response is a logged-tier row (`scanner:http_response`,
    // event-write.ts) and sanitize() reads only the chained table, so its
    // replacement is inserted the way sanitize() writes it.
    const done = sanitize({ eventIds: [cmd.id, http.id], fields: ['stdout', 'response_body'], ...OP })
    expect(done.applied).toBe(1)
    dbMod.getDB().prepare(
      `INSERT INTO delivery_replacements (event_id, field, value, value_sha256, created_at, audit_event_id)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(http.id, 'response_body', 'Bearer [redacted]', 'sha', 1, done.sanitizedEventId)

    // The rows as the database returns them, with their rowId: the chained
    // ones read back, the logged one as ingest() returned it.
    const { queryEvents } = await import('../../src/core/db/events')
    const back = new Map(queryEvents({}).map((e) => [e.id, e]))
    const rows = [back.get(cmd.id), http, back.get(plain.id)] as Ev[]
    expect(rows.every((e) => typeof e.rowId === 'number')).toBe(true)

    expect(Object.keys(getSanitizedFields(cmd.id))).toEqual(['stdout'])
    expect(Object.keys(getSanitizedFields(http.id))).toEqual(['response_body'])
    expect(getSanitizedFields(plain.id)).toEqual({})
    // The case compares something: the two sanitized rows lose their pointers.
    expect(applyReplacements(rows[1], getSanitizedFields(http.id)).row.data.response_body_ref).toBeUndefined()
    expect(applyReplacements(rows[1], getSanitizedFields(http.id)).row.data.request_body_ref).toBe('sha-req')
    expect(applyReplacements(rows[0], getSanitizedFields(cmd.id)).row.data.output_body_ref).toBeUndefined()

    for (const row of rows) {
      const out = applyReplacements(row, getSanitizedFields(row.id)).row
      expect(out.id, row.id).toBe(row.id)
      expect(out.rowId, row.id).toBeUndefined()
    }
    // A row with nothing sanitized comes out as stored, bar the rowId.
    const { rowId: _rowId, ...asStored } = rows[2]
    expect(applyReplacements(rows[2], getSanitizedFields(plain.id)).row).toEqual(asStored)
    // The two sanitized rows carry the replacement the operator's action stored.
    expect(applyReplacements(rows[0], getSanitizedFields(cmd.id)).row.data.stdout).toBe(getSanitizedFields(cmd.id).stdout)
    expect(applyReplacements(rows[1], getSanitizedFields(http.id)).row.data.response_body).toBe('Bearer [redacted]')
  })
})
