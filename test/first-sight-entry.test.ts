// #315 gap 3: src/main/ipc/first-sight.ts puts its web-contents-created
// listener on before any dependency's import-time code runs. The bundle
// hoists every external require above the code it inlines, so the module is
// kept in a chunk of its own (electron.vite.config.ts mainChunk). This file
// reads the built entry: out/main/index.js must require sqlite-uri-env's
// chunk first, first-sight's second, and every external after both.

import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'

const ROOT = path.resolve(__dirname, '..')

/** The module names a CommonJS bundle requires, in source order. */
function requiresInOrder(code: string): string[] {
  return [...code.matchAll(/\brequire\(\s*(["'])([^"']+)\1\s*\)/g)].map((m) => m[2])
}

/** Whether first-sight's chunk is required before every other module but
 *  sqlite-uri-env's, and needs nothing but electron itself. */
function firstSightFirst(entry: string, chunk: string): string[] {
  const problems: string[] = []
  const order = requiresInOrder(entry)
  const at = order.findIndex((r) => /(^|\/)first-sight-[\w-]+\.js$/.test(r))
  if (at < 0) return ['out/main/index.js does not require a first-sight chunk']
  if (!/(^|\/)sqlite-uri-env-[\w-]+\.js$/.test(order[0] ?? '')) problems.push(`the first require is ${order[0]}, not sqlite-uri-env's chunk`)
  if (at !== 1) problems.push(`first-sight's chunk is require #${at + 1}; before it: ${order.slice(0, at).join(', ')}`)
  const chunkRequires = requiresInOrder(chunk).filter((r) => r !== 'electron')
  if (chunkRequires.length) problems.push(`first-sight's chunk requires ${chunkRequires.join(', ')}: their import-time code runs first`)
  return problems
}

describe('first-sight is required before every dependency: the check', () => {
  it('passes the built order and fails each way it can be wrong', () => {
    const chunk = 'let electron = require("electron");'
    const good = 'require("./sqlite-uri-env-a.js");\nconst f = require("./first-sight-b.js");\nlet electron = require("electron");\nlet x = require("some-dep");'
    expect(firstSightFirst(good, chunk)).toEqual([])
    expect(firstSightFirst('require("./sqlite-uri-env-a.js");\nlet d = require("some-dep");\nrequire("./first-sight-b.js");', chunk).join('\n')).toMatch(/require #3; before it: .*some-dep/)
    expect(firstSightFirst('const f = require("./first-sight-b.js");\nrequire("./sqlite-uri-env-a.js");', chunk).join('\n')).toMatch(/not sqlite-uri-env's chunk/)
    expect(firstSightFirst('require("./sqlite-uri-env-a.js");\nlet d = require("some-dep");', chunk)).toEqual(['out/main/index.js does not require a first-sight chunk'])
    expect(firstSightFirst(good, 'let electron = require("electron");\nconst g = require("./index-c.js");').join('\n')).toMatch(/chunk requires \.\/index-c\.js/)
  })
})

requires('built-main').describe('first-sight is required before every dependency: the built entry', () => {
  it('out/main/index.js requires sqlite-uri-env, then first-sight, then everything else', () => {
    const dir = path.join(ROOT, 'out', 'main')
    const entry = fs.readFileSync(path.join(dir, 'index.js'), 'utf8')
    const name = fs.readdirSync(dir).find((f) => /^first-sight-[\w-]+\.js$/.test(f))
    expect(name, 'out/main/first-sight-*.js').toBeDefined()
    const chunk = fs.readFileSync(path.join(dir, name!), 'utf8')
    expect(firstSightFirst(entry, chunk)).toEqual([])
    // The chunk is the module that puts the listener on.
    expect(chunk).toMatch(/\.prependListener\("web-contents-created"/)
  })
})
