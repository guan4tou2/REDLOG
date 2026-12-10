// DESIGN.md is a digest of docs/UIUX-STANDARD.md in the Google Labs DESIGN.md
// format. A digest that restates values drifts: §1 of the standard listed a
// border colour for two months after the stylesheet had moved on. So the
// tokens in the front matter are checked against the stylesheet here, and the
// parts of the format a reader's tooling depends on — section order, no
// duplicate sections, references that resolve — are checked with them.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
// A Windows checkout has CRLF in .md and .css (core.autocrlf on the runner;
// .gitattributes pins LF for source only), and every pattern below is written
// for LF.
const read = (path: string): string => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n')
const doc = read('DESIGN.md')
const css = read('src/renderer/src/styles/index.css')

const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(doc)
if (!match) throw new Error('DESIGN.md has no YAML front matter')
type Tokens = Record<string, Record<string, unknown>>
const tokens = load(match[1]) as Tokens
const body = match[2]

/** `--<prefix><name>: <value>;` declarations in the stylesheet. */
function declared(prefix: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = new RegExp(`^\\s*--${prefix}([a-z0-9-]+):\\s*([^;]+);`, 'gm')
  for (const m of css.matchAll(re)) out[m[1]] = m[2].trim()
  return out
}

/** The first block that opens with `selector {`, as `--name` → value. */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`no ${selector} block in the stylesheet`)
  const out: Record<string, string> = {}
  for (const m of css.slice(start, css.indexOf('}', start)).matchAll(/--([a-z-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim()
  return out
}

describe('DESIGN.md tokens are the stylesheet\'s', () => {
  it('lists every --color-redlog-* token with its value, and no other', () => {
    const { primary, ...colors } = tokens.colors as Record<string, string>
    expect(colors).toEqual(declared('color-redlog-'))
    // `primary` is the name the format asks for; here it is the accent.
    expect(primary).toBe(colors.accent)
  })

  it('gives the default density its spacing', () => {
    const density = block(':root')
    expect(Object.keys(density).length).toBeGreaterThan(0)
    expect(tokens.spacing).toEqual(density)
  })

  it('names the two bundled font families', () => {
    const fonts = declared('font-')
    const first = (stack: string): string => stack.split(',')[0].replace(/"/g, '').trim()
    const families = new Set(Object.values(tokens.typography).map(t => (t as { fontFamily?: string }).fontFamily).filter(Boolean))
    expect([...families]).toEqual([first(fonts.sans)])
    expect(body).toContain(first(fonts.mono))
  })

  it('gives each animation its duration and easing', () => {
    const animations = declared('animate-')
    for (const [name, value] of Object.entries(tokens.motion as Record<string, { duration: string, timingFunction: string }>)) {
      const [, seconds, easing] = /\s([\d.]+)s\s+([a-z-]+)/.exec(animations[name] ?? '') ?? []
      expect(seconds, `--animate-${name} is not in the stylesheet`).toBeDefined()
      expect(value.duration).toBe(`${Number(seconds) * 1000}ms`)
      expect(value.timingFunction).toBe(easing)
    }
  })
})

describe('DESIGN.md keeps the format', () => {
  // The order the format fixes. A section may be left out; one that is present
  // may not move.
  const ORDER = ['Overview', 'Colors', 'Typography', 'Layout', 'Elevation & Depth', 'Shapes', 'Motion', 'Voice & Content Strategy', 'Components', "Do's and Don'ts"]
  const headings = [...body.matchAll(/^## (.+)$/gm)].map(m => m[1])

  it('has only the format\'s sections, once each, in its order', () => {
    expect(new Set(headings).size).toBe(headings.length)
    expect(headings).toEqual(ORDER.filter(h => headings.includes(h)))
  })

  it('resolves every {token} reference', () => {
    const refs = [...doc.matchAll(/\{([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+)\}/g)].map(m => m[1])
    expect(refs.length).toBeGreaterThan(0)
    const missing = refs.filter(ref => ref.split('.').reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], tokens) === undefined)
    expect(missing).toEqual([])
  })

  it('stays a digest', () => {
    // The rules live in docs/UIUX-STANDARD.md. Past this length the page has
    // started to be a second standard.
    expect(doc.split('\n').length).toBeLessThanOrEqual(260)
    expect(body).toContain('docs/UIUX-STANDARD.md')
  })
})
