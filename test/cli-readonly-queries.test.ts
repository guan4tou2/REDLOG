// C4.1: the read-only `redlog-cli` subcommands an agent pages evidence with.
//
// The harness of test/cli-export-scope-basis.test.ts: the real script runs in a
// child process with `http.request` replaced by a --require preload, which
// records the path the CLI asked for and answers with the canned reply for that
// path. What the routes deliver is test/api-readonly-queries.test.ts's job;
// this file checks what the CLI sends and how it prints the answer.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CLI = path.join(__dirname, '..', 'cli', 'redlog-cli.js')
let home: string
let preload: string
let sent: string
let replies: string

const T = Date.UTC(2026, 11, 24, 9, 0, 0)
const LONG = 'x'.repeat(5000)
const SHA = 'b'.repeat(64)

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cli-roq-'))
  fs.mkdirSync(path.join(home, '.redlog'))
  fs.writeFileSync(path.join(home, '.redlog', 'api-token'), 'test-token')
  fs.writeFileSync(path.join(home, '.redlog', 'api-port'), '6660')
  sent = path.join(home, 'sent.json')
  replies = path.join(home, 'replies.json')
  preload = path.join(home, 'fake-http.cjs')
  fs.writeFileSync(preload, `
    const http = require('http'), fs = require('fs'), { EventEmitter } = require('events')
    http.request = (opts, cb) => {
      const req = new EventEmitter()
      req.write = () => {}
      req.end = () => {
        fs.writeFileSync(process.env.SENT, JSON.stringify({ method: opts.method, path: opts.path }))
        const table = JSON.parse(fs.readFileSync(process.env.REPLIES, 'utf8'))
        const route = opts.path.split('?')[0]
        const reply = table[opts.method + ' ' + route] || { status: 404, body: { error: 'no such route' } }
        const res = new EventEmitter()
        res.statusCode = reply.status; res.headers = {}
        cb(res)
        res.emit('data', Buffer.from(JSON.stringify(reply.body)))
        res.emit('end')
      }
      return req
    }
  `)
})
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

function run(table: Record<string, { status: number; body: unknown }>, ...args: string[]) {
  fs.rmSync(sent, { force: true })
  fs.writeFileSync(replies, JSON.stringify(table))
  const r = spawnSync(process.execPath, ['--require', preload, CLI, ...args], {
    env: { PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home, SENT: sent, REPLIES: replies },
    encoding: 'utf8', timeout: 10_000
  })
  const request = fs.existsSync(sent) ? JSON.parse(fs.readFileSync(sent, 'utf8')) as { method: string; path: string } : null
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, request, query: request ? new URL(request.path, 'http://x').searchParams : null }
}

const event = (id: string, agentType: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ id, timestamp: T, agentType, targetId: 't.test', operatorId: 'op', data, ...extra })

describe('redlog-cli query', () => {
  const page = { count: 1, excluded: 2, hasMore: true, nextCursor: 'CUR1', events: [event('e-1', 'shell', { subtype: 'command_start', command: `echo ${LONG}` })] }

  it('sends the query with a limit and a cursor, cuts a long value with a reference, and prints the next page', () => {
    const r = run({ 'GET /api/events/search': { status: 200, body: page } }, 'query', 'tool:Bash nmap', '--limit', '5', '--cursor', 'CUR0')
    expect(r.status).toBe(0)
    expect(r.query!.get('q')).toBe('tool:Bash nmap')
    expect(r.query!.get('limit')).toBe('5')
    expect(r.query!.get('cursor')).toBe('CUR0')
    expect(r.stdout).toContain('1 events (2 withheld by the delivery policy)')
    expect(r.stdout).toContain('2026-12-24T09:00:00Z  e-1  shell:command_start @t.test')
    expect(r.stdout).toMatch(/…\[\+\d+ chars; redlog-cli query event:e-1 --max-chars 20000\]/)
    expect(r.stdout).not.toContain(LONG)
    expect(r.stdout.trim().split('\n').at(-1)).toBe("more: redlog-cli query 'tool:Bash nmap' --limit 5 --cursor CUR1")
  })

  it('--json is one object with the page state, every long string cut', () => {
    const r = run({ 'GET /api/events/search': { status: 200, body: page } }, 'query', '--json', 'nmap')
    expect(r.status).toBe(0)
    expect(r.query!.get('q')).toBe('nmap')
    const out = JSON.parse(r.stdout)
    expect(out).toMatchObject({ count: 1, excluded: 2, hasMore: true, nextCursor: 'CUR1' })
    expect(out.events[0].data.command.length).toBeLessThan(2100)
    expect(out.events[0].data.command).toContain('chars; redlog-cli query event:e-1')
  })

  it('an empty answer says 0 and end on stdout; a refused one exits nonzero on stderr', () => {
    const empty = run({ 'GET /api/events/search': { status: 200, body: { count: 0, excluded: 0, hasMore: false, nextCursor: null, events: [] } } }, 'query', 'nothing here')
    expect(empty.status).toBe(0)
    expect(empty.stdout).toBe('0 events\nend: this is the last page\n')
    const refused = run({ 'GET /api/events/search': { status: 400, body: { error: 'Query could not be parsed' } } }, 'query', 'session:')
    expect(refused.status).toBe(1)
    expect(refused.stdout).toBe('')
    expect(refused.stderr).toContain('Error 400')
    const bad = run({}, 'query', 'x')
    expect(bad.status).toBe(1)
    expect(bad.request).toBeNull()
  })
})

