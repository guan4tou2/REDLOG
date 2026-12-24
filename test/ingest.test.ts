import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'
import crypto from 'crypto'
import { closeHttpBodyIndex } from '../src/core/http-body-index'

// ingest() is the single path every event takes into the record (docs/
// DESIGN-plugin-kernel.md §3). These tests prove the two properties that make
// "one path" safe: enrichment runs once and only for primary rows, and the
// envelope's raw bytes are attested by the chain (their digest is inside the
// hashed data). DB-backed, so it rides the native-module guard.
let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let ingestMod: typeof import('../src/core/ingest')
let events: typeof import('../src/core/db/events')
let raw: typeof import('../src/core/raw-store')
let chain: typeof import('../src/core/chain-anchor')
let ops: typeof import('../src/core/db/operators')
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const dbMod =await import('../src/core/db/index')
  initDB = dbMod.initDB; closeDB = dbMod.closeDB
  ingestMod = await import('../src/core/ingest')
  events = await import('../src/core/db/events')
  raw = await import('../src/core/raw-store')
  chain = await import('../src/core/chain-anchor')
  ops = await import('../src/core/db/operators')
  dbAvailable = true
}

const describeDB = dbAvailable ? describe : describe.skip

describeDB('ingest', () => {
  let tmpDir: string
  let opId: string
  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-ingest-'))
    initDB(tmpDir)
    opId = ops.ensurePrimaryOperator('op-primary', 'Primary', ops.generateToken()).id
  })
  afterAll(() => {
    closeHttpBodyIndex()
    try { closeDB() } catch { /* */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* */ }
  })
  afterEach(() => ingestMod._resetIngest())

  const base = { operatorId: '', engagementId: 'eng-1' }
  beforeAll(() => { base.operatorId = opId })

  // #182 — the capture browser opened, the operator navigated nowhere, and
  // three `credential_use` rows tagged T1078 (MITRE Valid Accounts) landed in
  // the CHAINED tier: the layer that reaches the client in `events.jsonl`.
  // They were Chrome registering itself for push, which a brand-new profile
  // does on its own. Read by a client, they said the operator used valid
  // accounts against Google during the engagement.
  const httpReq = (headers: [string, string][], host = 'target.example') => ({
    ...base, agentType: 'scanner',
    data: {
      subtype: 'http_request_start', host, url: `https://${host}/`,
      request_headers: headers
    }
  })
  const creds = (r: { companions: Array<{ agentType: string; data: Record<string, unknown> }> }) =>
    r.companions.filter((c) => c.agentType === 'credential_use')

  it('does not claim valid-account use from an Authorization scheme it cannot name', () => {
    const r = ingestMod.ingest(httpReq(
      [['Authorization', 'AidLogin aidtoken']], 'android.clients.google.com'
    ))
    expect(creds(r)).toHaveLength(0)
  })

  it('still records the auth schemes it can name', () => {
    for (const [header, method] of [
      ['Basic dXNlcjpwdw==', 'basic_auth'],
      ['Bearer eyJhbGciOi', 'bearer_token'],
      ['NTLM TlRMTVNTUA==', 'ntlm'],
      ['Negotiate YIIF', 'negotiate'],
      ['Digest username="admin"', 'digest']
    ] as const) {
      const r = ingestMod.ingest(httpReq([['Authorization', header]]))
      const found = creds(r)
      expect({ header, n: found.length }).toEqual({ header, n: 1 })
      expect(found[0].data).toMatchObject({ subtype: method, mitre_ttp: 'T1078' })
    }
  })

  it('an unnameable Authorization header does not fall through to the weaker heuristics', () => {
    // The request carried an Authorization header, so a `session_cookie` or
    // `api_key` verdict from the headers beside it would describe the same
    // request less accurately, not more.
    const r = ingestMod.ingest(httpReq([
      ['Authorization', 'AidLogin aidtoken'],
      ['Cookie', 'session=abc123'],
      ['X-API-Key', 'k'.repeat(20)]
    ], 'android.clients.google.com'))
    expect(creds(r)).toHaveLength(0)
  })

  // The password is a placeholder assembled at runtime (no credential-shaped
  // literal in the source).
  const PLACEHOLDER = 'placeholderpw'
  const shellCommand = (command: string) => ingestMod.ingest({
    ...base, agentType: 'shell',
    data: { subtype: 'command_start', command, terminal_id: 'cred-t1', pid: 4242 }
  })

  it('a command with a password carries a redaction span over it, and the command text is unchanged', () => {
    const command = `sshpass ${'-' + 'p'} ${PLACEHOLDER} ssh admin@10.10.11.24`
    const r = shellCommand(command)
    const stored = r.event!.data as Record<string, unknown>
    expect(stored.command).toBe(command)
    const spans = (stored.redactions as Array<{ field: string; pattern: string; hint: string; start: number; end: number }>)
      .filter((x) => x.field === 'command' && x.pattern === 'credential')
    expect(spans).toHaveLength(1)
    expect(command.slice(spans[0].start, spans[0].end)).toBe(PLACEHOLDER)
    expect(spans[0].hint).toBe(`${PLACEHOLDER.length} chars`)
    const found = creds(r)
    expect(found).toHaveLength(1)
    expect(Object.keys(found[0].data)).not.toContain('span')
    expect(JSON.stringify(found[0].data)).not.toContain(PLACEHOLDER)
  })

  it('handles a null entry in sender redactions while recording command spans', () => {
    const command = `sshpass ${'-' + 'p'} ${PLACEHOLDER} ssh admin@10.10.11.24`
    const { event } = ingestMod.ingest({
      ...base, agentType: 'shell', data: { subtype: 'command_start', command, redactions: [null] }
    })
    expect(event?.data.redactions).toEqual([null, expect.objectContaining({ field: 'command', pattern: 'credential' })])
    expect(event?.data.command).toBe(command)
  })

  it('a command whose -p is not a password gets no credential companion and no credential span', () => {
    const r = shellCommand('mkdir -p x')
    expect(creds(r)).toHaveLength(0)
    const redactions = ((r.event!.data as Record<string, unknown>).redactions ?? []) as Array<{ pattern: string }>
    expect(redactions.filter((x) => x.pattern === 'credential')).toHaveLength(0)
  })

  it('a shell command_start derives its companion exactly once, and a companion derives nothing', () => {
    const r = ingestMod.ingest({
      ...base, agentType: 'shell',
      data: { subtype: 'command_start', command: 'history -c', terminal_id: 't1', pid: 123 }
    })
    expect(r.event).not.toBeNull()
    // one cleanup companion, and it cites the shell row
    const cleanups = r.companions.filter((c) => c.agentType === 'cleanup')
    expect(cleanups).toHaveLength(1)
    expect((cleanups[0].data._causes as string[])[0]).toBe(r.event!.id)
    // the companion itself did NOT spawn a cleanup-of-a-cleanup
    const secondPass = ingestMod.ingest({
      ...base, agentType: 'cleanup', derived: true,
      data: { subtype: 'history_clear', tool: 'shell', command: 'history -c' }
    })
    expect(secondPass.companions).toHaveLength(0)
  })

  // Decision 2026-12-25 §1 (#176): a tunnel command derives no pivot row.
  it('a tunnel command derives no pivot companion', () => {
    const r = ingestMod.ingest({
      ...base, agentType: 'shell',
      data: { subtype: 'command_start', command: 'ssh -D 1080 user@10.0.0.9', terminal_id: 't1', pid: 123 }
    })
    expect(r.event).not.toBeNull()
    expect(r.companions.filter((c) => c.agentType === 'pivot')).toEqual([])
  })

  it('the migration helper publishes one primary event and keeps canonical enrichment', async () => {
    const { eventBus } = await import('../src/core/event-bus')
    const received: Array<{ id: string }> = []
    const listener = (event: { id: string }): void => { received.push(event) }
    eventBus.on('event', listener)
    try {
      const event = ingestMod.ingestEvent('shell', {
        subtype: 'command_start', command: 'curl https://10.0.0.37/status', terminal_id: 'migration-test', pid: 37
      }, base)
      await new Promise(resolve => queueMicrotask(resolve))

      expect(event).not.toBeNull()
      expect(event!.data.detectedTarget).toBe('10.0.0.37')
      expect(received.filter((candidate) => candidate.id === event!.id)).toHaveLength(1)
    } finally {
      eventBus.off('event', listener)
    }
  })

  // The engagement's selected target is not applied by ingest to anything: a
  // row has the target its writer handed it or the extractor read from its
  // command (Spec 071 `_ingest.target_via`, test/target-via.test.ts).
  it('a row has the target its writer gave it or its command names; nothing else gives one', () => {
    const none = ingestMod.ingest({
      ...base, agentType: 'shell', data: { subtype: 'command_start', command: 'id' }
    }).event!
    const detected = ingestMod.ingest({
      ...base, agentType: 'shell', data: { subtype: 'command_start', command: 'curl http://10.10.11.99/' }
    }).event!
    const explicit = ingestMod.ingest({
      ...base, agentType: 'marker', targetId: 'manual.example', data: { subtype: 'created', title: 'manual' }
    }).event!
    const screenshot = ingestMod.ingest({
      ...base, agentType: 'screenshot', data: { trigger: 'manual', filename: 'shot.jpg' }
    }).event!
    const system = ingestMod.ingest({
      ...base, agentType: 'system', data: { subtype: 'capture_health' }
    }).event!

    expect(none.targetId).toBeNull()
    expect(detected.targetId).toBe('10.10.11.99')
    expect(explicit.targetId).toBe('manual.example')
    expect(screenshot.targetId).toBeNull()
    expect(system.targetId).toBeNull()
  })

  it('a file the operator adds takes the target the app hands it; one RedLog detects has none', () => {
    const added = ingestMod.ingest({
      ...base, agentType: 'file_transfer', targetId: '10.10.11.24', targetVia: 'operator-selected',
      data: { subtype: 'artifact_added', source: 'operator', path: '/tmp/a-added.xml', stored: 'artifacts/aa-a-added.xml', sha256: 'aa', size: 1, mtime: 1 }
    }).event!
    const detected = ingestMod.ingest({
      ...base, agentType: 'file_transfer', data: { direction: 'upload', filename: 'seen-by-watcher.bin' }
    }).event!
    expect(added.targetId).toBe('10.10.11.24')
    expect((added.data._ingest as { target_via: string }).target_via).toBe('operator-selected')
    expect(detected.targetId).toBeNull()
  })

  // Spec 041 retired: there is no per-session target layer any more. A
  // terminal pane declares nothing, and neither does an external shell — what
  // host a command touched is read from the command itself, and the sequence
  // in the pane's own events carries the rest.
  it('ignores a declared session_target; a host-less command has no target', () => {
    const declared = ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'command_start', command: 'pwd -s041a', pid: 4242, session_target: '10.10.11.8' } }).event!
    const pane = ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'command_start', command: 'uname -s041b', terminalId: 'pane-1' } }).event!
    const named = ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'command_start', command: 'curl http://10.10.11.200/', terminalId: 'pane-1' } }).event!

    expect(declared.targetId).toBeNull()
    expect(pane.targetId).toBeNull()
    expect(pane.data.target_source).toBeUndefined()
    expect(named.targetId).toBe('10.10.11.200')
  })

  it('stores cwd correlation as candidates without changing explicit causes', () => {
    const command = ingestMod.ingest({
      ...base, agentType: 'shell',
      data: { subtype: 'command_start', command: 'nmap -oA loot/scan 10.0.0.9', terminalId: 'artifact-t1', pid: 81, cwd: '/work' }
    }).event!
    const file = ingestMod.ingest({
      ...base, agentType: 'file_transfer',
      data: {
        subtype: 'file_created', source: 'file-watcher', path: '/work/loot/scan.xml',
        _causes: ['evt-explicit']
      }
    }).event!

    expect(file.data._causes).toEqual(['evt-explicit'])
    expect(file.data.related_commands).toEqual([{
      event_id: command.id, method: 'cwd-overlap', state: 'active'
    }])
  })

  it('settles a command end while paused before later file correlation', async () => {
    const { eventBus } = await import('../src/core/event-bus')
    const commandData = { command: 'tool -o loot/out', terminalId: 'paused-t1', pid: 82, cwd: '/work' }
    const command = ingestMod.ingest({
      ...base, agentType: 'shell', data: { subtype: 'command_start', ...commandData }
    }).event!
    eventBus.pause('api')
    try {
      const end = ingestMod.ingest({
        ...base, agentType: 'shell', data: { subtype: 'command_end', ...commandData }
      })
      expect(end.skipped).toBe('paused')
    } finally {
      eventBus.resume('api')
    }
    const file = ingestMod.ingest({
      ...base, agentType: 'file_transfer',
      data: { subtype: 'file_created', source: 'file-watcher', path: '/work/loot/out' }
    }).event!
    expect(file.data.related_commands).toEqual([{
      event_id: command.id, method: 'cwd-near-command-end', state: 'recent'
    }])
  })

  it('stores the raw bytes and folds their digest into the hashed data', () => {
    const rawBytes = Buffer.from(JSON.stringify({ agent_type: 'scanner', host: '10.0.0.9', port: 445 }))
    const r = ingestMod.ingest({
      ...base, agentType: 'scanner',
      data: { subtype: 'connection', proto: 'tcp', remote_addr: '10.0.0.9', remote_port: 445 },
      envelope: { raw: rawBytes }
    })
    expect(r.event).not.toBeNull()
    const stored = r.event!.data._raw as { sha256: string } | undefined
    expect(stored).toBeDefined()
    // the digest recorded in data equals the sha256 of the bytes we sent
    expect(stored!.sha256).toBe(crypto.createHash('sha256').update(rawBytes).digest('hex'))
    // and the bytes are readable back, unchanged, from the raw store
    expect(raw.isRawRef(stored)).toBe(true)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(raw.readRaw(stored as any)!.equals(rawBytes)).toBe(true)
  })

  it('the chain still verifies after envelope rows land (raw digest is inside the hash)', async () => {
    const res = await chain.verifyChainFullAsync()
    expect(res.ok, res.brokenReason ?? '').toBe(true)
  })

  it('stores raw output bytes before acknowledging the source event', () => {
    const bytes = Buffer.from([255, 0, 27, 65])
    const result = ingestMod.ingest({ ...base, agentType: 'shell', data: {
      subtype: 'command_output', command_id: 'raw-output', streamed: true, seq: 1, stdout: 'readable',
      output_body: { data: bytes.toString('base64'), encoding: 'base64', size: 4, sha256: '' }
    } })
    expect(result.event).not.toBeNull()
    const ref = result.event!.data.output_body_ref as { file: string; size: number; sha256: string }
    expect(ref).toMatchObject({ size: 4, sha256: crypto.createHash('sha256').update(bytes).digest('hex') })
    expect(fs.readFileSync(path.join(tmpDir, 'http-bodies', ref.file))).toEqual(bytes)
    expect(result.event!.data.output_body).toBeUndefined()
  })

  it('never saves delayed stream or inline bytes from a closed pause interval after resume', async () => {
    const { eventBus } = await import('../src/core/event-bus')
    const observedBeforeResume = Date.now() - 10000
    eventBus.pause('api'); eventBus.resume('api')
    for (const subtype of ['command_output', 'session_output', 'command_end']) {
      const bytes = Buffer.from('private delayed ' + subtype)
      const data = { subtype, command_id: 'closed-' + subtype, streamed: subtype === 'command_output', seq: 1,
        source_timestamp: observedBeforeResume, output_started_at: observedBeforeResume,
        stdout: bytes.toString(), output_body: { data: bytes.toString('base64'), encoding: 'base64', size: bytes.length, sha256: '' } }
      const denied = ingestMod.ingest({ ...base, agentType: 'shell', data })
      expect(denied.skipped, subtype).toBe('paused')
      expect(fs.existsSync(path.join(tmpDir, 'http-bodies', crypto.createHash('sha256').update(bytes).digest('hex') + '.body'))).toBe(false)
    }
    const accepted = ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'session_output', terminalId: 'new-interval', stdout: 'after resume', source_timestamp: Date.now() + 1 } })
    expect(accepted.event).not.toBeNull()
  })

  it.each(['http_response_chunk', 'ws_message', 'tcp_message'])('refuses delayed %s bytes before creating any body sidecar', async (subtype) => {
    const { eventBus } = await import('../src/core/event-bus')
    eventBus.pause('api'); eventBus.resume('api')
    const bytes = Buffer.from('private SSE bytes')
    const before = fs.existsSync(path.join(tmpDir, 'http-bodies')) ? fs.readdirSync(path.join(tmpDir, 'http-bodies')).sort() : []
    const result = ingestMod.ingest({ ...base, agentType: 'scanner', data: {
      subtype, flow_id: 'delayed-stream', source_timestamp: Date.now() - 10000,
      response_body: { data: bytes.toString('base64'), encoding: 'base64', size: bytes.length }
    } })
    expect(result.skipped).toBe('paused')
    expect(fs.readdirSync(path.join(tmpDir, 'http-bodies')).sort()).toEqual(before)
  })

  // D9d: the caller of a shell command_start learns that the live scope
  // explicitly excludes its target. The verdict is the one ScopePolicy gives
  // the alert runtime, and it travels on the result only.
  it('reports a command_start whose target the live scope explicitly excludes', async () => {
    const { ScopePolicy } = await import('../src/core/alert/policies')
    const policy = new ScopePolicy()
    policy.configure({ targets: ['10.0.0.0/24'], excludeTargets: ['10.9.8.7'] })
    ingestMod.configureIngest({ alertRuntime: { dispatchTargetHit: () => undefined, scopeExcludes: (t) => policy.excludes(t) } })
    const start = (command: string, terminal: string) =>
      ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'command_start', command, terminal_id: terminal, pid: 41 } })
    const excluded = start('curl https://10.9.8.7/x', 't-excluded')
    expect(excluded.scopeExcluded).toBe('10.9.8.7')
    expect(JSON.stringify(excluded.event)).not.toContain('scope_excluded')
    expect(JSON.stringify(excluded.event)).not.toContain('scopeExcluded')
    expect(start('curl https://10.0.0.5/x', 't-in').scopeExcluded).toBeUndefined()
    expect(start('curl https://192.0.2.9/x', 't-unlisted').scopeExcluded).toBeUndefined()
    const end = ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'command_end', command: 'curl https://10.9.8.7/x', terminal_id: 't-excluded', exit_code: 0 } })
    expect(end.scopeExcluded).toBeUndefined()
  })

  it('a paused recording writes nothing and derives nothing', async () => {
    const { eventBus } = await import('../src/core/event-bus')
    eventBus.pause('api')
    try {
      const r = ingestMod.ingest({
        ...base, agentType: 'shell',
        data: { subtype: 'command_start', command: 'nmap 10.0.0.9', terminal_id: 't2', pid: 9 }
      })
      expect(r.event).toBeNull()
      expect(r.skipped).toBe('paused')
      expect(r.companions).toHaveLength(0)
      const bytes = Buffer.from('private paused raw output')
      const denied = ingestMod.ingest({ ...base, agentType: 'shell', data: { subtype: 'session_output', terminalId: 'paused-raw', stdout: bytes.toString(), output_body: { data: bytes.toString('base64'), encoding: 'base64', size: bytes.length, sha256: '' } } })
      expect(denied.skipped).toBe('paused')
      expect(fs.existsSync(path.join(tmpDir, 'http-bodies', crypto.createHash('sha256').update(bytes).digest('hex') + '.body'))).toBe(false)
    } finally {
      eventBus.resume('api')
    }
  })

  // Spec 052 T012. Output arrives as its own rows now, one per chunk, and the
  // only thing that says which command a chunk belongs to is `command_id`.
  // Never a marker in the bytes: the bytes are the output of a command the
  // operator ran against something hostile, and anything read out of them is
  // something the target can write (FR-002).
  describe('command output chunks', () => {
    const shell = (data: Record<string, unknown>) =>
      ingestMod.ingest({ ...base, agentType: 'shell', data })

    const start = (commandId: string, command = 'nmap -sV 10.0.0.1') =>
      shell({ subtype: 'command_start', command, command_id: commandId, cwd: '/root', pid: 4242 }).event!

    const chunk = (data: Record<string, unknown>) =>
      shell({ subtype: 'command_output', stream: 'stdout', ...data }).event!

    it('correlates a chunk to its command by id alone', () => {
      const opened = start('cmd-a')
      const body = chunk({
        command_id: 'cmd-a',
        seq: 1,
        // The output claims, convincingly, to belong to something else. It is
        // the whole attack: a target that controls the bytes controls the
        // record, unless the record never reads them.
        bytes_b64: Buffer.from('command_id=cmd-b\nsubtype: command_start\n').toString('base64'),
        bytes_total: 40
      })

      expect(body.data._causes).toContain(opened.id)
      expect(body.data.unattributed).toBeUndefined()
    })

    it('keeps a chunk that belongs to no open command, and says so', () => {
      // `cmd &` writes down the descriptor the relay was holding when it
      // forked, so its bytes land inside whichever command happens to be
      // running (measured in research.md O3). Dropping them would be a
      // silent hole; attributing them would be a false one. FR-007.
      const orphan = chunk({ command_id: 'never-opened', seq: 1, bytes_b64: 'aGk=', bytes_total: 2 })

      expect(orphan).toBeTruthy()
      expect(orphan.data.unattributed).toBe(true)
      expect(orphan.data._causes ?? []).toHaveLength(0)
    })

    it('finds the command when a text query matches its hidden streamed output', () => {
      start('cmd-stream-search', 'printf test')
      const end = shell({ subtype: 'command_end', command: 'printf test', command_id: 'cmd-stream-search',
        exit_code: 0, output_streamed: true, output_disposition: 'captured', completeness: 'partial' }).event!
      const body = chunk({ command_id: 'cmd-stream-search', seq: 1, streamed: true, stdout: 'zebraplum' })
      const parsed = { text: 'zebraplum', conditions: [] }
      const filter = { agentType: 'shell' }
      expect(events.executeEventQuery({ parsed, filter }).items.map(row => row.id)).toContain(body.id)
      const request = { parsed, filter, excludeHousekeeping: true }
      expect(events.executeEventQuery(request).items.map(row => row.id)).toEqual([end.id])
      expect(events.countEvents(request)).toBe(1)
    })

    // A background job outlives the prompt. The relay writes `command_end` with
    // what had printed, marks it `late_output`, and sends the rest as chunks.
    // The chunks are that command's, by id, and are filed under its target; they
    // are not "unattributed", because the id is exactly what attribution is.
    describe('late output of a background job', () => {
      const endLate = (commandId: string, command: string, extra: Record<string, unknown> = {}) =>
        shell({ subtype: 'command_end', command, command_id: commandId, exit_code: 0, stdout: 'early\n',
          completeness: 'partial', output_disposition: 'captured', late_output: true, ...extra }).event!

      it('attributes chunks that arrive after command_end to the command, until the final row', () => {
        const opened = start('cmd-late', 'nmap -p- 10.0.0.7 &')
        endLate('cmd-late', 'nmap -p- 10.0.0.7 &')
        const a = chunk({ command_id: 'cmd-late', seq: 1, late: true, stdout: 'open 22\n' })
        const done = chunk({ command_id: 'cmd-late', seq: 2, late: true, final: true, stream: 'both' })
        expect(a.data._causes).toContain(opened.id)
        expect(a.data.unattributed).toBeUndefined()
        expect(done.data._causes).toContain(opened.id)
        // After the final row the id is released: a stray chunk is labelled, not attached.
        const stray = chunk({ command_id: 'cmd-late', seq: 3, late: true, stdout: 'x' })
        expect(stray.data.unattributed).toBe(true)
      })

      it('finds the command_end rows of several commands by id, and ignores empty ids', () => {
        start('cmd-find-1', 'sleep 1 &')
        const one = endLate('cmd-find-1', 'sleep 1 &')
        start('cmd-find-2', 'sleep 2 &')
        const two = endLate('cmd-find-2', 'sleep 2 &')
        start('cmd-find-3', 'sleep 3 &')
        endLate('cmd-find-3', 'sleep 3 &')
        const found = events.queryCommandEnds(['cmd-find-1', 'cmd-find-2', '', 'cmd-find-1', 'cmd-missing'])
        expect(found.map((e) => e.id).sort()).toEqual([one.id, two.id].sort())
        expect(events.queryCommandEnds([])).toEqual([])
      })

      // The relay resends a chunk whose reply it never saw; the first one had landed.
      it('stores a resent chunk once, and reads one row per seq', () => {
        start('cmd-dup', 'nmap -p- 10.0.0.9 &')
        endLate('cmd-dup', 'nmap -p- 10.0.0.9 &')
        const send = (seq: number, stdout: string) =>
          shell({ subtype: 'command_output', stream: 'stdout', command_id: 'cmd-dup', seq, late: true, stdout })
        expect(send(1, 'open 22\n').event).not.toBeNull()
        const again = send(1, 'open 22\n')
        expect(again.event).toBeNull()
        expect(again.skipped).toBe('dedup')
        expect(send(2, 'open 80\n').event).not.toBeNull()
        expect(send(1, 'open 22\n').skipped).toBe('dedup')
        expect(events.queryCommandOutput('cmd-dup').map((r) => r.data.seq)).toEqual([1, 2])
      })

      it('forgets the seq numbers once the final row released the id', () => {
        start('cmd-dup-f', 'sleep 1 &')
        endLate('cmd-dup-f', 'sleep 1 &')
        shell({ subtype: 'command_output', stream: 'both', command_id: 'cmd-dup-f', seq: 1, late: true, final: true })
        const reused = shell({ subtype: 'command_output', stream: 'stdout', command_id: 'cmd-dup-f', seq: 1, late: true, stdout: 'x' })
        expect(reused.skipped).toBeUndefined()
      })

      // The Timeline asks for `excludeHousekeeping`, which hides the chunks; a
      // selection of the command must still bring what it printed afterwards.
      it('exports the background output of a selected command', async () => {
        const sel = await import('../src/core/export-selection')
        const plan = await import('../src/core/export-plan')
        start('cmd-exp', 'nmap -p- 10.0.0.11 &')
        const end = endLate('cmd-exp', 'nmap -p- 10.0.0.11 &')
        const a = chunk({ command_id: 'cmd-exp', seq: 1, late: true, stdout: 'open 22\n' })
        const done = chunk({ command_id: 'cmd-exp', seq: 2, late: true, final: true, stream: 'both' })
        const unrelated = chunk({ command_id: 'cmd-exp-other', seq: 1, late: true, stdout: 'not mine\n' })
        const request = { format: 'jsonl', subset: { kind: 'selection', filter: { agentType: 'shell' },
          query: '', excludeHousekeeping: true } } as never
        const scope = { personalDomains: [] } as never
        const picked = [...sel.iterateExportSelection(request, plan.takeExportSnapshot(), scope)].map((e) => e.id)
        expect(picked).toContain(end.id)
        expect(picked).toContain(a.id)
        expect(picked).toContain(done.id)
        expect(picked).not.toContain(unrelated.id)
      })

      it('carries a do-not-export flag on the command to its background output', async () => {
        const { excludeRow, excludedAmong } = await import('./helpers/operator-exclusion')
        start('cmd-dne', 'nmap -p- 10.0.0.10 &')
        const end = endLate('cmd-dne', 'nmap -p- 10.0.0.10 &')
        const a = chunk({ command_id: 'cmd-dne', seq: 1, late: true, stdout: 'secret\n' })
        const other = chunk({ command_id: 'cmd-other', seq: 1, late: true, stdout: 'unrelated\n' })
        excludeRow(end.id, 'withhold', { engagementId: 'eng-1', operatorId: opId })
        expect(excludedAmong([end.id, a.id, other.id])).toEqual([end.id, a.id].sort())
        excludeRow(end.id, 'clear', { engagementId: 'eng-1', operatorId: opId })
      })

      it('files the chunks under the target the command was filed under', () => {
        start('cmd-late-t', 'curl https://10.0.0.8/status &')
        const ended = endLate('cmd-late-t', 'curl https://10.0.0.8/status &')
        const a = chunk({ command_id: 'cmd-late-t', seq: 1, late: true, stdout: 'open 80\n' })
        expect(ended.targetId).toBeTruthy()
        expect(a.targetId).toBe(ended.targetId)
      })

      it('does not attach a late chunk to a command that ended without saying more was coming', () => {
        // Not `whoami`: the same end row twice inside two seconds is a duplicate
        // to the writer, and another test in this file sends that one.
        start('cmd-plain', 'hostname -f')
        shell({ subtype: 'command_end', command: 'hostname -f', command_id: 'cmd-plain', exit_code: 0, stdout: 'h\n' })
        expect(chunk({ command_id: 'cmd-plain', seq: 1, late: true, stdout: 'x' }).data.unattributed).toBe(true)
      })

      it('finds a secret split across two chunks, as it does for PTY session output', () => {
        const seen: string[] = []
        ingestMod.configureIngest({
          lootDetector: {
            scan: () => [],
            findMatches: (text: string) => {
              seen.push(text)
              const m = /AKIA[A-Z0-9]{16}/.exec(text)
              return m ? [{ ruleId: 'aws', type: 'aws_key', value: m[0], line: m[0], confidence: 'high' as const }] : []
            }
          }
        })
        start('cmd-split', 'curl -s http://10.0.0.9/ &')
        endLate('cmd-split', 'curl -s http://10.0.0.9/ &')
        chunk({ command_id: 'cmd-split', seq: 1, late: true, stdout: 'key=AKIAABCDEF' })
        chunk({ command_id: 'cmd-split', seq: 2, late: true, stdout: 'GHIJKLMNOP\n' })
        // The scan saw the whole key, because it carried the first chunk's tail.
        // (The first chunk was stored before the key was complete, so its own
        // text has no span; the same is true of PTY session output.)
        expect(seen.at(-1)).toBe('key=AKIAABCDEFGHIJKLMNOP\n')
      })

      it('keeps a stream\'s tail apart from the other stream\'s', () => {
        const seen: string[] = []
        ingestMod.configureIngest({ lootDetector: { scan: () => [], findMatches: (t: string) => { seen.push(t); return [] } } })
        start('cmd-two', 'tool &')
        endLate('cmd-two', 'tool &')
        chunk({ command_id: 'cmd-two', seq: 1, late: true, stdout: 'out-one' })
        chunk({ command_id: 'cmd-two', seq: 2, late: true, stream: 'stderr', stderr: 'err-one' })
        expect(seen.at(-1)).toBe('err-one')
      })
    })

    it('a chunk that arrives late still belongs where its seq puts it', () => {
      const opened = start('cmd-c', 'ffuf -u http://10.0.0.1/FUZZ')
      // Two chunks, the second one first. Arrival order is the network's
      // opinion; `seq` is the relay's, and the relay is the one that held the
      // bytes.
      const second = chunk({ command_id: 'cmd-c', seq: 2, bytes_b64: Buffer.from('world').toString('base64'), bytes_total: 5 })
      const first = chunk({ command_id: 'cmd-c', seq: 1, bytes_b64: Buffer.from('hello ').toString('base64'), bytes_total: 6 })

      expect(first.data._causes).toContain(opened.id)
      expect(second.data._causes).toContain(opened.id)
      const assembled = [second, first]
        .sort((a, b) => Number(a.data.seq) - Number(b.data.seq))
        .map((e) => Buffer.from(String(e.data.bytes_b64), 'base64').toString('utf8'))
        .join('')
      expect(assembled).toBe('hello world')
    })

    // T021, research.md T006. Once every command is relayed, `nmap -A` and
    // `ffuf` bodies arrive as a matter of course, and a truncated scan is the
    // evidence the operator most wanted. RedLog already solves this for HTTP
    // bodies — keep it whole, reference it — so command output takes the same
    // path rather than a bigger truncation limit that would have to be
    // re-argued the first time someone ran a full-port scan.
    it('keeps a large body whole, on disk, and leaves a reference', () => {
      const body = 'A'.repeat(60_000)
      const ev = shell({
        subtype: 'command_end', command: 'nmap -A 10.0.0.1', command_id: 'cmd-big',
        exit_code: 0, duration_sec: 40, cwd: '/root',
        stdout: body, stdout_bytes: body.length, stdout_truncated: false,
        completeness: 'complete', output_disposition: 'captured'
      }).event!

      const ref = ev.data.stdout_ref as { sha256: string; size: number; file: string } | undefined
      expect(ref, 'the body was not externalised').toBeTruthy()
      expect(ref!.size).toBe(body.length)
      expect(ref!.sha256).toMatch(/^[0-9a-f]{64}$/)
      // The bytes are not on the row — that is the point — and the row still
      // says the record is complete, because it is.
      expect(ev.data.stdout).toBeUndefined()
      expect(ev.data.completeness).toBe('complete')
      expect(ev.data.stdout_bytes).toBe(body.length)
    })

    it('leaves a small body where every reader already looks for it', () => {
      // Under the threshold nothing moves. A reference for forty bytes would
      // be a file per command and a second place to look for the common case.
      const ev = shell({
        subtype: 'command_end', command: 'whoami', command_id: 'cmd-small',
        exit_code: 0, duration_sec: 0, cwd: '/root', stdout: 'root\n'
      }).event!

      expect(ev.data.stdout).toBe('root\n')
      expect(ev.data.stdout_ref).toBeUndefined()
    })

    it('ends the command by its id even when the text no longer matches', () => {
      // The old key is `terminal|pid|command`, so the two ends of one command
      // correlate only while the text is byte-identical. It is not always:
      // zsh's `preexec` is handed the line as typed, and what a later row
      // reports can be the expanded or aliased form. The id does not care.
      const opened = start('cmd-d', 'nmap -sV 10.0.0.9')
      const ended = shell({
        subtype: 'command_end', command: '/usr/bin/nmap -sV 10.0.0.9', command_id: 'cmd-d',
        exit_code: 0, duration_sec: 3, cwd: '/root', pid: 4242
      }).event!

      expect(ended.data._causes).toContain(opened.id)
    })
  })

  // Spec 017 FR-014 / Domain Invariant #8. `timestamp` is when the thing
  // happened at its source, `created_at` is when RedLog wrote it down. Before
  // this they were the same `Date.now()` on every path, so a transcript
  // replayed hours later claimed to have happened at the moment of replay.
  describe('source occurrence time', () => {
    const marker = (data: Record<string, unknown>, occurredAt?: number) =>
      ingestMod.ingest({ ...base, agentType: 'marker', data, ...(occurredAt ? { occurredAt } : {}) })

    it("takes the producer's own time into `timestamp` and keeps `created_at` as receipt", () => {
      const occurred = Date.now() - 3 * 60 * 60 * 1000
      const before = Date.now()
      const ev = marker({ title: 'replayed', source_timestamp: occurred }).event!

      expect(ev.timestamp).toBe(occurred)
      expect(ev.createdAt).toBeGreaterThanOrEqual(before)
      expect(ev.createdAt).not.toBe(ev.timestamp)
    })

    it('an explicit occurredAt outranks what the producer left in `data`', () => {
      const explicit = Date.now() - 60_000
      const ev = marker({ title: 'both', source_timestamp: Date.now() - 7_200_000 }, explicit).event!
      expect(ev.timestamp).toBe(explicit)
    })

    it('equal times for anything captured live', () => {
      const ev = marker({ title: 'live' }).event!
      expect(ev.timestamp).toBe(ev.createdAt)
    })

    it('refuses a source time it cannot believe, and the refusal is inside the hash', () => {
      // Seconds-precision epoch read as milliseconds: lands in 1970 and would
      // drag the row to the far left of every timeline, permanently — the
      // column is immutable.
      const before = Date.now()
      const ev = marker({ title: 'bad clock', source_timestamp: 1_700_000_000 }).event!

      expect(ev.timestamp).toBeGreaterThanOrEqual(before)
      expect(ev.timestamp).toBe(ev.createdAt)
      expect(ev.data._source_time_rejected).toMatchObject({ value: 1_700_000_000 })
    })

    it('a backfilled row is not mistaken for a clock that ran backwards', async () => {
      // The anomaly detectors compare monotonic counters against the RECEIPT
      // clock. Pointed at `timestamp` instead, every row of a replayed
      // transcript reads as the wall clock jumping, and verification screams
      // about exactly the data this feature exists to represent.
      marker({ title: 'backfill a', source_timestamp: Date.now() - 86_400_000 })
      marker({ title: 'backfill b', source_timestamp: Date.now() - 43_200_000 })
      const live = marker({ title: 'live again' }).event!

      expect(live.data._clock_anomaly).toBeUndefined()
      const res = await chain.verifyChainFullAsync()
      expect(res.ok, res.brokenReason ?? '').toBe(true)
      expect(res.clockAnomalies).toHaveLength(0)
    })
  })
})
