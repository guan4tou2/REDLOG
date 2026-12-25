import { it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import glob from 'fast-glob'
import { requires } from './helpers/requires'

// v0.9.6: guards the whole "runtime require survives into the bundle" family.
//
// v0.9.4 P0-4 found one instance: `require('../core/retention')` in
// index.ts. Rollup cannot see through a runtime require, so the module was
// never bundled and the literal call survived into out/main/index.js, where
// it resolved against a non-existent out/core/. Four more turned up in the
// same shape once we went looking — silently disabling anchor-failure
// auditing, orphan-session recovery, and cloud-share's project dir.
//
// Unit tests import the modules directly and so never exercise the bundle.
// This test reads the build output instead: every relative require in
// out/main must point at a file rollup actually emitted.

const OUT = path.join(__dirname, '..', 'out', 'main')
const RELATIVE_REQUIRE = /require\((['"])(\.\.?\/[^'"]+)\1\)/g

// out/main alone is not a build: `npm test` builds out/main/export-worker.js
// first, so a check for the directory passed CI against that one file and
// never read index.js. Ask for the main bundle itself.
requires('built-main').describe('bundle integrity', () => {
  it('ships the worker entry points beside the main bundle', () => {
    expect(fs.existsSync(path.join(OUT, 'export-worker.js'))).toBe(true)
    expect(fs.existsSync(path.join(OUT, 'integrity-worker.js'))).toBe(true)
    expect(fs.existsSync(path.join(OUT, 'query-worker.js'))).toBe(true)
  })

  it('every relative require in out/main resolves to an emitted file', () => {
    const unresolved: string[] = []
    for (const file of glob.sync('**/*.js', { cwd: OUT })) {
      const full = path.join(OUT, file)
      const src = fs.readFileSync(full, 'utf-8')
      for (const m of src.matchAll(RELATIVE_REQUIRE)) {
        const target = path.resolve(path.dirname(full), m[2])
        if (!fs.existsSync(target) && !fs.existsSync(`${target}.js`)) {
          unresolved.push(`${file} -> ${m[2]}`)
        }
      }
    }
    expect(
      unresolved,
      `Runtime require() that rollup could not bundle — the module is missing ` +
      `from out/ and the call throws MODULE_NOT_FOUND at runtime (usually into ` +
      `a catch, so it fails silently). Use a static import instead:\n` +
      unresolved.map((u) => `  ${u}`).join('\n')
    ).toEqual([])
  })
})
