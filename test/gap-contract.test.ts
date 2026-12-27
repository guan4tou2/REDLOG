// #4, docs/domain/SPEC-capture-source-lifecycle.md "Not recording is recorded".
// Owner decision 2026-12-25: capture gaps are always exported, never
// scope-classified and never withheld by do-not-export marks. The pass is
// given to one content-free shape only, as the signing-key change's is: a row
// that claims the contract with any other key or value form is judged like any
// other row, and both verifiers refuse it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import { excludeRow } from './helpers/operator-exclusion'
import { directScope } from './helpers/delivered-fixtures'
import { gapErrorCode, gapShapeProblem, isContentFreeGap } from '../src/core/gap-contract'
import { isContentFreeGapRow } from '../src/core/delivery/selectors'
import { judgingRow } from '../src/core/delivery/judging-row'
import { deliveryRedactionPolicy, redactForDelivery } from '../src/core/delivery/redact'
import { captureGapsFold } from '../src/core/export-plan'
import { bundleViewGap } from '../src/main/services/bundle-view-session'

const sqlite = requires('better-sqlite3')
const python = requires('python-cryptography')
const VERIFIER = path.resolve(__dirname, '..', 'tools', 'redlog-verify.py')
const pythonBin = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0) ?? 'python3'
const SECRET = '/Users/someone/loot/hunter2secret'
const STAMP = { v: 1, door: 'in-process', producer: 'in-process', credential: null, auth: 'in-process', event_id: '01a2ac37-ba18-7ae7-9817-5f258bab8dd7', target_via: 'none' }

const down = (): Record<string, unknown> => ({
  subtype: 'capture_source_down', gap_contract: 1, source: 'file-watcher', reason: 'failed',
  intentional: false, error: 'ENOSPC', watch_paths: 2, _ingest: { ...STAMP }
})
const up = (): Record<string, unknown> => ({
  subtype: 'capture_source_up', gap_contract: 1, source: 'file-watcher', reason: 'failed', why: 'recovered', down_since: 1_700_000_000_000
})
const spoolGap = (): Record<string, unknown> => ({
  subtype: 'capture_gap', gap_contract: 1, source: 'hook-spool', reason: 'malformed', gap_started_at: 1, gap_ended_at: 2,
  skipped_units: 3, quarantined: 3, files: ['1766650000000-4242-0001.json'], by_owner: { this: 3, unknown: 0 }, capture_delivery: 'unknown'
})
/** The live project's own row while a bundle view is open. */
const bundleView = (): Record<string, unknown> => ({
  subtype: 'capture_gap', gap_contract: 1, source: 'app', reason: 'bundle-view', intentional: true, gap_started_at: 1, gap_ended_at: 2
})
const row = (data: Record<string, unknown>) => ({
  id: 'r1', timestamp: 1, createdAt: 1, engagementId: 'e', sessionId: 's', agentType: 'system', targetId: null, data
})

const BAD: Array<[string, Record<string, unknown>, string]> = [
  ['a description', { ...down(), description: SECRET }, 'capture gap carries a field it does not define: description'],
  ['a path', { ...spoolGap(), path: SECRET }, 'capture gap carries a field it does not define: path'],
  ['an error message', { ...down(), error: `ENOENT: no such file ${SECRET}` }, 'capture gap error is not a code'],
  ['a file path in files', { ...spoolGap(), files: [SECRET] }, 'capture gap files are not spool file names'],
  ['a reason not listed', { ...down(), reason: SECRET }, 'capture gap reason is not one this verifier knows'],
  ['a source not listed', { ...down(), source: 'target.example' }, 'capture gap source is not one this verifier knows'],
  ['a count that is a string', { ...spoolGap(), skipped_units: SECRET }, 'capture gap skipped_units is not a count'],
  ['a negative count', { ...spoolGap(), bytes: -1 }, 'capture gap bytes is not a count'],
  ['owners with a note', { ...spoolGap(), by_owner: { this: 1, unknown: 0, note: SECRET } }, 'capture gap owners are not two counts'],
  ['an end not listed', { ...up(), why: SECRET }, 'capture gap end is not one this verifier knows'],
  ['a stamp with a note', { ...down(), _ingest: { ...STAMP, note: SECRET } }, 'capture gap receiver stamp is not the one the app writes'],
  ['another contract', { ...down(), gap_contract: 2 }, 'capture gap contract is not one this verifier knows'],
  ['a nested value in a count', { ...down(), watch_paths: { v: SECRET } }, 'capture gap watch_paths is not a count'],
  ['a nested value in files', { ...spoolGap(), files: [[SECRET]] }, 'capture gap files are not spool file names'],
  ['a nested value in reason', { ...down(), reason: { v: SECRET } }, 'capture gap reason is not one this verifier knows'],
  ['a nested owner count', { ...spoolGap(), by_owner: { this: { v: SECRET }, unknown: 0 } }, 'capture gap owners are not two counts'],
  ['a boolean contract', { ...down(), gap_contract: true }, 'capture gap contract is not one this verifier knows']
]

