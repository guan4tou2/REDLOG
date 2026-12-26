// Spec 071 T040 (US4, FR-070, SC-006): every API route declares the one
// capability it needs, and a source credential of any class is refused (403)
// on every route that is not a write, before the route does anything.
//
// The operator's token keeps every capability: the hooks, the CLI, the
// built-in terminal and everything else that holds `~/.redlog/api-token` today
// must see no change until T043/T044 move them.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-routecap-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

const ROOT = path.join(__dirname, '..')
const CAPABILITIES = ['append', 'read', 'control', 'export', 'admin', 'seed']

let api: typeof import('../src/core/api-server')
let db: typeof import('../src/core/db/index')
let operators: typeof import('../src/core/db/operators')
let events: typeof import('../src/core/db/events')
let creds: typeof import('../src/core/credentials')
let eventBus: typeof import('../src/core/event-bus').eventBus
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  db = await import('../src/core/db/index')
  api = await import('../src/core/api-server')
  operators = await import('../src/core/db/operators')
  events = await import('../src/core/db/events')
  creds = await import('../src/core/credentials')
  eventBus = (await import('../src/core/event-bus')).eventBus
  dbAvailable = true
}
const listen = requires('listen')
const describeDB = dbAvailable ? listen.describe : describe.skip

interface Rule { method: string; path: string; capability: string; sources?: readonly string[] }
const routes = (): readonly Rule[] => api.ROUTES

/** One producer per FR-071 class. */
const SOURCES: ReadonlyArray<{ producer: string; kinds?: string[]; project?: string; writes: { agent_type: string; data: Record<string, unknown> } }> = [
  { producer: 'shell', writes: { agent_type: 'shell', data: { subtype: 'command_start', command: 'id -u', command_id: 'c-shell' } } },
  { producer: 'builtin-terminal', writes: { agent_type: 'shell', data: { subtype: 'command_start', command: 'id -g', command_id: 'c-bt' } } },
  { producer: 'http-proxy', writes: { agent_type: 'dns', data: { subtype: 'dns_query', query: 'example.test' } } },
  { producer: 'pcap-agent', writes: { agent_type: 'pcap', data: { subtype: 'udp_flow', dst: '192.0.2.1' } } },
  { producer: 'plugin:fixture', kinds: ['scanner:packet_flow'], writes: { agent_type: 'scanner', data: { subtype: 'packet_flow', dst: '192.0.2.2' } } },
  { producer: 'remote:jumpbox', project: 'eng-1', writes: { agent_type: 'shell', data: { subtype: 'command_start', command: 'id -n', command_id: 'c-remote' } } },
  { producer: 'agent-tools', writes: { agent_type: 'agent', data: { subtype: 'tool_call', tool: 'fixture' } } },
  { producer: 'legacy', writes: { agent_type: 'external', data: { subtype: 'fixture' } } }
]

