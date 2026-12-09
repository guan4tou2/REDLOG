import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { Worker } from 'node:worker_threads'

// Issue #881, spec 079 FR-020: what happens to a request whose client gave up
// while the main process's event loop was blocked?
//
// The question. A shell hook POSTs with a short deadline and, when the POST
// fails, spools the event for replay. If the client closed the connection after
// writing the whole request, does Node's HTTP server still dispatch it when the
// loop resumes? If so, the event is written late AND spooled, and replay writes
// it again (docs/records/2026-11-12/root-cause/01-capture-integrity.md:49 marks
// this UNCONFIRMED).
//
// Code facts that complete the picture (each opened and checked):
//  - hooks/shell-common.sh: `_redlog_post` (686-690) is `curl -sf -X POST ...
//    --connect-timeout 1 --max-time "${3:-2}"`. An event the shell built itself
//    is sent with deadline 1 (line 846); a body the python builder wrote keeps
//    2 (line 843). `_redlog_send_event` (692) spools to ~/.redlog/pending when
//    the POST did not succeed (842-906), if an active identity exists.
//  - hooks/shell-hook.ps1:147: `Invoke-RestMethod ... -TimeoutSec 2`; the catch
//    at 148-151 calls `_RedLogSpoolPayload`.
//  - Spool drain: src/main/index.ts:994-998 `startSpoolDrain` (a drain 10 files
//    a turn after project open, then every 30 s, up to 200 files);
//    src/core/spool-replay.ts:776-781 `startSpoolDrain` itself.
//  - The replay's second row: src/core/spool-replay.ts:710-713 ("the replay
//    writes a second row"); the dedup window is the 2 s lookup at
//    src/core/db/event-write.ts:582 (`now - 2000`).
//  - hooks/mitmproxy-addon.py: `urlopen(req, timeout=5)` at 548 (and 603, 657),
//    no retry; an exception or HTTP >= 500 calls `_spool_payload` (556-557),
//    defined at 200-213, which saves only a content-free `capture_gap`
//    (`delivery-unconfirmed`, "contains no raw content"), never the request.
//
// What this file does. A worker thread opens a raw TCP connection, writes one
// complete POST /api/events, waits for the write callback (bytes are in the
// kernel), closes the socket, and only then raises a flag. The main thread
// blocks in Atomics.wait without yielding, so the server cannot accept or read
// anything until the client has completely given up. No sleep decides the
// outcome.

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-apihome-stalled-'))
process.env.HOME = FAKE_HOME
process.env.USERPROFILE = FAKE_HOME

let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let getDB: typeof import('../src/core/db/index').getDB
let api: typeof import('../src/core/api-server')
let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const dbMod = await import('../src/core/db/index')
  initDB = dbMod.initDB; closeDB = dbMod.closeDB; getDB = dbMod.getDB
  api = await import('../src/core/api-server')
  dbAvailable = true
}

