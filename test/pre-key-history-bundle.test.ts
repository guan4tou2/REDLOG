// Spec 073 FR-039 (owner, 2026-12-25): operators.json can list several keys
// per operator, each with its period (`signerKeys`), and both verifiers check
// a row against the key valid at its created_at. A bundle from before that has
// one `signerPubKey` per operator and must still verify, and say exactly what
// it said, with the app's verifier (bundle-verify.ts) and the recipient's
// (tools/redlog-verify.py).
//
// test/fixtures/pre-key-history/bundle.json.gz is test/fixtures/provenance-
// vectors/bundle.json.gz copied byte for byte from main before this change;
// expected.json is what both verifiers said about it then. Never regenerate it:
// it stands for bundles already handed to recipients.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import { runPythonVerifier, unpackTo } from './fixtures/golden-pre071-generate'

const python = requires('python-cryptography')
const OLD = path.join(__dirname, 'fixtures', 'pre-key-history')
const expected = JSON.parse(fs.readFileSync(path.join(OLD, 'expected.json'), 'utf8')) as {
  bundleVerify: unknown; pythonVerify: { status: number; stdout: string; stderr: string }
}

const dirs: string[] = []
const unpack = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pre-key-history-'))
  dirs.push(root)
  return unpackTo(path.join(OLD, 'bundle.json.gz'), path.join(root, 'bundle'))
}
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })

it('the pre-change bundle has one signerPubKey per operator and no signerKeys', () => {
  const operators = JSON.parse(fs.readFileSync(path.join(unpack(), 'operators.json'), 'utf8')) as Array<Record<string, unknown>>
  expect(operators.length).toBeGreaterThan(0)
  for (const op of operators) {
    expect(op).not.toHaveProperty('signerKeys')
    expect(typeof op.signerPubKey).toBe('string')
  }
})

it('the app\'s bundle verifier accepts the pre-change bundle, and says what it said before', async () => {
  const { verifyBundleDir } = await import('../src/core/bundle-verify')
  const got = verifyBundleDir(unpack())
  expect(got).toEqual(expected.bundleVerify)
  expect({ exitCode: got.exitCode, seal: got.seal, problems: got.problems }).toEqual({ exitCode: 0, seal: 'sealed', problems: [] })
})

python.it('tools/redlog-verify.py accepts the pre-change bundle, and says what it said before', () => {
  const got = runPythonVerifier(unpack())
  expect(got).toEqual(expected.pythonVerify)
  expect(got.status).toBe(0)
})
