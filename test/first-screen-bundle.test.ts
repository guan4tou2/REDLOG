import { describe, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { requires } from './helpers/requires'

// What the first screen has to download and parse before it can draw: the
// entry script, what index.html preloads, and everything those import
// statically. A `lazy()` in the source keeps a library out of that set only
// while no static import elsewhere reaches it; one such import put
// @dagrejs/dagre (through the causal graph) and @xterm/xterm (through the
// replay drawer) back in, and nothing said so (#153).
//
// CI builds before the unit step and requires the build
// (test/capabilities.json); locally this skips, with the reason printed, until
// `npm run build`.

const built = path.join(path.resolve(__dirname, '..'), 'out/renderer')
const build = requires('built-renderer')

/** The chunks reachable from index.html by static import alone. */
function firstScreen(): string[] {
  const html = fs.readFileSync(path.join(built, 'index.html'), 'utf8')
  const queue = [...html.matchAll(/(?:src|href)="\.\/assets\/([^"]+\.js)"/g)].map((m) => m[1])
  const seen = new Set<string>()
  while (queue.length > 0) {
    const name = queue.pop()!
    if (seen.has(name)) continue
    seen.add(name)
    const code = fs.readFileSync(path.join(built, 'assets', name), 'utf8')
    // `import{a}from"./x.js"` and the bare `import"./x.js"`; `import("./x.js")`
    // is the dynamic form and is what keeps a chunk out of this set.
    for (const m of code.matchAll(/(?:from|import)\s*"\.\/([A-Za-z0-9_.-]+\.js)"/g)) queue.push(m[1])
  }
  return [...seen].sort()
}

describe('the first screen’s script', () => {
  build.it('starts from an entry script that index.html names', () => {
    expect(firstScreen().some((name) => name.startsWith('main-'))).toBe(true)
  })

  build.it('does not include the terminal library', () => {
    expect(firstScreen().filter((name) => name.startsWith('vendor-xterm'))).toEqual([])
  })

  build.it('does not include the graph layout library', () => {
    // dagre has no chunk of its own; `network-simplex` is the name of its
    // default ranker, a string the minifier keeps.
    const holdsDagre = (name: string): boolean => fs.readFileSync(path.join(built, 'assets', name), 'utf8').includes('network-simplex')
    const all = fs.readdirSync(path.join(built, 'assets')).filter((f) => f.endsWith('.js'))
    expect(all.filter(holdsDagre).length, 'the marker is still how dagre is found in the build').toBeGreaterThan(0)
    expect(firstScreen().filter(holdsDagre)).toEqual([])
  })
})
