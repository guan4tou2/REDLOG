// Spec 071: every new row's stamp says how the row got its target_id
// (`_ingest.target_via`). Five values, decided in this order, first non-empty
// target wins:
//
//   explicit           the writer was handed a target (an API body's target_id,
//                      a spooled entry's, an in-process caller's)
//   operator-selected  the same step, for an in-app action that passes the
//                      operator's selected target; the in-process door only
//   extracted          the target extractor found a host in a shell command
//   command            a command_output chunk takes its command's target; a
//                      session_output or session_end row takes the target its
//                      session's session_start row was stored with (Spec 077
//                      FR-022 item 3)
//   none               target_id NULL
//
// There is no inheritance from the terminal and the global active target is no
// longer applied by ingest to anything. A session row taking its session's
// target is not inheritance from the terminal either: it is the target of the
// command the session was opened with, read from the row that stored it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requires } from './helpers/requires'
import { ENG, OP, interceptHttp, openRuntime, storedRows, type Item } from './helpers/ingest-delivery'
import { loadBuiltinTargetExtractors, unloadBuiltinTargetExtractors } from './helpers/builtin-extractors'

// api-server.ts reads and writes the machine-wide token under os.homedir(); a
// run must not touch the real one.
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-target-via-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
afterAll(() => fs.rmSync(FAKE_HOME, { recursive: true, force: true }))

const sqlite = requires('better-sqlite3')
let dbMod: typeof import('../src/core/db/index')
let ingestMod: typeof import('../src/core/ingest')
let stampMod: typeof import('../src/core/ingest/stamp')
let bodyIndex: typeof import('../src/core/http-body-index')
let linksMod: typeof import('../src/core/db/stored-links')
let health: typeof import('../src/core/capture-health')
if (sqlite.ok) {
  dbMod = await import('../src/core/db/index')
  ingestMod = await import('../src/core/ingest')
  stampMod = await import('../src/core/ingest/stamp')
  bodyIndex = await import('../src/core/http-body-index')
  linksMod = await import('../src/core/db/stored-links')
  health = await import('../src/core/capture-health')
}

const who = { engagementId: ENG, operatorId: OP }
type Row = { table: string; agent: string; subtype: unknown; target: string | null; via: unknown; stamp: Record<string, unknown> }

function rowsOf(): Row[] {
  const db = dbMod.getDB()
  const out: Row[] = []
  for (const table of ['events', 'events_logged']) {
    for (const r of db.prepare(`SELECT agent_type, subtype, target_id, data FROM ${table} ORDER BY rowid`).all() as Array<{ agent_type: string; subtype: string | null; target_id: string | null; data: string }>) {
      const stamp = (JSON.parse(r.data) as { _ingest: Record<string, unknown> })._ingest
      out.push({ table, agent: r.agent_type, subtype: r.subtype, target: r.target_id, via: stamp.target_via, stamp })
    }
  }
  return out
}
const last = (agent: string, subtype?: string): Row => {
  const found = rowsOf().filter((r) => r.agent === agent && (subtype === undefined || r.subtype === subtype))
  return found[found.length - 1]
}

