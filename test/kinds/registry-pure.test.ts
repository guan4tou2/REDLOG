// Spec 072 FR-020: the registry is pure and imported by the renderer.
// FR-022 also ratchets the core modules that pull Node into the browser bundle
// as "externalized for browser compatibility" stubs.
//
// Ratchet: the number may go down, never up. To lower it, stop the renderer
// reaching the file (move the pure part out, or make the import type-only) and
// lower BASELINE in the same change. A new file that raises it fails, with the
// chain from the renderer file that reaches it.
//
// What counts: a non-type, relative import path from any file under
// src/renderer/src to a file under src/core whose own non-type imports include
// a Node built-in (`fs`, `node:path`, …). See renderer-core-walk.ts.
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import glob from 'fast-glob'
import ts from 'typescript'
import { importsOf, nodeImportsOf, reach } from './renderer-core-walk'

const ROOT = path.join(__dirname, '..', '..')

// Counted 2026-11-13 on origin/main c27ed558: config.ts, private-fs.ts,
// agent-capture-policy.ts — the spec's three, and no others.
const BASELINE = 3

function offenders(): Array<{ file: string; node: string[]; via: string }> {
  const entries = glob.sync('src/renderer/src/**/*.{ts,tsx}', { cwd: ROOT, absolute: true, ignore: ['**/*.d.ts'] })
  const reached = reach(entries)
  const core = path.join(ROOT, 'src', 'core') + path.sep
  const out: Array<{ file: string; node: string[]; via: string }> = []
  for (const [file, chain] of reached) {
    if (!file.startsWith(core)) continue
    const node = nodeImportsOf(file)
    if (node.length === 0) continue
    out.push({ file: path.relative(ROOT, file).split(path.sep).join('/'), node, via: chain.map((c) => path.relative(ROOT, c).split(path.sep).join('/')).join(' -> ') })
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : 1))
}

describe('registry-pure, first half: the registry has no external dependencies', () => {
  it('resolves every dependency inside src/core/kinds, including type imports', () => {
    const cwd = fs.realpathSync(path.join(ROOT, 'src', 'core', 'kinds'))
    const files = glob.sync('**/*.{ts,tsx}', { cwd, absolute: true })
    expect(files.length).toBeGreaterThan(0)
    const violations: string[] = []
    for (const file of files) {
      for (const { spec } of importsOf(file)) {
        const resolved = spec.startsWith('.') && ts.resolveModuleName(spec, file, {}, ts.sys).resolvedModule
        if (resolved && fs.realpathSync(resolved.resolvedFileName).startsWith(cwd + path.sep)) continue
        violations.push(`${path.relative(cwd, file)} imports ${spec}`)
      }
    }
    expect(violations).toEqual([])
  })
})

describe('registry-pure, second half: the renderer reaches Node through src/core', () => {
  it('imports no more Node-importing core files than the recorded baseline', () => {
    const found = offenders()
    const message = `${found.length} (baseline ${BASELINE}):\n${found.map((o) => `${o.file} imports ${o.node.join(', ')}\n    reached: ${o.via}`).join('\n')}`
    expect(found.length, message).toBeLessThanOrEqual(BASELINE)
  })

  it('and the baseline is not stale: lower it when one is fixed', () => {
    expect(offenders().length).toBe(BASELINE)
  })
})
