import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import { whenPaneQuiet, TERMINAL_END_DRAIN_MAX_MS, type OutputTimers, type PaneReadState } from '../src/main/terminal-output'
import { CastTimeIndex } from '../src/main/cast-time-index'

// A built-in terminal's command_end closes its byte range at the cast size
// when it is ingested. The shell sends it once its output is written to the
// terminal, not once the app has read it: with the shell outbox (#25) it is
// posted within milliseconds of the prompt, and the tail of a large output
// can still be in the pty, held there while the output pump has the pty
// paused. CI saw the range of a 180 KB command end before its last bytes
// (e2e/command-io.spec.ts, "a command crosses cast parts").

// api-server.ts reads the global sidecar location from os.homedir() at module
// scope (same isolation as test/ingest-stamp-doors.test.ts).
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-end-drain-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
afterAll(() => fs.rmSync(FAKE_HOME, { recursive: true, force: true }))

/** A clock the test moves by hand. */
function manualTimers(): OutputTimers & { advance: (ms: number) => void } {
  let now = 1_000
  let queue: { at: number; fn: () => void }[] = []
  return {
    now: () => now,
    set: (fn, ms) => { const t = { at: now + ms, fn }; queue.push(t); return t },
    clear: (h) => { queue = queue.filter((t) => t !== h) },
    advance(ms) {
      const until = now + ms
      for (;;) {
        queue.sort((a, b) => a.at - b.at)
        const next = queue[0]
        if (!next || next.at > until) break
        queue.shift()
        now = next.at
        next.fn()
      }
      now = until
    }
  }
}

describe('whenPaneQuiet', () => {
  const settled = (p: Promise<void>): { done: boolean } => {
    const s = { done: false }
    void p.then(() => { s.done = true })
    return s
  }
  const flush = (): Promise<void> => new Promise((r) => setImmediate(r))

  it('waits until the pane has read nothing for the quiet time', async () => {
    const timers = manualTimers()
    const pane: PaneReadState = { gone: false, paused: false, lastActivity: timers.now() }
    const s = settled(whenPaneQuiet(() => pane, { quietMs: 30, maxMs: 1000, timers }))
    timers.advance(20); await flush()
    expect(s.done).toBe(false)
    pane.lastActivity = timers.now()          // the tail is read now
    timers.advance(25); await flush()
    expect(s.done).toBe(false)
    timers.advance(10); await flush()
    expect(s.done).toBe(true)
  })

  // e2e/terminal-session-rotation.spec.ts on main CI (b785468c): the pane had
  // read nothing since zsh's PROMPT_SP, the relay then copied the command's
  // output to the terminal and the end was posted, and the end was read
  // against the cast before the pane read those bytes. A quiet that began
  // before the end arrived says nothing about what the shell wrote just before
  // posting it: the quiet is counted from the end's arrival.
  it('counts the quiet from the end\'s arrival, however long the pane was quiet before', async () => {
    const timers = manualTimers()
    const pane: PaneReadState = { gone: false, paused: false, lastActivity: timers.now() - 500 }
    const s = settled(whenPaneQuiet(() => pane, { quietMs: 30, maxMs: 1000, timers }))
    await flush()
    expect(s.done).toBe(false)
    timers.advance(5); pane.lastActivity = timers.now()   // the output the end follows is read now
    timers.advance(25); await flush()
    expect(s.done).toBe(false)
    timers.advance(10); await flush()
    expect(s.done).toBe(true)
  })

  it('waits while the pump holds the pty paused, however quiet it is', async () => {
    const timers = manualTimers()
    const pane: PaneReadState = { gone: false, paused: true, lastActivity: timers.now() - 500 }
    const s = settled(whenPaneQuiet(() => pane, { quietMs: 30, maxMs: 1000, timers }))
    timers.advance(200); await flush()
    expect(s.done).toBe(false)
    pane.paused = false
    pane.lastActivity = timers.now()
    timers.advance(35); await flush()
    expect(s.done).toBe(true)
  })

  it('stops waiting at the bound, and at once for a pane that is gone', async () => {
    const timers = manualTimers()
    const busy: PaneReadState = { gone: false, paused: true, lastActivity: timers.now() }
    const bounded = settled(whenPaneQuiet(() => busy, { quietMs: 30, maxMs: 1000, timers }))
    timers.advance(999); await flush()
    expect(bounded.done).toBe(false)
    timers.advance(1); await flush()
    expect(bounded.done).toBe(true)
    const gone = settled(whenPaneQuiet(() => ({ gone: true, paused: true, lastActivity: timers.now() }), { quietMs: 30, maxMs: 1000, timers }))
    await flush()
    expect(gone.done).toBe(true)
  })
})

