import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'

// #4 R09: the app saved the event, and its answer did not reach the proxy
// before the proxy's POST timed out. Must hold: what was saved can be told
// apart from what is only "delivery unknown", and nothing says the event was
// lost.
//
// Real: the API server, ingest and SQLite of the app, and the addon's own
// transport functions over a real socket (test/fixtures/mitm-response-timeout-check.py).
// Injected: a TCP relay between the two passes the request through at once
// and holds the app's answer until the proxy has given up. The addon's 5 s
// timeout is shortened to 0.5 s; no mitmproxy runs.
//
// What this pins as it is today: the spooled gap carries no flow reference,
// so a reader learns "one delivery around T is unconfirmed", not which one.
// The saved row is the only evidence that it arrived.

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-r09-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

let db: typeof import('../src/core/db/index') | null = null
let api: typeof import('../src/core/api-server') | null = null
if (requires('better-sqlite3').ok) {
  db = await import('../src/core/db/index')
  api = await import('../src/core/api-server')
}
const python = requires('python')
const listen = requires('listen')
const describeAll = db && python.ok ? listen.describe : describe.skip

const IDENTITY = { engagementId: 'eng-r09', operatorId: 'op-primary' }

/** Passes bytes to the app at once; keeps the app's answer from the client.
 *  `answers` is the first line the app wrote back on each connection. */
function holdingRelay(upstreamPort: number): Promise<{ port: number; answers: string[]; close: () => Promise<void> }> {
  const answers: string[] = []
  const sockets = new Set<net.Socket>()
  const server = net.createServer((client) => {
    const upstream = net.connect(upstreamPort, '127.0.0.1')
    sockets.add(client); sockets.add(upstream)
    let reply = ''
    let noted = false
    client.on('data', (d) => upstream.write(d))
    // Read and dropped: none of it is written to the client.
    upstream.on('data', (d) => {
      reply += d.toString('latin1')
      if (!noted && reply.includes('\r\n')) { noted = true; answers.push(reply.split('\r\n')[0]) }
    })
    const end = (): void => { client.destroy(); upstream.destroy() }
    client.on('close', end); client.on('error', end)
    upstream.on('error', end)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: (server.address() as net.AddressInfo).port,
    answers,
    close: () => new Promise<void>((done) => { for (const s of sockets) s.destroy(); server.close(() => done()) })
  })))
}

function runProducer(port: number, token: string, home: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('python3', ['test/fixtures/mitm-response-timeout-check.py', String(port), token, home, '0.5'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    const timer = setTimeout(() => child.kill(), 20_000)
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }) })
  })
}

describeAll('#4 R09: saved, but the answer timed out', () => {
  let projectDir: string
  let producerHome: string
  let apiPort: number
  let token: string

  beforeAll(async () => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-r09-'))
    producerHome = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-r09-producer-'))
    fs.writeFileSync(path.join(producerHome, 'identity'), JSON.stringify(IDENTITY))
    db!.initDB(projectDir)
    api!.configureApi({ ...IDENTITY, operatorName: 'Primary' })
    apiPort = await api!.startApiServer(0)
    api!.onApiProjectOpen()
    token = api!.getApiToken()
  })
  afterAll(async () => {
    api!.stopApiServer()
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    db!.closeDB()
    for (const dir of [projectDir, producerHome, FAKE_HOME]) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('keeps the saved row, spools a content-free "delivery unknown" gap, and nothing counts it as lost', async () => {
    const { queryEvents } = await import('../src/core/db/events')
    const { replaySpoolDirectory } = await import('../src/core/spool-replay')
    const { ingest } = await import('../src/core/ingest')
    const { captureGapsFold } = await import('../src/core/export-plan')
    const { eventTitle } = await import('../src/renderer/src/lib/eventTitle')

    const relay = await holdingRelay(apiPort)
    let run: Awaited<ReturnType<typeof runProducer>>
    try {
      run = await runProducer(relay.port, token, producerHome)
    } finally {
      await relay.close()
    }
    expect(run.status, run.stderr).toBe(0)
    const out = JSON.parse(run.stdout.trim().split('\n').pop()!) as {
      queuedMs: number; synchronousId: string | null; timeouts: number[]; spool: Array<{ _identity: typeof IDENTITY; agent_type: string; data: Record<string, unknown> }>
    }
    // The addon asked for its own 5 s on every send, and gave up on both.
    expect(out.timeouts).toEqual([5, 5])
    expect(out.synchronousId).toBeNull()
    expect(out.queuedMs).toBeGreaterThanOrEqual(400)

    // Ground truth from the wire: the app answered "created" both times.
    expect(relay.answers.length).toBe(2)
    expect(relay.answers.every((line) => /^HTTP\/1\.1 201 /.test(line)), relay.answers.join(' | ')).toBe(true)

    // The record has both events, once each.
    const saved = queryEvents({ limit: -1 })
    const flow = saved.filter((e) => e.data.flow_id === 'r09-flow')
    const dns = saved.filter((e) => e.data.flow_id === 'r09-dns')
    expect(flow).toHaveLength(1)
    expect(dns).toHaveLength(1)
    expect(flow[0]).toMatchObject({ agentType: 'scanner', engagementId: IDENTITY.engagementId })

    // The proxy, not knowing, spooled one gap per send: bound to the project,
    // "unknown", and nothing of the URL, headers or query.
    expect(out.spool).toHaveLength(2)
    for (const record of out.spool) {
      expect(record._identity).toEqual(IDENTITY)
      expect(record.data).toMatchObject({ subtype: 'capture_gap', source: 'mitmproxy', reason: 'delivery-unconfirmed', capture_delivery: 'unknown' })
      expect(record.data.skipped_units).toBeUndefined()
      // Today: no flow reference (see the header).
      expect(record.data.flow_id).toBeUndefined()
    }
    expect(JSON.stringify(out.spool)).not.toMatch(/SECRET|private|secret-name|r09\.test/)

    // The app drains the spool into the same project.
    const replay = replaySpoolDirectory(path.join(producerHome, 'pending'), IDENTITY, (e) =>
      !!ingest({ agentType: e.agentType, data: e.data, engagementId: e.engagementId, operatorId: e.operatorId }).event)
    expect(replay.replayed).toBe(2)
    const after = queryEvents({ limit: -1 })
    const gaps = after.filter((e) => e.data.subtype === 'capture_gap')
    expect(gaps).toHaveLength(2)
    expect(gaps.every((g) => g.engagementId === IDENTITY.engagementId)).toBe(true)
    // The saved rows are untouched and not duplicated by the drain.
    expect(after.filter((e) => e.data.flow_id === 'r09-flow')).toHaveLength(1)
    expect(after.filter((e) => e.data.flow_id === 'r09-dns')).toHaveLength(1)

    // An export discloses the gaps as amount unknown, not as lost events.
    const fold = captureGapsFold()
    for (const e of after) fold.add(e)
    expect(fold.done()).toEqual([{ reason: 'delivery-unconfirmed', gaps: 2, skippedUnits: 0, unknownAmount: 2 }])
    // The Timeline says "not confirmed", not "not recorded".
    for (const g of gaps) {
      const title = eventTitle(g)
      expect(title).toBe('[gap] HTTP event delivery not confirmed')
      expect(title).not.toMatch(/lost|not recorded|dropped/i)
    }
    expect(String(gaps[0].data.description)).not.toMatch(/not recorded|lost/i)
  })
})
