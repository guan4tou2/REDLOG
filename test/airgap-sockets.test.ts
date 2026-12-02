import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http, { type RequestListener } from 'node:http'
import https from 'node:https'
import dgram from 'dgram'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { requires } from './helpers/requires'
import { IPSignalProducer } from '../src/main/services/producers/ip-signal-producer'
import type { AlertBus } from '../src/core/alert'
import { queryNtp, stopNtpLoop } from '../src/core/clock'
import { checkForUpdates, getUpdateStatus, setUpdaterAirgap } from '../src/main/services/updater'
import * as anchor from '../src/core/chain-anchor'
import { bindDBEngagement, closeDB, initDB } from '../src/core/db/index'
import { insertEvent } from '../src/core/db/events'

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '1.0.0' },
  dialog: { showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

const HOST = '127.0.0.1'
const listen = requires('listen')
const sqlite = requires('better-sqlite3')
const airgap = { skipped: 'offline' }

afterEach(() => {
  stopNtpLoop()
  setUpdaterAirgap(true)
  setUpdaterAirgap(false)
  vi.restoreAllMocks()
})

async function httpServer(handler: RequestListener) {
  const server = http.createServer(handler)
  let connections = 0
  server.on('connection', () => { connections++ })
  server.listen(0, HOST)
  await once(server, 'listening')
  onTestFinished(() => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected an IP listener')
  return { url: `http://${HOST}:${address.port}`, connections: () => connections }
}

async function udpServer() {
  const socket = dgram.createSocket('udp4')
  socket.bind(0, HOST)
  await once(socket, 'listening')
  onTestFinished(() => new Promise<void>((resolve) => { socket.close(resolve) }))
  return socket
}

function rejectDns(socket: dgram.Socket, query: Buffer, peer: dgram.RemoteInfo): void {
  // Copy the question, leaving out any optional records from the request.
  let end = 12
  while (query[end] > 0) end += query[end] + 1
  const reply = Buffer.from(query.subarray(0, end + 5))
  reply.writeUInt16BE(0x8183, 2) // Standard response, NXDOMAIN.
  reply.fill(0, 6, 12)
  socket.send(reply, peer.port, peer.address)
}

function routeGitHubLookupToLoopback(url: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'linux' })
  onTestFinished(() => { Object.defineProperty(process, 'platform', descriptor) })
  const fetch = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    expect(String(input)).toContain('api.github.com')
    return fetch(url, init)
  })
}

