// Spec 073 FR-032: better-sqlite3 reads SQLITE_USE_URI once, as its addon
// loads (src/core/db/sqlite-uri-env.ts). If any entry loads it first, every
// archived open of that process fails with "unable to open database file".
//
// The source order is not enough: the bundle hoists every external require
// above the code it inlines: built with the module inlined, out/main/index.js
// loaded better-sqlite3 47 lines before it set the variable. So this file checks both:
// the first import of each entry's source, and the order the built entry
// actually runs in.

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'

const ROOT = path.resolve(__dirname, '..')
const ENV_MODULE = 'src/core/db/sqlite-uri-env.ts'

/** Every process entry: main, and each worker the worker build names. */
function entries(): Array<{ name: string; source: string }> {
  const config = fs.readFileSync(path.join(ROOT, 'electron.worker.config.ts'), 'utf8')
  const workers = [...config.matchAll(/'([\w-]+-worker)':\s*resolve\('([^']+)'\)/g)].map((m) => ({ name: m[1], source: m[2] }))
  return [{ name: 'index', source: 'src/main/index.ts' }, ...workers]
}

/** The specifier of a source file's first import statement. */
function firstImport(file: string): string | undefined {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  return /^\s*import\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/m.exec(text)?.[1]
}

const resolvesToEnvModule = (from: string, specifier: string | undefined): boolean =>
  specifier !== undefined && path.relative(ROOT, path.resolve(ROOT, path.dirname(from), `${specifier}.ts`)) === ENV_MODULE

describe('SQLite URIs are on before better-sqlite3 loads: the sources', () => {
  it('finds main and the three workers', () => {
    expect(entries().map((e) => e.name)).toEqual(['index', 'export-worker', 'integrity-worker', 'query-worker'])
  })

  it('the module that turns them on imports nothing, so nothing runs before it', () => {
    expect(fs.readFileSync(path.join(ROOT, ENV_MODULE), 'utf8')).not.toMatch(/^\s*import\s/m)
  })

  it.each([...entries().map((e) => e.source), 'src/core/db/index.ts'])('%s imports it first', (source) => {
    expect(resolvesToEnvModule(source, firstImport(source)), `first import: ${firstImport(source)}`).toBe(true)
  })
})

requires('built-main').describe('SQLite URIs are on before better-sqlite3 loads: the built entries', () => {
  it.each(entries().map((e) => e.name))('out/main/%s.js has set SQLITE_USE_URI=1 when it requests better-sqlite3', (name) => {
    const bundle = path.join(ROOT, 'out', 'main', `${name}.js`)
    const load = createRequire(bundle)
    const Module = load('node:module') as { _load: (request: string, ...rest: unknown[]) => unknown; _cache: Record<string, unknown> }
    const original = Module._load
    const previous = process.env.SQLITE_USE_URI
    const stop = new Error('better-sqlite3 requested')
    let atLoad: string | undefined = 'not requested'
    // test/setup.ts has set it in this process: start from a process that has not.
    delete process.env.SQLITE_USE_URI
    for (const key of Object.keys(Module._cache)) if (key.startsWith(path.join(ROOT, 'out', 'main'))) delete Module._cache[key]
    Module._load = function (request: string, ...rest: unknown[]) {
      if (request === 'better-sqlite3') { atLoad = process.env.SQLITE_USE_URI; throw stop }
      return original.call(this, request, ...rest)
    }
    try {
      // The bundle stops at its first request for better-sqlite3, before any of
      // its own code runs.
      expect(() => load(bundle)).toThrow(stop)
    } finally {
      Module._load = original
      for (const key of Object.keys(Module._cache)) if (key.startsWith(path.join(ROOT, 'out', 'main'))) delete Module._cache[key]
      if (previous === undefined) delete process.env.SQLITE_USE_URI
      else process.env.SQLITE_USE_URI = previous
    }
    expect(atLoad).toBe('1')
  })
})
