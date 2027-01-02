// The closed loop for one v5 evidence bundle: a project of synthetic events is
// exported through an approved plan, the bundle is checked by the app's
// verifier (verifyBundleDir) and by the verifier a recipient runs (the copy of
// redlog-verify.py the bundle ships), and reading it changes nothing: no new
// row in the project, no file of the bundle or the project with a new size,
// time or hash, and no file or folder added beside them.
//
// Then a systematic tamper sweep over copies of the bundle: one flipped byte
// in each file the manifest lists, and one entry removed (a line of
// events.jsonl at the first, a middle and the last position, the seal; an
// entry of the manifest's file list; a listed file deleted). Both verifiers
// must refuse every copy. test/evidence-vectors.test.ts has the targeted
// edits with their exact categories; this sweep holds that no single-byte
// change and no single removal anywhere passes.
//
// RedLog has no bundle import: a bundle is read only by the two verifiers, so
// they are the read-only consumers this loop checks.
//
// Keys are generated at run time into a temporary directory; nothing here is a
// real credential. The Python leg asks for `python`, which CI requires on
// every platform (test/capabilities.json); without it locally only that leg skips.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initDB, closeDB, bindDBEngagement, getDB } from '../src/core/db/index'
import * as events from '../src/core/db/events'
import * as ops from '../src/core/db/operators'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { buildExportPlan } from '../src/core/export-planning'
import { exportBundle } from '../src/core/bundle-export'
import { verifyBundleDir } from '../src/core/bundle-verify'
import { requires } from './helpers/requires'
import { DELIVERED_TARGET } from './helpers/delivered-fixtures'

