// Spec 077 T103 (FR-118): the seal's delivery record gained `basis.scopeBasis`.
// A bundle sealed before that has no such key, and it must still verify, the
// same as it did, with both verifiers: the app's (bundle-verify.ts) and the
// recipient's (tools/redlog-verify.py).
//
// test/fixtures/pre-scope-basis/bundle.json.gz is test/fixtures/provenance-vectors/
// bundle.json.gz copied byte for byte from main before T103; expected.json is
// what both verifiers said about it then. Never regenerate it: it stands for
// bundles already handed to recipients.
//
// A missing `scopeBasis` reads as `current`, which is what such a seal was
// (record.ts). Neither verifier reads the key, so a missing one is never an
// error; a new seal carries `scopeBasis: 'current'` and verifies the same way.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import { runPythonVerifier, unpackTo } from './fixtures/golden-pre071-generate'

const python = requires('python-cryptography')
const OLD = path.join(__dirname, 'fixtures', 'pre-scope-basis')
const NEW = path.join(__dirname, 'fixtures', 'provenance-vectors', 'bundle.json.gz')
const expected = JSON.parse(fs.readFileSync(path.join(OLD, 'expected.json'), 'utf8')) as {
  bundleVerify: unknown; pythonVerify: { status: number; stdout: string; stderr: string }
}

const dirs: string[] = []
const unpack = (archive: string): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pre-scope-basis-'))
  dirs.push(root)
  return unpackTo(archive, path.join(root, 'bundle'))
}
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })

/** The delivery basis the bundle's export seal recorded. */
function sealBasis(dir: string): Record<string, unknown> {
  const rows = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { data: string })
  const seal = rows.map((r) => JSON.parse(r.data) as { subtype?: string; delivery?: { basis?: Record<string, unknown> } })
    .find((d) => d.subtype === 'export_sealed')
  expect(seal?.delivery?.basis, 'the bundle has an export seal with a delivery basis').toBeTruthy()
  return seal!.delivery!.basis!
}

it('the pre-change bundle is sealed with a delivery basis that has no scopeBasis', () => {
  const basis = sealBasis(unpack(path.join(OLD, 'bundle.json.gz')))
  expect(Object.keys(basis).sort()).toEqual(['chainHead', 'includeOutOfScope', 'scopeVersion'])
})

it('the app\'s bundle verifier accepts the pre-change bundle, and says what it said before', async () => {
  const { verifyBundleDir } = await import('../src/core/bundle-verify')
  const got = verifyBundleDir(unpack(path.join(OLD, 'bundle.json.gz')))
  expect(got).toEqual(expected.bundleVerify)
  expect({ exitCode: got.exitCode, seal: got.seal, problems: got.problems }).toEqual({ exitCode: 0, seal: 'sealed', problems: [] })
})

python.it('tools/redlog-verify.py accepts the pre-change bundle, and says what it said before', () => {
  const got = runPythonVerifier(unpack(path.join(OLD, 'bundle.json.gz')))
  expect(got).toEqual(expected.pythonVerify)
  expect(got.status).toBe(0)
})

python.it('a seal with scopeBasis current and one without it get the same verdict from both verifiers', async () => {
  const { verifyBundleDir } = await import('../src/core/bundle-verify')
  const oldDir = unpack(path.join(OLD, 'bundle.json.gz'))
  const newDir = unpack(NEW)
  expect(sealBasis(oldDir).scopeBasis).toBeUndefined()
  expect(sealBasis(newDir).scopeBasis).toBe('current')
  const [o, n] = [verifyBundleDir(oldDir), verifyBundleDir(newDir)]
  expect({ exitCode: n.exitCode, category: n.category, seal: n.seal, problems: n.problems })
    .toEqual({ exitCode: o.exitCode, category: o.category, seal: o.seal, problems: o.problems })
  // Same rows, same signer: the reports differ only in the hashes the new key changes.
  const verdict = (s: string): string[] => s.split('\n').filter((l) => /^(Chain|Seal|Signatures|Events walked)\s*:/.test(l))
  expect(verdict(runPythonVerifier(newDir).stdout)).toEqual(verdict(runPythonVerifier(oldDir).stdout))
})
