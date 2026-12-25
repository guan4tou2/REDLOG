import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import { spawn } from 'node:child_process'
import fs from 'fs'
import path from 'path'
import os from 'os'

// #15: the opt-in scope guard, run as Claude Code runs it: the shipped
// hooks/redlog-agent-guard.sh, by the real bash, with a PreToolUse payload on
// stdin, against the real API route and the real scope policy. The guard
// blocks a call whose target the scope does not hold, records the block and
// tells the agent why; everything else runs. When RedLog does not answer it
// fails open, or closed in strict mode.

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-guardhome-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let api: typeof import('../src/core/api-server')
let queryEvents: typeof import('../src/core/db/events').queryEvents
let ScopePolicy: typeof import('../src/core/alert/policies').ScopePolicy
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const dbMod = await import('../src/core/db/index')
  initDB = dbMod.initDB
  closeDB = dbMod.closeDB
  api = await import('../src/core/api-server')
  queryEvents = (await import('../src/core/db/events')).queryEvents
  ScopePolicy = (await import('../src/core/alert/policies')).ScopePolicy
  dbAvailable = true
}

const HOOK = path.resolve(__dirname, '../hooks/redlog-agent-guard.sh')
const posix = requires('bash')
const listen = requires('listen')
// Not on Windows: the guard is not offered there (setScopeGuard refuses it,
// #163), so there is no Windows command to test. Recorded in
// test/skip-baseline.json; on Linux the file is mustRun.
const describeGuard = dbAvailable && posix.ok && process.platform !== 'win32' ? listen.describe : describe.skip
const SESSION = '0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6'

const payload = (tool: string, input: Record<string, unknown>, id = 'toolu_G1'): string => JSON.stringify({
  session_id: SESSION, transcript_path: '/x.jsonl', cwd: '/w', permission_mode: 'default', hook_event_name: 'PreToolUse',
  tool_name: tool, tool_input: input, tool_use_id: id
})

/** The hook, as Claude Code starts it. Async: the server answers in this process. */
function hook(input: string, args: string[] = ['pre'], home = FAKE_HOME): Promise<{ out: string; err: string; status: number | null; ms: number }> {
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const child = spawn('bash', [HOOK, ...args], { env: { PATH: process.env.PATH ?? '', HOME: home } })
    let out = '', err = ''
    child.stdout.on('data', (c) => { out += c })
    child.stderr.on('data', (c) => { err += c })
    child.once('error', reject)
    child.once('close', (status) => resolve({ out, err, status, ms: performance.now() - started }))
    child.stdin.end(input)
  })
}