describe('redlog-cli target and loot', () => {
  const page = { count: 1, excluded: 0, hasMore: false, nextCursor: null, events: [event('l-1', 'loot', { subtype: 'credential_detected', matches: [{ type: 'password', confidence: 'high', preview: 'password=[REDACTED:password]' }] })] }

  it('target reads GET /api/events for the target, with a time range in ms', () => {
    const r = run({ 'GET /api/events': { status: 200, body: page } }, 'target', '10.0.0.5', '--type', 'shell', '--since', '2026-12-24T08:00Z', '--before', '1767000000000')
    expect(r.status).toBe(0)
    expect(r.query!.get('target_id')).toBe('10.0.0.5')
    expect(r.query!.get('agent_type')).toBe('shell')
    expect(r.query!.get('since')).toBe(String(Date.UTC(2026, 11, 24, 8, 0)))
    expect(r.query!.get('before')).toBe('1767000000000')
    expect(r.stdout).toContain('events for 10.0.0.5')
  })

  it('a time without a zone is refused before anything is sent', () => {
    const r = run({}, 'target', '10.0.0.5', '--since', '2026-12-24 08:00')
    expect(r.status).toBe(1)
    expect(r.request).toBeNull()
    expect(r.stderr).toContain('--since')
  })

  it('loot lists loot rows; loot scan still scans', () => {
    const list = run({ 'GET /api/events': { status: 200, body: page } }, 'loot', '--target', 't.test')
    expect(list.status).toBe(0)
    expect(list.query!.get('agent_type')).toBe('loot')
    expect(list.query!.get('target_id')).toBe('t.test')
    expect(list.stdout).toContain('password(high): password=[REDACTED:password]')
    const scan = run({ 'POST /api/loot/scan': { status: 200, body: { findings: [] } } }, 'loot', 'scan', 'root:x:0:0')
    expect(scan.request).toEqual({ method: 'POST', path: '/api/loot/scan' })
    expect(scan.stdout).toBe('No loot detected.\n')
  })

  it('bare text after loot is refused with a hint, and records nothing: scanning is only `loot scan`', () => {
    for (const args of [['loot', 'root:x:0:0'], ['loot', 'list', 'foo'], ['loot', 'scan']]) {
      const r = run({ 'POST /api/loot/scan': { status: 200, body: { findings: [] } } }, ...args)
      expect(r.status, args.join(' ')).toBe(1)
      expect(r.request, args.join(' ')).toBeNull()
      expect(r.stderr, args.join(' ')).toContain('redlog-cli loot scan <text>')
    }
  })
})

describe('redlog-cli http', () => {
  it('sends the filters and prints one line per flow, bodies cut with a body reference', () => {
    const events = [
      event('r-1', 'scanner', { subtype: 'http_request_start', flow_id: 'f-1', method: 'POST', url: 'https://t.test/login' }),
      event('s-1', 'scanner', { subtype: 'http_response', flow_id: 'f-1', status: 302, response_body: { data: LONG, encoding: 'text' }, response_body_ref: { sha256: SHA } })
    ]
    const r = run({ 'GET /api/http/flows': { status: 200, body: { count: 2, flowCount: 1, excluded: 0, hasMore: false, nextCursor: null, events } } },
      'http', '--target', 't.test', '--method', 'POST', '--status', '3', '--grep', 'login')
    expect(r.status).toBe(0)
    expect(Object.fromEntries(r.query!)).toMatchObject({ target_id: 't.test', method: 'POST', status: '3', q: 'login', limit: '40' })
    expect(r.stdout).toContain('1 HTTP flows')
    expect(r.stdout).toContain('2026-12-24T09:00:00Z  POST 302 https://t.test/login  flow=f-1')
    expect(r.stdout).toContain(`chars; redlog-cli body ${SHA}]`)
    expect(r.stdout).not.toContain(LONG)
  })

  it('names the stored body when the row carries only its reference', () => {
    const events = [event('s-2', 'scanner', { subtype: 'http_response', flow_id: 'f-2', url: 'https://t.test/big', status: 200, response_body_ref: { sha256: SHA, size: 9000 } })]
    const r = run({ 'GET /api/http/flows': { status: 200, body: { count: 1, flowCount: 1, excluded: 0, hasMore: false, nextCursor: null, events } } }, 'http')
    expect(r.stdout).toContain(`response: (9000 bytes stored; redlog-cli body ${SHA})`)
  })
})

