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
    expect(Object.fromEntries(r.query!)).toMatchObject({ target_id: 't.test', method: 'POST', status: '3', q: 'login', limit: '20' })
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

describe('redlog-cli deconflict', () => {
  const body = {
    target: '10.0.0.5', columns: ['timeUtc', 'sourceIp', 'operator', 'tool', 'command', 'url', 'target', 'eventId'],
    count: 1, excluded: 1, hasMore: false, nextCursor: null,
    rows: [{ timeUtc: new Date(T).toISOString(), sourceIp: '198.51.100.7', operator: 'Primary', tool: 'nmap', command: 'nmap -sV 10.0.0.5', url: '', target: '10.0.0.5', eventId: 'e-9' }]
  }

  it('asks for the target and range and prints a UTC table', () => {
    const r = run({ 'GET /api/deconflict': { status: 200, body } }, 'deconflict', '10.0.0.5', '--since', '2026-12-24', '--before', '2026-12-25')
    expect(r.status).toBe(0)
    expect(r.query!.get('target_id')).toBe('10.0.0.5')
    expect(r.query!.get('since')).toBe(String(Date.UTC(2026, 11, 24)))
    expect(r.query!.get('before')).toBe(String(Date.UTC(2026, 11, 25)))
    const lines = r.stdout.trim().split('\n')
    expect(lines[0]).toBe('1 actions on 10.0.0.5 (1 withheld by the delivery policy), 2026-12-24T00:00:00Z .. 2026-12-25T00:00:00Z, UTC, newest first')
    expect(lines[1]).toMatch(/^TIME \(UTC\)\s+SOURCE IP\s+OPERATOR\s+TOOL\s+COMMAND\s+URL$/)
    expect(lines[2]).toMatch(/^2026-12-24T09:00:00Z\s+198\.51\.100\.7\s+Primary\s+nmap\s+nmap -sV 10\.0\.0\.5\s+-$/)
    expect(lines.at(-1)).toBe('end: this is the last page')
  })

  it('--csv prints the table in the columns the route names', () => {
    const r = run({ 'GET /api/deconflict': { status: 200, body } }, 'deconflict', '10.0.0.5', '--csv')
    expect(r.stdout.split('\n')[0]).toBe(body.columns.join(','))
    expect(r.stdout.split('\n')[1]).toBe(`${new Date(T).toISOString()},198.51.100.7,Primary,nmap,nmap -sV 10.0.0.5,,10.0.0.5,e-9`)
  })

  it('--csv neutralises a cell a spreadsheet would run', () => {
    const evil = { ...body, rows: [{ ...body.rows[0], command: '=HYPERLINK("http://evil.test","x")', url: '@evil.test' }] }
    const r = run({ 'GET /api/deconflict': { status: 200, body: evil } }, 'deconflict', '10.0.0.5', '--csv')
    expect(r.stdout.split('\n')[1]).toBe(`${new Date(T).toISOString()},198.51.100.7,Primary,nmap,"'=HYPERLINK(""http://evil.test"",""x"")","'@evil.test",10.0.0.5,e-9`)
  })

  it('refuses a missing target and a range that ends before it starts', () => {
    expect(run({}, 'deconflict').status).toBe(1)
    const r = run({}, 'deconflict', '10.0.0.5', '--since', '2026-12-25', '--before', '2026-12-24')
    expect(r.status).toBe(1)
    expect(r.request).toBeNull()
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