describeGuard('the scope guard (#15)', () => {
  let tmpDir: string
  let base: string
  const policy = dbAvailable ? new ScopePolicy() : null

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-guard-'))
    initDB(tmpDir)
    policy!.configure({ targets: ['10.0.0.0/24', 'app.example.com'], excludeTargets: ['10.0.0.9'] })
    api.configureApi({
      engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary',
      alertRuntime: { ipStatus: () => null, scopeObservationCount: () => 0, dispatchTargetHit: () => undefined, scopeBlocks: (t) => policy!.blocks(t) }
    })
    const port = await api.startApiServer(0)
    api.onApiProjectOpen()
    base = `http://127.0.0.1:${port}`
  })

  afterAll(() => {
    api.stopApiServer()
    closeDB()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  const blocked = () => queryEvents({ agentType: 'system', limit: 100 }).filter((e) => e.data.subtype === 'agent_call_blocked')

  it('lets an in-scope call, a call with no target and a file read run, printing nothing', async () => {
    for (const input of [
      payload('Bash', { command: 'curl -s http://10.0.0.5/' }),
      payload('WebFetch', { url: 'https://app.example.com/login', prompt: 'read it' }),
      payload('Bash', { command: 'ls -la' }),
      payload('Read', { file_path: '/etc/hosts' })
    ]) {
      const r = await hook(input)
      expect(r, input).toMatchObject({ out: '', err: '', status: 0 })
    }
    expect(blocked()).toHaveLength(0)
  })

  it('blocks a call whose target the scope excludes or does not hold, tells the agent why, and records it', async () => {
    const excluded = await hook(payload('Bash', { command: 'curl http://10.0.0.9/admin' }, 'toolu_X1'))
    expect(excluded.status).toBe(0)
    const decision = JSON.parse(excluded.out)
    expect(decision.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' })
    expect(decision.hookSpecificOutput.permissionDecisionReason).toContain('10.0.0.9')
    expect(decision.hookSpecificOutput.permissionDecisionReason).toContain('excludes')

    const unrelated = JSON.parse((await hook(payload('WebFetch', { url: 'https://evil.example.net/x', prompt: 'p' }, 'toolu_X2'))).out)
    expect(unrelated.hookSpecificOutput.permissionDecision).toBe('deny')

    const rows = blocked()
    expect(rows.map((e) => e.data.tool_use_id).sort()).toEqual(['toolu_X1', 'toolu_X2'])
    const row = rows.find((e) => e.data.tool_use_id === 'toolu_X1')!
    expect(row.data).toMatchObject({ agent: 'claude-code', tool_name: 'Bash', target: '10.0.0.9', distance: 'excluded', session_id: SESSION })
    // The tool input stays in the transcript; the record holds identifiers and the target.
    expect(JSON.stringify(row.data)).not.toContain('/admin')
  })

  it('blocks nothing when no scope is drawn', async () => {
    const empty = new ScopePolicy()
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary', alertRuntime: { ipStatus: () => null, scopeObservationCount: () => 0, dispatchTargetHit: () => undefined, scopeBlocks: (t) => empty.blocks(t) } })
    try {
      expect(await hook(payload('Bash', { command: 'curl http://evil.example.net/' }))).toMatchObject({ out: '', status: 0 })
    } finally {
      api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary', alertRuntime: { ipStatus: () => null, scopeObservationCount: () => 0, dispatchTargetHit: () => undefined, scopeBlocks: (t) => policy!.blocks(t) } })
    }
  })

  it('fails open when RedLog does not answer, and closed in strict mode', async () => {
    const nowhere = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-guard-none-'))
    try {
      const call = payload('Bash', { command: 'curl http://10.0.0.9/' })
      expect(await hook(call, ['pre'], nowhere)).toMatchObject({ out: '', err: '', status: 0 })
      const strict = await hook(call, ['pre', 'strict'], nowhere)
      expect(strict.status).toBe(0)
      expect(JSON.parse(strict.out).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny' })
      // A port with nothing listening: the same.
      fs.mkdirSync(path.join(nowhere, '.redlog'))
      fs.writeFileSync(path.join(nowhere, '.redlog', 'api-port'), '1')
      fs.writeFileSync(path.join(nowhere, '.redlog', 'api-token'), 'abc')
      expect(await hook(call, ['pre'], nowhere)).toMatchObject({ out: '', status: 0 })
      expect(JSON.parse((await hook(call, ['pre', 'strict'], nowhere)).out).hookSpecificOutput.permissionDecision).toBe('deny')
    } finally { fs.rmSync(nowhere, { recursive: true, force: true }) }
  })

  it('treats a closed project as RedLog not answering', async () => {
    api.onApiProjectClose()
    try {
      const call = payload('Bash', { command: 'curl http://10.0.0.9/' })
      expect(await hook(call)).toMatchObject({ out: '', status: 0 })
      expect(JSON.parse((await hook(call, ['pre', 'strict'])).out).hookSpecificOutput.permissionDecision).toBe('deny')
    } finally { api.onApiProjectOpen() }
  })

  it('prints nothing but a deny decision, whatever the answer', async () => {
    // A wrong token is a 401: RedLog did not judge the call.
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-guard-bad-'))
    try {
      fs.mkdirSync(path.join(other, '.redlog'))
      fs.copyFileSync(path.join(FAKE_HOME, '.redlog', 'api-port'), path.join(other, '.redlog', 'api-port'))
      fs.writeFileSync(path.join(other, '.redlog', 'api-token'), 'wrong-token')
      expect(await hook(payload('Bash', { command: 'curl http://10.0.0.9/' }), ['pre'], other)).toMatchObject({ out: '', status: 0 })
    } finally { fs.rmSync(other, { recursive: true, force: true }) }
    expect(await hook('not json')).toMatchObject({ out: '', status: 0 })
    expect(await hook('')).toMatchObject({ out: '', status: 0 })
  })

  it('answers within the hot-path budget on this machine', async () => {
    const bare = (): Promise<number> => new Promise((resolve) => {
      const started = performance.now()
      spawn('bash', ['-c', ':']).once('close', () => resolve(performance.now() - started))
    })
    const times: number[] = [], deny: number[] = [], base: number[] = []
    for (let i = 0; i < 30; i++) {
      base.push(await bare())
      times.push((await hook(payload('Bash', { command: 'curl -s http://10.0.0.5/' }))).ms)
      deny.push((await hook(payload('Bash', { command: 'curl -s http://10.0.0.9/' }, `toolu_T${i}`))).ms)
    }
    for (const xs of [times, deny, base]) xs.sort((a, b) => a - b)
    // Recorded for the PR, not a gate: a loaded CI runner is slower. The
    // difference from a bare `bash -c :` is what the guard adds.
    console.log(`[guard] median ms: bash -c : ${base[15].toFixed(1)}, allow ${times[15].toFixed(1)}, deny ${deny[15].toFixed(1)}; p90 allow ${times[27].toFixed(1)}`)
    expect(times[15]).toBeLessThan(1000)
  })

  it('reaches the route directly, and refuses a request with no project', async () => {
    const token = fs.readFileSync(path.join(FAKE_HOME, '.redlog', 'api-token'), 'utf8').trim()
    const post = (body: string) => fetch(`${base}/api/agent/guard`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body })
    expect((await post(payload('Bash', { command: 'curl http://10.0.0.5/' }))).status).toBe(204)
    const deny = await post(payload('Bash', { command: 'curl http://10.0.0.9/' }))
    expect(deny.status, await deny.clone().text()).toBe(200)
    expect((await post('[1]')).status).toBe(400)
    expect((await post(JSON.stringify({ tool_name: 'Bash' }))).status).toBe(204)
    expect((await fetch(`${base}/api/agent/guard`, { method: 'POST', body: payload('Bash', { command: 'curl http://10.0.0.9/' }) })).status).toBe(401)
  })
})
