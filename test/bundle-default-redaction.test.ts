// A default bundle export masks credentials (Spec 077 FR-051).
//
// #218 made v5 the default bundle format. Until #224, a v5 bundle wrote its
// delivered rows without the delivery engine, so a cookie or an Authorization
// header value left the machine as captured. This holds the default path, the
// one an operator gets without asking for a version: no such value is in any
// file of the bundle.
//
// Values are assembled at run time; nothing here is a real credential.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import { directScope } from './helpers/delivered-fixtures'

const sqlite = requires('better-sqlite3')
const HOST = 'default-mask.test'
const run = crypto.randomBytes(4).toString('hex')
const secret = (kind: string): string => ['dm', kind, run].join('-')

let root = ''
const keysEnv = process.env.REDLOG_KEYS_DIR

sqlite.describe('a default bundle export', () => {
  let bundle = ''
  let version: unknown

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-default-mask-'))
    process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
    const dir = path.join(root, 'project')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: default', 'scope:', '  targets:', `    - '${HOST}'`].join('\n'))
    const db = await import('../src/core/db/index')
    const events = await import('../src/core/db/events')
    const ops = await import('../src/core/db/operators')
    const { exportBundle } = await import('../src/core/bundle-export')
    db.initDB(dir)
    db.bindDBEngagement('default')
    ops.createOperator({ id: 'mask-op', name: 'mask-op', token: ops.generateToken(), isPrimary: true })
    const who = { operatorId: 'mask-op', targetId: HOST }
    const ins = (type: string, data: Record<string, unknown>): void => {
      events.insertEvent(type, { _ingest: { target_via: 'explicit' }, ...data }, who)
    }
    ins('scanner', {
      subtype: 'http_request_start', flow_id: 'f-1', method: 'GET', url: `https://${HOST}/account`, path: '/account', host: HOST,
      request_headers: [['Authorization', `Bearer ${secret('auth')}`], ['Cookie', `sid=${secret('cookie')}`]],
      cookies: [{ name: 'sid', value: secret('jar') }]
    })
    ins('scanner', {
      subtype: 'http_response', flow_id: 'f-1', method: 'GET', url: `https://${HOST}/account`, status: 200,
      response_headers: [['Set-Cookie', `session=${secret('setcookie')}; Path=/`]],
      set_cookies: [{ name: 'session', value: secret('setcookie'), path: '/' }]
    })
    // A chained row too, so events.jsonl is held as well as events_logged.jsonl.
    ins('shell', { subtype: 'command_start', command: `curl -H 'Authorization: Bearer ${secret('cmdauth')}' https://${HOST}/`, terminalId: 't', pid: 1 })
    const out = exportBundle('default', { ...directScope(HOST), outRoot: path.join(root, 'out') })
    bundle = out.outDir
    version = out.manifest.bundleVersion
    db.closeDB()
  }, 60_000)

  afterAll(() => {
    if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = keysEnv
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('is a v5 bundle and carries no cookie or Authorization value in any file', () => {
    expect(version).toBe(5)
    const files = fs.readdirSync(bundle, { recursive: true, withFileTypes: true }).filter((d) => d.isFile())
      .map((d) => path.join(d.parentPath, d.name))
    expect(files.some((f) => f.endsWith('events_logged.jsonl'))).toBe(true)
    for (const file of files) {
      const text = fs.readFileSync(file, 'latin1')
      for (const kind of ['auth', 'cookie', 'jar', 'setcookie', 'cmdauth']) {
        expect(text.includes(secret(kind)), `${path.relative(bundle, file)} carries the ${kind} value`).toBe(false)
      }
    }
    // The rows were delivered, masked, not left out.
    expect(fs.readFileSync(path.join(bundle, 'events_logged.jsonl'), 'utf8')).toContain('http_request_start')
  })
})
