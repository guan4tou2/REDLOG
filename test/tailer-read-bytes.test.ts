import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'

// How many bytes the JSONL tailer reads, per file, across the lifecycle of a
// large transcript: first open, reopen, append, close mid-turn, /compact
// rewriting the file, truncation and an inode change. A tailer that rereads a
// transcript, or its sidecar copy, from byte 0 on any of these is the defect
// this file exists to catch. REDLOG_TAILER_BIG_MB raises the size (200 for the
// measurement in the PR); the default keeps the suite fast.

const reads = vi.hoisted(() => ({ byPath: new Map<string, number>(), fdPath: new Map<number, string>(), failHead: false as boolean | 'short', failOpen: false, failCheckpoint: false, failBody: false, bodyAttempts: 0, beforeOpen: null as null | (() => void) }))

vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>()
  const note = (p: unknown, n: number): void => {
    const key = String(p)
    reads.byPath.set(key, (reads.byPath.get(key) ?? 0) + n)
  }
  const openSync = ((p: string, ...rest: unknown[]) => {
    if (reads.beforeOpen && String(p).endsWith('.jsonl') && rest[0] === 'r') { const swap = reads.beforeOpen; reads.beforeOpen = null; swap() }
    if (reads.failOpen && String(p).endsWith('.jsonl') && rest[0] === 'r') throw Object.assign(new Error('EBUSY: resource busy or locked, open'), { code: 'EBUSY' })
    const fd = (real.openSync as (...a: unknown[]) => number)(p, ...rest)
    reads.fdPath.set(fd, String(p))
    return fd
  }) as typeof real.openSync
  const readSync = ((fd: number, ...rest: unknown[]) => {
    // Only the tailer's body read: into offset 0 of its buffer, from past the
    // start, more than the one byte the pause-boundary check reads.
    if (reads.fdPath.get(fd)?.endsWith('.jsonl') && rest[1] === 0 && Number(rest[3]) > 0 && Number(rest[2]) > 1) {
      if (reads.failBody) { reads.bodyAttempts++; throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }) }
    }
    // Only the tailer's head probe: at most 4096 bytes, from byte 0.
    // A head read cut short stays short: nothing more comes for the rest of it.
    if (reads.failHead === 'short' && reads.fdPath.get(fd)?.endsWith('.jsonl') && Number(rest[3]) > 0 && Number(rest[3]) < 4096) return 0
    const failing = reads.failHead && reads.fdPath.get(fd)?.endsWith('.jsonl') && Number(rest[2]) <= 4096 && rest[3] === 0
    if (failing && reads.failHead === 'short') rest[2] = Math.min(Number(rest[2]), 100)
    else if (failing) {
      throw Object.assign(new Error('EBUSY: resource busy or locked, read'), { code: 'EBUSY' })
    }
    const n = (real.readSync as (...a: unknown[]) => number)(fd, ...rest)
    note(reads.fdPath.get(fd) ?? `fd:${fd}`, n)
    return n
  }) as typeof real.readSync
  const readFileSync = ((p: unknown, ...rest: unknown[]) => {
    const out = (real.readFileSync as (...a: unknown[]) => string | Buffer)(p, ...rest)
    if (typeof p === 'string' && !p.endsWith('.json')) note(p, typeof out === 'string' ? Buffer.byteLength(out) : out.length)
    return out
  }) as typeof real.readFileSync
  const writeFileSync = ((p: unknown, ...rest: unknown[]) => {
    if (reads.failCheckpoint && String(p).endsWith('.offset.json.tmp')) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    return (real.writeFileSync as (...a: unknown[]) => void)(p, ...rest)
  }) as typeof real.writeFileSync
  const mod = { ...real, openSync, readSync, readFileSync, writeFileSync }
  return { ...mod, default: mod }
})

