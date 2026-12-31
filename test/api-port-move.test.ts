import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { API_BIND_HOST, DEFAULT_API_PORT, mergeApiPrefs } from '../src/core/api-prefs'
import { readApiPrefs, writeApiPrefs } from '../src/main/services/api-prefs'

// C3.2: Settings moves the local API to another port. api-server.ts reads the
// sidecar location from os.homedir() at module scope, so HOME is a temporary
// directory before it is imported (as in test/terminal-end-drain.test.ts).
const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-api-port-home-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME
const PORT_FILE = path.join(FAKE_HOME, '.redlog', 'api-port')

type Api = typeof import('../src/core/api-server')
type LocalApi = typeof import('../src/main/ipc/local-api')
let api: Api
let localApi: LocalApi

// Every address the API is asked to listen on, by any server.
const listenHosts: unknown[] = []
const realListen = http.Server.prototype.listen
beforeAll(async () => {
  http.Server.prototype.listen = function (this: http.Server, ...args: unknown[]) {
    listenHosts.push(args[1])
    return (realListen as (...a: unknown[]) => http.Server).apply(this, args)
  } as typeof realListen
  api = await import('../src/core/api-server')
  localApi = await import('../src/main/ipc/local-api')
})
afterAll(() => {
  http.Server.prototype.listen = realListen
  fs.rmSync(FAKE_HOME, { recursive: true, force: true })
})
afterEach(() => { api.stopApiServer() })

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port
      s.close(() => resolve(port))
    })
  })
}

function health(port: number): Promise<number | 'refused'> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', agent: false }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
    req.on('error', () => resolve('refused'))
  })
}

async function started(): Promise<number> {
  return api.startApiServer(await freePort())
}

describe('moveApiServer', () => {
  it('answers on the new port, stops answering on the old one, and names the new one in api-port', async () => {
    const from = await started()
    const to = await freePort()
    const moved = await api.moveApiServer(to)
    expect(moved).toEqual({ ok: true, port: to })
    expect(api.getApiPort()).toBe(to)
    expect(fs.readFileSync(PORT_FILE, 'utf8')).toBe(String(to))
    expect(await health(to)).toBe(200)
    expect(await health(from)).toBe('refused')
  })

  it('stays where it was when the new port is taken, and does not fall back to a free one', async () => {
    const from = await started()
    const holder = net.createServer()
    await new Promise<void>((r) => holder.listen(0, '127.0.0.1', () => r()))
    const taken = (holder.address() as net.AddressInfo).port
    try {
      const moved = await api.moveApiServer(taken)
      expect(moved).toEqual({ ok: false, port: from, error: 'in-use' })
      expect(api.getApiPort()).toBe(from)
      expect(fs.readFileSync(PORT_FILE, 'utf8')).toBe(String(from))
      expect(await health(from)).toBe(200)
    } finally {
      holder.close()
    }
  })

  it('refuses a port that is not a whole number from 1024 to 65535', async () => {
    const from = await started()
    for (const bad of [80, 1023, 65536, 1.5, Number.NaN, -1]) {
      expect(await api.moveApiServer(bad)).toEqual({ ok: false, port: from, error: 'invalid-port' })
    }
    expect(await health(from)).toBe(200)
  })

  it.skipIf(process.platform === 'win32')('replaces a link planted at api-port instead of writing through it (C3.2 review)', async () => {
    await started()
    const victim = path.join(FAKE_HOME, 'victim.txt')
    fs.writeFileSync(victim, 'untouched')
    fs.rmSync(PORT_FILE, { force: true })
    fs.symlinkSync(victim, PORT_FILE)
    const to = await freePort()
    expect(await api.moveApiServer(to)).toEqual({ ok: true, port: to })
    expect(fs.readFileSync(victim, 'utf8')).toBe('untouched')
    expect(fs.lstatSync(PORT_FILE).isFile()).toBe(true)
    expect(fs.readFileSync(PORT_FILE, 'utf8')).toBe(String(to))
  })

  it('listens on 127.0.0.1 only, at start and after a move', async () => {
    listenHosts.length = 0
    await started()
    await api.moveApiServer(await freePort())
    expect(listenHosts.length).toBeGreaterThanOrEqual(2)
    expect(new Set(listenHosts)).toEqual(new Set([API_BIND_HOST]))
    expect(API_BIND_HOST).toBe('127.0.0.1')
  })
})

describe('the port setting', () => {
  it('keeps a port and nothing else: an address in the file never reaches listen', () => {
    expect(mergeApiPrefs({ port: 7001, host: '0.0.0.0' })).toEqual({ port: 7001 })
    expect(mergeApiPrefs({ port: '0.0.0.0:7001' })).toEqual({ port: DEFAULT_API_PORT })
    expect(mergeApiPrefs({ port: 70000 })).toEqual({ port: DEFAULT_API_PORT })
    expect(mergeApiPrefs(null)).toEqual({ port: DEFAULT_API_PORT })

    const dir = path.join(FAKE_HOME, 'prefs-a')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'api-prefs.json'), JSON.stringify({ port: 7002, host: '0.0.0.0', bind: '::' }))
    expect(readApiPrefs(dir)).toEqual({ port: 7002 })
    writeApiPrefs(dir, { port: 7003, host: '0.0.0.0' } as never)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'api-prefs.json'), 'utf8'))).toEqual({ port: 7003 })
  })

  it('a broken file is the default port', () => {
    const dir = path.join(FAKE_HOME, 'prefs-b')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'api-prefs.json'), '{ not json')
    expect(readApiPrefs(dir)).toEqual({ port: DEFAULT_API_PORT })
  })
})

