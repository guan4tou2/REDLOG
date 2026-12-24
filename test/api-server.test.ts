import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import { request } from 'node:http'
import fs from 'fs'
import path from 'path'
import os from 'os'

// Integration test for the app-hosted REST server: real HTTP requests against
// a live server backed by a temp SQLite project. Guarded so it skips cleanly when
// the better-sqlite3 binding cannot load (same pattern as the
// other DB-backed suites).
let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let api: typeof import('../src/core/api-server')
let LootDetector: typeof import('../src/core/loot-detector').LootDetector
let getEventCount: typeof import('../src/core/db/events').getEventCount
let queryEvents: typeof import('../src/core/db/events').queryEvents
let dbAvailable = false

// Give this file its own HOME before api-server is imported.
//
// `api-server.ts` resolves the global sidecar (`~/.redlog/api-token`,
// `api-port`) once at module scope from os.homedir(), and `startApiServer`
// writes both. Pointed at the real home that meant two things: vitest runs
// files in parallel, so any other file touching those paths raced this one —
// and `npm test` was reaching into the operator's own RedLog instance. The
// backup/restore below put them back, but a run killed partway through left a
// test token in place of the real one.
//
// Same fix `per-project-token.test.ts` already carries. It has to happen
// before the import, which is why the import below is dynamic.
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apihome-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

if (requires('better-sqlite3').ok) {
  const dbMod = await import('../src/core/db/index')
  initDB = dbMod.initDB
  closeDB = dbMod.closeDB
  api = await import('../src/core/api-server')
  LootDetector = (await import('../src/core/loot-detector')).LootDetector
  getEventCount = (await import('../src/core/db/events')).getEventCount
  queryEvents = (await import('../src/core/db/events')).queryEvents
  dbAvailable = true
}

const listen = requires('listen')
const describeDB = dbAvailable ? listen.describe : describe.skip

// The sidecar, inside this file's own home — never the operator's, so there is
// nothing to back up and nothing another worker can race us for.
const RC = path.join(FAKE_HOME, '.redlog')
const TOKEN_PATH = path.join(RC, 'api-token')
const PORT_PATH = path.join(RC, 'api-port')
const readIf = (p: string): string | null => { try { return fs.readFileSync(p, 'utf8') } catch { return null } }

