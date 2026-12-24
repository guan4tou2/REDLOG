// The whole-artifact grep below covers the HTTP rows only.
// This file runs the PREBUILT export worker (out/main/export-worker.js): after
// changing src/, run `npm run build:export-worker`, or the first test fails.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { extractBodyToSidecar } from '../src/core/http-body-store'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import { addExportEvent as addRawEvent } from './helpers/export-fixtures'

// `deliver` reads a row's target from the stamp ingest leaves on it.
const addExportEvent: typeof addRawEvent = (table, id, timestamp, options = {}) => addRawEvent(table, id, timestamp, {
  ...options, data: { _ingest: { target_via: 'explicit' }, ...(options.data ?? {}) }
})
import type { IpcContext } from '../src/main/ipc/types'

// What the planned exports (the dialog's IPC path) carry of an out-of-scope row.
// Scope decides which rows can leave. The same masking policy then applies
// to every selected row, including folders approved with includeOutOfScope.
// These tests use the IPC handlers and the production export worker and scan
// whole artifacts. Each canary is built at runtime, once per host.
// The API's HAR (`GET /api/export/har`) goes through `deliver()` as well; its cases are in test/api-delivery-reads.test.ts.

const SECRET_KINDS = ['query', 'auth', 'cookie', 'jar', 'formfield', 'json', 'bigform', 'bigbody', 'setcookie', 'location', 'respbody'] as const
type Kind = typeof SECRET_KINDS[number]
const run = crypto.randomBytes(4).toString('hex')
const secret = (kind: Kind, host: string): string => ['sv', kind, host.split('.')[0], run].join('-')

function flows(host: string): Array<[string, Record<string, unknown>]> {
  const s = (k: Kind) => secret(k, host)
  const p = host.split('.')[0]
  const form = `username=alice&password=${s('formfield')}`
  const big = { data: `${s('bigbody')}&pad=${'x'.repeat(5000)}`, encoding: 'text', size: 5030, sha256: '', truncated: false, content_type: 'application/x-www-form-urlencoded' }
  const bigRow: Record<string, unknown> = {
    subtype: 'http_request_start', flow_id: `${p}-big`, method: 'POST', url: `https://${host}/upload`, path: '/upload', host, port: 443, scheme: 'https',
    request_headers: [['Content-Type', 'application/x-www-form-urlencoded']],
    params: { body_form: { password: s('bigform'), pad: 'x' } }, request_body: big
  }
  extractBodyToSidecar(bigRow, 'request_body')
  expect(bigRow.request_body_ref, 'the fixture body went to the sidecar').toBeTruthy()
  return [
    [`${p}-login-req`, {
      subtype: 'http_request_start', flow_id: `${p}-login`, method: 'POST', url: `https://${host}/login?api_key=${s('query')}&next=&x=1&x=2`, path: '/login', host, port: 443, scheme: 'https',
      source_addr: '127.0.0.1:50000', http_version: 'HTTP/1.1',
      request_headers: [['Host', host], ['Authorization', `Bearer ${s('auth')}`], ['Cookie', `sid=${s('cookie')}`], ['Cookie', 'theme=dark'], ['Content-Type', 'application/x-www-form-urlencoded']],
      cookies: [{ name: 'sid', value: s('jar') }, { name: 'theme', value: 'dark' }],
      params: { query: { api_key: s('query'), next: '', x: ['1', '2'] }, body_form: { username: 'alice', password: s('formfield') } },
      request_body_preview: form, request_body: { data: form, encoding: 'text', size: form.length, sha256: 'a'.repeat(64), truncated: false }
    }],
    [`${p}-login-resp`, {
      subtype: 'http_response', flow_id: `${p}-login`, method: 'POST', url: `https://${host}/login?api_key=${s('query')}&next=&x=1&x=2`, status: 302, content_length: 10, content_type: 'text/html', duration_ms: 3,
      response_headers: [['Set-Cookie', `session=${s('setcookie')}; Path=/; HttpOnly`], ['Location', `https://${host}/home?code=${s('location')}`], ['X-RedLog-Truncated', '60 total, showing 50']],
      set_cookies: [{ name: 'session', value: s('setcookie'), path: '/', httponly: true }],
      response_preview: s('respbody'), response_body: { data: s('respbody'), encoding: 'text', size: 10 }
    }],
    [`${p}-json-req`, {
      subtype: 'http_request_start', flow_id: `${p}-json`, method: 'POST', url: `https://${host}/api`, path: '/api', host,
      request_headers: [['Content-Type', 'application/json']], params: { body_json: { token: s('json') } },
      request_body: { data: JSON.stringify({ token: s('json') }), encoding: 'text', size: 40 }
    }],
    [`${p}-big-req`, bigRow]
  ]
}

