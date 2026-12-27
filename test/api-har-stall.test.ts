import { it, expect, vi } from 'vitest'
import http from 'node:http'
import { Readable } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Opt-in (REDLOG_PERF=1): the longest main-thread stall while
// `GET /api/export/har` answers on a synthetic project of
// REDLOG_PERF_FLOWS exchanges (default 70,000, two rows each) and
// REDLOG_PERF_SHELL shell rows (default 60,000), first written on this thread
// (no exporter, as before #19) and then in the export worker, as the app
// runs it. No socket: the handler is called directly, as in
// api-bundle-export-worker.test.ts.
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apihar-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
process.env.REDLOG_KEYS_DIR = path.join(FAKE_HOME, 'keys')

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void
let handler: Handler | null = null
vi.spyOn(http, 'createServer').mockImplementation(((h: Handler) => {
  handler = h
  return { listen: (_p: number, _h: string, cb: () => void) => { cb() }, address: () => ({ port: 6660 }), on: () => {}, close: () => {} }
}) as never)

const { initDB, closeDB, getDB } = await import('../src/core/db/index')
const ops = await import('../src/core/db/operators')
const api = await import('../src/core/api-server')
const { createApiHarExporter } = await import('../src/core/har-export-stream')
const { runExportTask } = await import('../src/main/services/export-runner')

const flows = Number(process.env.REDLOG_PERF_FLOWS ?? 70_000)
const shell = Number(process.env.REDLOG_PERF_SHELL ?? 60_000)

function get(url: string, token: string): Promise<{ status: number; bytes: number }> {
  const req = Readable.from([]) as unknown as http.IncomingMessage
  Object.assign(req, { method: 'GET', url, headers: { host: '127.0.0.1:6660', authorization: `Bearer ${token}` }, socket: { remoteAddress: '127.0.0.1' } })
  return new Promise(resolve => {
    let status = 200
    const res = {
      headersSent: false, setHeader: () => {},
      writeHead(s: number) { status = s; this.headersSent = true; return this },
      end(data?: string | Buffer) { resolve({ status, bytes: data ? Buffer.byteLength(data) : 0 }) }
    } as unknown as http.ServerResponse
    handler!(req, res)
  })
}

it.skipIf(process.env.REDLOG_PERF !== '1')('GET /api/export/har: main-thread stall', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apihar-db-'))
  try {
    initDB(dir)
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng', 'scope:', '  targets:', '    - example.test'].join('\n'))
    ops.createOperator({ id: 'op-primary', name: 'Primary', token: ops.generateToken(), isPrimary: true })
    const stamp = { target_via: 'explicit' }
    const chained = getDB().prepare(`INSERT INTO events (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,target_id,data,created_at,hash)
      VALUES (?,?,'eng','s','op-primary','shell','command_end','host','example.test',?,?,'h')`)
    const logged = getDB().prepare(`INSERT INTO events_logged (id,timestamp,engagement_id,session_id,operator_id,agent_type,subtype,hostname,target_id,data,created_at)
      VALUES (?,?,'eng','s','op-primary','scanner',?,'host','example.test',?,?)`)
    getDB().transaction(() => {
      for (let n = 0; n < shell; n++) chained.run(`shell-${n}`, 1000 + n, JSON.stringify({ _ingest: stamp, subtype: 'command_end', command: `cmd-${n}`, stdout: 'line\n'.repeat(4) }), 1000 + n)
      for (let n = 0; n < flows; n++) {
        const ts = 1_000_000 + 2 * n
        logged.run(`req-${n}`, ts, 'http_request_start', JSON.stringify({ _ingest: stamp, subtype: 'http_request_start', flow_id: `f-${n}`, method: 'GET', url: `http://example.test/${n}` }), ts)
        logged.run(`res-${n}`, ts + 1, 'http_response', JSON.stringify({ _ingest: stamp, subtype: 'http_response', flow_id: `f-${n}`, status: 200, response_body: { data: `response-${n}`, encoding: 'text' } }), ts + 1)
      }
    })()
    api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', operatorName: 'Primary' })
    await api.startApiServer(0)
    api.onApiProjectOpen()
    const measure = async () => {
      let previous = performance.now(), worst = 0
      const tick = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - previous - 10); previous = now }, 10)
      const start = performance.now()
      const reply = await get('/api/export/har', api.getApiToken())
      const totalMs = performance.now() - start
      await new Promise(resolve => setTimeout(resolve, 20))
      clearInterval(tick)
      expect(reply.status).toBe(200)
      return { totalMs: Math.round(totalMs), maxStallMs: Math.round(worst), bytes: reply.bytes }
    }
    const mainThread = await measure()
    const project = { id: 'eng', name: 'api-har', path: dir, createdAt: 1, lastOpened: 1 }
    // configureApi sets an exporter and cannot clear it, so this runs second.
    api.configureApi({ engagementId: 'eng', operatorId: 'op-primary', operatorName: 'Primary', harExporter: createApiHarExporter(runExportTask, () => project, () => []) })
    const worker = await measure()
    console.log('API_HAR_STALL ' + JSON.stringify({ platform: process.platform, node: process.version, loadavg: os.loadavg().map(n => n.toFixed(2)), flows, shell, mainThread, worker }))
  } finally {
    api.stopApiServer()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  }
}, 900_000)
