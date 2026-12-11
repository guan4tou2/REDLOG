// UI/UX audit F8: files dropped on the window become evidence, but only after
// the main process has listed them and the operator agreed. A path handed in
// by the renderer is never read on its word alone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const h = vi.hoisted(() => ({ answer: 0, asked: [] as Array<{ detail: string }> }))
vi.mock('electron', () => ({
  dialog: {
    showMessageBox: vi.fn(async (_w: unknown, opts: { detail: string }) => { h.asked.push(opts); return { response: h.answer } }),
    showOpenDialog: vi.fn()
  }
}))

import { initDB, closeDB } from '../src/core/db/index'
import { _resetIngest } from '../src/core/ingest'
import { registerArtifactsIpc } from '../src/main/ipc/artifacts'
import { addArtifactRow } from '../src/core/artifact-row'
import { queryEvents } from '../src/core/db/event-queries'
import type { IpcContext } from '../src/main/ipc/types'

type Handler = (_e: unknown, ...args: unknown[]) => Promise<unknown>

describe('dropping files as evidence', () => {
  let dir: string
  let loot: string
  let handlers: Map<string, Handler>
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-drop-'))
    loot = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-loot-'))
    fs.writeFileSync(path.join(dir, 'config.yaml'), 'engagement:\n  id: eng-1\noperator:\n  id: op-1\n')
    fs.writeFileSync(path.join(loot, 'hashes.txt'), 'admin:aad3b435')
    initDB(dir)
    _resetIngest()
    h.asked = []; h.answer = 0
    handlers = new Map()
    const ctx = {
      getSelectedTarget: () => null, getActiveProject: () => ({ id: 'eng-1', name: 'T', path: dir, createdAt: 1, lastOpened: 1 }),
      getMainWindow: () => ({})
    } as unknown as IpcContext
    registerArtifactsIpc({ handle: (n: string, fn: Handler) => handlers.set(n, fn) } as never, ctx)
  })
  afterEach(() => {
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(loot, { recursive: true, force: true })
  })

  const drop = (paths: unknown): Promise<unknown> =>
    handlers.get('artifacts:addDropped')!({}, paths, { title: 't', message: 'm', confirm: 'y', cancel: 'n' })

  it('lists every file for the operator, and copies nothing when they decline', async () => {
    h.answer = 1
    const file = path.join(loot, 'hashes.txt')
    expect(await drop([file])).toEqual({ canceled: true, results: [] })
    expect(h.asked[0].detail).toBe(file)
    expect(fs.existsSync(path.join(dir, 'artifacts'))).toBe(false)
  })

  it('adds the files once confirmed', async () => {
    const r = await drop([path.join(loot, 'hashes.txt')]) as { results: Array<{ ok: boolean; eventId: string | null }> }
    expect(r.results[0]).toMatchObject({ ok: true })
    expect(r.results[0].eventId).toBeTruthy()
    expect(fs.readdirSync(path.join(dir, 'artifacts'))).toHaveLength(1)
  })

  it('ignores anything that is not an absolute path, without asking', async () => {
    expect(await drop(['relative/file', 42, null])).toEqual({ canceled: true, results: [] })
    expect(await drop('not-an-array')).toEqual({ canceled: true, results: [] })
    expect(h.asked).toHaveLength(0)
  })

  // `redlog attach` (ruling 91) writes the same row through the same adder.
  const rows = (): Array<{ operatorId: string; data: Record<string, unknown> }> =>
    queryEvents({ agentType: 'file_transfer' }) as unknown as Array<{ operatorId: string; data: Record<string, unknown> }>

  it('writes a picked or dropped file as source operator, with no terminal id', async () => {
    await drop([path.join(loot, 'hashes.txt')])
    const row = rows()[0]
    expect(row.data).toMatchObject({ subtype: 'artifact_added', source: 'operator' })
    expect('terminalId' in row.data).toBe(false)
    expect(row.operatorId).toBe('op-1')
  })

  it('writes an attached file as source terminal, with its terminal id and the caller\'s operator', () => {
    const r = addArtifactRow(dir, path.join(loot, 'hashes.txt'), { source: 'terminal', engagementId: 'eng-1', operatorId: 'op-9', terminalId: 'term-1', refuseEmpty: true })
    expect(r).toMatchObject({ ok: true, duplicate: false })
    const row = rows()[0]
    expect(row.data).toMatchObject({ subtype: 'artifact_added', source: 'terminal', terminalId: 'term-1', size: 14 })
    expect(row.operatorId).toBe('op-9')
  })

  it('refuses an empty attached file and writes no row', () => {
    const empty = path.join(loot, 'empty.txt')
    fs.writeFileSync(empty, '')
    expect(addArtifactRow(dir, empty, { source: 'terminal', engagementId: 'eng-1', operatorId: 'op-9', refuseEmpty: true })).toMatchObject({ ok: false, error: 'empty' })
    expect(rows()).toHaveLength(0)
    expect(fs.existsSync(path.join(dir, 'artifacts'))).toBe(false)
  })
})
