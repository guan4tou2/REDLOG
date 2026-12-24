// Spec 077 T052, slice R2a: `lootValuesAt`, the project's loot values recomputed
// at delivery from each loot row's source row.
//
// Rows are real: a temp project, the real ingest door with a real LootDetector
// wired in, the real query layer. The loot rows and their `_causes` are written
// by the product code. The two exceptions are said where they are: a loot row
// whose `_causes` names no row is inserted directly, because the door only ever
// names a row it just wrote.
//
// Every value is built at run time from fragments. Nothing here starts the API
// server, opens a window or writes outside the temp directory.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requires } from '../helpers/requires'
import { DETECT_AS_LOOT } from '../../src/core/secret-patterns'

const sqlite = requires('better-sqlite3')

type LootMod = typeof import('../../src/core/delivery/loot-values')
type Queries = typeof import('../../src/core/db/event-queries')
type Ingest = typeof import('../../src/core/ingest')
type Plan = typeof import('../../src/core/export-plan')
type Detector = import('../../src/core/loot-detector').LootDetector
type Ev = import('../../src/core/db/events').RedLogEvent

const ENG = 'eng-1'
const OP = { engagementId: ENG, operatorId: 'op-1' }

const nm = (...parts: string[]): string => parts.join('')
const eq = (name: string, value: string): string => `${name}=${value}`
const NAME = nm('api', '_key')
/** A canary of 16+ characters, made unique by `tag`. */
const canary = (tag: string): string => ['cnry7', tag, '0001'].join('-')

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}
let L: LootMod
let Q: Queries
let I: Ingest
let P: Plan
let detector: Detector

const lootRows = (): Ev[] => Q.queryEvents({ limit: 100_000, agentType: 'loot' })
const causesOf = (e: Ev): unknown => (e.data as Record<string, unknown>)._causes
const write = (type: string, data: Record<string, unknown>): Ev => {
  const e = I.ingestEvent(type, data, { ...OP, targetId: '10.0.0.5', targetVia: 'explicit' })
  expect(e, 'a row was not written').not.toBeNull()
  return e as Ev
}
/** A command row. `command` differs per call, because the chained tier drops a
 *  row whose (subtype, command, terminal) matches one written in the last 2 s. */
const cmd = (tag: string, extra: Record<string, unknown>): Ev =>
  write('shell', { subtype: 'command_end', command: `run ${tag}`, command_id: `c-${tag}`, exit_code: 0, shell: 'zsh', terminalId: 'tc', ...extra })
const at = (): ReturnType<Plan['takeExportSnapshot']> => P.takeExportSnapshot()

