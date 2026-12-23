import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// scripts/audit-ui.mjs reports where a control is styled by hand. Its count is
// only worth reading if it sees every tag. It used to match tags with one lazy
// regex that stopped at the first `>`, so a button with `onClick={() => …}`
// written before its `className` was cut off before the class the rules read:
// the report said 1 where there were 63 (#129).

const script = path.join(path.resolve(__dirname, '..'), 'scripts/audit-ui.mjs')

const FIXTURE = [
  /*  1 */ `import { useState } from 'react'`,
  /*  2 */ `export function Fixture({ items, n }: { items: Array<HTMLButtonElement>; n: number }): JSX.Element {`,
  /*  3 */ `  const [open, setOpen] = useState<boolean>(false)`,
  /*  4 */ `  const few = n<3`,
  /*  5 */ `  return (`,
  /*  6 */ `    <div>`,
  /*  7 */ `      <button onClick={() => setOpen(!open)} className="px-2 py-1 rounded">arrow before class</button>`,
  /*  8 */ `      <button onClick={() => { setOpen(true); setOpen(false) }} className="px-2 py-1 rounded">nested braces</button>`,
  /*  9 */ `      <button`,
  /* 10 */ `        title={n > 1 ? 'many' : "it's one"}`,
  /* 11 */ '        className={`px-2 rounded ${open ? `a-${n > 2 ? \'x\' : \'y\'}` : \'b\'}`}',
  /* 12 */ `      >comparison and template</button>`,
  /* 13 */ `      <button className="px-2 py-1 rounded" onClick={() => setOpen(!open)}>class first</button>`,
  /* 14 */ `      <button className="underline" onClick={() => setOpen(!open)}>a link, not a box</button>`,
  /* 15 */ `      <input value={few ? 'a' : 'b'} onChange={(e) => void e} className="py-1" />`,
  /* 16 */ `      <input type="checkbox" onChange={() => setOpen(!open)} className="py-1" />`,
  /* 17 */ `      {items.length > 0 && <span className="px-2 rounded">not a button</span>}`,
  /* 18 */ `    </div>`,
  /* 19 */ `  )`,
  /* 20 */ `}`
].join('\n')

let root = ''
let sites: string[] = []

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-audit-ui-'))
  const dir = path.join(root, 'src', 'renderer', 'src', 'components')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'Fixture.tsx'), FIXTURE)
  const run = spawnSync(process.execPath, [script, '--lines'], { cwd: root, encoding: 'utf8' })
  expect(run.status, run.stderr).toBe(0)
  sites = run.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('components/Fixture.tsx:'))
})
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('the UI audit’s tag scanner', () => {
  it('sees a button whose handler is an arrow function written before its class', () => {
    expect(sites).toContain('components/Fixture.tsx:7  <button>  button')
  })

  it('sees one whose handler has a block body', () => {
    expect(sites).toContain('components/Fixture.tsx:8  <button>  button')
  })

  it('reads past a comparison, an apostrophe in a string and a nested template literal', () => {
    expect(sites).toContain('components/Fixture.tsx:9  <button>  button')
  })

  it('still sees the shape the old regex did see', () => {
    expect(sites).toContain('components/Fixture.tsx:13  <button>  button')
  })

  it('sees an input after an arrow handler, and still leaves a checkbox alone', () => {
    expect(sites).toContain('components/Fixture.tsx:15  <input>  input')
    expect(sites.some((s) => s.startsWith('components/Fixture.tsx:16 '))).toBe(false)
  })

  it('reports nothing else: not a type argument, a comparison, a link or a span', () => {
    expect(sites.map((s) => Number(s.split(':')[1].split(' ')[0])).sort((a, b) => a - b)).toEqual([7, 8, 9, 13, 15])
  })
})