const ENG = 'eng-roundtrip'
const python = requires('python')
const PY = python.ok ? (['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0) ?? null) : null
const TOOLS_VERIFIER = path.resolve(__dirname, '..', 'tools', 'redlog-verify.py')
const AUTH = ['Author', 'ization'].join('')
const BEARER = ['sv-roundtrip-bear', 'er-0123456789abcdef'].join('')

let root = ''
let project = ''
let bundle = ''
let keysEnv: string | undefined

interface Entry { kind: 'file' | 'dir'; size: number; mtimeMs: number; sha256: string | null }

/** Every file and folder under `dir`, with size, time and content hash. */
function snapshot(dir: string): Record<string, Entry> {
  const out: Record<string, Entry> = {}
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const full = path.join(e.parentPath, e.name)
    const rel = path.relative(dir, full).split(path.sep).join('/')
    const st = fs.statSync(full)
    out[rel] = e.isDirectory()
      ? { kind: 'dir', size: 0, mtimeMs: st.mtimeMs, sha256: null }
      : { kind: 'file', size: st.size, mtimeMs: st.mtimeMs, sha256: crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') }
  }
  return out
}

const rowCounts = () => ({
  events: (getDB().prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n,
  logged: (getDB().prepare('SELECT COUNT(*) AS n FROM events_logged').get() as { n: number }).n
})

function pythonRun(verifier: string, dir: string): { status: number | null; out: string } {
  // -I: no user site, no PYTHON* variables, no script folder on sys.path.
  const r = spawnSync(PY!, ['-I', '-X', 'utf8', verifier, dir], { encoding: 'utf8' })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-roundtrip-'))
  keysEnv = process.env.REDLOG_KEYS_DIR
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
  project = path.join(root, 'project')
  fs.mkdirSync(project)
  fs.writeFileSync(path.join(project, 'config.yaml'), ['engagement:', `  id: ${ENG}`, 'scope:', '  targets:', `    - ${DELIVERED_TARGET}`].join('\n'))
  initDB(project); bindDBEngagement(ENG)
  ops.createOperator({ id: 'op-rt', name: 'op-rt', token: ops.generateToken(), isPrimary: true })
  const ins = (type: string, data: Record<string, unknown>, targetId = DELIVERED_TARGET) =>
    events.insertEvent(type, { _ingest: { target_via: 'explicit' }, ...data }, { operatorId: 'op-rt', targetId })!
  ins('shell', { subtype: 'command_start', command: 'nmap -sV 192.0.2.10', command_id: 'c1', cwd: '/home/op' })
  ins('shell', { subtype: 'command_end', command: 'nmap -sV 192.0.2.10', command_id: 'c1', exit_code: 0, stdout: '22/tcp open ssh OpenSSH 9.6p1\n80/tcp open http nginx 1.24.0\n' })
  ins('shell', { subtype: 'command_start', command: `curl -H '${AUTH}: Bearer ${BEARER}' https://${DELIVERED_TARGET}/api`, command_id: 'c2', cwd: '/home/op' })
  ins('shell', { subtype: 'command_end', command: `curl -H '${AUTH}: Bearer ${BEARER}' https://${DELIVERED_TARGET}/api`, command_id: 'c2', exit_code: 0, stdout: '{"ok":true}' })
  ins('dns', { subtype: 'dns_query', query_name: DELIVERED_TARGET })
  // Out of scope: withheld, so the bundle carries a stub.
  ins('shell', { subtype: 'command_end', command: 'ping -c1 198.51.100.7', exit_code: 0, stdout: '1 packets transmitted' }, '198.51.100.7')
  ins('marker', { subtype: 'marker', title: 'service map done', notes: 'two services on 192.0.2.10' })

  const meta = { id: ENG, name: 'roundtrip', path: project, createdAt: 1, lastOpened: 1 }
  const plan = buildExportPlan(meta as never, { format: 'bundle' })
  bundle = exportBundle(ENG, {
    scope: plan.scopeSnapshot, snapshot: plan.snapshot, includeEventIds: new Set(plan.selectedEventIds),
    exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
    delivery: { summary: plan.delivery, chainHead: plan.chainHead }, attachments: plan.attachments,
    outRoot: path.join(root, 'exports')
  }).outDir
}, 60_000)

afterAll(() => {
  closeHttpBodyIndex()
  closeDB()
  if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR
  else process.env.REDLOG_KEYS_DIR = keysEnv
  fs.rmSync(root, { recursive: true, force: true })
})

const manifestOf = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as {
  bundleVersion: number; redacted: { rows: number }; files: Array<{ path: string; sha256: string }>
}

describe('export, verify and read a v5 bundle without writing anything', () => {
  it('the bundle is v5, masks the bearer value, carries the withheld row as a stub, and the app verifier accepts it', () => {
    const manifest = manifestOf(bundle)
    expect(manifest.bundleVersion).toBe(5)
    expect(manifest.redacted.rows).toBeGreaterThan(0)
    const text = fs.readFileSync(path.join(bundle, 'events.jsonl'), 'utf8')
    expect(text).not.toContain(BEARER)
    expect(text).not.toContain('198.51.100.7')
    const verdict = verifyBundleDir(bundle)
    expect(verdict.category, verdict.problems.join('\n')).toBe('verified')
  })

  python.it('the verifier the bundle ships accepts it, and is the one in tools/', { timeout: 30_000 }, () => {
    const shipped = path.join(bundle, 'redlog-verify.py')
    expect(fs.readFileSync(shipped, 'utf8')).toBe(fs.readFileSync(TOOLS_VERIFIER, 'utf8'))
    const r = pythonRun(shipped, bundle)
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('Chain            : INTACT')
  })

  it('reading the bundle with both verifiers writes nothing: no row, no changed or added file in the bundle or the project', { timeout: 60_000 }, () => {
    const beforeBundle = snapshot(bundle)
    const beforeProject = snapshot(project)
    const beforeRows = rowCounts()
    const beforeExports = fs.readdirSync(path.dirname(bundle)).sort()
    for (let i = 0; i < 2; i++) {
      expect(verifyBundleDir(bundle).category).toBe('verified')
      if (PY) expect(pythonRun(path.join(bundle, 'redlog-verify.py'), bundle).status).toBe(0)
    }
    expect(rowCounts()).toEqual(beforeRows)
    expect(snapshot(bundle)).toEqual(beforeBundle)
    expect(snapshot(project)).toEqual(beforeProject)
    expect(fs.readdirSync(path.dirname(bundle)).sort()).toEqual(beforeExports)
  })
})

// ── The tamper sweep ─────────────────────────────────────────────────────────

let copies = 0
function tampered(change: (dir: string) => void): string {
  const dir = path.join(root, 'tamper', String(copies++))
  fs.cpSync(bundle, dir, { recursive: true })
  change(dir)
  return dir
}

function flipByte(file: string): void {
  const bytes = fs.readFileSync(file)
  expect(bytes.length, file).toBeGreaterThan(0)
  bytes[Math.floor(bytes.length / 2)] ^= 0x01
  fs.writeFileSync(file, bytes)
}

function dropLine(file: string, pick: (n: number) => number): void {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  lines.splice(pick(lines.length), 1)
  fs.writeFileSync(file, lines.join('\n') + '\n')
}

/** The verifier and its two wrappers, as the bundle ships them (#370). */
const SHIPPED_VERIFIER = ['redlog-verify.py', 'verify.sh', 'verify.cmd']

function cases(): Array<{ name: string; dir: () => string }> {
  const listed = manifestOf(bundle).files.map((f) => f.path)
  const flips = [...new Set(['manifest.json', ...listed])].map((rel) => ({
    name: `one byte flipped in ${rel}`, dir: () => tampered((d) => flipByte(path.join(d, rel)))
  }))
  const ev = (d: string) => path.join(d, 'events.jsonl')
  const removals = [
    { name: 'the first line of events.jsonl removed', dir: () => tampered((d) => dropLine(ev(d), () => 0)) },
    { name: 'a middle line of events.jsonl removed', dir: () => tampered((d) => dropLine(ev(d), (n) => Math.floor(n / 2))) },
    { name: 'the line before the seal removed', dir: () => tampered((d) => dropLine(ev(d), (n) => n - 2)) },
    { name: 'the seal removed', dir: () => tampered((d) => dropLine(ev(d), (n) => n - 1)) },
    {
      name: 'an entry of the manifest file list removed', dir: () => tampered((d) => {
        const m = manifestOf(d)
        m.files.splice(0, 1)
        fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(m, null, 2))
      })
    },
    ...listed.filter((rel) => rel !== 'events.jsonl').slice(0, 3).map((rel) => ({
      name: `${rel} deleted`, dir: () => tampered((d) => fs.rmSync(path.join(d, rel)))
    }))
  ]
  return [...flips, ...removals]
}

describe('a flipped byte or a removed entry anywhere fails both verifiers', () => {
  it('the sweep covers every listed file, the shipped verifier and its wrappers included, and the removals', () => {
    const listed = manifestOf(bundle).files.map((f) => f.path)
    expect(listed).toContain('events.jsonl')
    expect(listed).toEqual(expect.arrayContaining(SHIPPED_VERIFIER))
    expect(cases().length).toBeGreaterThanOrEqual(listed.length + 5)
  })

  python.it('names a changed verifier or wrapper, in both verifiers (#370)', { timeout: 30_000 }, () => {
    for (const rel of SHIPPED_VERIFIER) {
      const dir = tampered((d) => flipByte(path.join(d, rel)))
      const verdict = verifyBundleDir(dir)
      expect(verdict, rel).toMatchObject({ category: 'failed', problems: [`manifest file sha256 differs: ${rel}`] })
      const r = pythonRun(TOOLS_VERIFIER, dir)
      expect(r.status, r.out).toBe(1)
      expect(r.out).toContain(`sha256 differs  : ${rel}`)
    }
  })

  python.it('a changed verifier listed again with its new digest breaks the seal', { timeout: 30_000 }, () => {
    const dir = tampered((d) => {
      const file = path.join(d, 'redlog-verify.py')
      flipByte(file)
      const m = manifestOf(d)
      m.files.find((f) => f.path === 'redlog-verify.py')!.sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
      const text = JSON.stringify(m, null, 2)
      fs.writeFileSync(path.join(d, 'manifest.json'), text)
      fs.writeFileSync(path.join(d, 'manifest.sha256'), crypto.createHash('sha256').update(text).digest('hex') + '\n')
    })
    expect(verifyBundleDir(dir).category).toBe('sealMismatch')
    expect(pythonRun(TOOLS_VERIFIER, dir).status).toBe(5)
  })

  // Mail filters strip .cmd and .sh. A copy without them misleads nobody, so
  // it verifies as it always did, and the report says what is not there.
  python.it('a copy without the verifier or its wrappers still verifies, and the report names them', { timeout: 30_000 }, () => {
    const dir = tampered((d) => { for (const rel of SHIPPED_VERIFIER) fs.rmSync(path.join(d, rel)) })
    expect(verifyBundleDir(dir).category).toBe('verified')
    const r = pythonRun(TOOLS_VERIFIER, dir)
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('not in this copy: redlog-verify.py, verify.cmd, verify.sh')
  })

  it('the app verifier refuses every tampered copy', { timeout: 60_000 }, () => {
    const passed = cases().map((c) => ({ name: c.name, verdict: verifyBundleDir(c.dir()).category })).filter((r) => r.verdict === 'verified')
    expect(passed).toEqual([])
  })

  python.it('tools/redlog-verify.py refuses every tampered copy', { timeout: 120_000 }, () => {
    const passed = cases().map((c) => ({ name: c.name, ...pythonRun(TOOLS_VERIFIER, c.dir()) })).filter((r) => r.status === 0)
    expect(passed.map((r) => r.name)).toEqual([])
  })
})

// #351 (owner, 2027-01-02): RedLog keeps no retired token hash, which is the
// HMAC key. An older bundle is checked against its seal on the project's chain.
describe('after the operator token is rotated', () => {
  const sealOf = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trimEnd().split('\n').at(-1)!) as { id: string; hash: string }
  // The query docs/audit-trail.md "After a token rotation" gives.
  const onChain = (seal: { id: string; hash: string }) =>
    (getDB().prepare('SELECT hash FROM events WHERE id = ?').get(seal.id) as { hash: string } | undefined)?.hash === seal.hash

  it('the old bundle still verifies and its seal is on the project\'s chain, although the HMAC key is gone', { timeout: 30_000 }, () => {
    const before = ops.getPrimaryOperatorTokenHash()!
    const hmac = fs.readFileSync(path.join(bundle, 'manifest.hmac'), 'utf8')
    expect(hmac).toContain(`token_hash_prefix=${before.slice(0, 16)}`)
    expect(ops.updateOperatorToken('op-rt', ops.generateToken())).toBe(true)
    expect(hmac).not.toContain(ops.getPrimaryOperatorTokenHash()!.slice(0, 16))

    expect(verifyBundleDir(bundle).category).toBe('verified')
    if (PY) expect(pythonRun(TOOLS_VERIFIER, bundle).status).toBe(0)
    expect(onChain(sealOf(bundle))).toBe(true)
  })

  it('a bundle another project made under the same names verifies on its own, but its seal is not on this chain', () => {
    closeHttpBodyIndex(); closeDB()
    const other = path.join(root, 'other')
    fs.mkdirSync(other)
    fs.copyFileSync(path.join(project, 'config.yaml'), path.join(other, 'config.yaml'))
    initDB(other); bindDBEngagement(ENG)
    ops.createOperator({ id: 'op-rt', name: 'op-rt', token: ops.generateToken(), isPrimary: true })
    events.insertEvent('shell', { _ingest: { target_via: 'explicit' }, subtype: 'command_start', command: 'id', command_id: 'x' }, { operatorId: 'op-rt', targetId: DELIVERED_TARGET })
    const meta = { id: ENG, name: 'roundtrip', path: other, createdAt: 1, lastOpened: 1 }
    const plan = buildExportPlan(meta as never, { format: 'bundle' })
    const forged = exportBundle(ENG, {
      scope: plan.scopeSnapshot, snapshot: plan.snapshot, includeEventIds: new Set(plan.selectedEventIds),
      exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
      delivery: { summary: plan.delivery, chainHead: plan.chainHead }, attachments: plan.attachments,
      outRoot: path.join(root, 'forged')
    }).outDir
    closeHttpBodyIndex(); closeDB()
    initDB(project); bindDBEngagement(ENG)
    expect(verifyBundleDir(forged).category).toBe('verified')
    expect(onChain(sealOf(forged))).toBe(false)
    expect(onChain(sealOf(bundle))).toBe(true)
  })
})
