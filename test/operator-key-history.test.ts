// Spec 073 FR-039 (owner, 2026-12-25): an operator's signing key can change
// over one chain without changing the operator id. A change is a chained
// `system:signing_key_added` row signed by the new key and, when the previous
// key is at hand, endorsed by it. Every verifier (the app's chain walk, the
// app's bundle verifier and tools/redlog-verify.py) follows those rows from
// the operator's first key; the periods the database or operators.json list
// are a cache that must equal them. One key is one unbounded period and no
// change row, which is every project and bundle from before
// (test/pre-key-history-bundle.test.ts).
//
// The H1 cases are the reviewer's forgeries of #260 at 4efe798c: a key period
// added in the database, or in operators.json, by someone without the
// operator's private key. Both verified there; both must fail here.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from './helpers/requires'
import { excludeRow } from './helpers/operator-exclusion'
import { directScope } from './helpers/delivered-fixtures'
import { KeyLedger, keyFingerprint, parseSignerKeys, strictIntegerBounds } from '../src/core/signer-keys'
import { VERIFY_EXIT, chainedRowCanonical, sealedManifestDigest } from '../src/core/evidence-rules'

const sqlite = requires('better-sqlite3')
const python = requires('python-cryptography')
const VERIFIER = path.resolve(__dirname, '..', 'tools', 'redlog-verify.py')
const pythonBin = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0) ?? 'python3'
const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex')

let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let ops: typeof import('../src/core/db/operators')
let signing: typeof import('../src/core/signing')
let chain: typeof import('../src/core/chain-anchor')
let bundle: typeof import('../src/core/bundle-export')
let verify: typeof import('../src/core/bundle-verify')
let change: typeof import('../src/core/signing-key-change')
if (sqlite.ok) {
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ops = await import('../src/core/db/operators')
  signing = await import('../src/core/signing')
  chain = await import('../src/core/chain-anchor')
  bundle = await import('../src/core/bundle-export')
  verify = await import('../src/core/bundle-verify')
  change = await import('../src/core/signing-key-change')
}

const OP = 'op-keys'
const ENG = 'eng-keys'
const T0 = Date.UTC(2026, 11, 25, 8, 0, 0)

function py(dir: string, flags: string[] = []): { status: number | null; out: string } {
  const r = spawnSync(pythonBin, ['-I', VERIFIER, ...flags, dir], { encoding: 'utf8' })
  return { status: r.status, out: r.stdout + r.stderr }
}

describe('parseSignerKeys, strictIntegerBounds and the ledger', () => {
  it('takes only a contiguous list in chain order, open at both ends', () => {
    expect(parseSignerKeys([{ publicKey: 'A', validFrom: null, validUntil: 5 }, { publicKey: 'B', validFrom: 5, validUntil: null }])).toHaveLength(2)
    // A key can come back (M1): A, B, A.
    expect(parseSignerKeys([{ publicKey: 'A', validFrom: null, validUntil: 5 }, { publicKey: 'B', validFrom: 5, validUntil: 9 }, { publicKey: 'A', validFrom: 9, validUntil: null }])).toHaveLength(3)
    for (const bad of [[], 'x', [{ publicKey: '', validFrom: null, validUntil: null }], [{ publicKey: 'A', validFrom: 1.5, validUntil: null }],
      [{ publicKey: 'A', validFrom: 9, validUntil: null }],
      [{ publicKey: 'A', validFrom: null, validUntil: 10 }, { publicKey: 'B', validFrom: 9, validUntil: null }],
      [{ publicKey: 'A', validFrom: null, validUntil: 9 }, { publicKey: 'B', validFrom: 10, validUntil: null }],
      [{ publicKey: 'A', validFrom: null, validUntil: null }, { publicKey: 'B', validFrom: 9, validUntil: null }],
      [{ publicKey: 'A', validFrom: null, validUntil: 9 }]]) {
      expect(parseSignerKeys(bad), JSON.stringify(bad)).toHaveProperty('error')
    }
  })

  it('L1: a bound written with an exponent or a fraction is not an integer, as in Python', () => {
    expect(strictIntegerBounds('[{"validFrom": null, "validUntil": 1000}]')).toBe(true)
    for (const t of ['"validUntil": 1e3', '"validUntil":1000.0', '"validFrom": 1E+3', '"validUntil": -1.5e2']) expect(strictIntegerBounds(t), t).toBe(false)
  })

  it('moves a key only at a change that follows the current key, and compares the cache exactly', () => {
    const a = crypto.randomBytes(32).toString('base64'), b = crypto.randomBytes(32).toString('base64')
    const ledger = new KeyLedger(new Map([['op', a]]))
    const data = { subtype: 'signing_key_added', publicKey: b, previousPublicKey: a, fingerprint: keyFingerprint(b), reason: 'restore-other-computer', endorsement: null }
    const row = { id: 'e1', operator_id: 'op', created_at: 100, signature: 'sig' }
    expect(ledger.check(row, { ...data, previousPublicKey: b })).toMatch(/does not follow/)
    expect(ledger.check(row, { ...data, fingerprint: '0'.repeat(64) })).toMatch(/fingerprint/)
    expect(ledger.check({ ...row, signature: null }, data)).toMatch(/not signed/)
    expect(ledger.check(row, data)).toBeNull()
    expect(ledger.commit(row, data, false)).toBeNull()
    expect(ledger.keyFor('op')).toBe(b)
    const periods = [{ publicKey: a, validFrom: null, validUntil: 100 }, { publicKey: b, validFrom: 100, validUntil: null }]
    expect(ledger.mismatch(new Map([['op', periods]]))).toBeNull()
    expect(ledger.mismatch(new Map([['op', [periods[0], { ...periods[1], validFrom: 101 }]]]))).toMatch(/do not match/)
    expect(ledger.mismatch(new Map([['op', [{ publicKey: a, validFrom: null, validUntil: null }]]]))).toMatch(/do not match/)
  })
})

