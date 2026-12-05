import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { operatorPiiReplacements } from '../src/core/operator-pii'

// The operator-PII scrub is pure given explicit identifiers — test it without a
// DB so it's deterministic regardless of the machine the suite runs on.
describe('ndjson-export — operator PII scrub', () => {
  const apply = (line: string, ids: { home?: string; user?: string; host?: string }): string => {
    let out = line
    for (const [re, rep] of operatorPiiReplacements(ids)) out = out.replace(re, rep)
    return out
  }

  it('replaces home path, hostname, and username', () => {
    const line = JSON.stringify({ cmd: 'cat /Users/alice/eng/creds', host: 'alice-mbp', who: 'alice' })
    const scrubbed = apply(line, { home: '/Users/alice', user: 'alice', host: 'alice-mbp' })
    expect(scrubbed).toContain('<home>/eng/creds')
    expect(scrubbed).toContain('<host>')
    expect(scrubbed).not.toContain('/Users/alice')
    expect(scrubbed).not.toContain('alice-mbp')
  })

  it('guards the username with word boundaries + length floor', () => {
    // a 2-char user is not scrubbed (too collision-prone); a normal one is
    expect(apply('malice and alice', { user: 'al' })).toBe('malice and alice')
    expect(apply('alice ran', { user: 'alice' })).toBe('<user> ran')
    expect(apply('malicious', { user: 'ali' })).toBe('malicious') // no word boundary → untouched
  })

  it('handles Windows backslash home paths as they appear inside JSON', () => {
    const jsonLine = JSON.stringify({ p: 'C:\\Users\\bob\\loot' })
    const scrubbed = apply(jsonLine, { home: 'C:\\Users\\bob' })
    expect(scrubbed).toContain('<home>')
    expect(scrubbed).not.toContain('Users\\\\bob')
  })
})

// Structural test against a real DB — one line per event, ISO @timestamp,
// chain columns preserved.
let initDB: typeof import('../src/core/db/index').initDB
let bindDBEngagement: typeof import('../src/core/db/index').bindDBEngagement
let closeDB: typeof import('../src/core/db/index').closeDB
let events: typeof import('../src/core/db/events')
let ops: typeof import('../src/core/db/operators')
let ndjson: typeof import('../src/core/ndjson-export')
let dbIndex: typeof import('../src/core/db/index')
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const dbMod =await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ops = await import('../src/core/db/operators')
  ndjson = await import('../src/core/ndjson-export')
  dbIndex = dbMod
  initDB = dbMod.initDB; bindDBEngagement = dbMod.bindDBEngagement; closeDB = dbMod.closeDB
  dbAvailable = true
}
const describeDB = dbAvailable ? describe : describe.skip

describeDB('ndjson-export — eventsToNdjson', () => {
  let tmpDir: string
  let operatorId: string
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-ndjson-'))
    initDB(tmpDir); bindDBEngagement('eng-test')
    operatorId = ops.ensurePrimaryOperator('ndjson-op', 'NDJSON Op', 'tok-' + Math.random()).id
  })
  afterEach(() => { closeDB(); fs.rmSync(tmpDir, { recursive: true, force: true }) })

  it('emits one parseable JSON line per event with an ISO @timestamp', () => {
    events.insertEvent('shell', { subtype: 'command_start', command: 'ls' }, { operatorId })
    events.insertEvent('dns', { subtype: 'dns_query', query_name: 'x.test' }, { operatorId })
    const all = events.queryEvents({ limit: 100 })
    const out = ndjson.eventsToNdjson(all)
    const lines = out.trimEnd().split('\n')
    expect(lines).toHaveLength(all.length)
    for (const l of lines) {
      const obj = JSON.parse(l)
      expect(obj['@timestamp']).toBe(new Date(obj.timestamp).toISOString())
      expect(typeof obj.id).toBe('string')
    }
    // A chained row keeps its hash so integrity survives ingestion.
    const chained = JSON.parse(lines.find((l) => JSON.parse(l).agentType === 'shell')!)
    expect(typeof chained.hash).toBe('string')
  })

  // What leaves, and which masks apply, is decided by `deliver` before the rows
  // reach this serialiser (Spec 077 T016). It writes the rows it is given: it
  // neither swaps a sanitized value in nor masks an out-of-scope row of its own.
  it('writes the rows it is given as they are, without masking them itself', () => {
    const secret = events.insertEvent('shell', { subtype: 'command_end', command: 'cat k', stdout: 'plain-secret-text' }, { operatorId })!
    const other = events.insertEvent('scanner', { subtype: 'http_request_start', url: 'https://other.test/', request_body: 'payload' }, { operatorId, targetId: 'other.test' })!
    dbIndex.getDB().prepare(
      `INSERT INTO sanitized_events (source_event_id, field, sanitized_value, replacement_sha256, created_at, sanitized_event_id)
       VALUES (?, 'stdout', '[redacted]', 'x', 1, ?)`
    ).run(secret.id, other.id)
    const all = events.queryEvents({ limit: -1 })
    const out = ndjson.eventsToNdjson(all)
    const byId = new Map(out.trimEnd().split('\n').map((l) => [JSON.parse(l).id as string, JSON.parse(l)]))
    expect(byId.get(secret.id).data.stdout).toBe('plain-secret-text')
    expect(byId.get(other.id).data.request_body).toBe('payload')
  })

  it('scrubs the operator identity from each line when asked', () => {
    const home = os.homedir()
    const row = events.insertEvent('shell', { subtype: 'command_start', command: `cat ${home}/notes` }, { operatorId })
    const all = events.queryEvents({ limit: 100 })
    // Read the parsed value: a serialised line escapes a Windows path's backslashes.
    const commandOf = (text: string): string => {
      const line = text.trimEnd().split('\n').map((l) => JSON.parse(l) as { id: string; data: { command: string } }).find((e) => e.id === row.id)
      return line!.data.command
    }
    expect(commandOf(ndjson.eventsToNdjson(all))).toContain(home)
    const scrubbed = commandOf(ndjson.eventsToNdjson(all, { scrubOperatorPii: true }))
    expect(scrubbed).not.toContain(home)
    expect(scrubbed).toContain('<home>')
  })

  it('empty input yields an empty string (no stray newline)', () => {
    expect(ndjson.eventsToNdjson([])).toBe('')
  })
})
