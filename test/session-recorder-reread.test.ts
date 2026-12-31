import { afterEach, describe, expect } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { requires } from './helpers/requires'

// C3.2: `redlog-session` reads the token and the port when the session starts.
// Settings can rotate the one and move the other while it runs (an ssh
// session, a msfconsole); the old ones are then refused. The recorder reads
// both again once and keeps recording, instead of omitting the rest.

const HOOKS = path.resolve(__dirname, '../hooks')
let servers: http.Server[] = []
let dirs: string[] = []
afterEach(() => {
  for (const s of servers) s.close()
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  servers = []; dirs = []
})

async function serve(handler: http.RequestListener): Promise<number> {
  const s = http.createServer(handler)
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  servers.push(s)
  return (s.address() as { port: number }).port
}

function run(home: string, after: { token: string; port: number }): Promise<string> {
  const script = `
import importlib.util, json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(HOOKS)})
spec = importlib.util.spec_from_file_location('session', ${JSON.stringify(path.join(HOOKS, 'redlog-session.py'))})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
d = Path(${JSON.stringify(path.join(home, '.redlog'))})
r = m.Recorder(d, 4096)
after = json.loads(sys.argv[1])
(d / 'api-token').write_text(after['token'])
(d / 'api-port').write_text(str(after['port']))
print(r.send({'subtype': 'session_output', 'stdout': 'x', 'sequence': 1, 'bytes': 1}))
print(r.send({'subtype': 'session_output', 'stdout': 'y', 'sequence': 2, 'bytes': 1}))
`
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', script, JSON.stringify(after)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: home } })
    let out = '', err = ''
    child.stdout.on('data', (c) => { out += String(c) })
    child.stderr.on('data', (c) => { err += String(c) })
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err))))
  })
}

const listen = requires('listen')

describe('redlog-session Recorder', () => {
  listen.it('reads the token and the port again after a rotation and a move, and records', async () => {
    const auths: string[] = []
    const oldPort = await serve((req, res) => { req.resume(); res.writeHead(401).end('{}') })
    const newPort = await serve((req, res) => {
      auths.push(String(req.headers.authorization))
      req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}') })
    })
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-session-reread-'))
    dirs.push(home)
    fs.mkdirSync(path.join(home, '.redlog'))
    fs.writeFileSync(path.join(home, '.redlog', 'active-identity.json'), JSON.stringify({ engagementId: 'eng-A', operatorId: 'op' }))
    fs.writeFileSync(path.join(home, '.redlog', 'api-token'), 'tok-old')
    fs.writeFileSync(path.join(home, '.redlog', 'api-port'), String(oldPort))
    const out = await run(home, { token: 'tok-new', port: newPort })
    expect(out.trim().split(/\r?\n/)).toEqual(['accepted', 'accepted'])
    expect(auths).toEqual(['Bearer tok-new', 'Bearer tok-new'])
  })

  listen.it('does not hand the token to a process that took the freed old port (C3.2 review)', async () => {
    const squatted: string[] = []
    const oldPort = await serve((req, res) => {
      squatted.push(String(req.headers.authorization))
      req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}') })
    })
    const newPort = await serve((req, res) => {
      req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}') })
    })
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-session-reread-'))
    dirs.push(home)
    fs.mkdirSync(path.join(home, '.redlog'))
    fs.writeFileSync(path.join(home, '.redlog', 'active-identity.json'), JSON.stringify({ engagementId: 'eng-A', operatorId: 'op' }))
    fs.writeFileSync(path.join(home, '.redlog', 'api-token'), 'tok')
    fs.writeFileSync(path.join(home, '.redlog', 'api-port'), String(oldPort))
    const out = await run(home, { token: 'tok', port: newPort })
    expect(out.trim().split(/\r?\n/)).toEqual(['accepted', 'accepted'])
    expect(squatted).toEqual([])
  })

  listen.it('still says failed when the files did not change', async () => {
    const port = await serve((req, res) => { req.resume(); res.writeHead(401).end('{}') })
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-session-reread-'))
    dirs.push(home)
    fs.mkdirSync(path.join(home, '.redlog'))
    fs.writeFileSync(path.join(home, '.redlog', 'active-identity.json'), JSON.stringify({ engagementId: 'eng-A', operatorId: 'op' }))
    fs.writeFileSync(path.join(home, '.redlog', 'api-token'), 'tok')
    fs.writeFileSync(path.join(home, '.redlog', 'api-port'), String(port))
    const out = await run(home, { token: 'tok', port })
    expect(out.trim().split(/\r?\n/)).toEqual(['failed', 'failed'])
  })
})
