#!/usr/bin/env node
// What the PowerShell hook costs per command (#25): the time its `prompt`
// function takes, p50 and p95 over N commands, against the same shell with
// no hook loaded. PowerShell has no preexec; every event of a command is sent
// from `prompt`, after the command, so `prompt` is the whole per-command cost.
//
//   node scripts/measure-pwsh-prompt.mjs [--pwsh pwsh] [--n 200]
//        [--states recording,no-project,down-spool,down-no-project]
//        [--hook hooks/shell-hook.ps1] [--json out.json]
//
// The shell reads its commands from stdin with -NoExit, as the hook's own
// tests drive it, and a wrapper around `prompt` times each call in-process
// with a Stopwatch. A temp HOME/USERPROFILE stands in for the operator's; a
// local listener stands in for RedLog. The load average is printed with each
// cell: numbers taken on a loaded machine are not comparable.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const opt = (name, dflt) => {
  const i = args.indexOf(name)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : dflt
}
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const PWSH = opt('--pwsh', 'pwsh')
const N = Number(opt('--n', '200'))
const HOOK = path.resolve(opt('--hook', path.join(root, 'hooks', 'shell-hook.ps1')))
const STATES = opt('--states', 'recording,no-project,down-spool,down-no-project').split(',').filter(Boolean)
const JSON_OUT = opt('--json', '')
const COLD = 3

const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : NaN
}
const load = () => os.loadavg().map((x) => x.toFixed(1)).join(' ')

function collector(mode) {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      if (mode === '503') { res.writeHead(503).end('{}'); return }
      res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"ok":true}')
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() })))
}

// A port that refuses at once: bound and closed again. Another process can
// take it in between; the cell's own numbers say so if it did.
function refusedPort() {
  return new Promise((resolve) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
  })
}

function home({ port, identity }) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-pwsh-measure-'))
  const dir = path.join(h, '.redlog')
  fs.mkdirSync(dir, { recursive: true })
  if (port) {
    fs.writeFileSync(path.join(dir, 'api-port'), String(port))
    fs.writeFileSync(path.join(dir, 'api-token'), 'measure-token')
  }
  if (identity) fs.writeFileSync(path.join(dir, 'active-identity.json'), '{"engagementId":"eng-1","operatorId":"op-1"}')
  return h
}

async function run(withHook, h) {
  const out = path.join(h, 'prompt-ms.txt')
  const load = withHook ? `. '${HOOK.replace(/'/g, "''")}' *> $null; ` : ''
  const wrap = `$global:__rlp = $function:prompt; function global:prompt { $sw = [System.Diagnostics.Stopwatch]::StartNew(); $r = & $global:__rlp; $sw.Stop(); [System.IO.File]::AppendAllText($env:RLP_OUT, "$($sw.Elapsed.TotalMilliseconds)\`n"); $r }`
  const child = spawn(PWSH, ['-NoLogo', '-NoProfile', '-NoExit', '-Command', load + wrap], {
    env: { ...process.env, HOME: h, USERPROFILE: h, RLP_OUT: out },
    stdio: ['pipe', 'ignore', 'ignore']
  })
  const closed = new Promise((resolve) => child.on('close', resolve))
  for (let i = 0; i < N + COLD; i++) child.stdin.write(`Write-Output ${i}\n`)
  child.stdin.end()
  await closed
  const ms = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map(Number) : []
  // The first prompt is drawn before any command; then the cold ones.
  return ms.slice(1 + COLD)
}

const cells = []
console.log(`# PowerShell prompt cost, ${os.type()} ${os.release()} ${os.arch()}, ${os.cpus().length} cpus, n=${N}, hook ${HOOK}`)
const version = await new Promise((resolve) => {
  const c = spawn(PWSH, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'])
  let v = ''
  c.stdout.on('data', (d) => { v += d })
  c.on('close', () => resolve(v.trim()))
})
const bareHome = home({})
const bare = await run(false, bareHome)
fs.rmSync(bareHome, { recursive: true, force: true })
console.log(`## ${PWSH} ${version}: prompt ms per command; bare p50 ${pct(bare, 50).toFixed(2)} p95 ${pct(bare, 95).toFixed(2)}`)
console.log('state              n     p50     p95     max   +p50    +p95   load')
for (const state of STATES) {
  let server = null
  let h
  if (state === 'recording') { server = await collector('201'); h = home({ port: server.port, identity: true }) }
  else if (state === 'no-project') { server = await collector('503'); h = home({ port: server.port, identity: false }) }
  else if (state === 'down-spool') h = home({ port: await refusedPort(), identity: true })
  else if (state === 'down-no-project') h = home({ port: await refusedPort(), identity: false })
  else continue
  const ms = await run(true, h)
  server?.close()
  fs.rmSync(h, { recursive: true, force: true })
  const cell = { shell: `${PWSH} ${version}`, state, n: ms.length, p50: pct(ms, 50), p95: pct(ms, 95), max: Math.max(...ms), bareP50: pct(bare, 50), bareP95: pct(bare, 95), load: load() }
  cells.push(cell)
  const f = (x) => x.toFixed(1).padStart(7)
  console.log(`${state.padEnd(16)} ${String(cell.n).padStart(4)} ${f(cell.p50)} ${f(cell.p95)} ${f(cell.max)} ${f(cell.p50 - cell.bareP50)} ${f(cell.p95 - cell.bareP95)}   ${cell.load}`)
}
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(cells, null, 2))