const sqlite = requires('better-sqlite3')
const listen = requires('listen')
let dbMod: typeof import('../src/core/db/index')
let ingestMod: typeof import('../src/core/ingest')
let ops: typeof import('../src/core/db/operators')
if (sqlite.ok) {
  dbMod = await import('../src/core/db/index')
  ingestMod = await import('../src/core/ingest')
  ops = await import('../src/core/db/operators')
}
const describeApi = sqlite.ok ? listen.describe : sqlite.describe

describeApi('POST /api/events: a command_end is read against the cast once its pane has caught up', () => {
  const ENG = 'eng-drain'
  let api: typeof import('../src/core/api-server')
  let dir = ''
  let keys = ''
  let base = ''
  let token = ''
  const prevKeys = process.env.REDLOG_KEYS_DIR
  // The pane's cast, growing as the test says, answering like getCastPosition.
  let size = 0
  let index: CastTimeIndex
  const write = (bytes: number): void => { const at = Date.now(); index.record(at, size, size + bytes); size += bytes }
  // What the pane still holds unread when the end is posted, and whether the
  // stand-in for terminal-manager reads it while the route waits.
  let unread = 0
  let drains = 0
  // Something else that happens while the route waits (a project switch).
  let duringDrain: (() => void) | null = null
  let opId = ''

  beforeAll(async () => {
    api = await import('../src/core/api-server')
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-end-drain-'))
    keys = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-end-drain-keys-'))
    process.env.REDLOG_KEYS_DIR = keys
    dbMod.initDB(dir)
    dbMod.bindDBEngagement(ENG)
    opId = ops.ensurePrimaryOperator('op-drain', 'Drain', ops.generateToken()).id
    api.configureApi({ engagementId: ENG, operatorId: opId, operatorName: 'Drain' })
    const port = await api.startApiServer(0)
    api.onApiProjectOpen()
    base = `http://127.0.0.1:${port}`
    token = api.getApiToken()
  })
  afterAll(async () => {
    ingestMod._resetIngest()
    api.stopApiServer()
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    dbMod.closeDB()
    for (const d of [dir, keys]) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
  })
  beforeEach(() => {
    size = 100
    index = new CastTimeIndex(0, size)
    unread = 0
    drains = 0
    duringDrain = null
  })

  const configure = (drained: boolean): void => ingestMod.configureIngest({
    castProbe: (_id, at) => {
      if (!at) return { castPath: '/cast/T.cast', offset: size, truncated: false }
      const offset = index.offsetAt(at.ms, at.edge)
      return offset === null ? null : { castPath: '/cast/T.cast', offset, truncated: false }
    },
    terminalLifecycle: {
      prepare: () => true,
      recorded: () => undefined,
      ...(drained ? {
        // terminal-manager's answer, made deterministic: only an end or a
        // boundary waits (RECORDED_EFFECT's `stop`); the pty delivers what it
        // held a moment later, and the pane is then quiet.
        drained: async (data: Record<string, unknown>) => {
          if (data.subtype !== 'command_end' && data.subtype !== 'command_boundary') return
          drains += 1
          await new Promise((r) => setTimeout(r, 5))
          if (unread) { write(unread); unread = 0 }
          duringDrain?.()
        }
      } : {})
    }
  })

  // Each case its own pane: ingest keeps where a pane's last range ended.
  const post = async (data: Record<string, unknown>, terminalId = 'T'): Promise<Record<string, unknown>> => {
    const res = await fetch(`${base}/api/events`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_type: 'shell', data: { source: 'builtin-terminal', terminalId, ...data } })
    })
    expect(res.ok, String(res.status)).toBe(true)
    return await res.json() as Record<string, unknown>
  }
  const rowCount = (): number => (dbMod.getDB().prepare(
    'SELECT (SELECT COUNT(*) FROM events) + (SELECT COUNT(*) FROM events_logged) AS n').get() as { n: number }).n
  /** The stored command_end of a command, read from the record. */
  const ioOf = (commandId: string): { off: number; len: number } => {
    const rows = dbMod.getDB().prepare(`SELECT data FROM (SELECT data, subtype FROM events UNION ALL SELECT data, subtype FROM events_logged)
      WHERE subtype = 'command_end'`).all() as { data: string }[]
    const end = rows.map((r) => JSON.parse(r.data) as { command_id?: string; io?: { off: number; len: number } })
      .find((d) => d.command_id === commandId)
    expect(end?.io, JSON.stringify(rows.map((r) => r.data.slice(0, 200)))).toBeTruthy()
    return end!.io!
  }
  const run = async (n: number): Promise<{ off: number; len: number }> => {
    const cmd = `python3 -c big-${n}`
    await post({ subtype: 'command_start', command: cmd, command_id: `c${n}`, source_timestamp: Date.now() }, `T${n}`)
    write(64 * 1024)                // read by the pane before the end is posted
    unread = 4 * 1024               // still in the pty: the tail, with its last line
    await post({ subtype: 'command_end', command: cmd, command_id: `c${n}`, exit_code: 0, source_timestamp: Date.now() }, `T${n}`)
    return ioOf(`c${n}`)
  }

  it('takes in the tail the pane read while the end waited', async () => {
    configure(true)
    const io = await run(1)
    expect(drains).toBe(1)
    expect(io.off).toBe(100)
    expect(io.len).toBe(68 * 1024)
  })

  it('cut the tail off without the wait, as CI saw', async () => {
    configure(false)
    const io = await run(2)
    expect(io.len).toBe(64 * 1024)
  })

  it('does not wait for an end that is already late: its time places it, not the cast size', async () => {
    configure(true)
    const at = Date.now() - 60_000
    await post({ subtype: 'command_start', command: 'id', command_id: 'c4', source_timestamp: at - 100 }, 'T4')
    await post({ subtype: 'command_end', command: 'id', command_id: 'c4', exit_code: 0, source_timestamp: at }, 'T4')
    expect(drains).toBe(0)
  })

  it('waits well under the shortest deadline a sender gives a POST of an end', () => {
    // A wait as long as the client's deadline makes it spool a row the server
    // still commits, and the replay lands outside the dedup window. Every
    // deadline a sender of a shell end gives its POST, read from the source,
    // so lowering any of them fails here:
    const hooks = path.join(__dirname, '..', 'hooks')
    const common = fs.readFileSync(path.join(hooks, 'shell-common.sh'), 'utf8')
    const relay = fs.readFileSync(path.join(hooks, 'redlog-relay.py'), 'utf8')
    // - the deadline each caller of `_redlog_post <port> <token> <s>` passes;
    const passed = [...common.matchAll(/_redlog_post "\$port" "\$token" (\d+)/g)].map((m) => Number(m[1]))
    // - the one `_redlog_post` uses when a caller passes none (`${3:-2}`);
    const fallback = [...common.matchAll(/--max-time "\$\{3:-(\d+)\}"/g)].map((m) => Number(m[1]))
    // - the outbox sender's connection timeout (class OutboxSender).
    const sender = relay.slice(relay.indexOf('class OutboxSender'))
    const outbox = [...sender.matchAll(/HTTPConnection\(.*?timeout=(\d+(?:\.\d+)?)\)/g)].map((m) => Number(m[1]))
    expect(passed.length, 'no _redlog_post deadline found').toBeGreaterThan(0)
    expect(fallback.length, 'no _redlog_post default found').toBeGreaterThan(0)
    expect(outbox.length, 'no outbox sender timeout found').toBeGreaterThan(0)
    const shortest = Math.min(...passed, ...fallback, ...outbox) * 1000
    expect(TERMINAL_END_DRAIN_MAX_MS * 2).toBeLessThanOrEqual(shortest)
  })

  // Last: it moves the API to another project.
  it('refuses an end whose project changed while it waited, and stores nothing', async () => {
    configure(true)
    await post({ subtype: 'command_start', command: 'hostname -5', command_id: 'c5', source_timestamp: Date.now() }, 'T5')
    const before = rowCount()
    // What a project switch does here: the database and the API move to the other project.
    duringDrain = () => {
      dbMod.bindDBEngagement('eng-OTHER')
      api.configureApi({ engagementId: 'eng-OTHER', operatorId: opId, operatorName: 'Drain' })
    }
    const res = await fetch(`${base}/api/events`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_type: 'shell', data: { source: 'builtin-terminal', terminalId: 'T5', subtype: 'command_end',
        command: 'hostname -5', command_id: 'c5', exit_code: 0, source_timestamp: Date.now() } })
    })
    expect(drains).toBe(1)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toMatch(/engagement changed/)
    expect(rowCount()).toBe(before)
  })
})