listen.describe('air-gap with real loopback transports', () => {
  for (const offline of [true, false]) {
    it(`HTTP IP providers: ${offline ? 'closes a stalled response and never connects to the next provider' : 'falls back to the next provider online'}`, async () => {
      let received = false
      let closed = false
      const first = await httpServer((req, res) => {
        received = true
        req.socket.once('close', () => { closed = true })
        if (offline) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.write('{"ip":')
        } else res.writeHead(503).end()
      })
      const second = await httpServer((_req, res) => res.end('{"ip":"198.51.100.4"}'))
      const producer = new IPSignalProducer({ dispatch: vi.fn() } as unknown as AlertBus)
      producer.configure({ ipMode: 'http', providers: [first.url, second.url] })
      producer.start()
      onTestFinished(() => producer.stop())
      await vi.waitFor(() => expect(received).toBe(true))

      if (offline) {
        producer.configure({ offline: true })
        await vi.waitFor(() => {
          expect(closed).toBe(true)
          expect(producer.getState()).toMatchObject({ stale: true, error: 'offline (air-gap)' })
        })
        await delay(100)
        expect(second.connections()).toBe(0)
      } else {
        await vi.waitFor(() => expect(producer.getState().external).toBe('198.51.100.4'))
        expect(second.connections()).toBe(1)
      }
    })

    it(`DNS IP lookup: ${offline ? 'cancels UDP resolution and sends neither another DNS query nor HTTP fallback' : 'tries both resolvers and HTTP fallback online'}`, async () => {
      const first = await udpServer()
      const second = await udpServer()
      let firstQueries = 0
      let secondQueries = 0
      first.on('message', (query, peer) => {
        firstQueries++
        if (!offline) rejectDns(first, query, peer)
      })
      second.on('message', (query, peer) => {
        secondQueries++
        rejectDns(second, query, peer)
      })
      const firstHttp = await httpServer((_req, res) => res.writeHead(503).end())
      const secondHttp = await httpServer((_req, res) => res.end('{"ip":"198.51.100.5"}'))
      const producer = new IPSignalProducer({ dispatch: vi.fn() } as unknown as AlertBus, [
        { server: `${HOST}:${first.address().port}`, host: 'ip.test', type: 'A' },
        { server: `${HOST}:${second.address().port}`, host: 'ip.test', type: 'TXT' }
      ])
      producer.configure({ ipMode: 'auto', providers: [firstHttp.url, secondHttp.url] })
      producer.start()
      onTestFinished(() => producer.stop())
      await vi.waitFor(() => expect(firstQueries).toBeGreaterThan(0))

      if (offline) {
        producer.configure({ offline: true })
        await vi.waitFor(() => expect(producer.getState()).toMatchObject({ stale: true, error: 'offline (air-gap)' }))
        await delay(100)
        expect(firstQueries).toBe(1)
        expect([secondQueries, firstHttp.connections(), secondHttp.connections()]).toEqual([0, 0, 0])
      } else {
        await vi.waitFor(() => expect(producer.getState().external).toBe('198.51.100.5'))
        expect(secondQueries).toBeGreaterThan(0)
        expect([firstHttp.connections(), secondHttp.connections()]).toEqual([1, 1])
      }
    })

    it(`NTP: ${offline ? 'settles promptly and closes the UDP socket on stop' : 'reads the server reply online'}`, async () => {
      const server = await udpServer()
      const createSocket = vi.spyOn(dgram, 'createSocket')
      let packets = 0
      server.on('message', (_packet, peer) => {
        packets++
        if (!offline) {
          const response = Buffer.alloc(48)
          response.writeUInt32BE(Math.floor(Date.now() / 1000) + 2208988800, 40)
          server.send(response, peer.port, peer.address)
        }
      })
      const result = queryNtp(HOST, server.address().port).catch((error: Error) => error)
      const client = createSocket.mock.results[0].value as dgram.Socket
      let closed = false
      client.once('close', () => { closed = true })
      await vi.waitFor(() => expect(packets).toBe(1))

      if (offline) {
        stopNtpLoop()
        await vi.waitFor(() => expect(closed).toBe(true))
        expect(await result).toMatchObject({ message: 'NTP query cancelled' })
        await delay(100)
        expect(packets).toBe(1)
      } else {
        const offset = await result
        expect(typeof offset).toBe('number')
        expect(Math.abs(offset as number)).toBeLessThan(3000)
      }
    })

    it(`release lookup: ${offline ? 'aborts the fetch connection and keeps air-gap status' : 'reads the release online'}`, async () => {
      let received = false
      let closed = false
      const server = await httpServer((req, res) => {
        received = true
        req.socket.once('close', () => { closed = true })
        if (!offline) res.end('{"tag_name":"v1.0.0"}')
      })
      routeGitHubLookupToLoopback(server.url)
      const result = checkForUpdates()
      await vi.waitFor(() => expect(received).toBe(true))

      if (offline) {
        setUpdaterAirgap(true)
        await vi.waitFor(() => expect(closed).toBe(true))
        await result
        expect(getUpdateStatus()).toMatchObject({ offline: true, stage: 'unavailable', result: 'airgap' })
      } else {
        await result
        expect(getUpdateStatus()).toMatchObject({ offline: false, stage: 'idle', result: 'upToDate' })
      }
    })
  }

  sqlite.it('OpenTimestamps: cancels a calendar POST and a timestamp upgrade without saving partial results', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'redlog-airgap-calendars-'))
    onTestFinished(() => {
      anchor.stopAnchorLoop()
      closeDB()
      rmSync(dir, { recursive: true, force: true })
    })
    initDB(dir)
    bindDBEngagement('eng-test')
    insertEvent('shell', { command: 'seed' }, { operatorId: 'op' })
    // The calendars are reached with `https.request`, and a loopback TLS server
    // would need a private key in the repository. What is being proved is that
    // cancelling reaches the connection, not anything about TLS, so the same
    // options go out over plain HTTP: the ClientRequest and the socket are
    // real, and the server below watches that socket close.
    vi.spyOn(https, 'request').mockImplementation(((opts: https.RequestOptions, cb: Parameters<typeof http.request>[2]) => {
      expect(opts.hostname).toBe(HOST)
      return http.request({ ...opts, agent: false }, cb)
    }) as unknown as typeof https.request)

    let hold = false
    let answered = 0
    let held = 0
    let closed = 0
    const server = await httpServer((req, res) => {
      req.resume()
      if (hold && req.url?.startsWith('/stalled/')) {
        held++
        req.socket.once('close', () => { closed++ })
        res.writeHead(200).write('partial body')
      } else {
        res.end(Buffer.alloc(req.method === 'POST' ? 16 : 220, 1), () => { answered++ })
      }
    })
    const calendars = [server.url, server.url + '/stalled']
    const initial = await anchor.anchorNow(calendars)
    expect(initial).toMatchObject({ status: 'complete' })
    const before = anchor.listAnchors()
    hold = true

    const goOffline = (): void => {
      writeFileSync(join(dir, 'config.yaml'), 'network:\n  offline: true\n')
      anchor.stopAnchorLoop()
    }
    const posting = anchor.anchorNow(calendars)
    await vi.waitFor(() => expect([answered, held]).toEqual([3, 1]))
    goOffline()
    await expect(posting).resolves.toEqual(airgap)
    await vi.waitFor(() => expect(closed).toBe(1))
    expect(anchor.listAnchors()).toEqual(before)

    rmSync(join(dir, 'config.yaml'))
    const upgrading = anchor.upgradeAllPending()
    await vi.waitFor(() => expect([answered, held]).toEqual([4, 2]))
    goOffline()
    await expect(upgrading).resolves.toEqual(airgap)
    await vi.waitFor(() => expect(closed).toBe(2))
    expect(anchor.listAnchors()).toEqual(before)

    rmSync(join(dir, 'config.yaml'))
    hold = false
    await expect(anchor.upgradeAllPending()).resolves.toEqual({ upgraded: 1, scanned: 1 })
    expect(anchor.listAnchors()[0].calendarReceipts.every((r) => r.upgraded)).toBe(true)
  })
})
