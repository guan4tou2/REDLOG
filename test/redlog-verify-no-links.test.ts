// tools/redlog-verify.py no longer follows links inside the bundle. Each case
// runs the real verify_bundle with the filesystem entry points recorded, and
// checks that nothing outside the bundle folder was looked up or opened: every
// component is checked with lstat from the bundle folder down, before any call
// that follows links.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const VERIFIER = path.resolve(__dirname, '../tools/redlog-verify.py')
const python = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0) ?? null

const HARNESS = String.raw`
import builtins, contextlib, importlib.util, io, json, os, pathlib, sys
spec = importlib.util.spec_from_file_location("redlog_verify", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
touched = []
def watch(owner, name):
    real = getattr(owner, name)
    def wrapped(target, *a, **k):
        touched.append(os.fsdecode(target) if isinstance(target, (str, bytes, os.PathLike)) else repr(target))
        return real(target, *a, **k)
    setattr(owner, name, wrapped)
for owner, name in [(builtins, "open"), (io, "open"), (os, "open"), (os, "stat"), (os, "lstat"),
                    (os, "listdir"), (os, "scandir"), (pathlib.Path, "open"), (pathlib.Path, "stat"),
                    (pathlib.Path, "lstat"), (pathlib.Path, "resolve"), (pathlib.Path, "read_bytes")]:
    watch(owner, name)
out = io.StringIO()
with contextlib.redirect_stderr(out), contextlib.redirect_stdout(out):
    code = m.verify_bundle(pathlib.Path(sys.argv[2]))
sys.__stdout__.write(json.dumps({"code": code, "out": out.getvalue(), "touched": touched}))
`

let root = ''
let bundle = ''
let outside = ''

function manifest(value: unknown): void {
  fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify(value))
}
function link(target: string, rel: string): void {
  fs.mkdirSync(path.dirname(path.join(bundle, rel)), { recursive: true })
  fs.symlinkSync(target, path.join(bundle, rel))
}
function run(): { code: number; out: string; touched: string[] } {
  const r = spawnSync(python!, ['-I', '-X', 'utf8', '-c', HARNESS, VERIFIER, bundle], { encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}
/** Calls that named a path outside the bundle folder: under the outside
 *  folder the links point to, or under /net. */
const escaped = (touched: string[]): string[] =>
  touched.filter((p) => p.startsWith(outside) || p.replace(/\\/g, '/').includes('/net/'))

// Runs on Windows too: CI's Windows runners can create symbolic links
// (test/api-route-guards.test.ts does the same, ungated).
describe.runIf(python)('redlog-verify.py does not follow links inside the bundle', () => {
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-verify-links-')))
    bundle = path.join(root, 'bundle')
    outside = path.join(root, 'outside')
    fs.mkdirSync(bundle)
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside the bundle')
    fs.mkdirSync(path.join(outside, 'shots'))
    fs.writeFileSync(path.join(outside, 'shots', 's.png'), 'outside the bundle')
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it('a manifest file that is a link to /net/x is missing, and /net is never looked up', () => {
    link('/net/x', 'a/x')
    manifest({ files: [{ path: 'a/x', sha256: '0'.repeat(64) }] })
    const r = run()
    expect(r.code).toBe(1)
    expect(r.out).toContain('manifest file missing: a/x')
    expect(escaped(r.touched)).toEqual([])
  })

  it('a manifest file that is a link to a file outside the bundle is missing, and that file is never opened', () => {
    link(path.join(outside, 'secret.txt'), 'a/y')
    manifest({ files: [{ path: 'a/y', sha256: '0'.repeat(64) }] })
    const r = run()
    expect(r.code).toBe(1)
    expect(r.out).toContain('manifest file missing: a/y')
    expect(escaped(r.touched)).toEqual([])
  })

  it('a screenshot that is a link to a file outside the bundle is missing, and that file is never opened', () => {
    link(path.join(outside, 'shots', 's.png'), 'screenshots/s.png')
    manifest({ files: [{ path: 'screenshots/s.png', sha256: '0'.repeat(64) }] })
    const r = run()
    expect(r.code).toBe(1)
    expect(r.out).toContain('manifest file missing: screenshots/s.png')
    expect(escaped(r.touched)).toEqual([])
  })

  it('a link in a middle directory: nothing under it is read', () => {
    link(path.join(outside, 'shots'), 'screenshots')
    manifest({ files: [{ path: 'screenshots/s.png', sha256: '0'.repeat(64) }] })
    const r = run()
    expect(r.code).toBe(1)
    expect(r.out).toContain('manifest file missing: screenshots/s.png')
    expect(escaped(r.touched)).toEqual([])
  })

  it('events.jsonl as a link: reported as missing and as a link, and its target is never opened', () => {
    fs.writeFileSync(path.join(outside, 'events.jsonl'), '{"id":"x"}\n')
    link(path.join(outside, 'events.jsonl'), 'events.jsonl')
    manifest({ bundleVersion: 5, files: [], tiers: { logged: 0 } })
    const r = run()
    expect(r.code).not.toBe(0)
    expect(r.out).toContain('events.jsonl missing')
    expect(r.out).toContain('BUNDLE LINK: events.jsonl is a symbolic link')
    expect(escaped(r.touched)).toEqual([])
  })

  it('manifest.json as a link: no manifest is read, and its target is never opened', () => {
    fs.writeFileSync(path.join(outside, 'manifest.json'), JSON.stringify({ bundleVersion: 5, files: [] }))
    link(path.join(outside, 'manifest.json'), 'manifest.json')
    const r = run()
    expect(r.code).not.toBe(0)
    expect(r.out).toMatch(/manifest\.json/)
    expect(escaped(r.touched)).toEqual([])
  })
})
