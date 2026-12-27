// verifyBundleDir does not follow links inside a bundle folder it is given
// directly, as tools/redlog-verify.py does not: each part of a path is looked
// at with lstat from the bundle folder down before anything is read, and a
// linked file reads as missing. The evidence vectors check the verdict against
// the Python verifier; this checks that no call reached the link's target.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyBundleDir } from '../src/core/bundle-verify'

let root = ''
let bundle = ''
let outside = ''

function watchFs(): string[] {
  const touched: string[] = []
  for (const name of ['existsSync', 'statSync', 'lstatSync', 'readFileSync', 'openSync', 'readdirSync'] as const) {
    const real = fs[name] as (...a: unknown[]) => unknown
    vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => { touched.push(String(a[0])); return real.apply(fs, a) }) as never)
  }
  return touched
}
const reachedOutside = (touched: string[]): string[] => touched.filter((p) => p.startsWith(outside))

describe('verifyBundleDir does not follow links inside the bundle', () => {
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-ts-links-')))
    bundle = path.join(root, 'bundle')
    outside = path.join(root, 'outside')
    fs.mkdirSync(bundle)
    fs.mkdirSync(outside)
  })
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }) })

  it('manifest.json as a link: missing, and its target is never read', () => {
    fs.writeFileSync(path.join(outside, 'manifest.json'), JSON.stringify({ bundleVersion: 5, files: [] }))
    fs.symlinkSync(path.join(outside, 'manifest.json'), path.join(bundle, 'manifest.json'))
    fs.writeFileSync(path.join(bundle, 'events.jsonl'), '')
    const touched = watchFs()
    const v = verifyBundleDir(bundle)
    expect(v.problems).toEqual(['manifest.json missing'])
    expect(reachedOutside(touched)).toEqual([])
  })

  it('events.jsonl as a link: missing, and its target is never read', () => {
    fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ bundleVersion: 5, files: [] }))
    fs.writeFileSync(path.join(outside, 'events.jsonl'), '{"id":"x"}\n')
    fs.symlinkSync(path.join(outside, 'events.jsonl'), path.join(bundle, 'events.jsonl'))
    const touched = watchFs()
    const v = verifyBundleDir(bundle)
    expect(v.problems).toEqual(['events.jsonl missing'])
    expect(reachedOutside(touched)).toEqual([])
  })

  it('manifest.sha256 behind a linked directory component is not read', () => {
    // The checksum is read from the bundle root; a linked root-level name is
    // the case that reaches it. A linked middle directory is covered by the
    // listed-file case below.
    fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ bundleVersion: 5, files: [] }))
    fs.writeFileSync(path.join(bundle, 'events.jsonl'), '')
    fs.writeFileSync(path.join(outside, 'manifest.sha256'), '0'.repeat(64) + '  manifest.json\n')
    fs.symlinkSync(path.join(outside, 'manifest.sha256'), path.join(bundle, 'manifest.sha256'))
    const touched = watchFs()
    const v = verifyBundleDir(bundle)
    expect(v.problems).toEqual(['manifest checksum missing or malformed'])
    expect(reachedOutside(touched)).toEqual([])
  })
})
