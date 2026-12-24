import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'

// Decision 2026-12-25 §1 (#176): ingest no longer derives `pivot:*` rows from
// a command; the tunnels a command line opens are read from the command rows
// for display. The rows older projects hold stay valid: their kinds are legacy,
// and a chain that holds them still verifies. Synthetic rows; DB-backed, so it
// rides the native-module guard.
let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let ingestMod: typeof import('../src/core/ingest')
let events: typeof import('../src/core/db/events')
let chain: typeof import('../src/core/chain-anchor')
let ops: typeof import('../src/core/db/operators')
let registry: typeof import('../src/core/kinds/registry')
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const dbMod = await import('../src/core/db/index')
  initDB = dbMod.initDB; closeDB = dbMod.closeDB
  ingestMod = await import('../src/core/ingest')
  events = await import('../src/core/db/events')
  chain = await import('../src/core/chain-anchor')
  ops = await import('../src/core/db/operators')
  registry = await import('../src/core/kinds/registry')
  dbAvailable = true
}

const describeDB = dbAvailable ? describe : describe.skip

describeDB('pivot rows after the tunnel ruling', () => {
  let tmpDir: string
  const base = { operatorId: '', engagementId: 'eng-1' }
  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pivot-legacy-'))
    initDB(tmpDir)
    base.operatorId = ops.ensurePrimaryOperator('op-primary', 'Primary', ops.generateToken()).id
  })
  afterAll(() => {
    try { closeDB() } catch { /* */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* */ }
  })
  afterEach(() => ingestMod._resetIngest())

  const pivotRows = (): number => events.queryEvents({ agentType: 'pivot', limit: 1000 }).length
  const shell = (subtype: string, command: string, id: string, extra: Record<string, unknown> = {}) =>
    ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype, command, command_id: id, terminalId: 't1', shell: 'zsh', ...extra } })

  it('writes no pivot row for a new ssh -L, its end, or any other tunnel command', () => {
    const before = pivotRows()
    const commands = [
      'ssh -L 8080:10.0.0.5:80 user@10.0.0.9', 'ssh -fN -D 1080 user@10.0.0.9', 'chisel client 10.0.0.9:8000 R:socks',
      'agent -connect 10.0.0.9:11601', 'sshuttle -r user@10.0.0.9 10.0.0.0/24', 'proxychains nmap 10.0.0.5', 'ssh user@10.0.0.9'
    ]
    commands.forEach((command, i) => {
      const start = shell('command_start', command, `new-${i}`)
      expect(start.event, command).not.toBeNull()
      expect(start.companions.filter((c) => c.agentType === 'pivot'), command).toEqual([])
      // A foreground end long enough for the old detector to write `closed`.
      const end = shell('command_end', command, `new-${i}`, { exit_code: 0, duration_sec: 60 })
      expect(end.companions.filter((c) => c.agentType === 'pivot'), command).toEqual([])
    })
    expect(pivotRows()).toBe(before)
  })

  it('keeps every pivot kind registered as legacy, with no writer', () => {
    const ids = registry.KINDS.filter((k) => k.id.startsWith('pivot:'))
    expect(ids.map((k) => k.id).sort()).toEqual([
      'pivot:agent_connect', 'pivot:closed', 'pivot:interactive', 'pivot:port_forward', 'pivot:proxied', 'pivot:route_add',
      'pivot:socks_up', 'pivot:tunnel_start'
    ])
    for (const k of ids) {
      expect(k.status, k.id).toBe('legacy')
      expect(k.writers, k.id).toEqual(['legacy'])
      expect(k.legacy?.reason, k.id).toBeTruthy()
    }
  })

  it('verifies a chain holding the pivot rows an earlier version wrote', async () => {
    // What the earlier ingest wrote for `ssh -D` and its end: the command
    // row, then a companion through ingest as `derived` citing it.
    const start = shell('command_start', 'ssh -D 1080 user@10.0.0.9', 'old-1')
    ingestMod.ingest({
      ...base, agentType: 'pivot', derived: true,
      data: { subtype: 'socks_up', tool: 'ssh', via: '10.0.0.9', socks_port: 1080, command: 'ssh -D 1080 user@10.0.0.9',
        description: 'Pivot via ssh → 10.0.0.9', _causes: [start.event!.id] }
    })
    const end = shell('command_end', 'ssh -D 1080 user@10.0.0.9', 'old-1', { exit_code: 0, duration_sec: 60 })
    ingestMod.ingest({
      ...base, agentType: 'pivot', derived: true,
      data: { subtype: 'closed', tool: 'ssh', via: '10.0.0.9', command: 'ssh -D 1080 user@10.0.0.9', exit_code: 0, duration_sec: 60,
        description: 'Pivot closed [ssh] → 10.0.0.9', _causes: [end.event!.id] }
    })
    shell('command_start', 'id', 'old-2')

    const stored = events.queryEvents({ agentType: 'pivot', limit: 10, order: 'oldest' })
    expect(stored.map((e) => e.data.subtype)).toEqual(['socks_up', 'closed'])
    for (const e of stored) {
      expect(e.tier).toBe('chained')
      expect(registry.kindOf(e)?.status).toBe('legacy')
    }
    const res = await chain.verifyChainFullAsync()
    expect(res.ok, res.brokenReason ?? '').toBe(true)
  })
})
