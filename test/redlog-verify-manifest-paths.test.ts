// tools/redlog-verify.py treats a manifest path outside the bundle as missing.
// Each case runs the real verify_bundle with every filesystem entry point
// wrapped, and checks that the path was never opened or looked up: refused
// from the string, before any filesystem call.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const VERIFIER = path.resolve(__dirname, '../tools/redlog-verify.py')
const python = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0) ?? null
const SENTINEL = 'outside-sentinel'

// Records every path handed to open, stat, lstat and the Path methods, then
// runs verify_bundle on the folder given as argv[2].
const HARNESS = String.raw`
import builtins, contextlib, importlib.util, io, json, os, pathlib, sys
spec = importlib.util.spec_from_file_location("redlog_verify", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
touched = []
def watch(owner, name):
    real = getattr(owner, name)
    def wrapped(target, *a, **k):
        touched.append(str(target))
        return real(target, *a, **k)
    setattr(owner, name, wrapped)
for owner, name in [(builtins, "open"), (io, "open"), (os, "open"), (os, "stat"), (os, "lstat"),
                    (os, "listdir"), (os, "scandir"), (pathlib.Path, "open"), (pathlib.Path, "stat"),
                    (pathlib.Path, "lstat"), (pathlib.Path, "exists"), (pathlib.Path, "is_file"),
                    (pathlib.Path, "resolve"), (pathlib.Path, "read_bytes")]:
    watch(owner, name)
err = io.StringIO()
with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
    code = m.verify_bundle(pathlib.Path(sys.argv[2]))
sys.__stdout__.write(json.dumps({"code": code, "stderr": err.getvalue(), "touched": touched}))
`

let root = ''
let bundle = ''

function run(rel: string): { code: number; stderr: string; touched: string[] } {
  fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ files: [{ path: rel, sha256: '0'.repeat(64) }] }))
  const r = spawnSync(python!, ['-I', '-X', 'utf8', '-c', HARNESS, VERIFIER, bundle], { encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}

describe.runIf(python)('redlog-verify.py: a manifest path outside the bundle is missing, and never opened', () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-verify-paths-'))
    bundle = path.join(root, 'bundle')
    fs.mkdirSync(path.join(bundle, 'a'), { recursive: true })
    // The file the relative cases point at exists, so "missing" is the
    // verifier's refusal, not an absent file.
    fs.writeFileSync(path.join(root, SENTINEL), 'outside the bundle')
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  for (const rel of [`../${SENTINEL}`, `/etc/${SENTINEL}`, `C:\\${SENTINEL}`, `\\\\host\\share\\${SENTINEL}`, `a/../../${SENTINEL}`, `//host/share/${SENTINEL}`]) {
    it(`${JSON.stringify(rel)} reports missing without a filesystem call on it`, () => {
      const out = run(rel)
      expect(out.code).toBe(1)
      expect(out.stderr).toContain(`manifest file missing: ${rel}`)
      expect(out.touched.filter((p) => p.includes(SENTINEL))).toEqual([])
      // The run did reach the filesystem for the bundle's own files.
      expect(out.touched.some((p) => p.endsWith('manifest.json'))).toBe(true)
    })
  }

  // Resolving the link looks it up (that is how it is found to leave), so
  // this case checks the verdict, not the call list.
  // A directory link, so it runs everywhere: 'junction' needs no privilege on
  // Windows, and POSIX ignores the type and makes a symbolic link.
  it('a link inside the bundle that resolves outside it is missing', () => {
    fs.symlinkSync(root, path.join(bundle, 'a', 'out'), 'junction')
    const rel = `a/out/${SENTINEL}`
    const out = run(rel)
    expect(out.code).toBe(1)
    expect(out.stderr).toContain(`manifest file missing: ${rel}`)
    expect(out.stderr).not.toContain(`sha256 differs: ${rel}`)
  })

  it('a path inside the bundle is still read and compared', () => {
    fs.writeFileSync(path.join(bundle, 'a', 'kept.txt'), 'inside')
    const out = run('a/kept.txt')
    expect(out.stderr).toContain('manifest file sha256 differs: a/kept.txt')
    expect(out.stderr).not.toContain('manifest file missing')
  })
})
