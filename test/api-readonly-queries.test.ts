// C4.1: the read-only routes `redlog-cli` pages through (`target`, `loot`,
// `http`, `deconflict`). Every one is a new exit or a new page of one, so each
// case checks the same three things: what the delivery withholds stays out, a
// value the delivery mask replaces never leaves raw, and a page says whether it
// is the whole answer (Constitution IV). A refused request is a 400, never an
// empty page (Constitution VI).
//
// No port: the handler is called directly, the harness of
// test/api-delivery-reads.test.ts. The project is real (a temp database, the
// real ingest door, the real marks and config); only the HTTP server is
// replaced.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { Readable } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-roq-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
process.env.REDLOG_KEYS_DIR = path.join(FAKE_HOME, 'keys')

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void
let handler: Handler | null = null
vi.spyOn(http, 'createServer').mockImplementation(((h: Handler) => {
  handler = h
  return { listen: (_p: number, _h: string, cb: () => void) => { cb() }, address: () => ({ port: 6660 }), on: () => {}, close: () => {} }
}) as never)

const { initDB, closeDB } = await import('../src/core/db/index')
const api = await import('../src/core/api-server')
const marks = await import('../src/core/delivery/marks')
const ops = await import('../src/core/db/operators')
const { ingest } = await import('../src/core/ingest')
const { DEFAULT_CONFIG, saveConfig } = await import('../src/core/config')
const { deconflictRows, deconflictCsv, DECONFLICT_COLUMNS } = await import('../src/core/deconflict')

let dir = ''
let token = ''
const OP = { engagementId: 'eng', operatorId: 'op-primary' }
const T0 = Date.UTC(2026, 11, 24, 9, 0, 0)
const CANARY = ['roq', 'canary', 'secret'].join('-')

function call(method: string, url: string): Promise<{ status: number; raw: string; json: () => any }> {
  const req = Readable.from([]) as unknown as http.IncomingMessage
  Object.assign(req, { method, url, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:6660', authorization: `Bearer ${token}` } })
  return new Promise((resolve) => {
    let status = 200
    const res = {
      headersSent: false, setHeader: () => {},
      writeHead(s: number) { status = s; this.headersSent = true; return this },
      end(data?: string | Buffer) { const raw = Buffer.from(data ?? '').toString('utf8'); resolve({ status, raw, json: () => JSON.parse(raw) }) }
    } as unknown as http.ServerResponse
    handler!(req, res)
  })
}

const withhold = (...ids: string[]): void => { marks.writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids } }, OP) }
function put(agentType: string, data: Record<string, unknown>, targetId: string, at: number): string {
  const event = ingest({ agentType, data, ...OP, targetId, occurredAt: at }).event
  if (!event) throw new Error(`${agentType} was not stored`)
  return event.id
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-roq-db-'))
  initDB(dir)
  ops.createOperator({ id: 'op-primary', name: 'Primary', token: ops.generateToken(), isPrimary: true })
  saveConfig(dir, { ...DEFAULT_CONFIG, scope: { ...DEFAULT_CONFIG.scope, targets: ['*.roq.test', 'roq.test', '10.9.8.7'] } })
  api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', operatorName: 'Primary' })
  await api.startApiServer(0)
  api.onApiProjectOpen()
  token = api.getApiToken()
})
afterAll(async () => {
  api.stopApiServer()
  ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
  closeDB()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(FAKE_HOME, { recursive: true, force: true })
})

describe('GET /api/events pages with a cursor', () => {
  it('says hasMore and hands a cursor; the next page continues; a bad cursor is a 400', async () => {
    const target = 'page.roq.test'
    const ids = [0, 1, 2].map((i) => put('external', { subtype: 'note', text: `page row ${i}` }, target, T0 + i * 1000))
    const first = await call('GET', `/api/events?target_id=${target}&limit=2`)
    expect(first.status).toBe(200)
    const one = first.json()
    expect(one.events.map((e: { id: string }) => e.id)).toEqual([ids[2], ids[1]])
    expect(one.hasMore).toBe(true)
    expect(typeof one.nextCursor).toBe('string')
    const two = (await call('GET', `/api/events?target_id=${target}&limit=2&cursor=${encodeURIComponent(one.nextCursor)}`)).json()
    expect(two.events.map((e: { id: string }) => e.id)).toEqual([ids[0]])
    expect(two).toMatchObject({ hasMore: false, nextCursor: null })
    const bad = await call('GET', `/api/events?target_id=${target}&cursor=not-a-cursor`)
    expect(bad.status).toBe(400)
    expect(bad.json().error).toMatch(/cursor/i)
  })
})

