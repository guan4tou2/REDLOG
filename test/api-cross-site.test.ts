import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import net from 'node:net'
import fs from 'fs'
import path from 'path'
import os from 'os'

// The loopback API against a web page the operator has open in a browser
// during a test: a target page, or one that DNS-rebinds its own name to
// 127.0.0.1. Each case is a request such a page can make, written by hand on a
// socket so that Host, Origin and Sec-Fetch-Site are exactly what a browser
// sends. Then the requests RedLog's own clients send, which must still work.
//
// Real HTTP against the real server; nothing is mocked.

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apixsite-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

let api: typeof import('../src/core/api-server')
let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let getEventCount: typeof import('../src/core/db/events').getEventCount
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const db = await import('../src/core/db/index')
  initDB = db.initDB
  closeDB = db.closeDB
  api = await import('../src/core/api-server')
  getEventCount = (await import('../src/core/db/events')).getEventCount
  dbAvailable = true
}
const describeServer = dbAvailable ? requires('listen').describe : describe.skip

interface Reply { status: number; headers: Record<string, string>; text: string }

function rawCall(port: number, o: { method?: string; path: string; host?: string | null; headers?: Record<string, string>; body?: string }, address = '127.0.0.1'): Promise<Reply> {
  const lines = [`${o.method ?? 'GET'} ${o.path} HTTP/1.1`]
  const host = o.host === undefined ? `127.0.0.1:${port}` : o.host
  if (host !== null) lines.push(`Host: ${host}`)
  for (const [k, v] of Object.entries(o.headers ?? {})) lines.push(`${k}: ${v}`)
  if (o.body !== undefined) lines.push(`Content-Length: ${Buffer.byteLength(o.body)}`)
  lines.push('Connection: close')
  const text = lines.join('\r\n') + '\r\n\r\n' + (o.body ?? '')
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, address, () => sock.write(text))
    const chunks: Buffer[] = []
    sock.on('data', (c: Buffer) => chunks.push(c))
    sock.on('error', reject)
    sock.on('close', () => {
      const all = Buffer.concat(chunks)
      const split = all.indexOf('\r\n\r\n')
      if (split < 0) { reject(new Error(`no HTTP response (${all.length} bytes)`)); return }
      const head = all.subarray(0, split).toString('latin1').split('\r\n')
      const headers: Record<string, string> = {}
      for (const line of head.slice(1)) {
        const c = line.indexOf(':')
        if (c > 0) headers[line.slice(0, c).toLowerCase()] = line.slice(c + 1).trim()
      }
      resolve({ status: Number(head[0].split(' ')[1]), headers, text: all.subarray(split + 4).toString('utf8') })
    })
  })
}

const corsHeaders = (r: Reply): string[] => Object.keys(r.headers).filter((h) => h.startsWith('access-control-'))
const EVENT = JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command: 'id', terminal_id: 'xsite-t1', pid: 7 } })

