import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { expect } from 'vitest'
import { requires } from './helpers/requires'

const script = path.join(__dirname, 'fixtures', 'redlog-verifier-checks.py')
const python = requires('python')
const crypto = requires('python-cryptography')

function check(bin: string, ...cases: string[]): void {
  const result = spawnSync(bin, ['-I', script, '-v', ...cases], { encoding: 'utf8', timeout: 90_000 })
  expect(result.status, `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`).toBe(0)
}

python.it('checks the RFC vectors, signed bundles and CLI exit codes with the built-in verifier', { timeout: 100_000 }, () => {
  check(findPython(['--version']), 'VerifierChecks', 'ExitChecks')
})

crypto.it('agrees on the RFC vectors and signed bundles with cryptography', { timeout: 100_000 }, () => {
  check(findPython(['-I', '-c', 'from cryptography.hazmat.primitives.asymmetric import ed25519']), 'NativeVerifierChecks')
})

function findPython(args: string[]): string {
  const bin = ['python3', 'python'].find((candidate) => spawnSync(candidate, args).status === 0)
  if (!bin) throw new Error('Python capability was detected but no interpreter matched')
  return bin
}