describe('GET /api/http/flows (new exit)', () => {
  it('pages whole flows through deliver(): masked, withheld flows left out, a cursor for the rest', async () => {
    const target = 'web.roq.test'
    const flow = (id: string, url: string, at: number): string[] => [
      put('scanner', { subtype: 'http_request_start', flow_id: id, method: 'GET', url, host: target, port: 443 }, target, at),
      put('scanner', { subtype: 'http_response', flow_id: id, url, host: target, status: 200, content_type: 'text/plain' }, target, at + 10)
    ]
    flow('roq-flow-a', `https://${target}/a?api_key=${CANARY}`, T0 + 10_000)
    flow('roq-flow-b', `https://${target}/b`, T0 + 20_000)
    const hidden = flow('roq-flow-c', `https://${target}/c`, T0 + 30_000)
    withhold(...hidden)

    const all = await call('GET', `/api/http/flows?target_id=${target}`)
    expect(all.status).toBe(200)
    expect(all.raw).not.toContain(CANARY)
    const body = all.json()
    const flows = new Set(body.events.map((e: { data: { flow_id: string } }) => e.data.flow_id))
    expect([...flows].sort()).toEqual(['roq-flow-a', 'roq-flow-b'])
    expect(body.excluded).toBe(2)
    expect(body.delivery).toBeDefined()
    const masked = body.events.find((e: { data: { flow_id: string; subtype: string } }) => e.data.flow_id === 'roq-flow-a' && e.data.subtype === 'http_request_start')
    expect(masked.data.url).toContain('[REDACTED:')

    const page = (await call('GET', `/api/http/flows?target_id=${target}&limit=1`)).json()
    expect(page.flowCount).toBe(1)
    expect(page.hasMore).toBe(true)
    const next = (await call('GET', `/api/http/flows?target_id=${target}&limit=1&cursor=${encodeURIComponent(page.nextCursor)}`)).json()
    expect(next.events.every((e: { data: { flow_id: string } }) => e.data.flow_id === 'roq-flow-b')).toBe(true)
  })

  it('filters by method, status and host, and refuses what it cannot read instead of answering empty', async () => {
    const target = 'web.roq.test'
    const ok = (await call('GET', `/api/http/flows?target_id=${target}&method=GET&status=2&host=${target}`)).json()
    expect(ok.events.length).toBeGreaterThan(0)
    const none = (await call('GET', `/api/http/flows?target_id=${target}&method=POST`)).json()
    expect(none).toMatchObject({ count: 0, events: [], hasMore: false })
    for (const bad of ['cursor=nope', 'status=abc', 'limit=0', 'target=x', 'since=yesterday']) {
      const res = await call('GET', `/api/http/flows?${bad}`)
      expect(res.status, bad).toBe(400)
      expect(typeof res.json().error, bad).toBe('string')
    }
  })
})

describe('GET /api/deconflict (new exit)', () => {
  const target = '10.9.8.7'
  let shown: { command: string; tool: string; flow: string }

  it('answers one masked row per action on the target, newest first, with UTC time and the operator name', async () => {
    const cmd = put('shell', { subtype: 'command_start', command: `curl -u admin:x 'http://${target}/?password=${CANARY}'`, command_id: 'roq-c1', shell: 'zsh' }, target, T0 + 1000)
    put('shell', { subtype: 'command_end', command: 'curl', command_id: 'roq-c1', exit_code: 0, stdout: 'ok', stderr: '' }, target, T0 + 1500)
    const tool = put('agent', { subtype: 'tool_call', agent: 'claude-code', session_id: 's-1', tool_name: 'Bash', tool_use_id: 'tu-1', tool_input: { command: `nmap -sV ${target}` } }, target, T0 + 2000)
    put('agent', { subtype: 'tool_result', agent: 'claude-code', session_id: 's-1', tool_name: 'Bash', tool_use_id: 'tu-1', output_preview: 'open' }, target, T0 + 2500)
    const flow = put('scanner', { subtype: 'http_request_start', flow_id: 'roq-d1', method: 'POST', url: `http://${target}/login`, host: target, port: 80 }, target, T0 + 3000)
    put('scanner', { subtype: 'http_response', flow_id: 'roq-d1', url: `http://${target}/login`, host: target, status: 302 }, target, T0 + 3100)
    const gone = put('shell', { subtype: 'command_start', command: `ping ${target}`, command_id: 'roq-c2', shell: 'zsh' }, target, T0 + 4000)
    withhold(gone)
    shown = { command: cmd, tool, flow }

    const res = await call('GET', `/api/deconflict?target_id=${target}`)
    expect(res.status).toBe(200)
    expect(res.raw).not.toContain(CANARY)
    const body = res.json()
    expect(body.rows.map((r: { eventId: string }) => r.eventId)).toEqual([flow, tool, cmd])
    expect(body.excluded).toBe(1)
    expect(body.hasMore).toBe(false)
    expect(body.delivery).toBeDefined()
    const [http, agent, shell] = body.rows
    expect(http).toMatchObject({ timeUtc: new Date(T0 + 3000).toISOString(), operator: 'Primary', target, url: `http://${target}/login`, command: `POST http://${target}/login` })
    expect(agent).toMatchObject({ tool: 'Bash', command: `nmap -sV ${target}`, operator: 'Primary' })
    expect(shell.tool).toBe('curl')
    expect(shell.command).toContain('[REDACTED:')
  })

  it('takes a time range and pages with a cursor', async () => {
    const ranged = (await call('GET', `/api/deconflict?target_id=${target}&since=${T0 + 1800}&before=${T0 + 3500}`)).json()
    expect(ranged.rows.map((r: { eventId: string }) => r.eventId)).toEqual([shown.flow, shown.tool])
    const first = (await call('GET', `/api/deconflict?target_id=${target}&limit=2`)).json()
    expect(first.hasMore).toBe(true)
    const seen: string[] = first.rows.map((r: { eventId: string }) => r.eventId)
    let cursor = first.nextCursor
    while (cursor) {
      const page = (await call('GET', `/api/deconflict?target_id=${target}&limit=2&cursor=${encodeURIComponent(cursor)}`)).json()
      seen.push(...page.rows.map((r: { eventId: string }) => r.eventId))
      cursor = page.nextCursor
    }
    expect(seen).toEqual([shown.flow, shown.tool, shown.command])
  })

  it('answers the same table as CSV, masked, with the page state in headers', async () => {
    const res = await call('GET', `/api/deconflict?target_id=${target}&format=csv`)
    expect(res.status).toBe(200)
    expect(res.raw).not.toContain(CANARY)
    const lines = res.raw.split('\r\n')
    expect(lines[0]).toBe(DECONFLICT_COLUMNS.join(','))
    expect(lines.slice(1).map((l) => l.split(',').at(-1))).toEqual([shown.flow, shown.tool, shown.command])
  })

  it('refuses a missing target, a bad range or cursor and an unknown field with a 400', async () => {
    for (const bad of ['', 'target_id=', `target_id=${target}&since=noon`, `target_id=${target}&cursor=nope`, `target=${target}`, `target_id=${target}&format=xml`]) {
      const res = await call('GET', `/api/deconflict?${bad}`)
      expect(res.status, bad).toBe(400)
      expect(typeof res.json().error, bad).toBe('string')
    }
  })
})