const fs = await import('fs')
const host = await import('../src/main/services/tailer-host')
const events = await import('../src/core/db/events')
const db = await import('../src/core/db/index')
const { createOperator, generateToken } = await import('../src/core/db/operators')
const { claudeCodeAdapter } = await import('../optional-plugins/claude-code/adapter')
const { eventBus } = await import('../src/core/event-bus')
const { getCaptureError } = await import('../src/core/capture-health')
const crypto = await import('crypto')

const MB = 1024 * 1024
const BIG = Number(process.env.REDLOG_TAILER_BIG_MB ?? 24) * MB
const OP = 'operator-1'
const SID = 'aaaaaaaa-bbbb-cccc-dddd-00000000big1'
let scratch: string
let source: string

const START = { enabled: true, identity: { projectId: 'p1', engagementId: 'e1', operatorId: OP }, idleFlushMs: 60_000, previewChars: 200 }

const user = (uuid: string, text: string): string => JSON.stringify({
  type: 'user', uuid, parentUuid: null, cwd: '/tmp/big',
  message: { role: 'user', content: [{ type: 'text', text }] }
}) + '\n'

/** `bytes` of transcript in ~1 MiB lines the adapter reads and ignores. */
function bulk(bytes: number, tag: string): Buffer {
  const pad = 'x'.repeat(MB - 128)
  const lines: string[] = []
  let total = 0
  for (let i = 0; total < bytes; i++) {
    const line = JSON.stringify({ type: 'summary', uuid: `${tag}-${i}`, summary: pad }) + '\n'
    lines.push(line); total += line.length
  }
  return Buffer.from(lines.join(''))
}

const sidecar = (): string => host._sessionsForTest().get(`claude-code:${SID}`)!.sidecarPath
const readOf = (p: string): number => reads.byPath.get(p) ?? 0
const measure = (label: string, fn: () => void): { source: number; sidecar: number } => {
  const side = sidecar()
  reads.byPath.clear()
  fn()
  const out = { source: readOf(source), sidecar: readOf(side) }
  console.log(`[read-bytes] ${Math.round(BIG / MB)} MiB ${label}: source ${out.source} B, sidecar ${out.sidecar} B`)
  return out
}
/** Registering reads the head of the transcript for its cwd: one 64 KiB block here. */
const CWD_PROBE = 64 * 1024
const messages = (): string[] => events.queryEvents({ agentType: 'agent', limit: 1000 })
  .filter((e) => e.data.subtype === 'user_message').map((e) => String(e.data.full ?? e.data.preview))
/** The tailer reads 10 MiB a pass and schedules the next; run them now. */
const settle = (): void => {
  for (let i = 0; i < 1000; i++) {
    const s = host._sessionsForTest().get(`claude-code:${SID}`)
    if (!s || s.sourceOffset >= fs.statSync(source).size) return
    host.catchUpSession('claude-code', SID)
  }
}
const reopen = (): void => { host.stopHost(); host.configureHost(START); host.registerSession('claude-code', source); settle() }

beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tailer-bytes-'))
  db.initDB(scratch)
  createOperator({ id: OP, name: 'Operator 1', token: generateToken() })
  const dir = path.join(scratch, 'claude-projects', '-tmp-big')
  fs.mkdirSync(dir, { recursive: true })
  source = path.join(dir, `${SID}.jsonl`)
  claudeCodeAdapter.transcriptGlob = path.join(scratch, 'claude-projects', '**', '*.jsonl')
  host.registerAdapter(claudeCodeAdapter)
  host.configureHost(START)
  fs.writeFileSync(source, Buffer.concat([Buffer.from(user('u0', 'opening')), bulk(BIG, 'a'), Buffer.from(user('u1', 'before'))]))
  host.registerSession('claude-code', source)
  settle()
})

afterEach(() => {
  reads.failHead = false
  reads.failOpen = false
  reads.failCheckpoint = false
  reads.failBody = false
  reads.bodyAttempts = 0
  reads.beforeOpen = null
  vi.useRealTimers()
  if (eventBus.paused) eventBus.resume()
  host.stopHost()
  try { db.closeDB() } catch { /* ignore */ }
  fs.rmSync(scratch, { recursive: true, force: true })
})

