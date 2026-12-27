import { describe, it, expect, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { requires } from './helpers/requires'

// Review of #348: opening a project registers its operator from config.yaml,
// and that name reaches the operators table and a bundle's signedBy. A file the
// page did not write (edited by hand, restored) can hold characters the page
// refuses; opening cleans them, because refusing would stop the project from
// opening. Synthetic values.
let dbMod: typeof import('../src/core/db/index')
let ops: typeof import('../src/core/db/operators')
let available = false
if (requires('better-sqlite3').ok) {
  dbMod = await import('../src/core/db/index')
  ops = await import('../src/core/db/operators')
  available = true
}
const describeDB = available ? describe : describe.skip

describeDB('the primary operator name at project open', () => {
  const dirs: string[] = []
  afterEach(() => {
    try { dbMod.closeDB() } catch { /* */ }
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })
  const open = (): void => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-opname-'))
    dirs.push(dir)
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-opname')
  }

  it('is stored without control, text-direction or zero-width characters, and the removal is logged', () => {
    open()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    ops.ensurePrimaryOperator('op-primary', 'adm\u202ein\u200b\u0007', ops.generateToken())
    expect(ops.getPrimaryOperator()!.name).toBe('admin')
    expect(warn.mock.calls.flat().join(' ')).toContain('[operators] the operator name held')
    warn.mockRestore()
  })

  it('cleans a rename the same way, and keeps a clean name as it is', () => {
    open()
    const token = ops.generateToken()
    ops.ensurePrimaryOperator('op-primary', '陳小明', token)
    expect(ops.getPrimaryOperator()!.name).toBe('陳小明')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    ops.ensurePrimaryOperator('op-primary', '\u2066陳小明\u2069', token)
    expect(ops.getPrimaryOperator()!.name).toBe('陳小明')
    warn.mockRestore()
  })
})