sqlite.describe('target_via', () => {
  let dir = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-target-via-'))
    dbMod.initDB(dir)
    dbMod.bindDBEngagement(ENG)
    ingestMod._resetIngest()
    loadBuiltinTargetExtractors()
  })
  afterEach(() => {
    unloadBuiltinTargetExtractors()
    // An HTTP row opens the body index beside the database; Windows refuses to
    // delete a directory holding an open file, so both are closed before it goes.
    bodyIndex.closeHttpBodyIndex()
    dbMod.closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const start = (command: string, extra: Record<string, unknown> = {}, targetId?: string) =>
    ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_start', command, terminalId: 't1', pid: 11, ...extra }, ...who, ...(targetId ? { targetId } : {}) })

  describe('the five values', () => {
    it('explicit: the caller handed a target — and it beats a host in the command', () => {
      const ev = start('curl http://10.0.0.9/', {}, 'given.example').event!
      expect(ev.targetId).toBe('given.example')
      expect(last('shell').via).toBe('explicit')
      ingestMod.ingest({ agentType: 'marker', data: { subtype: 'created', title: 'm' }, targetId: 'given.example', ...who })
      expect(last('marker').via).toBe('explicit')
    })

    it('operator-selected: only the in-process door writes it', () => {
      ingestMod.ingest({ agentType: 'marker', data: { subtype: 'created', title: 'm' }, targetId: 'sel.example', targetVia: 'operator-selected', ...who })
      expect(last('marker')).toMatchObject({ target: 'sel.example', via: 'operator-selected' })
      // A legacy door that is handed the same claim records an explicit target.
      ingestMod.ingest({ agentType: 'marker', data: { subtype: 'created', title: 'm2' }, targetId: 'sel.example', targetVia: 'operator-selected', entrance: stampMod.LEGACY_API, ...who })
      expect(last('marker').via).toBe('explicit')
      ingestMod.ingest({ agentType: 'marker', data: { subtype: 'created', title: 'm3' }, targetId: 'sel.example', targetVia: 'operator-selected', entrance: stampMod.LEGACY_HANDOFF, ...who })
      expect(last('marker').via).toBe('explicit')
    })

    // The two layers each hold a rule the other does not. insertEvent: the
    // door (a legacy entrance cannot write operator-selected, whoever calls).
    // ingest: the claim (a writer that is not derived may hand `operator-selected`
    // and nothing else — it cannot say its target was extracted or a command's).
    it('insertEvent alone: a legacy entrance claiming operator-selected is recorded explicit', async () => {
      const events = await import('../src/core/db/events')
      for (const entrance of [stampMod.LEGACY_API, stampMod.LEGACY_HANDOFF]) {
        events.insertEvent('marker', { subtype: 'created', title: 'd' }, { ...who, targetId: 'sel.example', targetVia: 'operator-selected', entrance })
        expect(last('marker')).toMatchObject({ target: 'sel.example', via: 'explicit' })
      }
      events.insertEvent('marker', { subtype: 'created', title: 'd' }, { ...who, targetId: 'sel.example', targetVia: 'operator-selected' })
      expect(last('marker').via).toBe('operator-selected')
    })

    it('ingest alone: a writer that is not derived cannot claim extracted or command', () => {
      for (const targetVia of ['extracted', 'command'] as const) {
        ingestMod.ingest({ agentType: 'marker', data: { subtype: 'created', title: 'c' }, targetId: 'x.example', targetVia, ...who })
        expect(last('marker')).toMatchObject({ target: 'x.example', via: 'explicit' })
      }
    })

    it('extracted: a host in a shell command', () => {
      start('curl http://10.0.0.9/')
      expect(last('shell')).toMatchObject({ target: '10.0.0.9', via: 'extracted' })
    })

    it('command: a chunk takes the target its command was filed under; of a command without one it is none', () => {
      start('nmap -sV 10.0.0.5 &', { command_id: 'C1' })
      ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_end', command: 'nmap -sV 10.0.0.5 &', terminalId: 't1', pid: 11, command_id: 'C1', exit_code: 0, late_output: true }, ...who })
      start('sleep 30 &', { command_id: 'C2', pid: 12 })
      ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_end', command: 'sleep 30 &', terminalId: 't1', pid: 12, command_id: 'C2', exit_code: 0, late_output: true }, ...who })
      const chunk = (id: string, seq: number, final = false) =>
        ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_output', command_id: id, late: true, seq, stdout: 'x\n', final, captured_by: 'redlog-relay' }, ...who })
      chunk('C1', 0)
      expect(last('shell', 'command_output')).toMatchObject({ target: '10.0.0.5', via: 'command' })
      chunk('C2', 0)
      expect(last('shell', 'command_output')).toMatchObject({ target: null, via: 'none' })
      chunk('C1', 1, true)
      expect(last('shell', 'command_output')).toMatchObject({ target: '10.0.0.5', via: 'command' })
      chunk('C1', 2) // after the final row: it belongs to no command
      expect(last('shell', 'command_output')).toMatchObject({ target: null, via: 'none' })
    })

    it('none: a host-less command with an engagement target configured is NULL, and so is the next one on the same terminal after nmap', () => {
      // The option ingest used to take; it is gone, and nothing replaces it.
      ;(ingestMod.configureIngest as (o: object) => void)({ activeTarget: '10.10.11.24' })
      const id = start('id').event!
      expect(id.targetId).toBeNull()
      expect(last('shell')).toMatchObject({ target: null, via: 'none' })
      start('nmap -sV 10.0.0.5')
      expect(last('shell').via).toBe('extracted')
      start('whoami')
      expect(last('shell')).toMatchObject({ target: null, via: 'none' })
    })

    it('rows that used the global target are none now: markers, screenshots, files', () => {
      ;(ingestMod.configureIngest as (o: object) => void)({ activeTarget: '10.10.11.24' })
      ingestMod.ingest({ agentType: 'marker', data: { subtype: 'created', title: 'm' }, ...who })
      ingestMod.ingest({ agentType: 'screenshot', data: { trigger: 'periodic', filename: 's.jpg' }, ...who })
      ingestMod.ingest({ agentType: 'file_transfer', data: { subtype: 'artifact_added', source: 'operator', path: '/tmp/a', stored: 'artifacts/a', sha256: 'aa', size: 1, mtime: 1 }, ...who })
      for (const agent of ['marker', 'screenshot', 'file_transfer']) expect(last(agent), agent).toMatchObject({ target: null, via: 'none' })
    })
  })

  // FR-022 item 3. hooks/redlog-session.py records an interactive session as
  // rows of `agent_type: 'shell'`: `session_start` carries the command the
  // session was started for, and every later row carries only the `terminalId`
  // the helper minted (plus `command_id` when the zsh hook started it). The
  // output and the end have no command of their own, so they take the target
  // their session's `session_start` row was stored with.
  describe('a session row takes the target its session start was stored with', () => {
    const session = (subtype: string, extra: Record<string, unknown> = {}, targetId?: string) =>
      ingestMod.ingest({
        agentType: 'shell',
        data: { subtype, source: 'external-session', terminalId: 'sess-1', captured_by: 'redlog-session', ...extra },
        ...who, ...(targetId ? { targetId } : {})
      })
    const sessionStart = (command: string, extra: Record<string, unknown> = {}) =>
      session('session_start', { command, segmentBytes: 65536, stdout_stderr: 'merged', ...extra })
    const chunk = (extra: Record<string, unknown> = {}, targetId?: string) =>
      session('session_output', { stdout: 'admin@10.0.0.12:~$ id\r\n', sequence: 1, bytes: 26, ...extra }, targetId)
    const end = (extra: Record<string, unknown> = {}) => session('session_end', { exitCode: 0, ...extra })
    /** The stored `data` of the newest row of `subtype`, for the fields the
     *  stamp does not carry. */
    const dataOf = (subtype: string): Record<string, unknown> => {
      const row = dbMod.getDB().prepare(`SELECT data FROM events WHERE agent_type = 'shell' AND subtype = ? ORDER BY rowid DESC LIMIT 1`).get(subtype) as { data: string }
      return JSON.parse(row.data) as Record<string, unknown>
    }

    it('the output and the end of an ssh session take the host in its start command, via command', () => {
      sessionStart('ssh admin@10.0.0.12')
      expect(last('shell', 'session_start')).toMatchObject({ target: '10.0.0.12', via: 'extracted' })
      chunk()
      expect(last('shell', 'session_output')).toMatchObject({ target: '10.0.0.12', via: 'command' })
      end()
      expect(last('shell', 'session_end')).toMatchObject({ target: '10.0.0.12', via: 'command' })
    })

    it('a session whose start names no host gives its rows none', () => {
      sessionStart('bash')
      expect(last('shell', 'session_start')).toMatchObject({ target: null, via: 'none' })
      chunk()
      expect(last('shell', 'session_output')).toMatchObject({ target: null, via: 'none' })
      end()
      expect(last('shell', 'session_end')).toMatchObject({ target: null, via: 'none' })
    })

    it('the anchor is the start row, not the command_start its command_id names: it holds the expanded argv', () => {
      // The operator typed `ssh admin@$IP`. command_start holds that text and
      // the extractor reads no host from it; session_start holds what the shell
      // expanded it to.
      ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_start', command: 'ssh admin@$IP', terminalId: 't1', pid: 11, command_id: 'C9' }, ...who })
      expect(last('shell', 'command_start')).toMatchObject({ target: null, via: 'none' })
      sessionStart('ssh admin@10.0.0.12', { command_id: 'C9' })
      chunk({ command_id: 'C9' })
      expect(last('shell', 'session_output')).toMatchObject({ target: '10.0.0.12', via: 'command' })
    })

    it('a session started by hand — no command_id on any row — still takes its start\'s target', () => {
      sessionStart('ssh admin@10.0.0.12')
      chunk()
      expect(dataOf('session_output').command_id).toBeUndefined()
      expect(last('shell', 'session_output')).toMatchObject({ target: '10.0.0.12', via: 'command' })
    })

    it('two sessions interleaved: each chunk takes its own session\'s target', () => {
      sessionStart('ssh admin@10.0.0.12', { terminalId: 'sess-a' })
      sessionStart('ssh admin@10.0.0.13', { terminalId: 'sess-b' })
      session('session_output', { terminalId: 'sess-a', stdout: 'a\n', sequence: 1 })
      session('session_output', { terminalId: 'sess-b', stdout: 'b\n', sequence: 1 })
      const chunks = rowsOf().filter((r) => r.subtype === 'session_output')
      expect(chunks.map((r) => [r.target, r.via])).toEqual([['10.0.0.12', 'command'], ['10.0.0.13', 'command']])
    })

    it('a session row that arrives with its own target keeps it', () => {
      sessionStart('ssh admin@10.0.0.12')
      chunk({}, 'given.example')
      expect(last('shell', 'session_output')).toMatchObject({ target: 'given.example', via: 'explicit' })
    })

    it('the same answer after a restart, and for a chunk that arrives after the end', () => {
      sessionStart('ssh admin@10.0.0.12')
      ingestMod._resetIngest()
      chunk()
      expect(last('shell', 'session_output')).toMatchObject({ target: '10.0.0.12', via: 'command' })
      end()
      expect(last('shell', 'session_end')).toMatchObject({ target: '10.0.0.12', via: 'command' })
      ingestMod._resetIngest()
      chunk({ sequence: 2, stdout: 'late\n' })
      expect(last('shell', 'session_output')).toMatchObject({ target: '10.0.0.12', via: 'command' })
    })

    it('another project\'s session start does not leak', () => {
      sessionStart('ssh admin@10.0.0.12')
      dbMod.closeDB()
      const other = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-target-via-other-'))
      try {
        dbMod.initDB(other)
        dbMod.bindDBEngagement(ENG)
        ingestMod._resetIngest()
        chunk()
        expect(last('shell', 'session_output')).toMatchObject({ target: null, via: 'none' })
      } finally {
        dbMod.closeDB()
        fs.rmSync(other, { recursive: true, force: true })
      }
    })

    it('only the target and how it was got move: no companion, scope verdict or loot row appears', () => {
      // The scope dispatch is asked nothing, whatever the scope is: it judges
      // a shell row only when it is a `command_start` (alert/scope-signal.ts),
      // and it reads the row, not its target. The row list is the same with
      // and without the rule — the start, its output and its end, and nothing
      // else.
      const hits: string[] = []
      ingestMod.configureIngest({ alertRuntime: { dispatchTargetHit: (input) => { hits.push(`${input.source}:${input.target}`) } } })
      try {
        sessionStart('ssh admin@10.0.0.12')
        chunk()
        end()
      } finally { ingestMod.configureIngest({ alertRuntime: null }) }
      expect(rowsOf().map((r) => `${r.agent}:${String(r.subtype)}`)).toEqual([
        'shell:session_start', 'shell:session_output', 'shell:session_end'
      ])
      expect(hits).toEqual([])
    })

    it('a lookup that throws costs the target, never the row', () => {
      sessionStart('ssh admin@10.0.0.12')
      const before = health.getCaptureHealth().pipelineWarningTotal ?? 0
      const spy = vi.spyOn(linksMod, 'storedSessionStart').mockImplementation(() => { throw new Error('database disk image is malformed') })
      let stored: ReturnType<typeof chunk> | undefined
      try { stored = chunk() } finally { spy.mockRestore() }
      expect(stored?.event, 'the row is stored').not.toBeNull()
      expect(last('shell', 'session_output')).toMatchObject({ target: null, via: 'none' })
      const after = health.getCaptureHealth(Date.now() + 1)
      expect(after.lastPipelineWarning).toMatchObject({ source: 'ingest-stored-links', message: 'database disk image is malformed' })
      expect(after.pipelineWarningTotal).toBe(before + 1)
    })

    it('no other row asks: only a session row with no target of its own reads the session start', () => {
      const spy = vi.spyOn(linksMod, 'storedSessionStart')
      try {
        start('id')
        ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_end', command: 'id', terminalId: 't1', pid: 11, command_id: 'C1', exit_code: 0, late_output: true }, ...who })
        ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_output', command_id: 'C1', late: true, seq: 0, stdout: 'x\n' }, ...who })
        sessionStart('ssh admin@10.0.0.12')
        // Rows of another agent type that happen to carry the same terminal.
        // The tailer writes an `agent` row with subtype `session_end`
        // (src/main/services/tailer-host.ts); the terminal id on this one is
        // hand-built, to show that the subtype alone does not make a row ask.
        ingestMod.ingest({ agentType: 'agent', data: { subtype: 'tool_call', agent: 'claude-code', terminalId: 'sess-1' }, ...who })
        ingestMod.ingest({ agentType: 'agent', data: { subtype: 'session_end', agent: 'claude-code', session_id: 'a1', terminalId: 'sess-1' }, ...who })
        expect(last('agent', 'session_end')).toMatchObject({ target: null, via: 'none' })
        ingestMod.ingest({ agentType: 'scanner', data: { subtype: 'http_request_start', host: 'a.example', url: 'https://a.example/', terminalId: 'sess-1' }, ...who })
        expect(spy).not.toHaveBeenCalled()
        chunk({}, 'given.example')
        expect(spy).not.toHaveBeenCalled()
        chunk()
        expect(spy).toHaveBeenCalledTimes(1)
        expect(spy).toHaveBeenCalledWith('sess-1')
      } finally { spy.mockRestore() }
    })
  })

  describe('where the key sits', () => {
    it('after terminal and before claimed, in both tables', () => {
      start('curl http://10.0.0.9/')
      ingestMod.ingest({ agentType: 'scanner', data: { subtype: 'http_request_start', host: 'a.example', url: 'https://a.example/' }, ...who })
      const keys = (r: Row): string[] => Object.keys(r.stamp)
      const chained = rowsOf().find((r) => r.table === 'events' && r.agent === 'shell')!
      const logged = rowsOf().find((r) => r.table === 'events_logged')!
      expect(keys(chained)).toEqual(['v', 'door', 'producer', 'credential', 'auth', 'event_id', 'terminal', 'target_via'])
      expect(keys(logged)).toEqual(['v', 'door', 'producer', 'credential', 'auth', 'event_id', 'target_via'])
      const s = stampMod.ingestStamp(stampMod.IN_PROCESS, {
        tier: 'chained', now: 1, terminal: 't', targetVia: 'none', stripped: ['_ingest'], collapsed: 1,
        item: { instance: 'i', seq: 1, claimed: { producer: 'p', operator: 'o' }, rules: [{ pluginId: 'p', contentHash: 'h' }], rulesPartial: true }
      })
      expect(Object.keys(s)).toEqual(['v', 'door', 'producer', 'credential', 'auth', 'event_id', 'instance', 'seq', 'terminal', 'target_via', 'claimed', 'stripped', 'collapsed', 'rules', 'rules_partial'])
    })
  })

  describe('derived rows', () => {
    it('take their source row\'s target and via; a host the detector names is explicit', () => {
      const r = start('curl -o /tmp/x http://10.0.0.5/a.sh')
      const xfer = r.companions.find((c) => c.agentType === 'file_transfer')!
      expect(xfer.targetId).toBe('10.0.0.5')
      expect(last('file_transfer').via).toBe('extracted')
      start('git clone https://op:pw@jump/r.git', { pid: 12 })
      expect(last('credential_use')).toMatchObject({ target: 'jump', via: 'explicit' })
      // Given a target by its writer, the file transfer inherits `explicit`.
      start('curl -o /tmp/y http://10.0.0.6/b.sh', { pid: 13 }, 'given.example')
      expect(last('file_transfer')).toMatchObject({ target: 'given.example', via: 'explicit' })
      // ...and an operator-selected source gives an operator-selected companion.
      ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_start', command: 'curl -o /tmp/z http://10.0.0.6/c.sh', pid: 14 }, targetId: 'sel.example', targetVia: 'operator-selected', ...who })
      expect(last('file_transfer')).toMatchObject({ target: 'sel.example', via: 'operator-selected' })
    })

    // The detector's host is `''` when the request names none: that is "the
    // detector named none", and the companion takes the source row's target and via.
    it('a credential_use from a row with no host takes the row\'s target and via, never an empty one', () => {
      const req = { subtype: 'http_request_start', url: 'https://x.test/', request_headers: [['Authorization', 'Basic YTpi']] }
      ingestMod.ingest({ agentType: 'scanner', data: { ...req }, targetId: 'given.example', ...who })
      expect(last('credential_use')).toMatchObject({ target: 'given.example', via: 'explicit' })
      ingestMod.ingest({ agentType: 'scanner', data: { ...req, url: 'https://y.test/' }, ...who })
      expect(last('credential_use')).toMatchObject({ target: null, via: 'none' })
    })

    it('an empty string is never stored as a target_id: it is NULL, and none', async () => {
      const events = await import('../src/core/db/events')
      ingestMod.ingest({ agentType: 'marker', data: { subtype: 'created', title: 'e' }, targetId: '', ...who })
      expect(last('marker')).toMatchObject({ target: null, via: 'none' })
      events.insertEvent('marker', { subtype: 'created', title: 'e2' }, { ...who, targetId: '' })
      expect(last('marker')).toMatchObject({ target: null, via: 'none' })
      events.insertEvent('scanner', { subtype: 'http_request_start', host: 'a.example' }, { ...who, targetId: '' })
      expect(last('scanner')).toMatchObject({ target: null, via: 'none' })
    })

    it('loot from a row takes that row\'s target and via', async () => {
      const { LootDetector } = await import('../src/core/loot-detector')
      const loot = new LootDetector()
      loot.configure({ identity: { projectId: 'p', engagementId: ENG, operatorId: OP } })
      ingestMod.configureIngest({ lootDetector: loot })
      const secret = ['pass', 'word', '='].join('') + ['Sup3r', 'S3cret', 'Value!'].join('')
      ingestMod.ingest({ agentType: 'shell', data: { subtype: 'command_end', command: 'curl http://10.0.0.5/creds', terminalId: 't1', pid: 15, exit_code: 0, stdout: secret + '\n' }, ...who })
      expect(last('loot')).toMatchObject({ target: '10.0.0.5', via: 'extracted' })
    })
  })
})