describe(`a ${Math.round(BIG / MB)} MiB transcript`, () => {
  it('is read once on first open, and not again on reopen', () => {
    expect(fs.statSync(sidecar()).size).toBe(fs.statSync(source).size)
    const r = measure('reopen', reopen)
    expect(r.source).toBeLessThanOrEqual(CWD_PROBE)
    expect(r.sidecar).toBe(0)
  })

  it('reads only the appended bytes after a reopen', () => {
    reopen()
    const line = user('u2', 'after')
    fs.appendFileSync(source, line)
    const r = measure('append after reopen', () => host.catchUpSession('claude-code', SID))
    expect(r.source).toBe(Buffer.byteLength(line))
    expect(r.sidecar).toBe(0)
    expect(messages().sort()).toEqual(['after', 'before', 'opening'])
  })

  it('keeps a half-written line across close, and writes it once', () => {
    const line = user('u2', 'split across close')
    fs.appendFileSync(source, line.slice(0, 40))
    host.catchUpSession('claude-code', SID)
    const r = measure('close mid-line, reopen', () => {
      host.stopHost()
      fs.appendFileSync(source, line.slice(40))
      host.configureHost(START)
      host.registerSession('claude-code', source)
      settle()
    })
    expect(r.source - CWD_PROBE).toBe(Buffer.byteLength(line))
    expect(r.sidecar).toBe(0)
    reopen()
    expect(messages().sort()).toEqual(['before', 'opening', 'split across close'])
    expect(fs.statSync(sidecar()).size).toBe(fs.statSync(source).size)
  })

  it('reads the rewritten file, not the old sidecar, when /compact rewrites it smaller', () => {
    const compacted = user('c1', 'summary after compact')
    const before = fs.statSync(source).size
    const r = measure('/compact rewrite, smaller', () => {
      fs.writeFileSync(source, compacted)
      host.catchUpSession('claude-code', SID)
      settle()
    })
    // The new file, and its head once more to know it next time.
    expect(r.source).toBe(2 * Buffer.byteLength(compacted))
    expect(r.sidecar).toBe(0)
    expect(messages().sort()).toEqual(['before', 'opening', 'summary after compact'])
    const reset = events.queryEvents({ agentType: 'agent', limit: 1000 }).find((e) => e.data.subtype === 'transcript_compacted')
    expect(reset?.data.old_sidecar_bytes).toBe(before)
  })

  it('treats a replaced file (new inode) as a reset even when it is not smaller', () => {
    const replacement = Buffer.concat([Buffer.from(user('u0', 'opening')), bulk(BIG, 'b'), Buffer.from(user('r1', 'replaced'))])
    const tmp = source + '.tmp'
    fs.writeFileSync(tmp, replacement)
    const r = measure('replaced (new inode), larger', () => {
      fs.renameSync(tmp, source)
      host.catchUpSession('claude-code', SID)
      settle()
    })
    // The new file is read from 0; the turn both files hold is written once.
    expect(messages().sort()).toEqual(['before', 'opening', 'replaced'])
    // From 0, once. A pass reads 10 MiB and stops at its last newline, so the
    // line it cut is read again by the next pass: at most one line a pass.
    expect(r.source).toBeGreaterThanOrEqual(replacement.length)
    expect(r.source).toBeLessThan(replacement.length + Math.ceil(replacement.length / (10 * MB)) * MB)
    const reset = events.queryEvents({ agentType: 'agent', limit: 1000 }).find((e) => e.data.subtype === 'transcript_compacted')
    expect(reset?.data.source_replaced).toBe(true)
    expect(r.sidecar).toBe(0)
  })

  it('carries on from its offset when only the file id changed (a 9P share)', () => {
    const line = user('u4', 'same file, new id')
    fs.writeFileSync(source + '.tmp', Buffer.concat([fs.readFileSync(source), Buffer.from(line)]))
    fs.renameSync(source + '.tmp', source)
    const r = measure('same content, new inode', () => { host.catchUpSession('claude-code', SID); settle() })
    expect(r.source).toBe(4096 + Buffer.byteLength(line))
    expect(events.queryEvents({ agentType: 'agent', limit: 1000 }).some((e) => e.data.subtype === 'transcript_compacted')).toBe(false)
    expect(messages().sort()).toEqual(['before', 'opening', 'same file, new id'])
  })
})