describeDB('route capabilities (Spec 071 T040)', () => {
  let tmpDir: string
  let base: string
  let operatorToken: string
  const secondaryToken = 'f'.repeat(64)  // obviously fake
  const bearer: Record<string, string> = {}

  const call = (method: string, route: string, token: string | null, body?: unknown) => fetch(`${base}${route}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const concrete = (p: string): string => p.replace(':sha', 'a'.repeat(64)).replace(':id', 'fixture-anchor')

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-routecap-proj-'))
    db.initDB(tmpDir)
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary', testHooks: false })
    const port = await api.startApiServer(0)
    api.onApiProjectOpen()
    base = `http://127.0.0.1:${port}`
    operatorToken = api.getApiToken()
    operators.createOperator({ id: 'op-second', name: 'Second', token: secondaryToken })
    for (const s of SOURCES) {
      creds.issueCredential({ producer: s.producer, kinds: s.kinds, project: s.project })
      bearer[s.producer] = fs.readFileSync(creds.credentialFilePath(s.producer), 'utf8').trim()
    }
  })

  afterAll(async () => {
    api.stopApiServer()
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    db.closeDB()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  // --- What holds today and must keep holding -----------------------------

  it('without a bearer, every route but health is 401, OPTIONS included', async () => {
    for (const [m, r] of [['GET', '/api/events'], ['POST', '/api/events'], ['GET', '/api/whoami'], ['POST', '/api/recording'], ['POST', '/api/export/bundle'], ['GET', '/api/nope']]) {
      expect((await call(m, r, null)).status, `${m} ${r}`).toBe(401)
      expect((await call(m, r, 'rlc1.not-a-credential')).status, `${m} ${r} malformed`).toBe(401)
    }
    const lower = await fetch(`${base}/api/events`, { headers: { Authorization: `bearer ${operatorToken}` } })
    expect(lower.status).toBe(401)
    expect((await call('GET', '/api/health', null)).status).toBe(200)
    // No preflight path: OPTIONS is behind the token like any other method.
    expect((await call('OPTIONS', '/api/export/bundle', null)).status).toBe(401)
  })

  it('the operator token and a secondary operator token still read, control and write', async () => {
    for (const token of [operatorToken, secondaryToken]) {
      expect((await call('GET', '/api/events', token)).status).toBe(200)
      expect((await call('GET', '/api/recording', token)).status).toBe(200)
      expect((await call('GET', '/api/whoami', token)).status).toBe(200)
      expect((await call('POST', '/api/events', token, { agent_type: 'external', data: { subtype: 'op-compat', n: token.length } })).status).toBe(201)
      // The two refusals the event route already had keep their text.
      const sys = await call('POST', '/api/events', token, { agent_type: 'system', data: { subtype: 'forged' } })
      expect(sys.status).toBe(403)
      expect((await sys.json()).error).toBe('agent_type "system" is not allowed via external API')
      const amend = await call('POST', '/api/events', token, { agent_type: 'marker', data: { subtype: 'amended' } })
      expect(amend.status).toBe(403)
      expect((await amend.json()).error).toBe('marker amendments are written only from the app')
    }
    const who = await (await call('GET', '/api/whoami', operatorToken)).json()
    expect(who).toMatchObject({ operator: { id: 'op-primary' }, engagementId: 'eng-1' })
  })

  it('no outside door writes a cleanup to-do: a marker category is refused with 400 and nothing lands (Spec 081 FR-003, FR-004)', async () => {
    const before = events.getEventCount()
    const marker = await call('POST', '/api/marker', operatorToken, { title: 'Delete shell.php', category: 'cleanup' })
    expect(marker.status).toBe(400)
    for (const token of [operatorToken, bearer['agent-tools'], bearer.legacy]) {
      const posted = await call('POST', '/api/events', token, { agent_type: 'marker', data: { title: 'Delete shell.php', category: 'cleanup' } })
      expect(posted.status).toBe(400)
      expect(await posted.json()).toMatchObject({ field: 'category' })
    }
    expect(events.getEventCount()).toBe(before)
    // A marker without the field still lands, as before.
    expect((await call('POST', '/api/events', operatorToken, { agent_type: 'marker', data: { title: 'plain' } })).status).toBe(201)
  })

  const NOT_ROUTES: ReadonlyArray<[string, string]> = [['GET', '/api/events/'], ['GET', '/API/events'], ['GET', '/api//events'], ['GET', '/api/%65vents'],
    ['HEAD', '/api/events'], ['PUT', '/api/events'], ['DELETE', '/api/recording'], ['GET', '/api/export/bundle'],
    ['POST', '/api/events/seed'], ['GET', '/api/anchors/x/y/ots'], ['GET', '/api/http-body/ABC']]

  it('a path that only resembles a route, or another method on it, is not a route', async () => {
    for (const [m, r] of NOT_ROUTES) expect((await call(m, r, operatorToken)).status, `${m} ${r}`).toBe(404)
  })

  // --- What T042 adds -------------------------------------------------------

  // #294: the closed set is the capabilities some route needs, and no more.
  // `sanitize` stayed in it after /api/sanitize was removed (Spec 077 T055).
  it('every capability in the closed set is one some route needs', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src', 'core', 'api-server.ts'), 'utf8')
    const line = /export type Capability = ([^\n]+)/.exec(source)?.[1] ?? ''
    const declared = [...line.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort()
    const needed = [...new Set(routes().map((r) => r.capability).filter((c) => c !== 'public'))].sort()
    expect(declared).toEqual(needed)
    expect([...CAPABILITIES].sort()).toEqual(needed)
  })

  it('every route declares exactly one capability from the closed set', () => {
    const rules = routes()
    expect(rules.length).toBeGreaterThan(25)
    const seen = new Set<string>()
    for (const rule of rules) {
      const id = `${rule.method} ${rule.path}`
      expect(seen.has(id), id).toBe(false)
      seen.add(id)
      expect(rule.capability === 'public' || CAPABILITIES.includes(rule.capability), id).toBe(true)
    }
    // The dispatch conditions are the same set as the table, spelled the way
    // test/api-entry-contract.test.ts reads them: a path literal after
    // `route ===`, or a `route.match(/…/)` whose regex is the row's pattern.
    const source = fs.readFileSync(path.join(ROOT, 'src/core/api-server.ts'), 'utf8').replace(/\r\n/g, '\n')
    // Each arm is exactly `route === P && req.method === M`, so no arm can take
    // a request another row authorized; the event route and its seed door are
    // the two spelled otherwise, and are pinned as they are.
    const literal = [...source.matchAll(/if \(route === '([^']+)' && req\.method === '([A-Z]+)'\) \{/g)].map((m) => `${m[2]} ${m[1]}`)
    const SEED = "const e2eSeed = testHooksEnabled && route === '/api/events/seed' && req.method === 'POST'"
    const EVENTS = "if ((route === '/api/events' || e2eSeed) && req.method === 'POST') {"
    expect(source.split(SEED).length - 1).toBe(1)
    expect(source.split(EVENTS).length - 1).toBe(1)
    literal.push('POST /api/events', 'POST /api/events/seed')
    const regex = [...source.matchAll(/const (\w+) = route\.match\(\/(.+?)\/\)\n\s*if \(\1 && req\.method === '([A-Z]+)'\) \{/g)].map((m) => `${m[3]} ${m[2]}`)
    expect(literal.length).toBe((source.match(/\broute === /g) ?? []).length)
    expect(regex.length).toBe((source.match(/\broute\.match\(/g) ?? []).length)
    expect(source).not.toMatch(/\b(route|pathname)\.(startsWith|endsWith|includes|indexOf)\(|switch \(route\)|case '\/api/)
    expect(source).not.toMatch(/(url\.pathname|req\.url) ===/)
    const asSource = (p: string): string => p.includes(':')
      ? `^${p.split('/').map((seg) => (seg === ':sha' ? '([a-f0-9]{64})' : seg === ':id' ? '([^/]+)' : seg)).join('\\/')}$`
      : p
    expect([...new Set([...literal, ...regex])].sort()).toEqual([...seen].map((id) => {
      const [m, p] = id.split(' ')
      return `${m} ${asSource(p)}`
    }).sort())
    // The reference's summary lists the same routes with the same capability.
    const doc = fs.readFileSync(path.join(ROOT, 'docs/api-reference.md'), 'utf8')
    const summary = doc.slice(doc.indexOf('## Endpoint Summary'))
    const rows = [...summary.matchAll(/^\| (GET|POST) \| `([^`]+)` \| ([a-z]+) \|/gm)]
      .map((m) => `${m[1]} ${m[2].replace('<sha>', ':sha')} ${m[3]}`)
    // The test-only seed route is not documented.
    expect(rows.sort()).toEqual(rules.filter((r) => !('testOnly' in r)).map((r) => `${r.method} ${r.path} ${r.capability === 'public' ? 'none' : r.capability}`).sort())
  })

  it('every source class gets 403 on every route that is not a write, and nothing changes (SC-006)', async () => {
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', testHooks: true })
    try {
      const rules = routes().filter((r) => r.capability !== 'append' && r.capability !== 'public')
      expect(rules.length).toBeGreaterThan(20)
      expect(rules.some((r) => r.path === '/api/events/seed')).toBe(true)
      const paused = eventBus.paused
      const count = events.getEventCount()
      for (const s of SOURCES) {
        for (const rule of rules) {
          const res = await call(rule.method, concrete(rule.path), bearer[s.producer], rule.method === 'POST' ? {} : undefined)
          expect(res.status, `${s.producer} ${rule.method} ${rule.path}`).toBe(403)
          expect((await res.json()).capability, `${s.producer} ${rule.method} ${rule.path}`).toBe(rule.capability)
        }
        // The pause toggle in particular: the body would have paused.
        expect((await call('POST', '/api/recording', bearer[s.producer], { action: 'pause' })).status).toBe(403)
      }
      expect(eventBus.paused).toBe(paused)
      expect(events.getEventCount()).toBe(count)
    } finally {
      api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', testHooks: false })
    }
  })

  it('on every append route, a source reaches the handler only where its class may write', async () => {
    // Expected from the table alone: the capability, then `sources`, then the
    // fixed kind a route writes, by the kind registry's writers (marker:
    // agent-tools and legacy; artifact_added: legacy).
    const appendRules = routes().filter((r) => r.capability === 'append')
    expect(appendRules.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      ['GET /api/whoami', 'POST /api/artifact', 'POST /api/events', 'POST /api/http-verify', 'POST /api/marker'])
    const mayReach = (rule: Rule, cls: string): boolean => {
      if (rule.sources && !rule.sources.includes(cls)) return false
      if (rule.path === '/api/marker') return cls === 'agent-tools' || cls === 'legacy'
      if (rule.path === '/api/artifact') return cls === 'legacy'
      return true
    }
    for (const s of SOURCES) {
      const cls = s.producer.split(':')[0]
      for (const rule of appendRules) {
        // A body no handler accepts: reaching the handler is a 400, not a 403.
        const res = await fetch(`${base}${rule.path}`, {
          method: rule.method,
          headers: { Authorization: `Bearer ${bearer[s.producer]}`, 'Content-Type': 'application/json' },
          ...(rule.method === 'POST' ? { body: '{"not": "accepted", "agent_type": 7}' } : {})
        })
        const reached = res.status !== 403 && res.status !== 401
        expect(reached, `${s.producer} ${rule.method} ${rule.path} -> ${res.status}`).toBe(mayReach(rule, cls))
      }
    }
  })

  it('the capability is checked before the body is read', async () => {
    for (const body of ['{not json', '[]', 'x'.repeat(64 * 1024)]) {
      const res = await fetch(`${base}/api/export/bundle`, {
        method: 'POST', headers: { Authorization: `Bearer ${bearer.shell}`, 'Content-Type': 'application/json' }, body
      })
      expect(res.status).toBe(403)
    }
    const qs = await call('GET', '/api/events?limit=1&agent_type=shell', bearer.shell)
    expect(qs.status).toBe(403)
  })

  it('a rotated credential keeps its previous generation through the grace, and a refused one is 401 everywhere', async () => {
    creds.issueCredential({ producer: 'plugin:rotating', kinds: ['scanner:packet_flow'] })
    const gen1 = fs.readFileSync(creds.credentialFilePath('plugin:rotating'), 'utf8').trim()
    creds.rotateCredential('plugin:rotating')
    const gen2 = fs.readFileSync(creds.credentialFilePath('plugin:rotating'), 'utf8').trim()
    const body = { agent_type: 'scanner', data: { subtype: 'packet_flow', dst: '192.0.2.10' } }
    expect((await call('POST', '/api/events', gen1, body)).status).toBe(201)
    expect((await call('POST', '/api/events', gen2, body)).status).toBe(201)
    expect((await call('GET', '/api/events', gen1)).status).toBe(403)
    creds.rotateCredential('plugin:rotating')
    for (const [m, r] of [['POST', '/api/events'], ['GET', '/api/events'], ['POST', '/api/recording'], ['GET', '/api/whoami']]) {
      expect((await call(m, r, gen1, m === 'POST' ? body : undefined)).status, `${m} ${r}`).toBe(401)
    }
  })

  it('each source class writes its own kinds and asks who it is', async () => {
    for (const s of SOURCES) {
      const res = await call('POST', '/api/events', bearer[s.producer], s.writes)
      expect(res.status, `${s.producer} ${await res.clone().text()}`).toBe(201)
      // A source learns the row's id and time, not the engagement, the
      // operator or the enrichment; the row is the primary operator's.
      const row = await res.json()
      expect(Object.keys(row).sort(), s.producer).toEqual(['id', 'timestamp'])
      expect(events.queryEventById(row.id)?.operatorId, s.producer).toBe('op-primary')
      const name = s.producer.startsWith('remote:') ? `remote-${s.producer.slice(7)}` : s.producer.split(':').pop()
      const beat = await call('POST', '/api/events', bearer[s.producer], { agent_type: 'system', data: { subtype: 'producer_heartbeat', producer: name } })
      expect(beat.status, `${s.producer} heartbeat`).toBe(201)
      // It beats for itself only. `legacy` is today's token, copied into
      // plugins that beat under their own names, and keeps doing so.
      if (s.producer !== 'legacy') {
        const forged = await call('POST', '/api/events', bearer[s.producer], { agent_type: 'system', data: { subtype: 'producer_heartbeat', producer: name === 'http-proxy' ? 'shell' : 'http-proxy' } })
        expect(forged.status, `${s.producer} forged heartbeat`).toBe(403)
      }
      const who = await call('GET', '/api/whoami', bearer[s.producer])
      expect(who.status).toBe(200)
      const body = await who.json()
      expect(body.credential).toMatchObject({ class: s.producer.split(':')[0], generation: 1 })
      expect(body.status).toBe('unknown')
      expect(body).not.toHaveProperty('engagementId')
      expect(body).not.toHaveProperty('operator')
    }
  })

  it('a source credential may not write a kind outside its scope', async () => {
    const refused: Array<[string, { agent_type: string; data: Record<string, unknown> }]> = [
      ['shell', { agent_type: 'pcap', data: { subtype: 'udp_flow' } }],
      ['shell', { agent_type: 'marker', data: { title: 'x' } }],
      ['shell', { agent_type: 'system', data: { subtype: 'forged' } }],
      ['agent-tools', { agent_type: 'marker', data: { subtype: 'amended' } }],
      ['http-proxy', { agent_type: 'shell', data: { subtype: 'command_start', command: 'id' } }],
      ['plugin:fixture', { agent_type: 'scanner', data: { subtype: 'c2_checkin' } }],
      ['legacy', { agent_type: 'loot', data: {} }]
    ]
    const count = events.getEventCount()
    for (const [producer, body] of refused) {
      expect((await call('POST', '/api/events', bearer[producer], body)).status, `${producer} ${body.agent_type}`).toBe(403)
    }
    expect(events.getEventCount()).toBe(count)
  })

  it('the write routes with a fixed kind follow the same scope', async () => {
    expect((await call('POST', '/api/marker', bearer['agent-tools'], { title: 'from a tool' })).status).toBe(201)
    for (const s of SOURCES) {
      if (s.producer === 'agent-tools' || s.producer === 'legacy') continue
      expect((await call('POST', '/api/marker', bearer[s.producer], { title: 'x' })).status, s.producer).toBe(403)
      expect((await call('POST', '/api/artifact', bearer[s.producer], { path: '/etc/hosts' })).status, s.producer).toBe(403)
      const verify = await call('POST', '/api/http-verify', bearer[s.producer], {})
      expect(verify.status, s.producer).toBe(s.producer === 'http-proxy' ? 400 : 403)
    }
  })

  it('a plugin\'s emits cannot claim a core kind the registry keeps from plugins', async () => {
    creds.issueCredential({ producer: 'plugin:greedy', kinds: ['shell:command_start', 'file_transfer:artifact_added', 'file_transfer:download', 'scanner:pcap_segment'] })
    const value = fs.readFileSync(creds.credentialFilePath('plugin:greedy'), 'utf8').trim()
    expect((await call('POST', '/api/events', value, { agent_type: 'shell', data: { subtype: 'command_start', command: 'greedy' } })).status).toBe(403)
    expect((await call('POST', '/api/events', value, { agent_type: 'file_transfer', data: { subtype: 'download', path: '/tmp/x' } })).status).toBe(403)
    expect((await call('POST', '/api/artifact', value, { path: '/etc/hosts' })).status).toBe(403)
    expect((await call('POST', '/api/events', value, { agent_type: 'scanner', data: { subtype: 'pcap_segment', path: '/tmp/seg.pcap' } })).status).toBe(201)
    // A subtype the registry does not list is still a row of its agent type.
    creds.issueCredential({ producer: 'plugin:sly', kinds: ['shell:', 'shell:*', 'marker:note', 'scanner:anything'] })
    const sly = fs.readFileSync(creds.credentialFilePath('plugin:sly'), 'utf8').trim()
    for (const body of [{ agent_type: 'shell', data: { command: 'sly' } }, { agent_type: 'shell', data: { subtype: 'whatever' } },
      { agent_type: 'marker', data: { subtype: 'note', title: 'sly' } }, { agent_type: 'scanner', data: { subtype: 'anything' } }]) {
      expect((await call('POST', '/api/events', sly, body)).status, JSON.stringify(body)).toBe(403)
    }
  })

  it('the operator token passes authorize on every declared route, and seed only with test hooks on', () => {
    const operator = operators.listOperators().find((o) => o.id === 'op-primary')!
    const principal = { kind: 'operator', operator } as Parameters<typeof api.authorize>[1]
    for (const hooks of [false, true]) {
      api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', testHooks: hooks })
      for (const rule of api.ROUTES) {
        const verdict = api.authorize(rule, principal)
        if (rule.capability === 'seed' && !hooks) expect(verdict?.capability, rule.path).toBe('seed')
        else expect(verdict, `${rule.method} ${rule.path} hooks=${hooks}`).toBeNull()
      }
    }
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', testHooks: false })
  })

  it('a remote credential writes only to the project it is bound to', async () => {
    creds.issueCredential({ producer: 'remote:elsewhere', project: 'eng-other' })
    const other = fs.readFileSync(creds.credentialFilePath('remote:elsewhere'), 'utf8').trim()
    const res = await call('POST', '/api/events', other, { agent_type: 'shell', data: { subtype: 'command_start', command: 'id' } })
    expect(res.status).toBe(403)
    const beat = await call('POST', '/api/events', other, { agent_type: 'system', data: { subtype: 'producer_heartbeat', producer: 'remote-elsewhere' } })
    expect(beat.status).toBe(403)
    expect((await call('GET', '/api/whoami', other)).status).toBe(200)
  })

  it('a revoked or rotated-out credential is refused on the next request', async () => {
    creds.issueCredential({ producer: 'plugin:revoked', kinds: ['scanner:packet_flow'] })
    const value = fs.readFileSync(creds.credentialFilePath('plugin:revoked'), 'utf8').trim()
    const body = { agent_type: 'scanner', data: { subtype: 'packet_flow', dst: '192.0.2.9' } }
    expect((await call('POST', '/api/events', value, body)).status).toBe(201)
    creds.revokeCredential('plugin:revoked')
    expect((await call('POST', '/api/events', value, body)).status).toBe(401)
    expect((await call('GET', '/api/whoami', value)).status).toBe(401)
  })

  it('the seed route needs the seed capability, which only the operator holds and only with test hooks on', async () => {
    const seedBody = { agent_type: 'system', data: { subtype: 'seeded-fixture' } }
    expect((await call('POST', '/api/events/seed', operatorToken, seedBody)).status).toBe(404)
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', testHooks: true })
    try {
      expect((await call('POST', '/api/events/seed', operatorToken, seedBody)).status).toBe(201)
      expect((await call('POST', '/api/events/seed', bearer.legacy, seedBody)).status).toBe(403)
    } finally {
      api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', testHooks: false })
    }
  })

  it('a source credential is answered 404, not 403, on what is not a route', async () => {
    for (const [m, r] of NOT_ROUTES) expect((await call(m, r, bearer.shell)).status, `${m} ${r}`).toBe(404)
  })

  it('no credential secret reaches the log', async () => {
    const spies = (['log', 'warn', 'error', 'info'] as const).map((k) => vi.spyOn(console, k))
    try {
      const forged = bearer.shell.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))
      await call('GET', '/api/events', bearer.shell)
      await call('GET', '/api/events', forged)
      await call('POST', '/api/events', bearer.shell, { agent_type: 'shell', data: { subtype: 'command_start', command: 'id', operator_id: 'x' } })
      const logged = spies.flatMap((s) => s.mock.calls.flat().map(String)).join('\n')
      for (const value of [bearer.shell, forged]) expect(logged).not.toContain(value.split('.')[3])
    } finally {
      for (const s of spies) s.mockRestore()
    }
  })
})