const outSecrets = SECRET_KINDS.map((k) => secret(k, 'out.test'))
const inSecrets = SECRET_KINDS.map((k) => secret(k, 'in.test'))
const NAMES = ['Authorization', 'Cookie', 'Set-Cookie', 'Location', 'Content-Type', 'X-RedLog-Truncated', 'api_key', '"sid"', '"session"', '/login', '/upload']

let dir: string
let stored: Map<string, string>
let handlers: Map<string, (_event: unknown, input?: any) => any>

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-scope-mask-paths-'))
  initDB(dir)
  const opaque = (['bigbody', 'location', 'respbody'] as const).flatMap(kind => ['in.test', 'out.test'].map(host => secret(kind, host)))
  fs.writeFileSync(path.join(dir, 'config.yaml'), [
    'engagement:', '  id: eng-1', 'scope:', '  targets:', '    - in.test', '  excludeTargets: []', '  personalDomains: []',
    'redaction:', '  denylist:', ...opaque.map(value => '    - ' + value)
  ].join('\n'))
  const project = { id: 'eng-1', name: 'scope-mask', path: dir, createdAt: 1, lastOpened: 1 }
  handlers = new Map()
  registerDataExportIpc({ handle: (name: string, fn: any) => handlers.set(name, fn) } as never,
    { getActiveProject: () => project, getMainWindow: () => null, getCurrentEngagementId: () => project.id } as IpcContext)
  let t = 1000
  for (const host of ['in.test', 'out.test']) {
    for (const [id, data] of flows(host)) {
      const { subtype, ...rest } = data
      addExportEvent('events_logged', id, t++, { agentType: 'scanner', subtype: subtype as string, targetId: host, data: rest })
    }
  }
  stored = new Map((getDB().prepare('SELECT id, data FROM events_logged').all() as Array<{ id: string; data: string }>).map((r) => [r.id, r.data]))
})
afterAll(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

async function exportText(request: Record<string, unknown>): Promise<string> {
  const resolved = await handlers.get('data:resolveExportPlan')!({}, request)
  expect(resolved.ok, JSON.stringify(resolved)).toBe(true)
  const executed = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
  expect(executed.ok, JSON.stringify(executed)).toBe(true)
  return fs.readFileSync(executed.artifactPath, 'utf8')
}

function exportedRows(format: string, text: string): Array<{ id: string; data: Record<string, unknown> }> {
  // The last NDJSON line is the delivery summary, not an event.
  if (format === 'ndjson') return text.split('\n').filter(Boolean).slice(0, -1).map((l) => JSON.parse(l))
  return JSON.parse(text).events
}

// The in-scope rows name the same headers and paths, so those names still
// travel; the out-of-scope host and its secrets do not.
function expectNoOutOfScopeRow(text: string): void {
  for (const s of outSecrets) expect(text, `${s} left the machine`).not.toContain(s)
  expect(text, 'the out-of-scope host is named').not.toContain('out.test')
  for (const name of NAMES) expect(text, `${name} should still be named`).toContain(name)
}

describe.each(['json', 'ndjson', 'timeline'])('%s export', (format) => {
  it('withholds every out-of-scope row: no header, cookie, parameter, query or host of it leaves', async () => {
    const text = await exportText({ format })
    expectNoOutOfScopeRow(text)
    for (const s of inSecrets) expect(text).not.toContain(s)
    expect(exportedRows(format, text).filter((e) => e.id.startsWith('out-'))).toEqual([])
  })

  it('masks both scope selections and preserves the stored evidence', async () => {
    // An export leaves a seal row (Spec 077 ruling 25), a system row that every
    // later export delivers; the rows asked about here are the recorded ones.
    const recorded = (rows: ReturnType<typeof exportedRows>) => rows.filter((e) => stored.has(e.id))
    const closed = exportedRows(format, await exportText({ format }))
    const openText = await exportText({ format, includeOutOfScope: true })
    const open = exportedRows(format, openText)
    for (const s of [...inSecrets, ...outSecrets]) expect(openText).not.toContain(s)
    expect(openText).toContain('out.test')
    expect(recorded(open)).toHaveLength(stored.size)
    // ... and the scope version the first plan writes (Spec 077 FR-115).
    expect(open.filter((e) => !stored.has(e.id)).every((e) => e.data.subtype === 'export_sealed' || e.data.subtype === 'config_changed'), 'only seals and the scope version are added').toBe(true)
    expect(recorded(open).find(e => e.id === 'out-login-req')?.data.url).toContain('api_key=[REDACTED:')
    expect(recorded(open).find(e => e.id === 'in-big-req')?.data).not.toHaveProperty('request_body_ref')
    expect(recorded(closed)).toHaveLength(4)
    for (const row of getDB().prepare('SELECT id, data FROM events_logged').all() as Array<{ id: string; data: string }>) {
      expect(row.data, row.id).toBe(stored.get(row.id))
    }
  })
})

describe('HAR export', () => {
  it('carries only the in-scope entries, stays valid HAR, and names nothing of the out-of-scope host', async () => {
    const text = await exportText({ format: 'har' })
    expectNoOutOfScopeRow(text)
    for (const s of inSecrets) expect(text).not.toContain(s)
    const entries = JSON.parse(text).log.entries as Array<Record<string, any>>
    expect(entries).toHaveLength(3)
    expect(entries.every((e) => e._redlog.flowId.startsWith('in-'))).toBe(true)
    for (const entry of entries) {
      for (const side of [entry.request, entry.response]) {
        expect(typeof side.httpVersion).toBe('string')
        for (const list of [side.headers, side.cookies, side.queryString ?? []]) {
          expect(Array.isArray(list)).toBe(true)
          for (const pair of list) { expect(typeof pair.name).toBe('string'); expect(typeof pair.value).toBe('string') }
        }
      }
      expect(typeof entry.request.url).toBe('string')
      expect(typeof entry.response.status).toBe('number')
      expect(entry.timings).toBeTruthy()
    }
  })

  it('with includeOutOfScope includes masked out-of-scope entries and records the selection', async () => {
    const resolved = await handlers.get('data:resolveExportPlan')!({}, { format: 'har', includeOutOfScope: true })
    expect(resolved.ok, JSON.stringify(resolved)).toBe(true)
    expect(resolved.plan.request.includeOutOfScope).toBe(true)
    const executed = await handlers.get('data:executeExportPlan')!({}, { planId: resolved.plan.id })
    expect(executed.ok, JSON.stringify(executed)).toBe(true)
    const text = fs.readFileSync(executed.artifactPath, 'utf8')
    expect((JSON.parse(text).log.entries as unknown[])).toHaveLength(6)
    expect(text).toContain('out.test')
    for (const s of [...inSecrets, ...outSecrets]) expect(text).not.toContain(s)
    expect(executed.artifactPath.endsWith('.har')).toBe(true)
    const manifest = JSON.parse(fs.readFileSync(`${executed.artifactPath}.manifest.json`, 'utf8'))
    expect(manifest.exportPlan.request.includeOutOfScope).toBe(true)
    expect(manifest.exportPlan.id).toBe(resolved.plan.id)
  })
})