sqlite.describe('lootValuesAt (Spec 077 T052, slice R2a)', () => {
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-lootvalues-'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement(ENG)
    L = await import('../../src/core/delivery/loot-values')
    Q = await import('../../src/core/db/event-queries')
    I = await import('../../src/core/ingest')
    P = await import('../../src/core/export-plan')
    const { LootDetector } = await import('../../src/core/loot-detector')
    detector = new LootDetector()
    detector.configure({ identity: { projectId: 'p', engagementId: ENG, operatorId: OP.operatorId } })
    I.configureIngest({ lootDetector: detector })
  })

  afterEach(() => {
    I.configureIngest({ lootDetector: null })
    closeBodyIndex?.()
    closeDB?.()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('a value in stdout is found through the loot row\'s cause', () => {
    const v = canary('out')
    const src = cmd('a', { stdout: `ok ${eq(NAME, v)} done` })
    const loot = lootRows()
    expect(loot.length).toBe(1)
    expect(causesOf(loot[0])).toEqual([src.id])
    const r = L.lootValuesAt(at())
    expect(r.values).toEqual([v])
    expect({ lootRows: r.lootRows, sourcesRead: r.sourcesRead, withoutCause: r.withoutCause, sourceMissing: r.sourceMissing })
      .toEqual({ lootRows: 1, sourcesRead: 1, withoutCause: 0, sourceMissing: 0 })
  })

  it.each([
    ['stderr', (v: string) => ({ stderr: eq(NAME, v) })],
    ['output', (v: string) => ({ output: eq(NAME, v) })],
    ['the command text', (v: string) => ({ command: `curl ${eq(NAME, v)}` })]
  ])('a value in %s is found', (label, build) => {
    const v = canary(label.replace(/\s/g, ''))
    cmd('b', build(v))
    expect(lootRows().length).toBe(1)
    expect(L.lootValuesAt(at()).values).toEqual([v])
  })

  it('the snapshot freezes the result: a value written after it is not in it', () => {
    const first = canary('first')
    const later = canary('later')
    cmd('s1', { stdout: eq(NAME, first) })
    const snap = at()
    cmd('s2', { stdout: eq(NAME, later) })
    expect(lootRows().length).toBe(2)
    expect(L.lootValuesAt(snap).values).toEqual([first])
    expect(L.lootValuesAt(at()).values).toEqual([first, later].sort())
  })

  describe('a value split across two chunks', () => {
    const full = canary('split')
    // Cut so the first chunk holds a 7-character value start: the detector's
    // 8-character floor leaves it unrecorded, so the only loot row is the second
    // chunk's, found through the tail.
    const head = `noise ${NAME}=${full.slice(0, 7)}`
    const rest = full.slice(7)

    const sessionChunk = (terminal: string, stdout: string): Ev =>
      write('shell', { subtype: 'session_output', terminalId: terminal, stdout, shell: 'zsh' })

    it('(B) session output of one terminal, with another terminal\'s chunk between', () => {
      const one = sessionChunk('pty-1', head)
      expect(lootRows().length).toBe(0)
      const mid = sessionChunk('pty-2', 'unrelated output from the other terminal')
      const two = sessionChunk('pty-1', `${rest} trailing`)
      const loot = lootRows()
      expect(loot.length, 'the write path found the value through its tail').toBe(1)
      expect(causesOf(loot[0])).toEqual([two.id])
      expect(one.id).not.toBe(mid.id)
      const r = L.lootValuesAt(at())
      expect(r.values).toEqual([full])
      expect(r.sourcesRead).toBe(1)
    })

    it('(B) the same without the other terminal between', () => {
      sessionChunk('pty-1', head)
      sessionChunk('pty-1', `${rest} trailing`)
      expect(L.lootValuesAt(at()).values).toEqual([full])
    })

    it('(B) a chunk of another terminal does not complete the value', () => {
      const other = canary('termo')
      sessionChunk('pty-1', head)
      // This chunk carries a value of its own so that it has a loot row, and so
      // is a source row: the other terminal's head must not be in its tail.
      sessionChunk('pty-2', `${rest} ${eq(NAME, other)}`)
      expect(lootRows().length).toBe(1)
      expect(L.lootValuesAt(at()).values).toEqual([other])
    })

    const outChunk2 = (commandId: string, text: string): Ev =>
      write('shell', { subtype: 'command_output', command_id: commandId, stdout: text, terminalId: 'tb', shell: 'zsh' })

    const outChunk = (stream: 'stdout' | 'stderr', commandId: string, text: string): Ev =>
      write('shell', { subtype: 'command_output', command_id: commandId, stream, [stream]: text, terminalId: 'tb', shell: 'zsh' })

    it('(C) background output of one command and stream, with other chunks between', () => {
      outChunk('stdout', 'job-1', head)
      expect(lootRows().length).toBe(0)
      outChunk('stderr', 'job-1', 'a chunk of the other stream')
      outChunk('stdout', 'job-2', 'a chunk of another command')
      const two = outChunk('stdout', 'job-1', `${rest} trailing`)
      const loot = lootRows()
      expect(loot.length, 'the write path found the value through its tail').toBe(1)
      expect(causesOf(loot[0])).toEqual([two.id])
      expect(L.lootValuesAt(at()).values).toEqual([full])
    })

    it('(C) the stderr stream is its own stream', () => {
      const other = canary('other')
      outChunk('stderr', 'job-3', head)
      // The stdout chunk carries a value of its own so that it has a loot row,
      // and so is a source row: the stderr head must not be in its tail.
      outChunk('stdout', 'job-3', `${rest} ${eq(NAME, other)}`)
      expect(lootRows().length).toBe(1)
      expect(L.lootValuesAt(at()).values).toEqual([other])
      outChunk('stderr', 'job-3', `${rest} trailing`)
      expect(lootRows().length).toBe(2)
      expect(L.lootValuesAt(at()).values).toEqual([full, other].sort())
    })

    it('(C) a stderr chunk that also carries a stdout field is not a stdout chunk', () => {
      const other = canary('both')
      write('shell', { subtype: 'command_output', command_id: 'job-4', stream: 'stderr', stderr: 'noise', stdout: head, terminalId: 'tb', shell: 'zsh' })
      outChunk('stdout', 'job-4', `${rest} ${eq(NAME, other)}`)
      expect(lootRows().length).toBe(1)
      expect(L.lootValuesAt(at()).values).toEqual([other])
    })

    it('(C) a chunk with no stream field is stdout', () => {
      outChunk2('job-5', head)
      expect(lootRows().length).toBe(0)
      const two = outChunk2('job-5', `${rest} trailing`)
      const loot = lootRows()
      expect(loot.length, 'the write path found the value through its tail').toBe(1)
      expect(causesOf(loot[0])).toEqual([two.id])
      expect(L.lootValuesAt(at()).values).toEqual([full])
    })

    it('(B) the chunk alone is scanned too: a tail can glue a prefix onto a value', () => {
      // The JWT shape refuses to start inside a base64url run that already holds
      // an earlier `eyJ`. The write path's tail was empty after session_end and
      // session_start, so it found V in the chunk alone; the rebuilt tail still
      // holds the first chunk, and `tail + chunk` matches a longer string instead.
      const b64u = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url')
      const V = [b64u({ alg: 'HS256' }), b64u({ sub: 'cnry7' }), 'sigpartabcdef'].join('.')
      const prefix = `noise ${nm('ey', 'J')}abcdef`
      const detectorValues = (text: string): string[] => detector.findMatches(text).map((m) => m.value)
      expect(detectorValues(`${prefix}${V} trailing`), 'premise: tail + chunk does not yield V').not.toContain(V)
      expect(detectorValues(`${V} trailing`), 'premise: the chunk alone yields V').toContain(V)
      sessionChunk('pty-r', prefix)
      write('shell', { subtype: 'session_end', terminalId: 'pty-r', shell: 'zsh' })
      write('shell', { subtype: 'session_start', terminalId: 'pty-r', shell: 'zsh' })
      const last = sessionChunk('pty-r', `${V} trailing`)
      const loot = lootRows()
      expect(loot.some((e) => (causesOf(e) as string[])[0] === last.id), 'the write path recorded a loot row for the last chunk').toBe(true)
      expect(L.lootValuesAt(at()).values).toContain(V)
    })

    it('(B) a value over three chunks needs more than the previous chunk', () => {
      const three = canary('three')
      const parts = [`${NAME}=${three.slice(0, 5)}`, three.slice(5, 7), `${three.slice(7)} trailing`]
      for (const p of parts) sessionChunk('pty-3', p)
      const loot = lootRows()
      expect(loot.length, 'the write path found the value through its tail').toBe(1)
      expect(L.lootValuesAt(at()).values).toEqual([three])
    })
  })

  it('a loot row with no `_causes` counts in withoutCause and adds no value', () => {
    const v = canary('nocause')
    detector.scan(eq(NAME, v))
    const loot = lootRows()
    expect(loot.length).toBe(1)
    expect(causesOf(loot[0])).toBeUndefined()
    const r = L.lootValuesAt(at())
    expect(r).toEqual({ values: [], lootRows: 1, withoutCause: 1, sourceMissing: 0, sourcesRead: 0, sidecarMissing: 0 })
  })

  it('a cause that names no row counts in sourceMissing', async () => {
    // Inserted directly: the door only ever names a row it has just written.
    const { insertEvent } = await import('../../src/core/db/events')
    insertEvent('loot', { subtype: 'credential_detected', matches: [], count: 0, _causes: ['no-such-row', 'no-such-row'] }, { engagementId: ENG, operatorId: OP.operatorId })
    const r = L.lootValuesAt(at())
    expect(r).toEqual({ values: [], lootRows: 1, withoutCause: 0, sourceMissing: 1, sourcesRead: 0, sidecarMissing: 0 })
  })

  it('finds what the write path finds, for each built-in shape', () => {
    const hex = (c: string, n: number): string => c.repeat(n)
    const b64 = (v: string, enc: 'base64' | 'base64url' = 'base64'): string => Buffer.from(v).toString(enc)
    const jwt = [b64(JSON.stringify({ alg: 'HS256' }), 'base64url'), b64(JSON.stringify({ sub: 'cnry7' }), 'base64url'), 'sigpartabcdef'].join('.')
    const texts: Array<[string, string]> = [
      ['crypt_password_hash', `hash ${nm('$6', '$', 'saltsalt', '$', 'Abc123def456ghi789')}`],
      ['ntlm_hash_pair', `${hex('a1', 16)}:${hex('b2', 16)}`],
      ['private_key_header', [nm('-----BEGIN ', 'RSA PRIVATE', ' KEY-----'), 'plainwordplainword'].join('\n')],
      ['aws_access_key', nm('AK', 'IA', 'ABCDEFGHIJKLMNOP')],
      ['jwt_with_json_payload', jwt],
      ['named_secret_value', eq(NAME, canary('eq'))],
      ['database_url', nm('postgres', '://', 'svc', ':', canary('db'), '@', 'db.internal/app')],
      ['shadow_entry', `\nsvc:${nm('$6', '$', 'salt', '$', 'hashhashhash')}:19000:0:99999:7:::`],
      ['basic_auth_header', nm('Authorization', ': ', 'Basic ', b64('cnry7-alpha:0001-canary'))],
      // #176
      ['ntlmv2_response', nm('alice', '::', 'CORP:', hex('1', 16), ':', hex('a', 32), ':', hex('0', 64))],
      ['kerberos_tgs_hash', nm('$krb5', 'tgs$23$*svc$CORP.LOCAL$http/web*$', hex('b', 32), '$', hex('c', 80))],
      ['kerberos_asrep_hash', nm('$krb5', 'asrep$23$bob@CORP.LOCAL:', hex('d', 32), '$', hex('e', 80))],
      ['sam_ntds_line', nm('Administrator', ':500:', hex('a3', 16), ':', hex('f4', 16), ':::')],
      ['openssh_private_key_block', [nm('-----BEGIN OPENSSH', ' PRIVATE', ' KEY-----'), 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ', 'cnry7cnry7cnry7cnry7', nm('-----END OPENSSH', ' PRIVATE', ' KEY-----')].join('\n')],
      ['putty_private_key', [nm('PuTTY-User-Key', '-File-3: ssh-ed25519'), 'Encryption: none', 'Private-Lines: 1', 'cnry7cnry7cnry7cnry7cnry7'].join('\n')]
    ]
    const byShape = new Map(texts)
    expect([...byShape.keys()].sort(), 'one text per DETECT_AS_LOOT entry').toEqual(DETECT_AS_LOOT.map((e) => e.shape).sort())
    const expected = new Set<string>()
    for (const { shape, type } of DETECT_AS_LOOT) {
      const stdout = byShape.get(shape) as string
      const command = `show ${shape}`
      cmd(shape, { command, stdout })
      // The text the write path scanned for this row.
      const scanned = detector.findMatches([command, stdout].join('\n'))
      expect(scanned.some((m) => m.type === type), `${shape} is found by the detector`).toBe(true)
      for (const m of scanned) if (m.value.length >= 6) expected.add(m.value)
    }
    expect(lootRows().length).toBeGreaterThan(0)
    const got = L.lootValuesAt(at()).values
    expect(got).toEqual([...expected].sort())
    expect(got.length).toBeGreaterThanOrEqual(DETECT_AS_LOOT.length)
  })

  it('is stable, sorted and distinct when two loot rows share a source and two sources share a value', () => {
    const a = canary('aaa')
    const b = canary('bbb')
    // One source with two values: one loot row carries both (one cause).
    cmd('d1', { stdout: `${eq(NAME, b)}\n${eq(NAME, a)}` })
    // A second source with the same values: the detector writes no new loot row
    // for a value it has recorded, so name this source with a loot row directly.
    const second = cmd('d2', { stdout: `${eq(NAME, a)}\n${eq(NAME, b)}` })
    detector.emit(detector.findMatches(eq(NAME, a)).map((m) => ({ ...m })), { causeEventId: second.id })
    const snap = at()
    const one = L.lootValuesAt(snap)
    const two = L.lootValuesAt(snap)
    expect(two).toEqual(one)
    expect(one.values).toEqual([a, b].sort())
    expect(new Set(one.values).size).toBe(one.values.length)
    expect(one.sourcesRead).toBe(2)
  })

  describe('output over 4096 characters lives in a sidecar file', () => {
    const big = (v: string): string => `${'filler words '.repeat(400)}${eq(NAME, v)} end`
    const ref = (e: Ev, field: string): { file: string } => (e.data as Record<string, { file: string }>)[`${field}_ref`]

    it.each(['stdout', 'stderr'])('%s: the value after character 4096 is found through the ref', (field) => {
      const v = canary(`big${field}`)
      const text = big(v)
      expect(text.indexOf(v)).toBeGreaterThan(4096)
      const src = cmd(`big-${field}`, { [field]: text })
      const stored = Q.queryEventById(src.id) as Ev
      const data = stored.data as Record<string, unknown>
      expect(data[field], 'the premise: the stored row keeps no text').toBeUndefined()
      expect(ref(stored, field).file).toEqual(expect.any(String))
      expect(lootRows().length).toBe(1)
      const r = L.lootValuesAt(at())
      expect(r.values).toEqual([v])
      expect(r.sidecarMissing).toBe(0)
    })

    it('a sidecar file that is gone counts in sidecarMissing and adds nothing', () => {
      const v = canary('gone')
      const src = cmd('gone', { stdout: big(v) })
      const { file } = ref(Q.queryEventById(src.id) as Ev, 'stdout')
      const found = path.join(dir, 'http-bodies', file)
      expect(fs.existsSync(found)).toBe(true)
      fs.rmSync(found)
      const r = L.lootValuesAt(at())
      expect(r.values).toEqual([])
      expect(r.sidecarMissing).toBe(1)
      expect(r.sourcesRead).toBe(1)
    })
  })

  it('cuts a value at 500 characters and drops a value of fewer than 6', () => {
    const long = canary('long') + 'x'.repeat(600)
    cmd('e1', { stdout: eq(NAME, long) })
    // A crypt-hash-shaped value of exactly 5 characters is recorded as loot but is
    // below the length floor the write path hands to redaction; one of exactly 6
    // is at the floor and stays. Both are built from fragments.
    const short = nm('$1', '$', 'ab')
    const six = nm('$1', '$', 'abc')
    cmd('e2', { stdout: `hash ${short}` })
    cmd('e3', { stdout: `hash ${six}` })
    expect(six.length).toBe(6)
    expect(short.length).toBe(5)
    expect(lootRows().length).toBe(3)
    const r = L.lootValuesAt(at())
    expect(r.values).toEqual([long.slice(0, 500), six].sort())
    expect(r.values.some((v) => v.length === 500)).toBe(true)
    expect(r.values).not.toContain(short)
  })

  it('pages past 512 loot rows', async () => {
    const { insertEvent } = await import('../../src/core/db/events')
    const a = cmd('p1', { stdout: eq(NAME, canary('pg1')) })
    const b = cmd('p2', { stdout: eq(NAME, canary('pg2')) })
    const c = cmd('p3', { stdout: eq(NAME, canary('pg3')) })
    const before = lootRows().length
    const ids = [a.id, b.id, c.id]
    for (let i = 0; i < 600; i++) {
      // Direct inserts: the door would write one loot row per new value.
      insertEvent('loot', { subtype: 'credential_detected', matches: [], count: 0, _causes: [ids[i % 3]] }, { engagementId: ENG, operatorId: OP.operatorId })
    }
    const r = L.lootValuesAt(at())
    expect(r.lootRows).toBe(before + 600)
    expect(r.values).toEqual([canary('pg1'), canary('pg2'), canary('pg3')])
    expect(r.sourcesRead).toBe(3)
  })

  it('a `_causes` that holds no string id counts in withoutCause', async () => {
    const { insertEvent } = await import('../../src/core/db/events')
    for (const causes of ['not-a-list', [], [42, null], ['']]) {
      insertEvent('loot', { subtype: 'credential_detected', matches: [], count: 0, _causes: causes }, { engagementId: ENG, operatorId: OP.operatorId })
    }
    const r = L.lootValuesAt(at())
    expect(r).toEqual({ values: [], lootRows: 4, withoutCause: 4, sourceMissing: 0, sourcesRead: 0, sidecarMissing: 0 })
  })
})
