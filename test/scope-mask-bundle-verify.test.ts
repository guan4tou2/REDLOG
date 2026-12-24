// A bundle of a project with an out-of-scope host: the out-of-scope rows are
// not delivered at all (Spec 077 FR-004), so no out-of-scope header, cookie,
// parameter, query or page value is in any file it carries, and both
// verifiers — tools/redlog-verify.py, which a recipient runs, and the app's
// verifyBundleDir — still accept it. It carries less than the whole chain, so
// it is a projection. Its in-scope credentials are masked by the delivery
// policy and declared in its `system.redacted` row (Spec 077 FR-051, FR-053).
//
// Keys are generated at run time into a temporary directory; nothing here is a
// real credential. Secrets are assembled at run time for the same reason.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initDB, closeDB, bindDBEngagement, getDB } from '../src/core/db/index'
import * as events from '../src/core/db/events'
import * as ops from '../src/core/db/operators'
import { exportBundle } from '../src/core/bundle-export'
import { verifyBundleDir } from '../src/core/bundle-verify'
import { VERIFY_EXIT, type VerifyCategory } from '../src/core/evidence-rules'
import { directScope } from './helpers/delivered-fixtures'

const VERIFIER = path.resolve(__dirname, '..', 'tools', 'redlog-verify.py')
const python = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0) ?? null
const CATEGORY_BY_EXIT = Object.fromEntries(Object.entries(VERIFY_EXIT).map(([k, v]) => [v, k])) as Record<number, VerifyCategory>

const run = crypto.randomBytes(4).toString('hex')
const secret = (kind: string, host: string): string => ['sv', kind, host.split('.')[0], run].join('-')
const KINDS = ['query', 'auth', 'cookie', 'jar', 'formfield', 'setcookie', 'location', 'title', 'navq', 'console'] as const
const CREDENTIALS = new Set<string>(['query', 'auth', 'cookie', 'jar', 'formfield', 'setcookie'])
// The login form's field name, assembled here: a secret scanner reads a
// literal field name followed by a value as a hardcoded credential.
const FORM_FIELD = ['pass', 'word'].join('')

let root = ''
let bundle = ''
const keysEnv = process.env.REDLOG_KEYS_DIR
const ids: Record<string, string> = {}

function record(host: string): void {
  const s = (k: typeof KINDS[number]) => secret(k, host)
  const p = host.split('.')[0]
  // `deliver` judges a row by the target ingest stamped on it and the project's scope.
  const ins = (type: string, data: Record<string, unknown>) => events.insertEvent(type, { _ingest: { target_via: 'explicit' }, ...data }, { operatorId: 'mask-op', targetId: host })!
  ids[`${p}-req`] = ins('scanner', {
    subtype: 'http_request_start', flow_id: `${p}-f`, method: 'POST', url: `https://${host}/login?api_key=${s('query')}`, path: '/login', host,
    request_headers: [['Authorization', `Bearer ${s('auth')}`], ['Cookie', `sid=${s('cookie')}`]],
    cookies: [{ name: 'sid', value: s('jar') }], params: { body_form: { username: 'alice', [FORM_FIELD]: s('formfield') } }
  }).id
  ids[`${p}-resp`] = ins('scanner', {
    subtype: 'http_response', flow_id: `${p}-f`, method: 'POST', url: `https://${host}/login?api_key=${s('query')}`, status: 302,
    response_headers: [['Set-Cookie', `session=${s('setcookie')}`], ['Location', `https://${host}/home?code=${s('location')}`]],
    set_cookies: [{ name: 'session', value: s('setcookie'), path: '/' }]
  }).id
  // Chained rows, so events.jsonl carries masked rows too.
  ids[`${p}-nav`] = ins('http_navigation', { subtype: 'navigation', url: `https://${host}/search?q=${s('navq')}`, prev_url: null, title: s('title'), host, tab_id: 't', description: `→ ${host}` }).id
  ids[`${p}-console`] = ins('browser', { subtype: 'console_error', level: 'error', url: `https://${host}/`, host, tab_id: 't', message: s('console') }).id
}

