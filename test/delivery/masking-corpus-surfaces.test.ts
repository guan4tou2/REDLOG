// The golden masking corpus through every surface the delivery mask feeds:
// the evidence bundle (every file it writes), the export plan the dialog
// previews, and the API reads (events, search and HAR). No secret of the
// corpus may be in any of them, in the raw text or JSON-escaped once or twice;
// every negative case's text must still be there.
//
// One project, real database, real config.yaml with the corpus mask words.
// No port: the API handler is called directly, as in
// test/api-delivery-reads.test.ts.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import { Readable } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MASK_WORDS, MUST_MASK, MUST_STAY, nm, secretForms } from './helpers/masking-corpus'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-mask-corpus-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
process.env.REDLOG_KEYS_DIR = path.join(FAKE_HOME, 'keys')

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void
let handler: Handler | null = null
vi.spyOn(http, 'createServer').mockImplementation(((h: Handler) => {
  handler = h
  return { listen: (_p: number, _h: string, cb: () => void) => { cb() }, address: () => ({ port: 6663 }), on: () => {}, close: () => {} }
}) as never)

const { initDB, closeDB, bindDBEngagement } = await import('../../src/core/db/index')
const api = await import('../../src/core/api-server')
const ops = await import('../../src/core/db/operators')
const events = await import('../../src/core/db/events')
const { exportBundle } = await import('../../src/core/bundle-export')
const { buildExportPlan } = await import('../../src/core/export-planning')
const { verifyBundleDir } = await import('../../src/core/bundle-verify')
const { closeHttpBodyIndex } = await import('../../src/core/http-body-index')

const ENG = 'eng-mask'
const TARGET = 'app.example.test'
const AUTH = nm('Author', 'ization')
const HTTP_BEARER = nm('sv-http-bear', 'er-0123456789abcdef')
const HTTP_COOKIE = nm('sv-http-', 'cookie-0123456789')
const HTTP_QUERY = nm('sv-http-', 'query-0123456789')
const HTTP_SECRETS = [HTTP_BEARER, HTTP_COOKIE, HTTP_QUERY]

let root = ''
let dir = ''
let token = ''
const surfaces: Record<string, string> = {}