describe('deconflictRows: the table GET /api/deconflict and redlog-cli deconflict answer', () => {
  it('maps delivered rows, keeps actions and drops follow-up rows, and writes CSV with the same columns', () => {
    const row = (agentType: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      id: `${agentType}-${String(data.subtype)}`, timestamp: T0, engagementId: 'eng', sessionId: 's', operatorId: 'op-x',
      agentType, hostname: 'h', sourceIP: '198.51.100.7', targetId: 't.test', data, createdAt: T0, tier: 'chained' as const, ...extra
    })
    const rows = deconflictRows([
      row('shell', { subtype: 'command_start', command: 'nmap -p- t.test' }),
      row('shell', { subtype: 'command_end', command: 'nmap -p- t.test' }),
      row('dns', { subtype: 'dns_query', query_name: 't.test' }),
      row('dns', { subtype: 'dns_response', query_name: 't.test' }),
      row('system', { subtype: 'api_started' }),
      row('plugin_tool', { subtype: 'probe', tool: 'acme', command: 'acme t.test' })
    ], (id) => (id === 'op-x' ? 'Alice "A", Ops' : id))
    expect(rows.map((r) => r.eventId)).toEqual(['shell-command_start', 'dns-dns_query', 'plugin_tool-probe'])
    expect(rows[0]).toMatchObject({ timeUtc: new Date(T0).toISOString(), sourceIp: '198.51.100.7', operator: 'Alice "A", Ops', tool: 'nmap', command: 'nmap -p- t.test', url: '', target: 't.test' })
    expect(rows[1]).toMatchObject({ tool: 'dns', command: 't.test' })
    const csv = deconflictCsv(rows).split('\r\n')
    expect(csv[0]).toBe(DECONFLICT_COLUMNS.join(','))
    expect(csv[1]).toContain('"Alice ""A"", Ops"')
  })

  it('neutralises a cell a spreadsheet would run: a leading = + - @ tab or CR is quoted behind an apostrophe', () => {
    const base = { timeUtc: new Date(T0).toISOString(), sourceIp: '', operator: 'Primary', tool: 'curl', target: 't.test', eventId: 'e-1' }
    const payloads = ['=HYPERLINK("http://evil.test","x")', '+cmd|\' /C calc\'!A0', '-2+3', '@SUM(1+1)', '\t=1', '\r=1']
    for (const p of payloads) {
      const line = deconflictCsv([{ ...base, command: p, url: '@evil.test' }]).split('\r\n').slice(1).join('\r\n')
      const quoted = `"'${p.replace(/"/g, '""')}"`
      expect(line, JSON.stringify(p)).toContain(`,${quoted},`)
      expect(line, JSON.stringify(p)).toContain(`,"'@evil.test",`)
    }
    // An ordinary value is unchanged.
    expect(deconflictCsv([{ ...base, command: 'nmap -sV t.test', url: '' }]).split('\r\n')[1]).toBe(`${base.timeUtc},,Primary,curl,nmap -sV t.test,,t.test,e-1`)
  })
})