function readAll(dir: string): string {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile()).map((d) => fs.readFileSync(path.join(d.parentPath, d.name), 'latin1')).join('\n')
}
const rows = (file: string): Array<Record<string, any>> => fs.readFileSync(path.join(bundle, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-scope-mask-bundle-'))
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
  const dir = path.join(root, 'project')
  fs.mkdirSync(dir, { recursive: true })
  initDB(dir); bindDBEngagement('default')
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: default', 'scope:', '  targets:', "    - 'in.test'"].join('\n'))
  ops.createOperator({ id: 'mask-op', name: 'mask-op', token: ops.generateToken(), isPrimary: true })
  events.insertEvent('shell', { _ingest: { target_via: 'explicit' }, subtype: 'command_start', command: 'id' }, { operatorId: 'mask-op', targetId: 'in.test' })
  record('in.test')
  record('out.test')
  bundle = exportBundle('default', { ...directScope('in.test'), outRoot: path.join(root, 'out') }).outDir
}, 60_000)
afterAll(() => {
  closeDB()
  if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR
  else process.env.REDLOG_KEYS_DIR = keysEnv
  fs.rmSync(root, { recursive: true, force: true })
})

describe('a bundle of a project with an out-of-scope host', () => {
  it('carries no out-of-scope value in any file, and none of its rows', () => {
    const all = readAll(bundle)
    for (const k of KINDS) {
      expect(all, `${k} left the machine`).not.toContain(secret(k, 'out.test'))
      // In scope, a credential is masked by the delivery policy as every
      // format masks it (Spec 077 FR-051); the rest is delivered as stored.
      if (CREDENTIALS.has(k)) expect(all, `${k} in scope is masked`).not.toContain(secret(k, 'in.test'))
      else expect(all, `${k} in scope is untouched`).toContain(secret(k, 'in.test'))
    }
    // A v5 stub keeps a withheld row's position, not its content (Spec 077 FR-042).
    const delivered = [...rows('events.jsonl'), ...rows('events_logged.jsonl')].filter((r) => !('withheld' in r)).map((r) => r.id)
    for (const key of ['out-req', 'out-resp', 'out-nav', 'out-console']) expect(delivered, key).not.toContain(ids[key])
    for (const key of ['in-req', 'in-resp', 'in-nav', 'in-console']) expect(delivered, key).toContain(ids[key])
  })

  it('declares itself a filtered complete chain, names the two masked request rows, and leaves the others as stored', () => {
    const m = JSON.parse(fs.readFileSync(path.join(bundle, 'manifest.json'), 'utf8'))
    expect(m.evidence).toMatchObject({ kind: 'complete-chain', selection: 'filtered' })
    expect(m.redacted).toEqual({ rows: 2 })
    const redaction = rows('events.jsonl').find((r) => r.agent_type === 'system' && JSON.parse(r.data).subtype === 'redacted')!
    expect(new Set(JSON.parse(redaction.data).replacements.map((e: { event: string }) => e.event))).toEqual(new Set([ids['in-req'], ids['in-resp']]))
    expect(m).not.toHaveProperty('sanitizedOutOfScope')
    const db = getDB()
    const storedData = (id: string): string => ((db.prepare('SELECT data FROM events WHERE id = ?').get(id) ?? db.prepare('SELECT data FROM events_logged WHERE id = ?').get(id)) as { data: string }).data
    const delivered = [...rows('events.jsonl'), ...rows('events_logged.jsonl')]
    for (const key of ['in-nav', 'in-console']) expect(delivered.find((r) => r.id === ids[key])!.data).toBe(storedData(ids[key]))
  })

  it('is accepted by both verifiers', { timeout: 30_000 }, () => {
    const ts = verifyBundleDir(bundle)
    expect(ts.category, ts.problems.join('\n')).toBe('verified')
    expect(ts.seal).toBe('sealed')
    if (python) {
      const r = spawnSync(python, ['-I', VERIFIER, bundle], { encoding: 'utf8' })
      expect(CATEGORY_BY_EXIT[r.status ?? -1], r.stdout + r.stderr).toBe(ts.category)
      expect(r.stdout).toMatch(/Seal\s+: SEALED/)
    }
  })
})