describe('when the head of the transcript cannot be read', () => {
  const session = (): { sourceId?: string; sourceOffset: number } => host._sessionsForTest().get(`claude-code:${SID}`)!
  const resets = (): Array<Record<string, unknown>> => events.queryEvents({ agentType: 'agent', limit: 1000 })
    .filter((e) => e.data.subtype === 'transcript_compacted').map((e) => e.data)
  const gaps = (): Array<Record<string, unknown>> => events.queryEvents({ agentType: 'system', limit: 1000 })
    .filter((e) => e.data.subtype === 'capture_gap').map((e) => e.data)
  /** Put `bytes` at the source path under a new file id. */
  const swap = (bytes: Buffer): void => {
    fs.writeFileSync(source + '.tmp', bytes)
    fs.renameSync(source + '.tmp', source)
  }

  it('does not decide on a new file id, and carries on once the head is readable', () => {
    const { sourceId, sourceOffset } = session()
    const sidecarBytes = fs.statSync(sidecar()).size
    const line = user('u5', 'after the failed head read')
    swap(Buffer.concat([fs.readFileSync(source), Buffer.from(line)]))
    reads.failHead = true
    const r = measure('new inode, head unreadable, twice', () => {
      host.catchUpSession('claude-code', SID)
      host.catchUpSession('claude-code', SID)
    })
    expect(resets()).toEqual([])
    expect(r.source).toBe(0)
    expect(session()).toMatchObject({ sourceId, sourceOffset })
    expect(fs.statSync(sidecar()).size).toBe(sidecarBytes)

    reads.failHead = false
    const next = measure('new inode, head readable again', () => host.catchUpSession('claude-code', SID))
    expect(next.source).toBe(4096 + Buffer.byteLength(line))
    expect(resets()).toEqual([])
    expect(messages().sort()).toEqual(['after the failed head read', 'before', 'opening'])
  })

  it('does not take a head read that came back short for a different one', () => {
    swap(fs.readFileSync(source))
    reads.failHead = 'short'
    host.catchUpSession('claude-code', SID)
    expect(resets()).toEqual([])
    reads.failHead = false
    host.catchUpSession('claude-code', SID)
    expect(resets()).toEqual([])
  })

  it('keeps the head it has when a longer one cannot be read', () => {
    fs.writeFileSync(source, user('s0', 'short file'))
    host.catchUpSession('claude-code', SID)
    fs.appendFileSync(source, user('s1', 'grown'))
    reads.failHead = true
    host.catchUpSession('claude-code', SID)
    reads.failHead = false
    swap(Buffer.concat([Buffer.from(user('s2', 'new start')), bulk(2 * MB, 's')]))
    host.catchUpSession('claude-code', SID)
    settle()
    expect(resets()).toHaveLength(2)
    expect(messages().sort()).toEqual(['before', 'grown', 'new start', 'opening', 'short file'])
  })

  it('still finds a replaced file on the pass that can read its head', () => {
    swap(Buffer.concat([Buffer.from(user('r0', 'replaced head')), bulk(BIG, 'b'), Buffer.from(user('r1', 'replaced tail'))]))
    reads.failHead = true
    host.catchUpSession('claude-code', SID)
    expect(resets()).toEqual([])
    reads.failHead = false
    host.catchUpSession('claude-code', SID)
    settle()
    expect(resets()).toHaveLength(1)
    expect(resets()[0].source_replaced).toBe(true)
    expect(messages().sort()).toEqual(['before', 'opening', 'replaced head', 'replaced tail'])
  })

  it('still resets on a smaller file, once, however often its id changes after', () => {
    const smaller = Buffer.concat([Buffer.from(user('t0', 'truncated')), bulk(2 * MB, 't')])
    swap(smaller)
    reads.failHead = true
    host.catchUpSession('claude-code', SID)
    settle()
    expect(resets()).toHaveLength(1)
    expect(messages().sort()).toEqual(['before', 'opening', 'truncated'])
    for (let i = 0; i < 2; i++) { swap(smaller); host.catchUpSession('claude-code', SID); settle() }
    // Still reading once it can, not failing every pass.
    reads.failHead = false
    swap(Buffer.concat([smaller, Buffer.from(user('t1', 'after truncation'))]))
    host.catchUpSession('claude-code', SID)
    expect(messages()).toContain('after truncation')
    swap(fs.readFileSync(source))
    host.catchUpSession('claude-code', SID)
    expect(resets()).toHaveLength(1)
  })

  it('does not store a short head as the whole one', () => {
    fs.writeFileSync(source, Buffer.concat([Buffer.from(user('h0', 'first')), bulk(2 * MB, 'h')]))
    reads.failHead = 'short'
    host.catchUpSession('claude-code', SID)
    reads.failHead = false
    // The same first 100 bytes, and different ones after them.
    swap(Buffer.concat([Buffer.from(user('h0', 'first').slice(0, -1) + ' \n' + user('h1', 'other start')), bulk(3 * MB, 'i')]))
    host.catchUpSession('claude-code', SID)
    // 100 matching bytes are not a match: it cannot be verified, and says so.
    expect(gaps().filter((g) => g.reason === 'source-unverified')).toHaveLength(1)
  })

  it('keeps trying past the retry limit, with the error live, and reads the last turn', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    swap(Buffer.concat([fs.readFileSync(source), Buffer.from(user('z', 'last words'))]))
    reads.failHead = true
    host.catchUpSession('claude-code', SID)
    vi.advanceTimersByTime(20 * 60_000)
    expect(getCaptureError('agent-claude-code')?.message).toMatch(/could not be read/)
    reads.failHead = false
    vi.advanceTimersByTime(16_000)
    expect(messages()).toContain('last words')
    expect(getCaptureError('agent-claude-code')).toBeUndefined()
    expect(gaps()).toEqual([])
  })

  it('keeps trying a transcript that opens but cannot be read, with the error live, and Pause names it unreadable', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const unread = user('e0', 'written before the read failed')
    fs.appendFileSync(source, unread)
    reads.failBody = true
    host.catchUpSession('claude-code', SID)
    // Past the five backed-off retries a pass that is merely failing gets.
    vi.advanceTimersByTime(20 * 60_000)
    expect(reads.bodyAttempts).toBeGreaterThan(6)
    const attempts = reads.bodyAttempts
    vi.advanceTimersByTime(5 * 60_000)
    expect(reads.bodyAttempts).toBeGreaterThan(attempts)
    expect(getCaptureError('agent-claude-code')?.message).toMatch(/EIO/)
    eventBus.pause()
    reads.failBody = false
    eventBus.resume()
    fs.appendFileSync(source, user('e1', 'after resume'))
    host.catchUpSession('claude-code', SID)
    expect(messages()).toContain('after resume')
    expect(gaps().find((g) => g.reason === 'source-unreadable')).toMatchObject({ agent: 'claude-code', skipped_bytes: Buffer.byteLength(unread) })
    expect(getCaptureError('agent-claude-code')).toBeUndefined()
  })

  it('names the unreadable source, not Pause, for turns dropped by a Pause in between', () => {
    const unread = user('q0', 'written before pause')
    swap(Buffer.concat([fs.readFileSync(source), Buffer.from(unread)]))
    reads.failHead = true
    host.catchUpSession('claude-code', SID)
    eventBus.pause()
    const paused = user('q1', 'paused secret')
    fs.appendFileSync(source, paused)
    host.catchUpSession('claude-code', SID)
    reads.failHead = false
    eventBus.resume()
    fs.appendFileSync(source, user('q2', 'after resume'))
    host.catchUpSession('claude-code', SID)
    expect(messages()).toContain('after resume')
    expect(messages()).not.toContain('paused secret')
    const rows = gaps()
    expect(rows).toHaveLength(2)
    expect(rows.find((g) => g.reason === 'source-unreadable')).toMatchObject({ agent: 'claude-code', skipped_bytes: Buffer.byteLength(unread) })
    expect(rows.find((g) => g.reason === undefined)).toMatchObject({ skipped_bytes: Buffer.byteLength(paused) })
  })

  it('keeps the turns after Resume when the file could not be opened across the Pause', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const unread = user('o0', 'written before pause')
    fs.appendFileSync(source, unread)
    reads.failOpen = true
    host.catchUpSession('claude-code', SID)
    eventBus.pause()
    const paused = user('o1', 'paused secret')
    // Paused in the middle of a line: its rest arrives after Resume.
    fs.appendFileSync(source, paused.slice(0, 60))
    eventBus.resume()
    fs.appendFileSync(source, paused.slice(60) + user('o2', 'after resume'))
    host.catchUpSession('claude-code', SID)
    vi.advanceTimersByTime(5 * 60_000)
    reads.failOpen = false
    vi.advanceTimersByTime(16_000)
    expect(messages().sort()).toEqual(['after resume', 'before', 'opening'])
    expect(fs.readFileSync(sidecar()).includes('paused secret')).toBe(false)
    expect(gaps().find((g) => g.reason === 'source-unreadable')).toMatchObject({ skipped_bytes: Buffer.byteLength(unread) })
    expect(gaps().find((g) => g.reason === undefined)).toMatchObject({ skipped_bytes: 60 })
  })

  it('counts dropped bytes once when the checkpoint at Pause fails', () => {
    const unread = user('k0', 'written before pause')
    swap(Buffer.concat([fs.readFileSync(source), Buffer.from(unread)]))
    reads.failHead = true
    host.catchUpSession('claude-code', SID)
    // The boundary itself is saved; only this session's checkpoint fails.
    reads.failCheckpoint = true
    eventBus.pause()
    reads.failCheckpoint = false
    reads.failHead = false
    host.catchUpSession('claude-code', SID)
    eventBus.resume()
    fs.appendFileSync(source, user('k1', 'after resume'))
    host.catchUpSession('claude-code', SID)
    expect(gaps()).toMatchObject([{ reason: 'source-unreadable', skipped_bytes: Buffer.byteLength(unread) }])
  })

  it('leaves a gap when a Pause drops a smaller file it never read', () => {
    swap(Buffer.concat([fs.readFileSync(source), Buffer.from(user('m0', 'x'))]))
    reads.failHead = true
    host.catchUpSession('claude-code', SID)
    swap(Buffer.from(user('m1', 'never read')))
    eventBus.pause()
    reads.failHead = false
    eventBus.resume()
    fs.appendFileSync(source, user('m2', 'after resume'))
    host.catchUpSession('claude-code', SID)
    expect(messages()).toContain('after resume')
    expect(gaps().filter((g) => g.reason === 'source-unreadable')).toHaveLength(1)
  })

  it('says so when it reads on in a file it could not verify', () => {
    eventBus.pause()
    reads.failHead = true
    fs.appendFileSync(source, user('w0', 'paused'))
    host.catchUpSession('claude-code', SID)
    eventBus.resume()
    reads.failHead = false
    const offset = session().sourceOffset
    swap(Buffer.concat([Buffer.from(user('w1', 'skipped start')), bulk(BIG + MB, 'w'), Buffer.from(user('w2', 'new tail'))]))
    host.catchUpSession('claude-code', SID)
    settle()
    expect(messages()).toContain('new tail')
    expect(gaps().filter((g) => g.reason === 'source-unverified')).toMatchObject([{ agent: 'claude-code', unverified_bytes: offset }])
  })

  it('reads one file per pass when the path is swapped between stat and open', () => {
    fs.appendFileSync(source, user('v0', 'never seen'))
    const other = Buffer.concat([Buffer.from(user('v1', 'swapped in')), bulk(BIG + MB, 'v')])
    reads.beforeOpen = () => swap(other)
    host.catchUpSession('claude-code', SID)
    expect(resets()).toHaveLength(1)
    settle()
    expect(messages()).toContain('swapped in')
    expect(resets()).toHaveLength(1)
  })

  it('does not read what was written during Pause when the id changes after Resume', () => {
    eventBus.pause()
    const paused = Buffer.concat([fs.readFileSync(source), Buffer.from(user('p0', 'paused secret'))])
    swap(paused)
    reads.failHead = true
    host.catchUpSession('claude-code', SID)
    eventBus.resume()
    reads.failHead = false
    swap(Buffer.concat([paused, Buffer.from(user('p1', 'after resume'))]))
    host.catchUpSession('claude-code', SID)
    settle()
    expect(messages().sort()).toEqual(['after resume', 'before', 'opening'])
    expect(fs.readFileSync(sidecar()).includes('paused secret')).toBe(false)
  })
})