describe('text output never sends a terminal control sequence from the record', () => {
  // OSC 52 writes the clipboard, OSC 8 hides a link, CSI 2J clears the screen,
  // U+009B is the one-byte CSI, U+202E reverses what follows on screen.
  const OSC52 = '\x1b]52;c;ZXZpbA==\x07'
  const OSC8 = '\x1b]8;;http://evil.test\x07click\x1b]8;;\x07'
  const CLEAR = '\x1b[2J\x1b[H'
  const C1 = '\u009b31m'
  const BIDI = 'safe\u202etxt.exe'
  const RAW = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
  const hostile = `${OSC52}${OSC8}${CLEAR}${C1}${BIDI}`

  it('query, target and loot print every field with control and bidi characters as visible escapes', () => {
    const events = [event('e-\x1b[2J', `shell${CLEAR}`, { subtype: `command_start${C1}`, command: hostile }, { targetId: `t.test${OSC52}` }),
      event('l-2', 'loot', { subtype: 'credential_detected', matches: [{ type: `password${BIDI}`, confidence: 'high', preview: hostile }] })]
    const body = { count: 2, excluded: 0, hasMore: false, nextCursor: null, events }
    for (const args of [['query', 'nmap'], ['target', 't.test'], ['loot']]) {
      const r = run({ 'GET /api/events/search': { status: 200, body }, 'GET /api/events': { status: 200, body } }, ...args)
      expect(r.status, args.join(' ')).toBe(0)
      expect(r.stdout, args.join(' ')).not.toMatch(RAW)
      expect(r.stdout, args.join(' ')).toContain('\\x1b]52;c;ZXZpbA==\\x07')
      expect(r.stdout, args.join(' ')).toContain('\\x9b31m')
      expect(r.stdout, args.join(' ')).toContain('safe\\u202etxt.exe')
    }
  })

  it('http prints the URL, method, status and bodies escaped', () => {
    const events = [
      event('r-9', 'scanner', { subtype: 'http_request_start', flow_id: `f${CLEAR}`, method: `GET${C1}`, url: `https://t.test/${OSC8}`, request_body: { data: hostile } }),
      event('s-9', 'scanner', { subtype: 'http_response', flow_id: `f${CLEAR}`, status: `200${OSC52}`, response_body: { data: hostile } })
    ]
    const r = run({ 'GET /api/http/flows': { status: 200, body: { count: 2, flowCount: 1, excluded: 0, hasMore: false, nextCursor: null, events } } }, 'http')
    expect(r.status).toBe(0)
    expect(r.stdout).not.toMatch(RAW)
    expect(r.stdout).toContain('\\x1b]8;;http://evil.test\\x07')
  })

  it('body keeps its line breaks and escapes everything else', () => {
    const r = run({ [`GET /api/http-body/${SHA}`]: { status: 200, body: { data: `line one\n${hostile}\r\nline three`, encoding: 'text' } } }, 'body', SHA)
    expect(r.status).toBe(0)
    expect(r.stdout).not.toMatch(RAW)
    expect(r.stdout).toContain('line one\n')
    expect(r.stdout).toContain('\\x1b[2J')
    expect(r.stdout).toContain('\\r\nline three')
  })

  it('--json is left as JSON: JSON.stringify already escapes C0, and the reader parses it', () => {
    const body = { count: 1, excluded: 0, hasMore: false, nextCursor: null, events: [event('e-1', 'shell', { subtype: 'command_start', command: CLEAR })] }
    const r = run({ 'GET /api/events/search': { status: 200, body } }, 'query', 'nmap', '--json')
    expect(r.stdout).not.toMatch(/[\x00-\x09\x0b-\x1f]/)
    expect(JSON.parse(r.stdout).events[0].data.command).toBe(CLEAR)
  })
})

describe('redlog-cli body', () => {
  it('prints one part of a body and the command for the next part', () => {
    const r = run({ [`GET /api/http-body/${SHA}`]: { status: 200, body: { data: 'abcdefghij', encoding: 'text', redacted: true } } }, 'body', SHA, '--offset', '2', '--bytes', '3')
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(`body ${SHA}: characters 2..5 of 10 (masked by the delivery policy)\ncde\nmore: redlog-cli body ${SHA} --offset 5 --bytes 3\n`)
    expect(run({}, 'body', 'not-a-sha').status).toBe(1)
  })
})