function call(method: string, url: string): Promise<{ status: number; text: string }> {
  const req = Readable.from([]) as unknown as http.IncomingMessage
  Object.assign(req, { method, url, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:6663', authorization: `Bearer ${token}` } })
  return new Promise((resolve) => {
    let status = 200
    const res = {
      headersSent: false, setHeader: () => {},
      writeHead(s: number) { status = s; this.headersSent = true; return this },
      write() { return true },
      end(data?: string | Buffer) { resolve({ status, text: Buffer.from(data ?? '').toString('utf8') }) }
    } as unknown as http.ServerResponse
    handler!(req, res)
  })
}

async function read(route: string): Promise<string> {
  const r = await call('GET', route)
  expect(r.status, `${route}: ${r.text.slice(0, 200)}`).toBe(200)
  return r.text
}

function filesOf(d: string): string {
  return fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n')
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-mask-corpus-'))
  dir = path.join(root, 'project')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'config.yaml'), [
    'engagement:', `  id: ${ENG}`, 'scope:', '  targets:', `    - ${TARGET}`,
    'redaction:', '  denylist:', ...MASK_WORDS.map((w) => `    - ${JSON.stringify(w)}`)
  ].join('\n'))
  initDB(dir); bindDBEngagement(ENG)
  ops.createOperator({ id: 'op-mask', name: 'op-mask', token: ops.generateToken(), isPrimary: true })
  const ins = (type: string, data: Record<string, unknown>) =>
    events.insertEvent(type, { _ingest: { target_via: 'explicit' }, ...data }, { operatorId: 'op-mask', targetId: TARGET })!
  for (const c of [...MUST_MASK, ...MUST_STAY]) ins('shell', { subtype: 'command_end', command: `corpus-${c.id}`, exit_code: 0, stdout: c.input })
  ins('scanner', {
    subtype: 'http_request_start', flow_id: 'f-corpus', method: 'GET', url: `https://${TARGET}/api?${nm('api', '_key')}=${HTTP_QUERY}`, host: TARGET, path: '/api', port: 443, scheme: 'https',
    request_headers: [['Host', TARGET], [AUTH, `Bearer ${HTTP_BEARER}`], ['Cookie', `sid=${HTTP_COOKIE}`]]
  })
  ins('scanner', { subtype: 'http_response', flow_id: 'f-corpus', method: 'GET', url: `https://${TARGET}/api`, status: 200, response_headers: [['Content-Type', 'text/plain']] })

  const project = { id: ENG, name: 'mask', path: dir, createdAt: 1, lastOpened: 1 }
  const plan = buildExportPlan(project as never, { format: 'bundle' })
  surfaces.plan = JSON.stringify(plan)
  const bundle = exportBundle(ENG, {
    scope: plan.scopeSnapshot, snapshot: plan.snapshot, includeEventIds: new Set(plan.selectedEventIds),
    exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
    delivery: { summary: plan.delivery, chainHead: plan.chainHead }, attachments: plan.attachments,
    outRoot: path.join(root, 'exports')
  })
  surfaces.bundle = filesOf(bundle.outDir)
  surfaces.bundleVerdict = verifyBundleDir(bundle.outDir).category

  api.configureApi({ engagementId: ENG, operatorId: 'op-mask', operatorName: 'op-mask' })
  await api.startApiServer(0)
  api.onApiProjectOpen()
  token = api.getApiToken()
  surfaces.events = await read('/api/events?limit=1000')
  surfaces.search = (await Promise.all(['corpus', 'Cookie', 'host', 'key'].map((q) => read(`/api/events/search?q=${q}&limit=1000`)))).join('\n')
  surfaces.har = await read('/api/export/har')
}, 60_000)

afterAll(() => {
  api.stopApiServer()
  closeHttpBodyIndex()
  closeDB()
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(FAKE_HOME, { recursive: true, force: true })
})

const SURFACES = ['bundle', 'plan', 'events', 'search', 'har'] as const

describe('the golden masking corpus on every surface the mask feeds', () => {
  it('the bundle verifies, and each surface carries the corpus (positive controls)', () => {
    expect(surfaces.bundleVerdict).toBe('verified')
    for (const s of ['bundle', 'events'] as const) {
      for (const c of MUST_MASK) expect(surfaces[s], `${s} carries ${c.id}`).toContain(`corpus-${c.id}`)
      expect(surfaces[s], `${s} carries the mask marker`).toContain('[REDACTED:')
    }
    expect(surfaces.search).toContain('corpus-')
    expect(surfaces.har).toContain(`https://${TARGET}/api`)
    expect(JSON.parse(surfaces.plan).redactionPreview.fields).toBeGreaterThanOrEqual(MUST_MASK.length)
  })

  for (const surface of SURFACES) {
    it(`${surface}: no secret of the corpus survives, raw or JSON-escaped`, () => {
      const text = surfaces[surface]
      for (const c of MUST_MASK) for (const s of c.secrets) for (const form of secretForms(s)) {
        expect(text.includes(form), `${surface} carries a secret of ${c.id}`).toBe(false)
      }
      for (const s of HTTP_SECRETS) for (const form of secretForms(s)) expect(text.includes(form), `${surface} carries an HTTP secret`).toBe(false)
    })
  }

  for (const surface of ['bundle', 'events'] as const) {
    it(`${surface}: every negative case arrives as recorded (no over-masking)`, () => {
      const text = surfaces[surface]
      // events.jsonl holds `data` as a JSON string, so a value there is escaped twice.
      for (const c of MUST_STAY) expect(secretForms(c.input).some((form) => text.includes(form)), `${surface} changed ${c.id}`).toBe(true)
    })
  }
})