describeServer('loopback API against a web page', () => {
  let tmpDir: string
  let port: number
  let token: string
  const bearer = (): Record<string, string> => ({ Authorization: `Bearer ${token}` })

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apixsite-db-'))
    initDB(tmpDir)
    api.configureApi({ engagementId: 'eng-1', operatorId: 'op-primary', operatorName: 'Primary' })
    port = await api.startApiServer(0)
    api.onApiProjectOpen()
    token = api.getApiToken()
  })

  afterAll(() => {
    api.stopApiServer()
    closeDB()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  // A rebinding page is same-origin with itself, so its browser sends its own
  // hostname and `Sec-Fetch-Site: same-origin`; only the Host says who it is.
  describe('DNS rebinding', () => {
    it.each([
      'rebind.attacker.example',
      'rebind.attacker.example:{port}',
      '127.0.0.1.nip.io',
      'localhost.attacker.example',
      '0.0.0.0',
      '192.168.1.10',
      'localhost:{port}@attacker.example',
      '127.0.0.1:{port}.attacker.example'
    ])('refuses Host %s on the public route and on an authenticated one', async (pattern) => {
      const host = pattern.replace('{port}', String(port))
      const health = await rawCall(port, { path: '/api/health', host, headers: { 'Sec-Fetch-Site': 'same-origin' } })
      expect(health.status).toBe(400)
      expect(health.text).toContain('bad host')
      const before = getEventCount()
      const post = await rawCall(port, { method: 'POST', path: '/api/events', host, headers: { ...bearer(), 'Content-Type': 'application/json' }, body: EVENT })
      expect(post.status).toBe(400)
      expect(getEventCount()).toBe(before)
    })

    it('refuses a request with no Host header', async () => {
      const r = await rawCall(port, { path: '/api/health', host: null })
      expect(r.status).toBe(400)
    })
  })

  describe('a cross-site page', () => {
    const HOSTILE = [
      'https://target.example',
      'http://attacker.example',
      // A sandboxed frame, a data: URL, a file:// page.
      'null',
      // Another web app on this machine, on a loopback name.
      'http://localhost:5173',
      'http://127.0.0.1:8080',
      'http://[::1]:3000',
      'app://localhost',
      'file://localhost'
    ]

    it.each(HOSTILE)('gets nothing back from Origin %s, not even /api/health', async (origin) => {
      const r = await rawCall(port, { path: '/api/health', headers: { Origin: origin, 'Sec-Fetch-Site': 'cross-site' } })
      expect(r.status).toBe(403)
      expect(r.text).not.toContain('version')
      expect(corsHeaders(r)).toEqual([])
    })

    it.each(HOSTILE)('is refused a preflight from Origin %s', async (origin) => {
      const r = await rawCall(port, {
        method: 'OPTIONS', path: '/api/events',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' }
      })
      expect(r.status).toBe(403)
      expect(corsHeaders(r)).toEqual([])
    })

    // The request a page can send with no preflight at all: a form post or a
    // `fetch(..., { mode: 'no-cors', body })` with a text/plain body.
    it('writes nothing from a simple text/plain POST, with or without an Origin', async () => {
      const before = getEventCount()
      for (const headers of [
        { Origin: 'https://target.example', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Content-Type': 'text/plain;charset=UTF-8' },
        { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Content-Type': 'text/plain' }
      ]) {
        for (const p of ['/api/events', '/api/marker', '/api/recording']) {
          const r = await rawCall(port, { method: 'POST', path: p, headers, body: EVENT })
          expect(r.status, `${p} ${JSON.stringify(headers)}`).toBe(403)
          expect(corsHeaders(r)).toEqual([])
        }
      }
      expect(getEventCount()).toBe(before)
    })

    // Even holding the token (it cannot read ~/.redlog, but suppose), a page's
    // request is refused for being a page's.
    it('refuses a page that holds the token', async () => {
      const before = getEventCount()
      const read = await rawCall(port, { path: '/api/whoami', headers: { ...bearer(), Origin: 'https://target.example' } })
      expect(read.status).toBe(403)
      const write = await rawCall(port, { method: 'POST', path: '/api/events', headers: { ...bearer(), Origin: 'https://target.example', 'Content-Type': 'application/json' }, body: EVENT })
      expect(write.status).toBe(403)
      expect(getEventCount()).toBe(before)
    })

    // An <img src> or <script src> GET carries no Origin, only the fetch metadata.
    it.each(['cross-site', 'same-site'])('refuses an Origin-less GET marked Sec-Fetch-Site: %s', async (site) => {
      const r = await rawCall(port, { path: '/api/health', headers: { 'Sec-Fetch-Site': site, 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' } })
      expect(r.status).toBe(403)
    })

    it('never sends a CORS header, whatever is asked', async () => {
      for (const headers of [{}, bearer(), { Origin: 'http://localhost' }]) {
        for (const method of ['GET', 'OPTIONS']) {
          const r = await rawCall(port, { method, path: '/api/health', headers })
          expect(corsHeaders(r), `${method} ${JSON.stringify(headers)}`).toEqual([])
        }
      }
    })
  })

  // What RedLog's own clients send (hooks/, cli/, plugins/): a loopback Host and
  // no Origin. Read from their source; any change there must keep this shape.
  describe('RedLog clients', () => {
    it('curl, PowerShell and urllib: Host 127.0.0.1:<port>, token, no Origin', async () => {
      const before = getEventCount()
      const r = await rawCall(port, { method: 'POST', path: '/api/events', headers: { ...bearer(), 'Content-Type': 'application/json', 'User-Agent': 'curl/8.7.1', Accept: '*/*' }, body: EVENT })
      expect(r.status).toBe(201)
      expect(getEventCount()).toBe(before + 1)
      expect((await rawCall(port, { path: '/api/health' })).status).toBe(200)
    })

    it('Node fetch (the plugins): sends Sec-Fetch-Mode: cors and no Origin or Sec-Fetch-Site', async () => {
      const r = await rawCall(port, { path: '/api/whoami', headers: { ...bearer(), 'Sec-Fetch-Mode': 'cors', 'User-Agent': 'node', Accept: '*/*' } })
      expect(r.status).toBe(200)
    })

    it.each(['localhost:{port}', 'localhost', '127.0.0.1', '[::1]:{port}', 'LOCALHOST:6660',
      // A remote hook through `ssh -R 16660:127.0.0.1:<port>` writes its own port.
      '127.0.0.1:16660'])('accepts loopback Host %s', async (pattern) => {
      const host = pattern.replace('{port}', String(port))
      expect((await rawCall(port, { path: '/api/whoami', host, headers: bearer() })).status).toBe(200)
    })

    it('a typed URL in the browser bar (Sec-Fetch-Site: none) still needs the token', async () => {
      const r = await rawCall(port, { path: '/api/whoami', headers: { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate' } })
      expect(r.status).toBe(401)
    })
  })

  describe('bind address', () => {
    it('listens on 127.0.0.1 in every listen call', () => {
      const src = fs.readFileSync(path.resolve(__dirname, '../src/core/api-server.ts'), 'utf8')
      const calls = [...src.matchAll(/\.listen\(([^)]*)\)/g)].map((m) => m[1])
      expect(calls.length).toBeGreaterThan(0)
      for (const args of calls) expect(args, args).toMatch(/, '127\.0\.0\.1'/)
    })

    it('does not answer on a non-loopback address of this machine', async () => {
      const external = Object.values(os.networkInterfaces()).flat()
        .find((a) => a && a.family === 'IPv4' && !a.internal)
      // A machine with no other interface has nothing to reach; the source
      // check above holds for it.
      if (!external) return
      await expect(rawCall(port, { path: '/api/health' }, external.address)).rejects.toThrow()
    })
  })
})