describe('localApi IPC', () => {
  function register(prefsDir: string, moves: number[]): Record<string, (e: unknown, ...a: unknown[]) => unknown> {
    const handlers: Record<string, (e: unknown, ...a: unknown[]) => unknown> = {}
    const ipcMain = { handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => { handlers[ch] = fn } }
    localApi.registerLocalApiIpc(ipcMain as never, { prefsDir, onPortMoved: (p) => moves.push(p) })
    return handlers
  }

  it('takes a number only: an address or an object from the renderer is refused before any bind', async () => {
    const dir = path.join(FAKE_HOME, 'prefs-c')
    const from = await started()
    const moves: number[] = []
    const h = register(dir, moves)
    listenHosts.length = 0
    for (const bad of ['0.0.0.0:7004', '7004', { port: 7004, host: '0.0.0.0' }, null]) {
      const r = await h['localApi:setPort'](null, bad) as { ok: boolean; error?: string }
      expect(r).toMatchObject({ ok: false, error: 'invalid-port' })
    }
    expect(listenHosts).toEqual([])
    expect(moves).toEqual([])
    expect(fs.existsSync(path.join(dir, 'api-prefs.json'))).toBe(false)
    expect(api.getApiPort()).toBe(from)
  })

  it('says the port was not kept when the setting cannot be written, though the API moved (C3.2 review)', async () => {
    const blocked = path.join(FAKE_HOME, 'prefs-file-not-dir')
    fs.writeFileSync(blocked, 'a file where the directory should be')
    await started()
    const moves: number[] = []
    const h = register(blocked, moves)
    const to = await freePort()
    const r = await h['localApi:setPort'](null, to) as { ok: boolean; kept: boolean; status: { port: number } }
    expect(r).toMatchObject({ ok: true, kept: false })
    expect(r.status.port).toBe(to)
    expect(api.getApiPort()).toBe(to)
    expect(moves).toEqual([to])
  })

  it('keeps the port for the next start only once the API answers there', async () => {
    const dir = path.join(FAKE_HOME, 'prefs-d')
    await started()
    const moves: number[] = []
    const h = register(dir, moves)
    const to = await freePort()
    const r = await h['localApi:setPort'](null, to) as { ok: boolean; kept: boolean; status: { port: number; preferredPort: number; host: string } }
    expect(r).toMatchObject({ ok: true, kept: true })
    expect(r.status).toMatchObject({ port: to, preferredPort: to, host: '127.0.0.1' })
    expect(readApiPrefs(dir)).toEqual({ port: to })
    expect(moves).toEqual([to])

    const holder = net.createServer()
    await new Promise<void>((res) => holder.listen(0, '127.0.0.1', () => res()))
    const taken = (holder.address() as net.AddressInfo).port
    try {
      const refused = await h['localApi:setPort'](null, taken) as { ok: boolean }
      expect(refused.ok).toBe(false)
      expect(readApiPrefs(dir)).toEqual({ port: to })
      expect(moves).toEqual([to])
    } finally { holder.close() }
  })
})

// What the start does to ~/.redlog before it writes the token (no database).
describe('startApiServer and ~/.redlog', () => {
  const RC = path.join(FAKE_HOME, '.redlog')

  // A write of api-token goes through a temp file beside it; an app killed
  // between the write and the rename leaves one, holding a token.
  it('removes token temp files older than a minute, and only those', async () => {
    const CREDS = path.join(RC, 'credentials')
    fs.mkdirSync(CREDS, { recursive: true })
    const old = [path.join(RC, '.api-token.123.abc.tmp'), path.join(CREDS, '.api-token.124.abd.tmp')]
    const fresh = path.join(CREDS, '.api-token.456.def.tmp')
    const others = [path.join(RC, '.api-port.789.ghi.tmp'), path.join(CREDS, '.api-token.x.tmp'), path.join(CREDS, '.api-token.1.a.tmp.keep')]
    for (const f of [...old, fresh, ...others]) fs.writeFileSync(f, 'rlo1.stale')
    const twoMinutesAgo = new Date(Date.now() - 120_000)
    for (const f of [...old, ...others]) fs.utimesSync(f, twoMinutesAgo, twoMinutesAgo)
    await started()
    for (const f of old) expect(fs.existsSync(f), f).toBe(false)
    for (const f of [fresh, ...others]) expect(fs.existsSync(f), f).toBe(true)
    for (const f of [fresh, ...others]) fs.rmSync(f)
  })

  // A ~/.redlog made before mkdirPrivate set 0700, or widened since.
  it('narrows an existing ~/.redlog to the owner', async () => {
    fs.mkdirSync(RC, { recursive: true })
    fs.chmodSync(RC, 0o755)
    await started()
    if (process.platform !== 'win32') expect(fs.statSync(RC).mode & 0o777).toBe(0o700)
    expect(fs.statSync(path.join(RC, 'api-token')).isFile()).toBe(true)
    // Written through credentials; nothing is left in either folder.
    for (const d of [RC, path.join(RC, 'credentials')]) expect(fs.readdirSync(d).filter((n) => n.startsWith('.api-token.'))).toEqual([])
  })
})
