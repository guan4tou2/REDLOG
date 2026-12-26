// Spec 077 ruling 28 (Q25), slice D7a: the inspector's 「不匯出」 toggle writes
// delivery marks. `delivery:setExcluded` writes a `withhold` (on) or a `clear`
// (off) mark for the row; `delivery:isExcluded` reads the state back from the
// marks as they stand; a planned export follows the marks (FR-008: a mark on
// `command_end` withholds the command's `command_start` too).
//
// Rows are real: a temp project, the real ingest door, the IPC handlers
// registered the way test/export-plan-ipc.test.ts registers them.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from '../helpers/requires'

vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') }, dialog: {} }))

const sqlite = requires('better-sqlite3')

type Handler = (_event: unknown, ...args: unknown[]) => unknown

const HOST = 'app.target.example'

let dir = ''
let closeDB: () => void = () => {}
let closeBodyIndex: () => void = () => {}
let handlers: Map<string, Handler>
let active: { id: string; path: string } | null

const call = (name: string, ...args: unknown[]): unknown => handlers.get(name)!({}, ...args)

sqlite.describe('the inspector toggle writes delivery marks (Spec 077 ruling 28)', () => {
  let ingestEvent: typeof import('../../src/core/ingest').ingestEvent
  let queryEvents: typeof import('../../src/core/db/event-queries').queryEvents

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-excluded-toggle-'))
    fs.writeFileSync(path.join(dir, 'config.yaml'),
      ['engagement:', '  id: eng-1', 'scope:', '  targets:', `    - ${HOST}`, '  excludeTargets: []'].join('\n'))
    const dbMod = await import('../../src/core/db/index')
    closeDB = dbMod.closeDB
    closeBodyIndex = (await import('../../src/core/http-body-index')).closeHttpBodyIndex
    dbMod.initDB(dir)
    dbMod.bindDBEngagement('eng-1')
    ingestEvent = (await import('../../src/core/ingest')).ingestEvent
    queryEvents = (await import('../../src/core/db/event-queries')).queryEvents
    const { registerDataExportIpc } = await import('../../src/main/ipc/data-export')
    const { ExportPlanRegistry } = await import('../../src/core/export-plan')
    handlers = new Map()
    active = { id: 'eng-1', path: dir }
    registerDataExportIpc(
      { handle: (name: string, fn: Handler) => { handlers.set(name, fn) } } as never,
      { getActiveProject: () => active, getCurrentEngagementId: () => active?.id ?? null, getCurrentOperatorId: () => 'op-1' } as never,
      { planRegistry: new ExportPlanRegistry() }
    )
  })

  afterEach(() => {
    closeBodyIndex()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** A command's two rows, on the in-scope target. The text differs per command:
   *  the chained tier drops a row whose (subtype, command, terminal) matches one
   *  written in the last 2 s. */
  const command = (commandId: string): { start: string; end: string } => {
    const text = `nmap -sV ${commandId}`
    const opts = { engagementId: 'eng-1', operatorId: 'op', targetId: HOST, targetVia: 'explicit' as const }
    const start = ingestEvent('shell', {
      subtype: 'command_start', command: text, command_id: commandId, shell: 'zsh', terminalId: 't1', cwd: '/work'
    }, opts)
    const end = ingestEvent('shell', {
      subtype: 'command_end', command: text, command_id: commandId, exit_code: 0, duration_sec: 1,
      shell: 'zsh', terminalId: 't1', cwd: '/work', completeness: 'complete', output_disposition: 'captured'
    }, opts)
    if (start === null || end === null) throw new Error('a command row was not written')
    return { start: start.id, end: end.id }
  }

  /** The ids a planned json export carries. */
  const exportedIds = async (): Promise<string[]> => {
    const resolved = await call('data:resolveExportPlan', { format: 'json', subset: { kind: 'all' } }) as
      { ok: boolean; error?: string; plan?: { id: string } }
    if (!resolved.ok || !resolved.plan) throw new Error(`the plan was not resolved: ${resolved.error}`)
    const done = await call('data:executeExportPlan', { planId: resolved.plan.id }) as
      { ok: boolean; error?: string; artifactPath?: string }
    if (!done.ok || !done.artifactPath) throw new Error(`the export failed: ${done.error}`)
    const ids: string[] = []
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk)
      else if (value !== null && typeof value === 'object') {
        const o = value as Record<string, unknown>
        if (typeof o.id === 'string' && typeof o.agentType === 'string') ids.push(o.id)
        Object.values(o).forEach(walk)
      }
    }
    const files = fs.statSync(done.artifactPath).isDirectory()
      ? fs.readdirSync(done.artifactPath).map((f) => path.join(done.artifactPath as string, f))
      : [done.artifactPath]
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8')
      try { walk(JSON.parse(text)) } catch { for (const line of text.split('\n')) { try { walk(JSON.parse(line)) } catch { /* not a row */ } } }
    }
    return ids
  }

  const marks = (): number => queryEvents({ agentType: 'system', limit: 1000 }).filter((e) => e.data.subtype === 'delivery_mark').length

  it('a mark on command_end shows on command_start too, leaves both out of a planned export, and clears both', async () => {
    const one = command('c-one')
    const other = command('c-other')

    // Nothing marked yet.
    expect(call('delivery:isExcluded', one.start)).toBe(false)
    expect(call('delivery:isExcluded', one.end)).toBe(false)
    expect(await exportedIds()).toEqual(expect.arrayContaining([one.start, one.end, other.start, other.end]))

    // On: the reply is the state the marks now give.
    expect(call('delivery:setExcluded', one.end, true)).toBe(true)
    expect(marks()).toBe(1)
    expect(call('delivery:isExcluded', one.end)).toBe(true)
    expect(call('delivery:isExcluded', one.start)).toBe(true)
    expect(call('delivery:isExcluded', other.start)).toBe(false)
    expect(call('delivery:isExcluded', other.end)).toBe(false)
    const withheld = await exportedIds()
    expect(withheld).not.toContain(one.start)
    expect(withheld).not.toContain(one.end)
    expect(withheld).toEqual(expect.arrayContaining([other.start, other.end]))

    // Off: a `clear` mark, not a deleted one.
    expect(call('delivery:setExcluded', one.end, false)).toBe(false)
    expect(marks()).toBe(2)
    expect(call('delivery:isExcluded', one.end)).toBe(false)
    expect(call('delivery:isExcluded', one.start)).toBe(false)
    expect(call('delivery:isExcluded', other.end)).toBe(false)
    expect(await exportedIds()).toEqual(expect.arrayContaining([one.start, one.end, other.start, other.end]))
  })

  it('refuses to clear an exclusion set only by a rule, but clears an explicit mark', () => {
    const one = command('rule-only')
    fs.appendFileSync(path.join(dir, 'config.yaml'), [
      '', 'delivery:', '  rules:', '    - id: folder', '      action: withhold',
      '      match: { kind: path, pattern: /work }', '      since: 0', '      salt: test-rule'
    ].join('\n'))
    expect(call('delivery:isExcluded', one.end, true)).toEqual({ excluded: true, ruleLocked: true, automatic: false })
    expect(call('delivery:setExcluded', one.end, false)).toBeNull()
    expect(marks()).toBe(0)

    expect(call('delivery:setExcluded', one.start, true)).toBe(true)
    expect(call('delivery:isExcluded', one.end, true)).toEqual({ excluded: true, ruleLocked: false, automatic: false })
    expect(call('delivery:setExcluded', one.end, false)).toBe(true)
    expect(marks()).toBe(2)
    expect(call('delivery:isExcluded', one.start, true)).toEqual({ excluded: true, ruleLocked: true, automatic: false })
  })

  it('a mark written on command_end is cleared from command_start, for both rows', async () => {
    const one = command('c-cross')
    expect(call('delivery:setExcluded', one.end, true)).toBe(true)
    expect(call('delivery:setExcluded', one.start, false)).toBe(false)
    expect(call('delivery:isExcluded', one.start)).toBe(false)
    expect(call('delivery:isExcluded', one.end)).toBe(false)
    expect(marks()).toBe(2)
    expect(await exportedIds()).toEqual(expect.arrayContaining([one.start, one.end]))
  })

  it('a mark made on command_start shows on command_end, and a refused call answers null or false', () => {
    const one = command('c-start')
    expect(call('delivery:setExcluded', one.start, true)).toBe(true)
    expect(call('delivery:isExcluded', one.end)).toBe(true)

    expect(call('delivery:setExcluded', 42, true)).toBeNull()
    expect(call('delivery:setExcluded', one.end, 'yes')).toBeNull()
    expect(call('delivery:isExcluded', 42)).toBe(false)
    expect(marks()).toBe(1)

    active = null
    expect(call('delivery:setExcluded', one.end, false)).toBeNull()
    expect(call('delivery:isExcluded', one.end)).toBe(false)
    expect(marks()).toBe(1)
  })

  it('a row the project does not hold is not excluded', () => {
    expect(call('delivery:isExcluded', 'no-such-row')).toBe(false)
  })
})
