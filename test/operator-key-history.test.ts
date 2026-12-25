// Spec 073 FR-039 (owner, 2026-12-25): an operator's signing key can change
// over one chain without changing the operator id. Each key is kept with the
// period it was valid, and every verifier (the app's chain walk, the app's
// bundle verifier and tools/redlog-verify.py) checks a row against the key
// valid at its created_at. One key is one unbounded period, which is every
// project and bundle from before (test/pre-key-history-bundle.test.ts).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from './helpers/requires'
import { directScope } from './helpers/delivered-fixtures'
import { runPythonVerifier } from './fixtures/golden-pre071-generate'
import { parseSignerKeys, signerKeyAt } from '../src/core/signer-keys'

const sqlite = requires('better-sqlite3')
const python = requires('python-cryptography')

let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let ops: typeof import('../src/core/db/operators')
let signing: typeof import('../src/core/signing')
let chain: typeof import('../src/core/chain-anchor')
let bundle: typeof import('../src/core/bundle-export')
let verify: typeof import('../src/core/bundle-verify')
if (sqlite.ok) {
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ops = await import('../src/core/db/operators')
  signing = await import('../src/core/signing')
  chain = await import('../src/core/chain-anchor')
  bundle = await import('../src/core/bundle-export')
  verify = await import('../src/core/bundle-verify')
}

const OP = 'op-keys'
const ENG = 'eng-keys'
const T0 = Date.UTC(2026, 11, 25, 8, 0, 0)

describe('signerKeyAt and parseSignerKeys', () => {
  it('picks the key whose half-open period holds the time', () => {
    const keys = [{ publicKey: 'A', validFrom: null, validUntil: 100 }, { publicKey: 'B', validFrom: 100, validUntil: null }]
    expect(signerKeyAt(keys, 99)).toBe('A')
    expect(signerKeyAt(keys, 100)).toBe('B')
    expect(signerKeyAt([{ publicKey: 'A', validFrom: null, validUntil: null }], NaN)).toBe('A')
    expect(signerKeyAt([{ publicKey: 'B', validFrom: 100, validUntil: null }], 50)).toBeNull()
    expect(signerKeyAt(keys, NaN)).toBeNull()
  })

  it('refuses a list that is empty, malformed, backwards or overlapping', () => {
    expect(parseSignerKeys([{ publicKey: 'A', validFrom: null, validUntil: 5 }, { publicKey: 'B', validFrom: 5, validUntil: null }])).toHaveLength(2)
    for (const bad of [[], 'x', [{ publicKey: '', validFrom: null, validUntil: null }], [{ publicKey: 'A', validFrom: 1.5, validUntil: null }],
      [{ publicKey: 'A', validFrom: 9, validUntil: 9 }],
      [{ publicKey: 'A', validFrom: null, validUntil: 10 }, { publicKey: 'B', validFrom: 9, validUntil: null }],
      [{ publicKey: 'A', validFrom: null, validUntil: null }, { publicKey: 'B', validFrom: 9, validUntil: null }]]) {
      expect(parseSignerKeys(bad), JSON.stringify(bad)).toHaveProperty('error')
    }
  })
})

