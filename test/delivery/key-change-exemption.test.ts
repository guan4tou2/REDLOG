// Spec 073 FR-039, third review of #260: delivery leaves a signing-key change
// alone (never masked, never withheld) only when every value in it has the one
// form the app writes. The reviewer's four rows, which carried a denylisted
// value inside an exempt field, each ship unmasked before this; now each is a
// row like any other. Both verifiers name the same problem for the same data.
import crypto from 'node:crypto'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { requires } from '../helpers/requires'
import { deliveryRedactionPolicy, redactForDelivery } from '../../src/core/delivery/redact'
import { isSigningKeyChange } from '../../src/core/delivery/selectors'
import { judgingRow } from '../../src/core/delivery/judging-row'
import { keyChangeShapeProblem, keyFingerprint } from '../../src/core/signer-keys'

const python = requires('python-cryptography')
const VERIFIER = path.resolve(__dirname, '..', '..', 'tools', 'redlog-verify.py')
const SECRET = 'hunter2secret'
const key = (fill: number): string => Buffer.alloc(32, fill).toString('base64')
const A = key(1)
const B = key(2)
const SIG = crypto.randomBytes(64).toString('base64')
const STAMP = { v: 1, door: 'in-process', producer: 'in-process', credential: null, auth: 'in-process', event_id: '01a2ac37-ba18-7ae7-9817-5f258bab8dd7', target_via: 'none' }
const good = (): Record<string, unknown> => ({
  subtype: 'signing_key_added', publicKey: B, previousPublicKey: A, fingerprint: keyFingerprint(B),
  reason: 'restore-other-computer', endorsement: SIG, _ingest: { ...STAMP }
})
const row = (data: Record<string, unknown>) => ({
  id: 'r1', timestamp: 1, createdAt: 1, engagementId: 'e', sessionId: 's', agentType: 'system', targetId: null, data
})
const policy = deliveryRedactionPolicy({ denylist: [SECRET], lootValues: [] })

/** The reviewer's four, and the other forms each field may not take. */
const BAD: Array<[string, Record<string, unknown>, string]> = [
  ['publicKey is the secret', { ...good(), publicKey: SECRET }, 'key change public key is not a 32-byte base64 key'],
  ['publicKey is an object', { ...good(), publicKey: { note: 'x', password: SECRET } }, 'key change public key is not a 32-byte base64 key'],
  ['endorsement is a list', { ...good(), endorsement: [SECRET] }, 'key change endorsement is not a 64-byte base64 signature'],
  ['_ingest carries a note', { ...good(), _ingest: { note: SECRET } }, 'key change receiver stamp is not the one the app writes'],
  ['_ingest has one key more', { ...good(), _ingest: { ...STAMP, note: SECRET } }, 'key change receiver stamp is not the one the app writes'],
  ['previousPublicKey carries the secret', { ...good(), previousPublicKey: SECRET }, 'key change previous key is not a 32-byte base64 key'],
  ['fingerprint is another key\'s', { ...good(), fingerprint: keyFingerprint(A) }, 'key change fingerprint does not match its key'],
  ['reason is the secret', { ...good(), reason: SECRET }, 'key change reason is not one this verifier knows'],
  ['_clock_anomaly has a note', { ...good(), _clock_anomaly: { reason: `wall_clock regressed by 5ms since previous event`, note: SECRET } }, 'key change clock note is not the one the app writes'],
  ['_clock_anomaly says something else', { ...good(), _clock_anomaly: { reason: SECRET } }, 'key change clock note is not the one the app writes'],
  ['publicKey of 33 bytes', { ...good(), publicKey: Buffer.alloc(33, 1).toString('base64') }, 'key change public key is not a 32-byte base64 key'],
  ['publicKey not canonical base64', { ...good(), publicKey: A.slice(0, 42) + 'F=' }, 'key change public key is not a 32-byte base64 key']
]

function pyProblems(cases: Array<Record<string, unknown>>): Array<string | null> {
  const code = [
    'import importlib.util, json, sys',
    `spec = importlib.util.spec_from_file_location("v", ${JSON.stringify(VERIFIER)})`,
    'v = importlib.util.module_from_spec(spec); spec.loader.exec_module(v)',
    'print(json.dumps([v._key_change_shape_problem(d) for d in json.loads(sys.stdin.read())]))'
  ].join('\n')
  const bin = ['python3', 'python'].find((b) => spawnSync(b, ['--version']).status === 0) ?? 'python3'
  const r = spawnSync(bin, ['-I', '-c', code], { input: JSON.stringify(cases), encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout) as Array<string | null>
}

describe('the signing-key change exemption checks values, not only names', () => {
  it('a well-formed change is exempt: masking leaves it whole, and it reads as a key change', () => {
    for (const data of [good(), { ...good(), endorsement: null, previousPublicKey: null }, { ...good(), _clock_anomaly: { reason: 'ntp_offset -40000ms exceeds 30000ms threshold' } }]) {
      expect(keyChangeShapeProblem(data)).toBeNull()
      expect(isSigningKeyChange(row(data))).toBe(true)
      expect(isSigningKeyChange(judgingRow(row(data)))).toBe(true)
      expect(redactForDelivery({ agentType: 'system', data }, policy).data).toBe(data)
    }
  })

  for (const [name, data, problem] of BAD) {
    it(`${name}: no exemption, so the value is masked and a mark withholds the row`, () => {
      expect(keyChangeShapeProblem(data)).toBe(problem)
      // Not a key change for state.ts: deliveryOf judges it by marks, rules
      // and scope as any system row, so a do-not-export mark withholds it.
      expect(isSigningKeyChange(row(data))).toBe(false)
      expect(isSigningKeyChange(judgingRow(row(data)))).toBe(false)
      const out = redactForDelivery({ agentType: 'system', data }, policy)
      // `_ingest` and `_clock_anomaly` are receiver keys, which masking never
      // rewrites in any row (redact.ts NEVER_REWRITTEN[0]) and which the
      // ingest door strips from anything an outside writer sends; a row with
      // a malformed one is no longer exempt, so a mark withholds it.
      const { _ingest: _i, _clock_anomaly: _c, ...masked } = data
      if (JSON.stringify(masked).includes(SECRET)) {
        expect(out.replacements.length).toBeGreaterThan(0)
        expect(JSON.stringify(out.data)).not.toContain(SECRET)
      }
    })
  }

  it('extra field names are reported sorted, numeric ones included, the same by both verifiers', () => {
    const cases = [
      { ...good(), zeta: 1, 10: 'x', 9: 'y', alpha: 2 },
      { ...good(), b: 1, a: 2 },
      ...BAD.map(([, d]) => d),
      good()
    ]
    const ts = cases.map((d) => keyChangeShapeProblem(d))
    expect(ts[0]).toBe('key change carries a field it does not define: 10')
    expect(ts[1]).toBe('key change carries a field it does not define: a')
    if (python.ok) expect(pyProblems(cases)).toEqual(ts)
  })
})
