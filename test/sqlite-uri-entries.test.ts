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

/** The specifier of a source file's first import statement. A Windows
 *  checkout has CRLF line endings, and an editor may leave a BOM: neither
 *  changes which statement is first. */
function firstImportOf(source: string): string | undefined {
  const text = source.replace(/^\uFEFF/, '').replace(/\/\*[\s\S]*?\*\//g, '')
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '' && !/^\s*\/\//.test(line))
  // The first statement must be the import: anything before it runs first.
  return /^\s*import\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/.exec(lines.join('\n'))?.[1]
}
const firstImport = (file: string): string | undefined => firstImportOf(fs.readFileSync(path.join(ROOT, file), 'utf8'))

/** Compared as a repository path with forward slashes: on Windows
 *  path.relative answers with backslashes. */
const resolvesToEnvModule = (from: string, specifier: string | undefined): boolean =>
  specifier !== undefined
  && path.relative(ROOT, path.resolve(ROOT, path.dirname(from), `${specifier}.ts`)).split(path.sep).join('/') === ENV_MODULE

describe('SQLite URIs are on before better-sqlite3 loads: the sources', () => {
  it('finds main and the five workers', () => {
    expect(entries().map((e) => e.name)).toEqual(['index', 'bundle-import-worker', 'bundle-reexport-worker', 'export-worker', 'integrity-worker', 'query-worker'])
  })

  it('reads the first import the same with CRLF line endings and a BOM, and finds none after other code', () => {
    const lf = "// note\n/* block\n comment */\n\nimport './a'\nimport b from 'b'\n"
    expect(firstImportOf(lf)).toBe('./a')
    expect(firstImportOf(`\uFEFF${lf.replace(/\n/g, '\r\n')}`)).toBe('./a')
    expect(firstImportOf("import {\r\n  x,\r\n  y\r\n} from './c'\r\nimport './a'\r\n")).toBe('./c')
    expect(firstImportOf("process.env.X = '1'\nimport './a'\n")).toBeUndefined()
    expect(firstImportOf("export const x = 1\r\nimport './a'\r\n")).toBeUndefined()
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
    // In plain Node `electron` is a path string. ipc/first-sight.ts's chunk
    // runs before better-sqlite3 is requested and puts a listener on
    // app (test/first-sight-entry.test.ts): give it one.
    const electronStub = { app: { prependListener: () => {} } }
    Module._load = function (request: string, ...rest: unknown[]) {
      if (request === 'better-sqlite3') { atLoad = process.env.SQLITE_USE_URI; throw stop }
      if (request === 'electron') return electronStub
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