// Through the doors that are not in-process: a body that claims the receiver's
// own words is not believed.
sqlite.describe('target_via through the API and the spool', () => {
  let dir = ''
  beforeEach(() => { interceptHttp(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-target-via-doors-')) })
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })
  const forged = (item: Item): Item => ({
    ...item, ...({ target_via: 'operator-selected', targetVia: 'operator-selected' } as object),
    data: { ...item.data, _ingest: { target_via: 'operator-selected' }, target_via: 'operator-selected' }
  })

  it('a legacy API body\'s target is explicit, and a claim of operator-selected is not believed', async () => {
    const rt = await openRuntime(dir)
    try {
      // A claim in the envelope is an unknown field: refused, and nothing is stored.
      await rt.api(forged({ agent_type: 'marker', target_id: 'refused.example', data: { subtype: 'created', title: 'r' } }), 400)
      // A claim inside `data` is stored as data and does not change how the target was got.
      const { target_via: _a, targetVia: _b, ...envelope } = forged({ agent_type: 'marker', target_id: 'given.example', data: { subtype: 'created', title: 'm' } }) as Item & Record<string, unknown>
      await rt.api(envelope as Item)
      await rt.api({ agent_type: 'shell', data: { subtype: 'command_start', command: 'id', terminalId: 't9', pid: 9 } })
      await rt.api({ agent_type: 'shell', data: { subtype: 'command_start', command: 'curl http://10.0.0.9/', terminalId: 't9', pid: 10 } })
    } finally { await rt.close() }
    const rows = (await storedRows(dir)).map((r) => ({ k: `${r.row.agent_type}`, t: r.row.target_id, v: (r.data._ingest as Record<string, unknown>).target_via, door: (r.data._ingest as Record<string, unknown>).door }))
    expect(rows.filter((r) => r.door === 'legacy-api')).toEqual([
      { k: 'marker', t: 'given.example', v: 'explicit', door: 'legacy-api' },
      { k: 'shell', t: null, v: 'none', door: 'legacy-api' },
      { k: 'shell', t: '10.0.0.9', v: 'extracted', door: 'legacy-api' }
    ])
  })

  it('a spooled entry\'s target is explicit, and a claim of operator-selected is not believed', async () => {
    const rt = await openRuntime(dir)
    try {
      rt.spool([forged({ agent_type: 'scanner', target_id: 'given.example', data: { subtype: 'http_request_start', host: 'a.example', url: 'https://a.example/' } }),
        { agent_type: 'shell', data: { subtype: 'command_start', command: 'id', terminalId: 't9', pid: 9 } }], path.join(dir, 'spool'))
    } finally { await rt.close() }
    const rows = (await storedRows(dir)).filter((r) => (r.data._ingest as Record<string, unknown>).door === 'legacy-handoff')
      .map((r) => [r.row.agent_type, r.row.target_id, (r.data._ingest as Record<string, unknown>).target_via])
    expect(rows).toEqual([['shell', null, 'none'], ['scanner', 'given.example', 'explicit']]) // chained tier, then logged
  })
})