describe('across a reopen', () => {
  it('snapshots the same digest a full read of the sidecar gives', () => {
    reopen()
    fs.appendFileSync(source, user('u3', 'hashed'))
    host.catchUpSession('claude-code', SID)
    const side = sidecar()
    host.stopHost()
    const snap = events.queryEvents({ agentType: 'agent', limit: 1000 })
      .filter((e) => e.data.subtype === 'transcript_snapshot')
      .sort((a, b) => Number(b.data.cumulative_bytes) - Number(a.data.cumulative_bytes))[0]
    const bytes = fs.readFileSync(side)
    expect(snap.data.cumulative_bytes).toBe(bytes.length)
    expect(snap.data.cumulative_sha256).toBe(crypto.createHash('sha256').update(bytes).digest('hex'))
  })

  it('does not read a file replaced during Pause from 0 after Resume', () => {
    eventBus.pause()
    const replacement = Buffer.concat([Buffer.from(user('p0', 'paused secret')), bulk(2 * MB, 'p')])
    fs.writeFileSync(source + '.tmp', replacement)
    fs.renameSync(source + '.tmp', source)
    host.catchUpSession('claude-code', SID)
    eventBus.resume()
    fs.appendFileSync(source, user('p1', 'after resume'))
    host.catchUpSession('claude-code', SID)
    settle()
    expect(messages()).not.toContain('paused secret')
    expect(messages()).toContain('after resume')
    expect(fs.readFileSync(sidecar()).includes('paused secret')).toBe(false)
  })
})