sqlite.describe('a chain signed by two keys of one operator', () => {
  let project = ''
  let keysA = ''
  let keysB = ''
  let out = ''
  const prevKeys = process.env.REDLOG_KEYS_DIR
  const useKeys = (dir: string): void => { process.env.REDLOG_KEYS_DIR = dir; signing.resetSigningCache() }
  const write = (n: number, label: string): void => {
    for (let i = 0; i < n; i++) {
      vi.setSystemTime(Date.now() + 1000)
      events.insertEvent('shell', { _ingest: { target_via: 'explicit' }, subtype: 'command_start', command: `${label} ${i}` }, { operatorId: OP, engagementId: ENG, targetId: 'example.test' })
    }
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: T0, toFake: ['Date'] })
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-keys-project-'))
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-keys-out-'))
    keysA = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-keys-a-'))
    keysB = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-keys-b-'))
    useKeys(keysA)
    db.initDB(project)
    db.bindDBEngagement(ENG)
    ops.ensurePrimaryOperator(OP, 'Keys', ops.generateToken())
    write(3, 'first computer')
  })
  afterEach(() => {
    vi.useRealTimers()
    db.closeDB()
    for (const d of [project, out, keysA, keysB]) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
    signing.resetSigningCache()
  })

  /** The second computer: its own key for the same operator id. */
  function moveToSecondComputer(): { a: string; b: string; validFrom: number } {
    const a = ops.getOperatorSignerPubKey(OP)!
    useKeys(keysB)
    const b = signing.generateOperatorKeyPair(OP).publicKey
    expect(b).not.toBe(a)
    const lastRow = (db.getDB().prepare(`SELECT MAX(created_at) AS t FROM events WHERE operator_id = ?`).get(OP) as { t: number }).t
    vi.setSystemTime(Date.now() + 60_000)
    const added = ops.addOperatorKey(OP, b, 'restore', Date.now(), lastRow)
    expect(added).toEqual({ validFrom: lastRow + 1, previous: a })
    return { a, b, validFrom: added!.validFrom }
  }

  sqlite.it('an operator starts with one key valid for every row, seeded for a database from before the table', async () => {
    expect(ops.operatorKeyHistory(OP)).toEqual([{ publicKey: ops.getOperatorSignerPubKey(OP), validFrom: null, validUntil: null }])
    // A database from before key history: no table. initDB seeds it, once.
    db.getDB().exec('DROP TABLE operator_keys')
    expect(ops.operatorKeyHistory(OP)).toEqual([])
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: true, signedCount: 3 })
    db.closeDB()
    db.initDB(project)
    db.bindDBEngagement(ENG)
    expect(ops.operatorKeyHistory(OP)).toHaveLength(1)
  })

  sqlite.it('rows before the change verify with the old key and rows after with the new one; the operator id stays', async () => {
    const { a, b, validFrom } = moveToSecondComputer()
    write(3, 'second computer')
    expect(ops.operatorKeyHistory(OP)).toEqual([
      { publicKey: a, validFrom: null, validUntil: validFrom },
      { publicKey: b, validFrom, validUntil: null }
    ])
    expect(ops.getOperatorSignerPubKey(OP)).toBe(b)
    expect(new Set((db.getDB().prepare('SELECT DISTINCT operator_id FROM events WHERE agent_type = ?').all('shell') as Array<{ operator_id: string }>).map((r) => r.operator_id))).toEqual(new Set([OP]))
    const result = await chain.verifyChainFullAsync()
    expect(result).toMatchObject({ ok: true, signedCount: 6, unsignedCount: 0, noPubKeyCount: 0 })
  })

  sqlite.it('a row is checked against the key of its own period, not any key the operator had', async () => {
    const { validFrom } = moveToSecondComputer()
    write(2, 'second computer')
    // Move the boundary past the new rows: they now fall in the old key's period.
    db.getDB().prepare('UPDATE operator_keys SET valid_until = ? WHERE valid_until = ?').run(validFrom + 3_600_000, validFrom)
    db.getDB().prepare('UPDATE operator_keys SET valid_from = ? WHERE valid_from = ?').run(validFrom + 3_600_000, validFrom)
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: false, brokenReason: 'signature invalid' })
  })

  sqlite.it('a key swapped in operators.signer_pub_key fails the rows of the open period', async () => {
    const { a } = moveToSecondComputer()
    write(2, 'second computer')
    db.getDB().prepare('UPDATE operators SET signer_pub_key = ? WHERE id = ?').run(a, OP)
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: false, brokenReason: 'signature invalid' })
  })

  sqlite.it('the same key again changes nothing, and a key used before cannot be given a second period', () => {
    const { a, b } = moveToSecondComputer()
    expect(ops.addOperatorKey(OP, b, 'restore', Date.now(), null)).toBeNull()
    expect(() => ops.addOperatorKey(OP, a, 'restore', Date.now(), null)).toThrow(/signed with this key before/)
  })

  sqlite.it('a bundle lists both keys, and both verifiers accept it', async () => {
    const { a, b, validFrom } = moveToSecondComputer()
    write(3, 'second computer')
    const dir = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out }).outDir
    const operators = JSON.parse(fs.readFileSync(path.join(dir, 'operators.json'), 'utf8')) as Array<Record<string, unknown>>
    expect(operators.find((o) => o.id === OP)).toMatchObject({
      signerPubKey: b,
      signerKeys: [{ publicKey: a, validFrom: null, validUntil: validFrom }, { publicKey: b, validFrom, validUntil: null }]
    })
    const app = verify.verifyBundleDir(dir)
    expect({ exitCode: app.exitCode, category: app.category, problems: app.problems }).toEqual({ exitCode: 0, category: 'verified', problems: [] })
    if (python.ok) {
      const py = runPythonVerifier(dir)
      expect(py.status, py.stdout + py.stderr).toBe(0)
      expect(py.stdout).toMatch(/^Signatures\s+: \d+ verified$/m)
      // One line per key the operator signed with.
      expect(py.stdout.match(new RegExp(`^Signer\\s+: ${OP}  sha256:`, 'gm'))).toHaveLength(2)
    }
  })

  sqlite.it('a bundle of an operator with one key writes operators.json as before, without signerKeys', () => {
    const dir = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out }).outDir
    const operators = JSON.parse(fs.readFileSync(path.join(dir, 'operators.json'), 'utf8')) as Array<Record<string, unknown>>
    expect(Object.keys(operators.find((o) => o.id === OP)!).sort()).toEqual(['createdAt', 'id', 'isPrimary', 'name', 'revokedAt', 'signerPubKey'])
  })
})