function pyProblems(cases: Array<Record<string, unknown>>): Array<string | null> {
  const code = [
    'import importlib.util, json, sys',
    `spec = importlib.util.spec_from_file_location("v", ${JSON.stringify(VERIFIER)})`,
    'v = importlib.util.module_from_spec(spec); spec.loader.exec_module(v)',
    'print(json.dumps([v._gap_shape_problem(d) for d in json.loads(sys.stdin.read())]))'
  ].join('\n')
  const r = spawnSync(pythonBin, ['-I', '-c', code], { input: JSON.stringify(cases), encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout) as Array<string | null>
}

describe('the content-free gap shape', () => {
  const policy = deliveryRedactionPolicy({ denylist: ['ENOSPC', 'file-watcher'], lootValues: [] })

  it('a well-formed gap is exempt: it reads as one through the judging row, and masking leaves it whole', () => {
    for (const data of [down(), up(), spoolGap(), bundleView()]) {
      expect(gapShapeProblem(data)).toBeNull()
      expect(isContentFreeGapRow(row(data))).toBe(true)
      expect(isContentFreeGapRow(judgingRow(row(data)))).toBe(true)
      expect(redactForDelivery({ agentType: 'system', data }, policy).data).toBe(data)
    }
    // Only RedLog's own rows: a scanner row of the same shape is not one.
    expect(isContentFreeGap('scanner', down())).toBe(false)
  })

  for (const [name, data, problem] of BAD) {
    it(`${name}: no exemption`, () => {
      expect(gapShapeProblem(data)).toBe(problem)
      expect(isContentFreeGapRow(row(data))).toBe(false)
      expect(isContentFreeGapRow(judgingRow(row(data)))).toBe(false)
    })
  }

  it('a gap without the contract is a row like any other, as before #4', () => {
    const { gap_contract: _drop, ...legacy } = spoolGap()
    expect(isContentFreeGapRow(row({ ...legacy, description: SECRET }))).toBe(false)
    expect(judgingRow(row({ ...legacy, reason: 'malformed' })).data).not.toHaveProperty('reason')
  })

  it('both verifiers name the same problem for the same data', () => {
    const cases = [...BAD.map(([, d]) => d), { ...down(), zeta: 1, 10: 'x', alpha: 2 }, down(), up(), spoolGap(), bundleView()]
    const ts = cases.map((d) => gapShapeProblem(d))
    expect(ts.at(-5)).toBe('capture gap carries a field it does not define: 10')
    if (python.ok) expect(pyProblems(cases)).toEqual(ts)
  })

  it('an error is kept as its code only', () => {
    expect(gapErrorCode(Object.assign(new Error(`EACCES ${SECRET}`), { code: 'EACCES' }))).toBe('EACCES')
    expect(gapErrorCode(new Error(SECRET))).toBe('UNKNOWN')
    expect(gapErrorCode({ code: SECRET })).toBe('UNKNOWN')
  })

  it('the export preview counts a source that stopped, not one turned off on purpose', () => {
    const fold = captureGapsFold()
    const ev = (data: Record<string, unknown>) => ({ ...row(data), agentType: 'system' }) as unknown as Parameters<typeof fold.add>[0]
    fold.add(ev(down()))
    fold.add(ev({ ...down(), intentional: true }))
    fold.add(ev(up()))
    expect(fold.done()).toEqual([{ reason: 'source-failed', gaps: 1, skippedUnits: 0, unknownAmount: 1 }])
  })
})

let db: typeof import('../src/core/db/index')
let events: typeof import('../src/core/db/events')
let ops: typeof import('../src/core/db/operators')
let signing: typeof import('../src/core/signing')
let bundle: typeof import('../src/core/bundle-export')
let verify: typeof import('../src/core/bundle-verify')
if (sqlite.ok) {
  db = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ops = await import('../src/core/db/operators')
  signing = await import('../src/core/signing')
  bundle = await import('../src/core/bundle-export')
  verify = await import('../src/core/bundle-verify')
}

const OP = 'op-gaps'
const ENG = 'eng-gaps'

sqlite.describe('a capture gap in an export', () => {
  let project = ''
  let out = ''
  let keys = ''
  const prevKeys = process.env.REDLOG_KEYS_DIR
  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-gap-project-'))
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-gap-out-'))
    keys = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-gap-keys-'))
    process.env.REDLOG_KEYS_DIR = keys
    signing.resetSigningCache()
    db.initDB(project)
    db.bindDBEngagement(ENG)
    ops.ensurePrimaryOperator(OP, 'Gaps', ops.generateToken())
    events.insertEvent('shell', { _ingest: { target_via: 'explicit' }, subtype: 'command_start', command: 'id' }, { operatorId: OP, engagementId: ENG, targetId: 'example.test' })
  })
  afterEach(() => {
    db.closeDB()
    for (const d of [project, out, keys]) fs.rmSync(d, { recursive: true, force: true })
    if (prevKeys === undefined) delete process.env.REDLOG_KEYS_DIR
    else process.env.REDLOG_KEYS_DIR = prevKeys
    signing.resetSigningCache()
  })
  const shipped = (dir: string): Array<Record<string, unknown>> =>
    fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
  const py = (dir: string): { status: number | null; out: string } => {
    const r = spawnSync(pythonBin, ['-I', VERIFIER, dir], { encoding: 'utf8' })
    return { status: r.status, out: r.stdout + r.stderr }
  }

  sqlite.it('a do-not-export mark does not withhold a content-free gap, and the bundle verifies', () => {
    const { _ingest: _drop, ...data } = down()
    const gap = events.insertEvent('system', data, { operatorId: OP, engagementId: ENG })!
    const stored = db.getDB().prepare('SELECT data, hash FROM events WHERE id = ?').get(gap.id) as { data: string; hash: string }
    excludeRow(gap.id, 'withhold', { engagementId: ENG, operatorId: OP })
    const dir = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out, pluginLiterals: ['ENOSPC'] }).outDir
    expect(shipped(dir).find((r) => r.id === gap.id)).toMatchObject({ data: stored.data, hash: stored.hash })
    expect(verify.verifyBundleDir(dir).category).toBe('verified')
    if (python.ok) expect(py(dir).status).toBe(0)
  })

  sqlite.it('a bundle-view row from the app is a content-free gap, and both verifiers accept the bundle', () => {
    const gap = events.insertEvent('system', bundleView(), { operatorId: OP, engagementId: ENG })!
    const dir = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out }).outDir
    const data = JSON.parse(String(shipped(dir).find((r) => r.id === gap.id)?.data)) as Record<string, unknown>
    expect(data).toMatchObject({ source: 'app', reason: 'bundle-view', gap_contract: 1 })
    const app = verify.verifyBundleDir(dir)
    expect(app.category, app.problems.join('\n')).toBe('verified')
    if (python.ok) {
      const r = py(dir)
      expect(r.status, r.out).toBe(0)
      expect(r.out).not.toContain('CAPTURE GAP INVALID')
    }
  })

  // C3.2(a) PR B2a writes the row open-ended: the live project stays closed
  // until the operator opens it again, so no end is known when it is written.
  sqlite.it('the open-ended bundle-view row the app writes (no gap_ended_at) passes both verifiers too', () => {
    const written = bundleViewGap(Date.now())
    expect(written).not.toHaveProperty('gap_ended_at')
    const gap = events.insertEvent('system', written, { operatorId: OP, engagementId: ENG })!
    const dir = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out }).outDir
    expect(shipped(dir).some((r) => r.id === gap.id)).toBe(true)
    const app = verify.verifyBundleDir(dir)
    expect(app.category, app.problems.join('\n')).toBe('verified')
    if (python.ok) {
      const r = py(dir)
      expect(r.status, r.out).toBe(0)
      expect(r.out).not.toContain('CAPTURE GAP INVALID')
    }
  })

  sqlite.it('a row that claims the contract and carries a description is withheld by a mark, and fails both verifiers unmarked', () => {
    const { _ingest: _drop, ...data } = down()
    const marked = events.insertEvent('system', { ...data, description: SECRET }, { operatorId: OP, engagementId: ENG })!
    excludeRow(marked.id, 'withhold', { engagementId: ENG, operatorId: OP })
    const first = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out }).outDir
    expect(String(shipped(first).find((r) => r.id === marked.id)?.data ?? '')).not.toContain(SECRET)

    const odd = events.insertEvent('system', { ...data, description: 'x' }, { operatorId: OP, engagementId: ENG })!
    const dir = bundle.exportBundle(ENG, { ...directScope('example.test'), outRoot: out }).outDir
    const expected = `CAPTURE GAP INVALID at event ${odd.id}: capture gap carries a field it does not define: description`
    const app = verify.verifyBundleDir(dir)
    expect(app.category).toBe('failed')
    expect(app.problems).toEqual([expected])
    if (python.ok) {
      const r = py(dir)
      expect(r.status).toBe(1)
      expect(r.out).toContain(expected)
    }
  })
})