const listen = requires('listen')
const describeDB = dbAvailable ? listen.describe : describe.skip

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const net = require('node:net')
const { port, token, flag, mode, body } = workerData
const flags = new Int32Array(flag)
let reply = ''
const done = (state) => { Atomics.store(flags, 0, state); Atomics.notify(flags, 0) }
parentPort.once('message', () => {
  const sock = net.connect(port, '127.0.0.1')
  sock.on('data', (d) => { reply += d.toString('latin1') })
  sock.on('error', () => {})
  sock.once('connect', () => {
    const req = 'POST /api/events HTTP/1.1\\r\\nHost: 127.0.0.1:' + port + '\\r\\n' +
      'Authorization: Bearer ' + token + '\\r\\n' +
      'Content-Type: application/json\\r\\n' +
      'Content-Length: ' + Buffer.byteLength(body) + '\\r\\n' +
      'Connection: close\\r\\n\\r\\n' + body
    sock.write(req, () => {
      // The bytes are handed to the kernel. Now give up the way the mode says.
      sock.once('close', () => { parentPort.postMessage({ reply }); done(1) })
      if (mode === 'wait') return
      // curl's close(): FIN, then the descriptor is gone. end() alone leaves the
      // read side open, and 'close' would wait for a server that is blocked.
      sock.end(() => sock.destroy())
    })
  })
})
parentPort.postMessage('ready')
`

describeDB('a request whose client gave up while the event loop was blocked', () => {
  let tmpDir: string
  let port: number
  let token: string
  let seq = 0

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-api-stalled-'))
    initDB(tmpDir)
    api.configureApi({ engagementId: 'eng-stall', operatorId: 'op-primary', operatorName: 'Primary' })
    port = await api.startApiServer(0)
    api.onApiProjectOpen()
    token = api.getApiToken()
  })
  afterAll(async () => {
    api.stopApiServer()
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    closeDB()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  })

  const rowsFor = (command: string): number =>
    (getDB().prepare(`SELECT COUNT(*) AS n FROM events WHERE json_extract(data, '$.command') = ?`).get(command) as { n: number }).n

  const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

  /** Start the worker and return what is needed to run one delivery. */
  async function client(mode: 'close' | 'wait', command: string): Promise<{
    flags: Int32Array
    go: () => void
    reply: Promise<string>
    stop: () => Promise<number>
  }> {
    const sab = new SharedArrayBuffer(4)
    const body = JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_end', command, terminal_id: `stall-${command}`, pid: 5000 + seq, exit_code: 0 } })
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { port, token, flag: sab, mode, body } })
    await new Promise<void>((resolve, reject) => {
      worker.once('error', reject)
      worker.once('message', () => resolve())
    })
    const reply = new Promise<string>((resolve) => worker.on('message', (m: { reply?: string }) => { if (m && typeof m.reply === 'string') resolve(m.reply) }))
    return { flags: new Int32Array(sab), go: () => worker.postMessage('go'), reply, stop: () => worker.terminate() }
  }

  /** The server has had every chance to act: many loop turns, then, only if
   *  the row is still absent, a bounded poll. The poll decides how long to wait
   *  for "it never arrives"; once the row exists it returns at once. */
  async function settled(command: string): Promise<boolean> {
    for (let i = 0; i < 200; i++) {
      if (rowsFor(command) > 0) return true
      await turn()
    }
    const deadline = Date.now() + 1500
    while (Date.now() < deadline) {
      if (rowsFor(command) > 0) return true
      await new Promise((r) => setTimeout(r, 20))
    }
    return rowsFor(command) > 0
  }

  async function stalledDelivery(): Promise<boolean> {
    const command = `stalled-${process.pid}-${++seq}`
    const c = await client('close', command)
    c.go()
    // No yield from here to the flag: the server's loop cannot accept or read.
    const waited = Atomics.wait(c.flags, 0, 0, 20_000)
    expect(waited, 'the worker never finished giving up').not.toBe('timed-out')
    expect(rowsFor(command), 'nothing may be written while the loop is blocked').toBe(0)
    const ingested = await settled(command)
    await c.stop()
    return ingested
  }

  it('control: without the stall the event is ingested and the client reads a 2xx', async () => {
    const command = `control-${process.pid}-${++seq}`
    const c = await client('wait', command)
    c.go()
    // Yielding here is the whole difference from the stalled cases.
    const reply = await c.reply
    expect(reply).toMatch(/^HTTP\/1\.1 201 /)
    expect(rowsFor(command)).toBe(1)
    await c.stop()
  })

  it('a request the client closed during a stall is still ingested when the loop resumes', async () => {
    // Recorded, not endorsed. A hook whose curl timed out is not told its
    // event arrived; with the spooled copy this is a duplicate row after
    // replay, outside the 2 s dedup window.
    //
    // Only the orderly close is pinned: it is what curl does when --max-time
    // expires with nothing unread. A reset (resetAndDestroy) was also ingested
    // on darwin, 5 runs of 5 on 2026-11-30, but what a kernel does with bytes
    // queued behind a RST is its own business, so that case is not asserted.
    expect(await stalledDelivery()).toBe(true)
  })
})