sqlite.describe('a chain signed by two keys of one operator', () => {
  let project = ''
  let keysA = ''
  let keysB = ''
  let keysC = ''
  let out = ''
  const prevKeys = process.env.REDLOG_KEYS_DIR
  const useKeys = (dir: string): void => { process.env.REDLOG_KEYS_DIR = dir; signing.resetSigningCache() }
  const write = (n: number, label: string): void => {
    for (let i = 0; i < n; i++) {
      vi.setSystemTime(Date.now() + 1000)
      events.insertEvent('shell', { _ingest: { target_via: 'explicit' }, subtype: 'command_start', command: `${label} ${i}` }, { operatorId: OP, engagementId: ENG, targetId: 'example.test' })
    }
  }
  const exportNow = (): string => bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out }).outDir

  beforeEach(() => {
    vi.useFakeTimers({ now: T0, toFake: ['Date'] })
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-keys-project-'))
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-keys-out-'))
    keysA = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-keys-a-'))
    keysB = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-keys-b-'))
    keysC = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-keys-c-'))
    useKeys(keysA)
    db.initDB(project)
    db.bindDBEngagement(ENG)
    ops.ensurePrimaryOperator(OP, 'Keys', ops.generateToken())
    write(3, 'first computer')
  })
  afterEach(() => {
    vi.useRealTimers()
    db.closeDB()
    for (const d of [project, out, keysA, keysB, keysC]) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
    signing.resetSigningCache()
  })

  /** The second computer: its own key for the same operator id, and the
   *  chained change a restore writes. `endorse` signs the handoff with the
   *  first computer's key, which only the same computer could. */
  function moveToSecondComputer(endorse = false): { a: string; b: string; at: number; eventId: string } {
    const a = ops.getOperatorSignerPubKey(OP)!
    useKeys(keysB)
    const b = signing.generateOperatorKeyPair(OP).publicKey
    expect(b).not.toBe(a)
    vi.setSystemTime(Date.now() + 60_000)
    const recorded = change.recordSigningKeyChange({
      operatorId: OP, engagementId: ENG, publicKey: b, reason: 'restore-other-computer',
      ...(endorse ? { endorse: (message: string) => { useKeys(keysA); const s = signing.signEvent(message, OP); useKeys(keysB); return s } } : {})
    })!
    expect(recorded).toMatchObject({ publicKey: b, fingerprint: keyFingerprint(b), previousFingerprint: keyFingerprint(a), endorsed: endorse })
    return { a, b, at: recorded.at, eventId: recorded.eventId }
  }

  /** H1 at the database: what someone with write access to timeline.db and
   *  without key A could do on #260 at 4efe798c. End A's period after the last
   *  row, list their own key C from there, make C the current key, and append
   *  rows, which the app then signs with C. No change row is written. */
  function forgeInDatabase(): string {
    const d = db.getDB()
    const last = (d.prepare(`SELECT MAX(created_at) AS t FROM events`).get() as { t: number }).t
    useKeys(keysC)
    const c = signing.generateOperatorKeyPair(OP).publicKey
    d.prepare(`UPDATE operator_keys SET valid_until = ? WHERE operator_id = ? AND valid_until IS NULL`).run(last + 1, OP)
    d.prepare(`INSERT INTO operator_keys (operator_id, public_key, valid_from, valid_until, added_at, reason) VALUES (?, ?, ?, NULL, ?, 'restore')`).run(OP, c, last + 1, last + 1)
    d.prepare(`UPDATE operators SET signer_pub_key = ? WHERE id = ?`).run(c, OP)
    write(3, 'forged')
    return c
  }

  /** Edit operators.json and seal the bundle again, signing the seal row with
   *  the key in REDLOG_KEYS_DIR: what the holder of a bundle and of some key
   *  for the operator id can do. */
  function editOperators(dir: string, text: (raw: string) => string, resignFrom?: number): void {
    fs.writeFileSync(path.join(dir, 'operators.json'), text(fs.readFileSync(path.join(dir, 'operators.json'), 'utf8')))
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    for (const rel of ['operators.json']) {
      const bytes = fs.readFileSync(path.join(dir, rel))
      const entry = m.files.find((f: { path: string }) => f.path === rel)
      entry.sha256 = sha(bytes); entry.bytes = bytes.length
    }
    const list = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    const seal = list.at(-1)
    const data = JSON.parse(seal.data)
    // Rows inside the forger's period are signed again with their key; the
    // signature is outside the hash, so the chain still links.
    if (resignFrom !== undefined) {
      for (const r of list.slice(0, -1)) {
        if (r.created_at >= resignFrom && r.signature) r.signature = signing.signEvent(chainedRowCanonical(r, JSON.parse(r.data)), OP)
      }
      const prefix = list.slice(0, -1).map((r) => JSON.stringify(r)).join('\n') + '\n'
      data.events.bytes = Buffer.byteLength(prefix); data.events.sha256 = sha(prefix)
    }
    data.manifestSha256 = sealedManifestDigest(m)
    seal.data = JSON.stringify(data)
    const canonical = chainedRowCanonical(seal, data)
    seal.hash = sha(canonical)
    seal.signature = signing.signEvent(canonical, OP)
    fs.writeFileSync(path.join(dir, 'events.jsonl'), list.map((r) => JSON.stringify(r)).join('\n') + '\n')
    const ev = fs.readFileSync(path.join(dir, 'events.jsonl'))
    const entry = m.files.find((f: { path: string }) => f.path === 'events.jsonl')
    if (entry) { entry.sha256 = sha(ev); entry.bytes = ev.length }
    const bytes = JSON.stringify(m, null, 2)
    fs.writeFileSync(path.join(dir, 'manifest.json'), bytes)
    fs.writeFileSync(path.join(dir, 'manifest.sha256'), sha(bytes) + '\n')
  }

  sqlite.it('an operator starts with one key valid for every row, seeded for a database from before the table', async () => {
    expect(ops.operatorKeyHistory(OP)).toEqual([{ publicKey: ops.getOperatorSignerPubKey(OP), validFrom: null, validUntil: null }])
    // A database from before key history: no table. initDB seeds it, once.
    db.getDB().exec('DROP TABLE operator_keys')
    expect(ops.operatorKeyHistory(OP)).toEqual([])
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: true, signedCount: 3, keyChanges: [] })
    db.closeDB()
    db.initDB(project)
    db.bindDBEngagement(ENG)
    expect(ops.operatorKeyHistory(OP)).toHaveLength(1)
  })

  sqlite.it('rows before the change verify with the old key and rows after with the new one; the walk names the change', async () => {
    const { a, b, at, eventId } = moveToSecondComputer()
    write(3, 'second computer')
    expect(ops.operatorKeyHistory(OP)).toEqual([
      { publicKey: a, validFrom: null, validUntil: at },
      { publicKey: b, validFrom: at, validUntil: null }
    ])
    expect(ops.getOperatorSignerPubKey(OP)).toBe(b)
    const row = db.getDB().prepare(`SELECT agent_type, operator_id, data FROM events WHERE id = ?`).get(eventId) as { agent_type: string; operator_id: string; data: string }
    expect(row).toMatchObject({ agent_type: 'system', operator_id: OP })
    expect(JSON.parse(row.data)).toMatchObject({ subtype: 'signing_key_added', publicKey: b, previousPublicKey: a, endorsement: null })
    const result = await chain.verifyChainFullAsync()
    expect(result).toMatchObject({ ok: true, walked: 7, signedCount: 7, unsignedCount: 0, noPubKeyCount: 0, unendorsedSignedCount: 3 })
    expect(result.keyChanges).toEqual([{ operatorId: OP, eventId, at, fingerprint: keyFingerprint(b), previousFingerprint: keyFingerprint(a), reason: 'restore-other-computer', endorsed: false, returnsToKeyUsedUntil: null }])
  })

  sqlite.it('H1 (database): a key period added in operator_keys without a change row fails the walk', async () => {
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: true, signedCount: 3 })
    forgeInDatabase()
    // The chain has no change, so the first forged row is checked against A.
    const forged = (db.getDB().prepare(`SELECT id FROM events ORDER BY created_at, rowid LIMIT 1 OFFSET 3`).get() as { id: string }).id
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: false, brokenAtEventId: forged, brokenReason: 'signature invalid' })
  })

  sqlite.it('H1 (database): a change row the forger signs is named as not endorsed, never as a single key', async () => {
    const a = ops.getOperatorSignerPubKey(OP)!
    useKeys(keysC)
    const c = signing.generateOperatorKeyPair(OP).publicKey
    change.recordSigningKeyChange({ operatorId: OP, engagementId: ENG, publicKey: c, reason: 'restore-other-computer' })
    write(2, 'forged')
    const walk = await chain.verifyChainFullAsync()
    expect(walk).toMatchObject({ ok: true, unendorsedSignedCount: 2 })
    expect(walk.keyChanges).toEqual([expect.objectContaining({ fingerprint: keyFingerprint(c), previousFingerprint: keyFingerprint(a), endorsed: false })])
  })

  sqlite.it('the cache moved, dropped or swapped against the chain fails the walk', async () => {
    const { a, at } = moveToSecondComputer()
    write(2, 'second computer')
    const d = db.getDB()
    d.prepare('UPDATE operator_keys SET valid_until = ? WHERE valid_until = ?').run(at + 3_600_000, at)
    d.prepare('UPDATE operator_keys SET valid_from = ? WHERE valid_from = ?').run(at + 3_600_000, at)
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: false, brokenReason: expect.stringMatching(/do not match the key changes/) })
    d.prepare('UPDATE operator_keys SET valid_until = ? WHERE valid_until = ?').run(at, at + 3_600_000)
    d.prepare('UPDATE operator_keys SET valid_from = ? WHERE valid_from = ?').run(at, at + 3_600_000)
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: true })
    d.prepare('UPDATE operators SET signer_pub_key = ? WHERE id = ?').run(a, OP)
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: false })
  })

  sqlite.it('an endorsed change verifies on all three, and a changed endorsement fails', async () => {
    const { eventId } = moveToSecondComputer(true)
    write(2, 'same computer, new key')
    const walk = await chain.verifyChainFullAsync()
    expect(walk).toMatchObject({ ok: true, unendorsedSignedCount: 0 })
    expect(walk.keyChanges).toEqual([expect.objectContaining({ endorsed: true })])
    const dir = exportNow()
    const app = verify.verifyBundleDir(dir)
    expect({ category: app.category, problems: app.problems }).toEqual({ category: 'verified', problems: [] })
    expect(app.keyChanges?.lines).toEqual([expect.stringMatching(/; endorsed by the previous key sha256:[0-9a-f]{64}$/)])
    if (python.ok) {
      const r = py(dir)
      expect(r.status, r.out).toBe(0)
      for (const line of app.keyChanges!.lines) expect(r.out).toContain(line)
    }
    // An endorsement by the previous key over anything but this handoff is
    // not one: written as the change row's own, the walk fails at that row.
    useKeys(keysC)
    const c = signing.generateOperatorKeyPair(OP).publicKey
    const bad = change.recordSigningKeyChange({
      operatorId: OP, engagementId: ENG, publicKey: c, reason: 'restore-other-computer',
      endorse: () => { useKeys(keysB); const sig = signing.signEvent('another handoff', OP); useKeys(keysC); return sig }
    })!
    expect(bad.endorsed).toBe(true)
    expect(eventId).not.toBe(bad.eventId)
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: false, brokenAtEventId: bad.eventId, brokenReason: 'key change endorsement does not verify with the previous key' })
    const tampered = exportNow()
    expect(verify.verifyBundleDir(tampered).problems).toEqual([`KEY CHANGE INVALID at event ${bad.eventId}: the endorsement does not verify with the previous key`])
    if (python.ok) {
      const r = py(tampered)
      expect(r.status).toBe(1)
      expect(r.out).toContain(`KEY CHANGE INVALID at event ${bad.eventId}: the endorsement does not verify with the previous key`)
    }
  })

  sqlite.it('M1: a key used before gets a new period, and the same key again changes nothing', async () => {
    const { a, b } = moveToSecondComputer()
    write(1, 'second computer')
    expect(change.recordSigningKeyChange({ operatorId: OP, engagementId: ENG, publicKey: b, reason: 'restore-other-computer' })).toBeNull()
    useKeys(keysA)
    vi.setSystemTime(Date.now() + 60_000)
    expect(change.recordSigningKeyChange({ operatorId: OP, engagementId: ENG, publicKey: a, reason: 'restore-other-computer' })).toMatchObject({ publicKey: a, endorsed: false })
    write(1, 'first computer again')
    expect(ops.operatorKeyHistory(OP).map((k) => k.publicKey)).toEqual([a, b, a])
    const walk = await chain.verifyChainFullAsync()
    expect(walk).toMatchObject({ ok: true, walked: 7, signedCount: 7 })
    // L-a: the return to A is named as one, with the end of A's earlier
    // period: whoever still holds the retired A could have written it.
    const secondAt = walk.keyChanges[1].at
    expect(walk.keyChanges.map((c) => c.returnsToKeyUsedUntil)).toEqual([null, walk.keyChanges[0].at])
    const dir = exportNow()
    const app = verify.verifyBundleDir(dir)
    expect(app.category).toBe('keyChangeUnendorsed')
    const back = `Key change       : ${OP} at ${new Date(secondAt).toISOString()} to sha256:${keyFingerprint(a)}; not endorsed by the previous key sha256:${keyFingerprint(b)}; returns to a key used earlier (sha256:${keyFingerprint(a)}, last used until ${new Date(walk.keyChanges[0].at).toISOString()})`
    expect(app.keyChanges?.lines).toContain(back)
    expect(app.keyChanges?.lines.filter((l) => l.includes('returns to a key used earlier'))).toHaveLength(1)
    if (python.ok) {
      const r = py(dir)
      expect(r.status).toBe(VERIFY_EXIT.keyChangeUnendorsed)
      expect(r.out).toContain(back)
    }
  })

  sqlite.it('L-c: the cache refuses a key period that does not start after the current one', () => {
    const { at } = moveToSecondComputer()
    useKeys(keysC)
    const c = signing.generateOperatorKeyPair(OP).publicKey
    for (const validFrom of [at, at - 1]) {
      expect(() => ops.addOperatorKey(OP, c, validFrom, 'restore-other-computer', Date.now(), db.getDB())).toThrow(/must start after the current one/)
    }
    expect(ops.operatorKeyHistory(OP).map((k) => k.validUntil === null || k.validFrom === null || k.validUntil > k.validFrom)).toEqual([true, true])
  })

  sqlite.it('a key-change row with a field it does not define, or a reason no verifier knows, fails all three', async () => {
    for (const [extra, expected] of [
      [{ note: 'x' }, 'key change carries a field it does not define: note'],
      [{ reason: 'because' }, 'key change reason is not one this verifier knows']
    ] as const) {
      db.closeDB()
      fs.rmSync(project, { recursive: true, force: true })
      fs.mkdirSync(project)
      useKeys(keysA)
      db.initDB(project)
      db.bindDBEngagement(ENG)
      ops.ensurePrimaryOperator(OP, 'Keys', ops.generateToken())
      write(2, 'first computer')
      const a = ops.getOperatorSignerPubKey(OP)!
      useKeys(keysB)
      const b = signing.readOperatorPublicKey(OP) ?? signing.generateOperatorKeyPair(OP).publicKey
      vi.setSystemTime(Date.now() + 60_000)
      const row = events.insertEvent('system', {
        subtype: 'signing_key_added', publicKey: b, previousPublicKey: a, fingerprint: keyFingerprint(b),
        reason: 'restore-other-computer', endorsement: null, ...extra
      }, { operatorId: OP, engagementId: ENG })!
      expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: false, brokenAtEventId: row.id, brokenReason: expected })
      const dir = exportNow()
      const app = verify.verifyBundleDir(dir)
      expect(app.category).toBe('failed')
      expect(app.problems.join('\n')).toContain(`KEY CHANGE INVALID at event ${row.id}: ${expected}`)
      if (python.ok) {
        const r = py(dir)
        expect(r.status).toBe(1)
        expect(r.out).toContain(`KEY CHANGE INVALID at event ${row.id}: ${expected}`)
      }
      fs.rmSync(out, { recursive: true, force: true })
      fs.mkdirSync(out)
    }
  })

  sqlite.it('a bundle with an unendorsed change: exit 6 from both verifiers, with the same lines; --hash-only accepts it', async () => {
    const { a, b, at } = moveToSecondComputer()
    write(3, 'second computer')
    const dir = exportNow()
    const operators = JSON.parse(fs.readFileSync(path.join(dir, 'operators.json'), 'utf8')) as Array<Record<string, unknown>>
    expect(operators.find((o) => o.id === OP)).toMatchObject({
      signerPubKey: b,
      signerKeys: [{ publicKey: a, validFrom: null, validUntil: at }, { publicKey: b, validFrom: at, validUntil: null }]
    })
    const app = verify.verifyBundleDir(dir)
    expect({ exitCode: app.exitCode, category: app.category }).toEqual({ exitCode: 6, category: 'keyChangeUnendorsed' })
    const line = `Key change       : ${OP} at ${new Date(at).toISOString()} to sha256:${keyFingerprint(b)}; not endorsed by the previous key sha256:${keyFingerprint(a)}`
    expect(app.keyChanges?.lines).toEqual([line, '  rows signed by an unendorsed key: 4'])
    expect(app.problems).toEqual([`KEY CHANGE NOT ENDORSED: operator ${OP} changed key at ${new Date(at).toISOString()} to sha256:${keyFingerprint(b)}; not endorsed by the previous key`])
    expect(verify.verifyBundleDir(dir, { hashOnly: true }).category).toBe('verified')
    if (python.ok) {
      const r = py(dir)
      expect(r.status, r.out).toBe(6)
      for (const l of [...app.keyChanges!.lines, ...app.problems]) expect(r.out).toContain(l)
      expect(r.out.match(new RegExp(`^Signer\\s+: ${OP}  sha256:`, 'gm'))).toHaveLength(2)
      expect(py(dir, ['--hash-only']).status).toBe(0)
    }
  })

  sqlite.it('B2d-1: a re-export of an unendorsed bundle, signed by a local key, still reads as an unendorsed key change', async () => {
    moveToSecondComputer()
    write(3, 'second computer')
    const dir = exportNow()
    expect(verify.verifyBundleDir(dir).category).toBe('keyChangeUnendorsed')
    db.closeDB()
    const { importBundleFolder } = await import('../src/core/bundle-import/import')
    const { reexportView } = await import('../src/core/bundle-import/reexport')
    const views = path.join(out, 'views'), projects = path.join(out, 'projects'), dest = path.join(out, 'dest')
    fs.mkdirSync(projects); fs.mkdirSync(dest)
    const view = importBundleFolder(dir, views, { projectsRoot: projects })
    useKeys(keysC)
    signing.generateOperatorKeyPair('local-op')
    const done = reexportView({ viewDir: path.join(views, view.id), outRoot: dest, forbidden: [views, projects], signer: { operatorId: 'local-op', operatorName: 'Local' }, denylist: [], lootValues: [], verifierPath: VERIFIER })
    expect(done.signed).toBe(true)
    const again = verify.verifyBundleDir(done.outDir)
    expect(again.category).toBe('keyChangeUnendorsed')
    if (python.ok) expect(py(done.outDir).status).toBe(6)
    db.initDB(project) // afterEach closes it
  })

  sqlite.it('a masking string inside the new key and a do-not-export mark on the change both leave the row as written', async () => {
    const { b, eventId } = moveToSecondComputer()
    // A string that matches inside the new public key, also in a command, so
    // the export's masking is seen to run.
    const inside = b.slice(4, 20)
    write(1, `second computer ${inside}`)
    excludeRow(eventId, 'withhold', { engagementId: ENG, operatorId: OP })
    const stored = db.getDB().prepare('SELECT data, hash, signature FROM events WHERE id = ?').get(eventId) as { data: string; hash: string; signature: string }
    const dir = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out, pluginLiterals: [inside] }).outDir
    const delivered = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(delivered.find((r) => r.id === eventId)).toMatchObject({ data: stored.data, hash: stored.hash, signature: stored.signature })
    expect(delivered.some((r) => typeof r.data === 'string' && r.data.includes('[REDACTED:'))).toBe(true)
    const app = verify.verifyBundleDir(dir)
    expect({ category: app.category, redacted: app.redacted?.rows }).toEqual({ category: 'keyChangeUnendorsed', redacted: 1 })
    if (python.ok) expect(py(dir).status).toBe(VERIFY_EXIT.keyChangeUnendorsed)
    // What the row holds: public keys, a fingerprint, the reason, the
    // endorsement (a signature or null) and the receiver's stamp; chain
    // position and signature are the row's own fields.
    const data = JSON.parse(stored.data) as Record<string, unknown>
    expect(Object.keys(data).sort()).toEqual(['_ingest', 'endorsement', 'fingerprint', 'previousPublicKey', 'publicKey', 'reason', 'subtype'])
    expect(Object.keys(data._ingest as object).sort()).toEqual(['auth', 'credential', 'door', 'event_id', 'producer', 'target_via', 'v'])

    // The exemption is for that shape only: a row of the same subtype that
    // carries another field is withheld by the same mark and masked as any
    // other row (it then fails every verifier; see the next test).
    const odd = events.insertEvent('system', { ...data, _ingest: undefined, note: `odd ${inside}` }, { operatorId: OP, engagementId: ENG })!
    excludeRow(odd.id, 'withhold', { engagementId: ENG, operatorId: OP })
    const again = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out, pluginLiterals: [inside] }).outDir
    const rows = fs.readFileSync(path.join(again, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    const stub = rows.find((r) => r.id === odd.id)
    expect(stub).toBeDefined()
    expect(String(stub!.data ?? '')).not.toContain(inside)
    expect(rows.find((r) => r.id === eventId)).toMatchObject({ data: stored.data })

    // The third review's four rows: a value of the right name and the wrong
    // form. Each is a row like any other: the mark withholds it (a stub, no
    // data), and without a mark its masked fields leave masked.
    const secret = 'hunter2secret'
    const forms: Array<Record<string, unknown>> = [
      { publicKey: secret }, { publicKey: { note: 'x', password: secret } }, { endorsement: [secret] }, { _ingest: { note: secret } }
    ]
    for (const form of forms) {
      const { _ingest: _drop, ...rest } = data
      const marked = events.insertEvent('system', { ...rest, ...form }, { operatorId: OP, engagementId: ENG })!
      const unmarked = events.insertEvent('system', { ...rest, ...form }, { operatorId: OP, engagementId: ENG })!
      excludeRow(marked.id, 'withhold', { engagementId: ENG, operatorId: OP })
      const dir = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out, pluginLiterals: [secret] }).outDir
      const shipped = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
      const m = shipped.find((r) => r.id === marked.id)
      expect(m, JSON.stringify(form)).toBeDefined()
      expect(String(m!.data ?? ''), JSON.stringify(form)).not.toContain(secret)
      const u = shipped.find((r) => r.id === unmarked.id)
      // `_ingest` is a receiver key, never rewritten in any row; the others mask.
      if (!('_ingest' in form)) expect(String(u?.data ?? ''), JSON.stringify(form)).not.toContain(secret)
      expect(rows.find((r) => r.id === eventId)).toMatchObject({ data: stored.data })
    }
  })

  sqlite.it('H1 (bundle): a bundle from the forged database fails both verifiers', async () => {
    forgeInDatabase()
    const dir = exportNow()
    const app = verify.verifyBundleDir(dir)
    expect(app.category).toBe('failed')
    expect(app.problems).toEqual([expect.stringMatching(/^SIGNATURE INVALID at event /)])
    if (python.ok) {
      const r = py(dir)
      expect(r.status, r.out).toBe(1)
      expect(r.out).toContain(app.problems[0])
    }
  })

  sqlite.it('H1 (bundle): a signerKeys period added to operators.json and resealed fails both verifiers', async () => {
    const dir = exportNow()
    expect(verify.verifyBundleDir(dir).category).toBe('verified')
    useKeys(keysC)
    const c = signing.generateOperatorKeyPair(OP).publicKey
    // C's period starts at the seal, so the seal (signed again with C below)
    // is the row the list vouches for: on 4efe798c this verified.
    const sealRow = JSON.parse(fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { created_at: number }
    const at = sealRow.created_at
    editOperators(dir, (raw) => {
      const list = JSON.parse(raw) as Array<Record<string, unknown>>
      const op = list.find((o) => o.id === OP)!
      op.signerKeys = [{ publicKey: op.signerPubKey, validFrom: null, validUntil: at }, { publicKey: c, validFrom: at, validUntil: null }]
      return JSON.stringify(list, null, 2)
    }, at)
    const app = verify.verifyBundleDir(dir)
    expect(app.category).toBe('failed')
    if (python.ok) expect(py(dir).status).toBe(1)
  })

  sqlite.it('L1 and L2: a bound written as 1e3 or 1000.0, or a signerKeys that is not a list, fails both verifiers, --hash-only too', async () => {
    moveToSecondComputer()
    write(1, 'second computer')
    const base = exportNow()
    const cases: Array<[string, (raw: string) => string]> = [
      ['fraction', (raw) => raw.replace(/("validUntil": )(\d+)/, '$1$2.0')],
      ['exponent', (raw) => raw.replace(/("validUntil": )(\d+)/, (_m, k: string, n: string) => `${k}${Number(n) / 1000}e3`)],
      ['not a list', (raw) => { const l = JSON.parse(raw); l[0].signerKeys = 'x'; return JSON.stringify(l, null, 2) }]
    ]
    for (const [name, edit] of cases) {
      const dir = path.join(out, `l-${name.replace(/ /g, '-')}`)
      fs.cpSync(base, dir, { recursive: true })
      editOperators(dir, edit)
      for (const hashOnly of [false, true]) {
        const app = verify.verifyBundleDir(dir, { hashOnly })
        expect(app.category, `${name} hashOnly=${hashOnly}`).toBe('failed')
        expect(app.problems[0]).toMatch(/^operators\.json: malformed: signerKeys/)
        if (python.ok) {
          const r = py(dir, hashOnly ? ['--hash-only'] : [])
          expect(r.status, `${name} ${r.out}`).toBe(1)
          expect(r.out).toContain(app.problems[0])
        }
      }
    }
  })

  sqlite.it('L3: export and walk read the same periods, and a bounded period always writes signerKeys', async () => {
    moveToSecondComputer()
    const d = db.getDB()
    expect(bundle).toBeDefined()
    // One bounded period left in the table (the open one deleted): the walk
    // fails it, and the export writes it as it is, so the verifiers fail it too.
    d.prepare('DELETE FROM operator_keys WHERE valid_until IS NULL').run()
    expect(await chain.verifyChainFullAsync()).toMatchObject({ ok: false })
    const dir = exportNow()
    const op = (JSON.parse(fs.readFileSync(path.join(dir, 'operators.json'), 'utf8')) as Array<Record<string, unknown>>).find((o) => o.id === OP)!
    expect(op.signerKeys).toEqual([expect.objectContaining({ validFrom: null, validUntil: expect.any(Number) })])
    expect(verify.verifyBundleDir(dir).category).toBe('failed')
    if (python.ok) expect(py(dir).status).toBe(1)
  })

  sqlite.it('a bundle of an operator with one key writes operators.json as before, without signerKeys', () => {
    const dir = exportNow()
    const operators = JSON.parse(fs.readFileSync(path.join(dir, 'operators.json'), 'utf8')) as Array<Record<string, unknown>>
    expect(Object.keys(operators.find((o) => o.id === OP)!).sort()).toEqual(['createdAt', 'id', 'isPrimary', 'name', 'revokedAt', 'signerPubKey'])
    expect(verify.verifyBundleDir(dir).keyChanges).toBeUndefined()
  })
})
