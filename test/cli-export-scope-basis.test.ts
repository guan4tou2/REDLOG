// Spec 077 T103 (FR-118): `redlog-cli export bundle --scope-basis at-event`
// asks the route to judge each row by the scope at the time it happened.
//
// The same harness as test/cli-status-words.test.ts: the real script runs in a
// child process with `http.request` replaced by a --require preload, which
// writes what the CLI sent to a file and answers with a canned bundle.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const CLI = path.join(__dirname, '..', 'cli', 'redlog-cli.js')
let home: string
let preload: string
let sent: string

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-cli-basis-'))
  fs.mkdirSync(path.join(home, '.redlog'))
  fs.writeFileSync(path.join(home, '.redlog', 'api-token'), 'test-token')
  fs.writeFileSync(path.join(home, '.redlog', 'api-port'), '6660')
  sent = path.join(home, 'sent.json')
  preload = path.join(home, 'fake-http.cjs')
  fs.writeFileSync(preload, `
    const http = require('http'), fs = require('fs'), { EventEmitter } = require('events')
    http.request = (opts, cb) => {
      const req = new EventEmitter()
      let body = ''
      req.write = (chunk) => { body += chunk }
      req.end = () => {
        fs.writeFileSync(process.env.SENT, JSON.stringify({ method: opts.method, path: opts.path, body }))
        const res = new EventEmitter()
        res.statusCode = 201; res.headers = {}
        cb(res)
        res.emit('data', Buffer.from(JSON.stringify({ outDir: '/tmp/bundle-x', manifest: { files: [], lastAnchor: null } })))
        res.emit('end')
      }
      return req
    }
  `)
})
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

function exportBundle(...args: string[]): { status: number | null; stdout: string; stderr: string; request: { method: string; path: string; body: string } | null } {
  fs.rmSync(sent, { force: true })
  const r = spawnSync(process.execPath, ['--require', preload, CLI, 'export', 'bundle', ...args], {
    env: { PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home, SENT: sent },
    encoding: 'utf8'
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, request: fs.existsSync(sent) ? JSON.parse(fs.readFileSync(sent, 'utf8')) : null }
}

describe('redlog-cli export bundle --scope-basis (Spec 077 FR-118)', () => {
  it('sends no body without the flag: the route judges by the scope now', () => {
    const r = exportBundle()
    expect(r.status).toBe(0)
    expect(r.request).toEqual({ method: 'POST', path: '/api/export/bundle', body: '' })
    expect(r.stdout).toContain('Bundle written: /tmp/bundle-x')
  })

  it('sends scope_basis for at-event and for current', () => {
    expect(JSON.parse(exportBundle('--scope-basis', 'at-event').request!.body)).toEqual({ scope_basis: 'at-event' })
    expect(JSON.parse(exportBundle('--scope-basis', 'current').request!.body)).toEqual({ scope_basis: 'current' })
  })

  it('refuses another value before it sends anything', () => {
    const r = exportBundle('--scope-basis', 'then')
    expect(r.status).toBe(1)
    expect(r.request).toBeNull()
    expect(r.stderr).toContain('--scope-basis current|at-event')
  })
})