describe('finding the cwd of a transcript that opens with long lines', () => {
  it('neither reads nor holds the whole file', async () => {
    const { readTranscriptCwd } = await import('../optional-plugins/claude-code/adapter')
    const p = path.join(scratch, 'long-head.jsonl')
    // 40 MiB of cwd-less lines, then the line that names it.
    fs.writeFileSync(p, Buffer.concat([bulk(40 * MB, 'h'), Buffer.from(user('u9', 'late'))]))
    reads.byPath.clear()
    expect(readTranscriptCwd(p)).toBeNull()
    expect(readOf(p)).toBeLessThanOrEqual(16 * MB)

    // A long line before the cwd is skipped, not a reason to stop.
    fs.writeFileSync(p, Buffer.concat([bulk(3 * MB, 'h'), Buffer.from(user('u9', 'soon'))]))
    reads.byPath.clear()
    expect(readTranscriptCwd(p)).toBe('/tmp/big')
    expect(readOf(p)).toBeLessThanOrEqual(4 * MB)

    // A line past the per-line cap is skipped even when it carries the cwd.
    const huge = JSON.stringify({ type: 'user', uuid: 'x', cwd: '/tmp/huge', message: { role: 'user', content: 'y'.repeat(2 * MB) } }) + '\n'
    fs.writeFileSync(p, huge + user('u9', 'next'))
    expect(readTranscriptCwd(p)).toBe('/tmp/big')
  })
})