describeDB('api-server', () => {
  let tmpDir: string
  let base: string
  let authHeaders: Record<string, string>

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-api-'))
    initDB(tmpDir)
    const loot = new LootDetector()
    loot.configure({ identity: { projectId: 'proj-1', engagementId: 'eng-1', operatorId: 'op-primary' } })
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary', lootDetector: loot })
    const port = await api.startApiServer(0) // mints the primary operator + token
    // v0.14.3: since the "early API server start" change (main b3671d9), the
    // server starts before a project is open and every non-/api/health route
    // returns 503 until onApiProjectOpen() flips the gate. Production calls
    // this from the project-open code path; tests have to do it explicitly.
    api.onApiProjectOpen()
    base = `http://127.0.0.1:${port}`
    authHeaders = { Authorization: `Bearer ${api.getApiToken()}` }
  })

  afterAll(async () => {
    api.stopApiServer()
    // A text search opens the HTTP body index; Windows cannot delete it open.
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    closeDB()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  const post = (route: string, body: object) => fetch(`${base}${route}`, {
    method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  const get = (route: string) => fetch(`${base}${route}`, { headers: authHeaders })
  // A read answers with what `deliver` lets leave (Spec 077 T016), and a row with
  // no determined target is a question until the operator answers it. These
  // cases read rows back, so they answer for the rows they wrote.
  const answerDeliver = async (...ids: string[]): Promise<void> => {
    const { writeDeliveryMark } = await import('../src/core/delivery/marks')
    writeDeliveryMark({ decision: 'deliver', reason: 'answer', selector: { t: 'ids', ids } }, { engagementId: 'eng-1', operatorId: 'op-primary' })
  }

  it('answers unknown route for a valid session registration request', async () => {
    const r = await post('/api/session/register', { session_id: 'ordinary-session' })
    expect(r.status).toBe(404)
    expect(await r.json()).toEqual({ error: 'Unknown route: POST /api/session/register' })
  })

  // D9d: the shell hook reads the first bytes of this answer. The key is first
  // and only on a command_start the live scope explicitly excludes.
  it('marks the 201 of a command_start that hit an explicitly excluded target', async () => {
    const { ScopePolicy } = await import('../src/core/alert/policies')
    const { configureIngest, _resetIngest } = await import('../src/core/ingest')
    const policy = new ScopePolicy()
    policy.configure({ targets: ['10.0.0.0/24'], excludeTargets: ['10.9.8.7'] })
    configureIngest({ alertRuntime: { dispatchTargetHit: () => undefined, scopeExcludes: (t) => policy.excludes(t) } })
    try {
      const send = async (data: object) => {
        const r = await post('/api/events', { agent_type: 'shell', data })
        expect(r.status).toBe(201)
        return r.text()
      }
      const excluded = await send({ subtype: 'command_start', command: 'curl https://10.9.8.7/x', terminal_id: 'scope-t1', pid: 51 })
      expect(excluded.startsWith('{"scope_excluded":"10.9.8.7",')).toBe(true)
      expect(await send({ subtype: 'command_start', command: 'curl https://10.0.0.5/x', terminal_id: 'scope-t2', pid: 52 })).not.toContain('scope_excluded')
      expect(await send({ subtype: 'command_start', command: 'curl https://192.0.2.9/x', terminal_id: 'scope-t3', pid: 53 })).not.toContain('scope_excluded')
      expect(await send({ subtype: 'command_end', command: 'curl https://10.9.8.7/x', terminal_id: 'scope-t1', exit_code: 0 })).not.toContain('scope_excluded')
      const stored = queryEvents({ agentType: 'shell', limit: 50 })
      expect(stored.length).toBeGreaterThan(0)
      expect(JSON.stringify(stored)).not.toContain('scope_excluded')

      // The hook prints the value in the operator's terminal, so the server
      // offers only a host-like one, whatever the scope says about it. The
      // target here is the client's own `detectedTarget`: the command names no
      // host, so ingest leaves it as sent.
      configureIngest({ alertRuntime: { dispatchTargetHit: () => undefined, scopeExcludes: () => true } })
      const plain = await send({ subtype: 'command_start', command: 'true', detectedTarget: 'host.example', terminal_id: 'scope-t4', pid: 54 })
      expect(plain.startsWith('{"scope_excluded":"host.example",')).toBe(true)
      const odd = await send({ subtype: 'command_start', command: 'false', detectedTarget: 'host example\u001b[31m', terminal_id: 'scope-t5', pid: 55 })
      expect(odd).not.toContain('scope_excluded')
    } finally { _resetIngest() }
  })

  it('rejects malformed or disallowed events without changing capture health', async () => {
    const capture = async () => (await (await get('/api/capture')).json()).lastDbError
    const before = await capture()
    for (const [body, status] of [
      [{ agent_type: 'external', data: [] }, 400],
      [{ agent_type: 'never-registered' }, 403],
      [{ agent_type: 'system', data: { subtype: 'not-a-heartbeat' } }, 403],
      [{ agent_type: 'marker', data: { subtype: 'amended' } }, 403]
    ] as const) {
      expect((await post('/api/events', body)).status).toBe(status)
      expect(await capture()).toEqual(before)
    }
  })

  it.each([
    ['/api/events', { data: {}, extra: true }, 'extra'],
    ['/api/marker', { title: 'typos', target: 'host.test', note: 'detail' }, 'target (use target_id), note (use notes)'],
    ['/api/loot/scan', { text: 'plain text', target_id: 'host.test' }, 'target_id (use targetId)'],
    ['/api/http-verify', { scheme: 'https', nonce: 'rv-abcdefgh1234', userAgent: 'Example' }, 'userAgent (use user_agent)'],
    ['/api/recording', { action: 'pause', unexpected: true }, 'unexpected'],
    ['/api/terminal/replay', { eventId: 'absent', event_id: 'typo' }, 'event_id (use eventId)'],
    ['/api/sanitize', { event_ids: [], dry_run: true, extra: true }, 'extra']
  ] as const)('rejects unknown JSON fields on %s', async (route, body, field) => {
    const before = getEventCount()
    const r = await post(route, body)
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ error: `Unknown field(s): ${field}` })
    expect(getEventCount()).toBe(before)
  })

  it('rejects filters that the export endpoints cannot apply', async () => {
    const before = getEventCount()
    const exportsDir = path.join(tmpDir, 'exports')
    const artifacts = () => fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir).sort() : []
    const beforeArtifacts = artifacts()
    for (const [r, fields] of [
      [await post('/api/export/bundle', { since: 1, before: 7_200_001 }), 'since, before'],
      [await post('/api/export/bundle?target_id=one.test', {}), 'target_id'],
      [await get('/api/export/har?status=500&range=2h'), 'status, range']
    ] as const) {
      expect(r.status).toBe(400)
      expect(await r.json()).toEqual({ error: `Unknown field(s): ${fields}` })
    }
    expect(getEventCount()).toBe(before)
    expect(artifacts()).toEqual(beforeArtifacts)
  })

  it('applies the project export policy to HAR flows and evidence bundle rows', async () => {
    const { DEFAULT_CONFIG, saveConfig } = await import('../src/core/config')
    const personal = 'personal.export.test'
    const exception = 'work.export.test'
    saveConfig(tmpDir, {
      ...DEFAULT_CONFIG,
      scope: { ...DEFAULT_CONFIG.scope, targets: [exception], personalDomains: ['*.export.test'] }
    })
    try {
      const flows: string[] = []
      const eventIds: string[] = []
      for (const target_id of [personal, exception]) {
        const flow_id = `flow-${target_id}`
        flows.push(flow_id)
        const r = await post('/api/events', {
          agent_type: 'scanner', target_id,
          data: { subtype: 'http_request_start', flow_id, method: 'GET', url: `https://${target_id}/sample` }
        })
        expect(r.status).toBe(201)
        eventIds.push((await r.json()).id)
      }
      const har = await get('/api/export/har')
      expect(har.status).toBe(200)
      const entries = (await har.json()).log.entries.map(({ _redlog }: { _redlog: { flowId: string } }) => _redlog.flowId)
      expect(entries).not.toContain(flows[0])
      expect(entries).toContain(flows[1])
      const bundle = await post('/api/export/bundle', {})
      expect(bundle.status).toBe(201)
      const { outDir, manifest } = await bundle.json()
      const logged = fs.readFileSync(path.join(outDir, 'events_logged.jsonl'), 'utf8')
      expect(logged).not.toContain(eventIds[0])
      expect(logged).toContain(eventIds[1])
      // The personal flow is outside the scope, so it is not delivered; the
      // bundle counts it as withheld, not as a personal drop (Spec 077 FR-042).
      expect(manifest).not.toHaveProperty('personalDropped')
      expect(manifest).toMatchObject({ bundleVersion: 5, evidence: { selection: 'filtered' } })
    } finally { fs.rmSync(path.join(tmpDir, 'config.yaml'), { force: true }) }
  })

  it('directs HTTP status searches to HTTP history or HAR while allowing quoted text', async () => {
    const saved = await post('/api/events', { data: { command: 'example status:500 literal token' } })
    expect(saved.status).toBe(201)
    const { id } = await saved.json()
    await answerDeliver(id)
    for (const token of ['status:500', 'STATUS:5xx']) {
      const response = await get(`/api/events/search?q=${encodeURIComponent(token)}`)
      expect(response.status).toBe(400)
      const error = await response.json()
      expect(error).toMatchObject({ reason: 'unsupported-field', token })
      expect(error.error).toContain('HTTP history or HAR export')
    }
    for (const q of ['"status:500"', 'literal token', 'https://example.test', 'method:GET', 'admin:admin']) {
      const response = await get(`/api/events/search?q=${encodeURIComponent(q)}`)
      expect(response.status).toBe(200)
      if (q === '"status:500"' || q === 'literal token') expect((await response.json()).events.map((row: { id: string }) => row.id)).toContain(id)
    }
  })

  it('rejects events pinned to a different engagement before ingest', async () => {
    const before = getEventCount()
    const response = await fetch(`${base}/api/events`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json', 'X-Redlog-Engagement': 'other-client' },
      body: JSON.stringify({ agent_type: 'shell', data: { subtype: 'session_output', stdout: 'cross-project-canary' } })
    })
    expect(response.status).toBe(409)
    expect(getEventCount()).toBe(before)
  })

  it('rechecks pinned identity after an in-flight body spans a project switch', async () => {
    const before = getEventCount()
    let finish!: () => void
    const response = new Promise<number | undefined>((resolve, reject) => {
      const req = request(`${base}/api/events`, { method: 'POST', headers: {
        ...authHeaders, 'Content-Type': 'application/json', 'X-Redlog-Engagement': 'eng-1'
      } }, res => { res.resume(); resolve(res.statusCode) })
      req.on('error', reject)
      req.write('{"agent_type":"shell",')
      finish = () => req.end('"data":{"subtype":"session_output","stdout":"inflight-canary"}}')
    })
    try {
      await new Promise(resolve => setTimeout(resolve, 100))
      api.configureApi({ engagementId: 'eng-2', operatorId: 'op-primary', operatorName: 'Primary' })
      finish()
      expect(await response).toBe(409)
      expect(getEventCount()).toBe(before)
    } finally {
      api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary' })
    }
  })

  // The same switch, on the other routes that write after reading a body. The
  // marker one wrote into the next project under the operator its token named
  // in the previous one.
  for (const [route, first, rest] of [
    ['/api/marker', '{"title":', '"inflight marker"}'],
    ['/api/sanitize', '{"event_ids":', '[],"dry_run":false}']
  ] as const) {
    it(`refuses ${route} when its body spans a project switch`, async () => {
      const before = getEventCount()
      let finish!: () => void
      const response = new Promise<number | undefined>((resolve, reject) => {
        const req = request(`${base}${route}`, { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' } },
          res => { res.resume(); resolve(res.statusCode) })
        req.on('error', reject)
        req.write(first)
        finish = () => req.end(rest)
      })
      try {
        await new Promise(resolve => setTimeout(resolve, 100))
        api.configureApi({ engagementId: 'eng-2', operatorId: 'op-primary', operatorName: 'Primary' })
        finish()
        expect(await response).toBe(409)
        expect(getEventCount()).toBe(before)
      } finally {
        api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary' })
      }
    })
  }

  it('refuses a queued payload captured for another engagement even without a pinned header', async () => {
    const before = getEventCount()
    const response = await fetch(`${base}/api/events`, {
      method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_type: 'shell', _identity: { engagementId: 'other-client' }, data: { subtype: 'command_end', command: 'must stay with other client' } })
    })
    expect(response.status).toBe(409)
    expect(getEventCount()).toBe(before)
  })

  it('acknowledges an unrecorded owned pane without asking its hook to spool and replay it', async () => {
    const { configureIngest } = await import('../src/core/ingest')
    const before = getEventCount()
    configureIngest({ terminalLifecycle: { prepare: () => false, recorded: () => undefined } })
    try {
      const response = await fetch(`${base}/api/events`, {
        method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_type: 'shell', data: { source: 'builtin-terminal', terminalId: 'failed-pane', subtype: 'command_start', command: 'deliberately unrecorded' } })
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ recording: false, skipped: 'terminal not recording' })
      expect(getEventCount()).toBe(before)
    } finally { configureIngest({ terminalLifecycle: null }) }
  })

  it('answers the removed bookmark routes as unknown routes', async () => {
    const c = await fetch(`${base}/api/bookmarks`, {
      method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'B1', url: 'https://x' })
    })
    expect(c.status).toBe(404)
    expect(await c.json()).toEqual({ error: 'Unknown route: POST /api/bookmarks' })
    const l = await fetch(`${base}/api/bookmarks`, { headers: authHeaders })
    expect(l.status).toBe(404)
    expect(await l.json()).toEqual({ error: 'Unknown route: GET /api/bookmarks' })
    expect((await fetch(`${base}/api/quickmarks`, { headers: authHeaders })).status).toBe(404)
  })

  // #220: a capture check from the mitmproxy addon is handed to the screen
  // that asked for it. It is not engagement traffic and must not be recorded.
  it('hands a capture check to the sink without recording it', async () => {
    const got: unknown[] = []
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', httpVerifySink: (r) => got.push(r) })
    const before = getEventCount()
    const post = (body: unknown, headers: Record<string, string> = authHeaders): Promise<Response> =>
      fetch(`${base}/api/http-verify`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

    expect((await post({ scheme: 'http', nonce: 'rv-abcdefgh1234' }, {})).status).toBe(401)
    expect((await post({ scheme: 'http', nonce: 'x' })).status).toBe(400)
    expect((await post({ scheme: 'ftp', nonce: 'rv-abcdefgh1234' })).status).toBe(400)
    expect((await post({ scheme: 'https', nonce: 'rv-abcdefgh1234', user_agent: 'curl/8.5.0' })).status).toBe(200)
    expect((await post({ scheme: 'https', rejected: true })).status).toBe(200)

    expect(got).toEqual([
      expect.objectContaining({ scheme: 'https', nonce: 'rv-abcdefgh1234', userAgent: 'curl/8.5.0' }),
      expect.objectContaining({ scheme: 'https', rejected: true })
    ])
    expect(getEventCount()).toBe(before)
  })

  // A check that passes while recording is paused would light "verified" for a
  // path whose traffic is being dropped.
  it('does not count a capture check while recording is paused', async () => {
    const { eventBus } = await import('../src/core/event-bus')
    const got: unknown[] = []
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', httpVerifySink: (r) => got.push(r) })
    const post = (): Promise<Response> =>
      fetch(`${base}/api/http-verify`, { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ scheme: 'https', nonce: 'rv-abcdefgh1234' }) })
    eventBus.pause('ui')
    try {
      const r = await post()
      expect(r.status).toBe(200)
      expect(await r.json()).toMatchObject({ ok: true, skipped: 'recording paused' })
      expect(got).toEqual([])
    } finally { eventBus.resume('ui') }
    await post()
    expect(got).toHaveLength(1)
  })

  it('does not expose an API that grants global AI directory permission', async () => {
    for (const method of ['GET','POST','DELETE']) {
      const response = await fetch(base+'/api/watchpath',{method,headers:{...authHeaders,'content-type':'application/json'},...(method === 'GET' ? {} : {body:JSON.stringify({path:tmpDir})})})
      expect(response.status).toBe(404)
    }
  })

  it('serves /api/health without auth', async () => {
    const r = await fetch(`${base}/api/health`)
    expect(r.status).toBe(200)
    expect((await r.json()).ok).toBe(true)
  })

  it('rejects a protected route with no token (401)', async () => {
    const r = await fetch(`${base}/api/whoami`)
    expect(r.status).toBe(401)
  })

  it('rejects an invalid token (401)', async () => {
    const r = await fetch(`${base}/api/whoami`, { headers: { Authorization: 'Bearer not-a-real-token' } })
    expect(r.status).toBe(401)
  })

  it('resolves the operator from a valid bearer token', async () => {
    const r = await fetch(`${base}/api/whoami`, { headers: authHeaders })
    expect(r.status).toBe(200)
    const body = await r.json()
    expect(body.operator.id).toBe('op-primary')
    expect(body.engagementId).toBe('eng-1')
  })

  it('detects loot via POST /api/loot/scan', async () => {
    const r = await fetch(`${base}/api/loot/scan`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'db dump leaked AKIAIOSFODNN7EXAMPLE plus flag{demo}' })
    })
    expect(r.status).toBe(200)
    const findings = (await r.json()).findings as Array<{ type: string }>
    expect(findings.some((f) => f.type === 'aws_key')).toBe(true)
  })

  it('returns an event count for the authed operator', async () => {
    const r = await fetch(`${base}/api/events/count`, { headers: authHeaders })
    expect(r.status).toBe(200)
    expect(typeof (await r.json()).count).toBe('number')
  })

  it('records a command that names a target, and the scope dispatch it triggers', async () => {
    // The path that was broken and that nothing here covered: posting a shell
    // command with a detectable target runs the scope-signal dispatch and the
    // credential producer. Both live past the insert, so an exception there
    // returns 500 and silently stops capture — which only the e2e noticed.
    const r = await fetch(`${base}/api/events`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent_type: 'shell',
        data: { subtype: 'command_start', command: 'mysql -h db.example -u root -p placeholderpw' }
      })
    })
    expect(r.status, await r.text()).toBe(201)

    // And the derived row it produces: a credential use, masked.
    const creds = queryEvents({ limit: 50, tier: 'all' }).filter((e) => e.agentType === 'credential_use')
    expect(creds.length, 'no credential_use event was produced').toBeGreaterThan(0)
    expect(JSON.stringify(creds[0].data)).not.toContain('placeholderpw')
  })

  it('accepts a marker but refuses a marker amendment', async () => {
    // A marker is operator-authored and authoritative, and an amendment claims
    // to be an operator changing what a finding says. Validating a forged one
    // would only make it well-formed — any token holder could still re-title
    // someone else's finding and have the chain record it as their words.
    const marker = await fetch(`${base}/api/events`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_type: 'marker', data: { title: 'posted by a tool', severity: 'info' } })
    })
    expect(marker.status).toBe(201)
    const markerId = (await marker.json()).id as string

    const before = getEventCount()
    const forged = await fetch(`${base}/api/events`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_type: 'marker', data: { subtype: 'amended', markerId, title: 'forged' } })
    })
    expect(forged.status).toBe(403)
    expect(getEventCount(), 'a refused amendment must write nothing').toBe(before)
  })

  // Spec 026. The local API is where scripts and external tools search, so it
  // answers the same query language the app does — a condition resolves the
  // field, and a record merely quoting the id is not a match.
  it('searches with the same query language as the app', async () => {
    const { insertEvent } = await import('../src/core/db/event-write')
    const owner = insertEvent('agent', { subtype: 'assistant_message', session_id: 'API-S1', full: 'alpha' },
      { operatorId: 'op-primary', engagementId: 'eng-1' })!
    const other = insertEvent('agent', { subtype: 'assistant_message', session_id: 'API-S2', full: 'this one only mentions API-S1' },
      { operatorId: 'op-primary', engagementId: 'eng-1' })!
    await answerDeliver(owner.id, other.id)
    const r = await fetch(`${base}/api/events/search?q=${encodeURIComponent('session:API-S1')}`, { headers: authHeaders })
    expect(r.status).toBe(200)
    const body = await r.json() as { events: Array<{ id: string }> }
    expect(body.events.map((e) => e.id)).toEqual([owner.id])
  })

  // Constitution IV: a bounded query says whether it is complete. Without it, a
  // script asking for 2 of 3 matches cannot tell a full page from the answer.
  it('says when there is more, and pages with the cursor', async () => {
    const { insertEvent } = await import('../src/core/db/event-write')
    const paged = [1, 2, 3].map((n) => insertEvent('agent', { subtype: 'assistant_message', session_id: 'PAGE', full: `pagingterm ${n}` },
      { operatorId: 'op-primary', engagementId: 'eng-1' })!.id)
    await answerDeliver(...paged)
    type Page = { events: Array<{ id: string }>; hasMore: boolean; nextCursor: string | null }
    const first = await (await fetch(`${base}/api/events/search?q=pagingterm&limit=2`, { headers: authHeaders })).json() as Page
    expect(first.events).toHaveLength(2)
    expect(first.hasMore).toBe(true)
    const rest = await (await fetch(
      `${base}/api/events/search?q=pagingterm&limit=2&cursor=${encodeURIComponent(first.nextCursor ?? '')}`,
      { headers: authHeaders }
    )).json() as Page
    expect(rest.events).toHaveLength(1)
    expect(rest.hasMore).toBe(false)
    expect(new Set([...first.events, ...rest.events].map((e) => e.id)).size).toBe(3)
  })

  it('refuses a cursor it cannot read instead of starting over', async () => {
    const r = await fetch(`${base}/api/events/search?q=pagingterm&cursor=not-a-cursor`, { headers: authHeaders })
    expect(r.status).toBe(400)
  })

  it('rejects a half-typed condition instead of searching for its text', async () => {
    const r = await fetch(`${base}/api/events/search?q=${encodeURIComponent('session:')}`, { headers: authHeaders })
    expect(r.status).toBe(400)
    const body = await r.json() as { error: string; reason?: string }
    expect(body.reason).toBe('empty-condition-value')
  })

  it('reports saved-body search catch-up until results are complete', async () => {
    const { closeHttpBodyIndex, startHttpBodyIndexCatchUp } = await import('../src/core/http-body-index')
    const { savedBody } = await import('./helpers/body-index-work')
    const { insertEvent } = await import('../src/core/db/event-write')
    closeHttpBodyIndex()
    fs.rmSync(path.join(tmpDir, 'http-body-index.db'), { force: true })
    const inserted = ['firstbodyword', 'secondbodyword', 'latebodyword'].map(word =>
      insertEvent('scanner', {
        subtype: 'http_response', url: 'http://local.test/', response_body_ref: savedBody(tmpDir, word)
      }, { engagementId: 'eng-1', operatorId: 'op-primary' })!)

    await answerDeliver(...inserted.map((row) => row.id))
    const queue: Array<() => void> = []
    let now = 0
    startHttpBodyIndexCatchUp(tmpDir, {
      isCurrent: () => true, schedule: run => { queue.push(run) }, now: () => now++, inlineMs: 1
    })
    try {
      const url = `${base}/api/events/search?q=latebodyword`
      const partial = await fetch(url, { headers: authHeaders })
      expect(partial.status).toBe(200)
      expect(await partial.json()).toMatchObject({ count: 0, events: [], hasMore: false, behind: { rows: 2, total: 3 } })

      for (let i = 0; queue.length && i <= inserted.length; i++) queue.shift()!()
      expect(queue).toHaveLength(0)
      const complete = await fetch(url, { headers: authHeaders })
      expect(complete.status).toBe(200)
      const body = await complete.json()
      expect(body).toMatchObject({ count: 1, events: [{ id: inserted.at(-1)!.id }], hasMore: false })
      expect(body).not.toHaveProperty('behind')
    } finally { closeHttpBodyIndex() }
  })

  // Spec 077 Q15, owner ruling 2026-12-04: the route answers with a count and
  // nothing about what was observed. The hosts and the command text of
  // out-of-scope activity do not leave through it.
  describe('GET /api/scope', () => {
    // Every method AlertRuntimeSlice declares, plus the `scopeObservations()`
    // the route used to call. The extra method is the point: it must not be
    // called, and the case below proves it by watching.
    const makeRuntime = (): {
      ipStatus: () => unknown
      scopeObservationCount: () => number
      dispatchTargetHit: () => void
      scopeObservations: () => unknown[]
      observationsCalls: number
    } => ({
      ipStatus: () => null,
      scopeObservationCount: () => 3,
      dispatchTargetHit: () => {},
      observationsCalls: 0,
      scopeObservations() {
        this.observationsCalls++
        return [{ target: 'observed-host.invalid', command: 'nmap -sV observed-host.invalid', timestamp: 1_700_000_000_000, distance: 'unrelated' }]
      }
    })

    it('answers with the declared targets and a count, and no other key', async () => {
      const runtime = makeRuntime()
      api.configureApi({
        engagementId: 'eng-1',
        operatorId: 'op-primary',
        alertRuntime: runtime,
        configLoader: { getConfig: () => ({}), getTargets: () => ['target.test'] }
      })
      const r = await get('/api/scope')
      expect(r.status).toBe(200)
      expect(await r.json()).toEqual({ configured: true, targets: ['target.test'], violationCount: 3 })
    })

    it('does not read or return what was observed', async () => {
      const runtime = makeRuntime()
      api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', alertRuntime: runtime })
      const r = await get('/api/scope')
      expect(r.status).toBe(200)
      const raw = await r.text()
      expect(runtime.observationsCalls, 'the route called scopeObservations()').toBe(0)
      expect(raw).not.toContain('observed-host.invalid')
      expect(raw).not.toContain('nmap -sV')
    })
  })
})
