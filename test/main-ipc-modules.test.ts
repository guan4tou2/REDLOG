import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// #179: src/main/index.ts is the composition root. Every IPC handler lives in
// a module under src/main/ipc/, which index.ts registers and hands the state
// it needs. A handler written straight into index.ts grows the file back into
// the 2,284 lines it was.
const root = path.join(__dirname, '..', 'src', 'main')
const index = fs.readFileSync(path.join(root, 'index.ts'), 'utf8')

describe('main-process IPC lives in src/main/ipc', () => {
  it('index.ts registers no handler itself', () => {
    const inline = index.split(/\r?\n/)
      .map((line, i) => ({ line: line.trim(), at: i + 1 }))
      .filter(({ line }) => /\bipcMain\.(handle|handleOnce|on|once)\(/.test(line) && !line.startsWith('//'))
      .map(({ line, at }) => `index.ts:${at} ${line.slice(0, 90)}`)
    expect(inline, 'move it into a module under src/main/ipc/').toEqual([])
  })

  it('every register*Ipc exported from src/main/ipc is called from index.ts', () => {
    const dir = path.join(root, 'ipc')
    const registers = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))
      .flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/export function (register\w+Ipc)\(/g)].map((m) => m[1]))
    expect(registers.length).toBeGreaterThan(10)
    for (const name of registers) expect(index, `${name} is never registered`).toMatch(new RegExp(`\\b${name}\\(ipcMain\\b`))
  })
})
