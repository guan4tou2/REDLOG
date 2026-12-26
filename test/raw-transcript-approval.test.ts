// AI transcripts in a bundle, by the operator's approval (Spec 080).
//
// The real exporter writes small v5 bundles that carry a masked transcript by
// an approval; then a holder of a bundle tampers with them. Each bundle goes
// through the app's verifyBundleDir and the standalone tools/redlog-verify.py,
// and both must reach the verdict in the table. The writer's own refusals
// (another plan, a second export, a changed transcript, a withheld row) are
// checked against the same projects.
//
// Synthetic data only: the transcript lines and the denylist value are made up
// here, and keys are generated at run time into a temporary directory.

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
import { exportBundle, type ExportBundleOpts } from '../src/core/bundle-export'
import { verifyBundleDir } from '../src/core/bundle-verify'
import { loadConfig } from '../src/core/config'
import { fileDeliveryPolicy } from '../src/core/delivery/file-mask'
import { maskTranscript, planGate, prepareRawTranscripts, rawTranscriptSessions, writeRawTranscriptApproval } from '../src/core/delivery/raw-transcripts'
import { VERIFY_EXIT, chainedRowCanonical, type VerifyCategory } from '../src/core/evidence-rules'
import { appendRefusal, isKindAllowed } from '../src/core/external-event-policy'
import { deliverableInsert, DELIVERED_TARGET } from './helpers/delivered-fixtures'
import { excludeRow } from './helpers/operator-exclusion'

const VERIFIER = path.resolve(__dirname, '..', 'tools', 'redlog-verify.py')
const python = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0) ?? null
const CATEGORY_BY_EXIT = Object.fromEntries(Object.entries(VERIFY_EXIT).map(([k, v]) => [v, k])) as Record<number, VerifyCategory>
const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex')
const CANARY = 'walrus-canary-5678'
const SESSION_A = '11111111-2222-3333-4444-555555555555'
const SESSION_B = '66666666-7777-8888-9999-000000000000'
const nameOf = (s: string) => `claude-code-${s}.jsonl`
const rel = (s: string) => `agent-transcripts/${nameOf(s)}`
const IN_PROCESS = { producer: 'in-process', target_via: 'explicit' }

let root = ''
const keysEnv = process.env.REDLOG_KEYS_DIR

interface Fixture {
  dir: string
  project: { id: string; name: string; path: string; createdAt: number; lastOpened: number }
  plan: ReturnType<typeof buildExportPlan>
  options: ExportBundleOpts
  approval: ReturnType<typeof writeRawTranscriptApproval>
  bundle: string
  /** The shell row the agent ran, with a value only that row should carry. */
  shellId: string
  /** What the preview showed for SESSION_A. */
  previewBytes: Buffer
}

function transcript(session: string, secret: boolean): Buffer {
  return Buffer.from([
    JSON.stringify({ type: 'user', sessionId: session, message: { role: 'user', content: secret ? `use the key ${CANARY} please` : 'hello' } }),
    JSON.stringify({ type: 'assistant', sessionId: session, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: CURL } }] } }),
    JSON.stringify({ type: 'assistant', sessionId: session, message: { role: 'assistant', content: 'done' } }),
    ''
  ].join('\n'))
}

const PRIVATE_HEADER = 'zebra-private-9911'
const CURL = `curl -H "X-Client: ${PRIVATE_HEADER}" https://${DELIVERED_TARGET}/`

/** A project with two AI sessions. A's transcript holds a denylist value and
 *  the shell command A's agent ran. `withhold` marks B's agent row, or that
 *  shell row, do-not-export; then nothing is approved or exported. Otherwise
 *  A is approved and exported. */
function fixture(name: string, opts: { signed: boolean; withhold?: 'agent' | 'shell' }): Fixture {
  const dir = path.join(root, name)
  fs.mkdirSync(path.join(dir, 'agent-transcripts'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: default', 'scope:', '  targets:', `    - ${DELIVERED_TARGET}`,
    'redaction:', '  denylist:', `    - ${CANARY}`, ''].join('\n'))
  initDB(dir); bindDBEngagement('default')
  const op = opts.signed ? 'ai-op' : 'plain-op'
  if (opts.signed) ops.createOperator({ id: op, name: op, token: ops.generateToken(), isPrimary: true })
  const ins = deliverableInsert(events.insertEvent)
  ins('shell', { subtype: 'command_start', command: 'id' }, { operatorId: op })
  // The agent's Bash tool ran this: a shell row of its own, with no AI session.
  const shell = ins('shell', { subtype: 'command_start', command: CURL }, { operatorId: op })!
  if (opts.withhold === 'shell') excludeRow(shell.id, 'withhold', { engagementId: 'default', operatorId: op })
  for (const [s, secret] of [[SESSION_A, true], [SESSION_B, false]] as const) {
    const msg = ins('agent', { _ingest: IN_PROCESS, subtype: 'user_message', session_id: s, agent: 'claude-code', text: 'hello' }, { operatorId: op })!
    if (s === SESSION_B && opts.withhold === 'agent') excludeRow(msg.id, 'withhold', { engagementId: 'default', operatorId: op })
    const bytes = transcript(s, secret)
    const file = path.join(dir, rel(s))
    fs.writeFileSync(file, bytes)
    ins('agent', { _ingest: IN_PROCESS, subtype: 'transcript_snapshot', session_id: s, agent: 'claude-code', snapshot_path: file,
      cumulative_bytes: bytes.length, cumulative_sha256: sha(bytes), line_count: 2 }, { operatorId: op })
    // Said after the snapshot: never in this export.
    fs.appendFileSync(file, '{"type":"user","message":"after the boundary"}\n')
  }
  ins('shell', { subtype: 'command_end', command: 'id', exit_code: 0 }, { operatorId: op })
  const project = { id: 'default', name, path: dir, createdAt: 1, lastOpened: 1 }
  const plan = buildExportPlan(project as never, { format: 'bundle' }, { pluginLiterals: [] })
  const policy = fileDeliveryPolicy(loadConfig(dir), plan.snapshot, false, [])
  const options: ExportBundleOpts = {
    scope: plan.scopeSnapshot, snapshot: plan.snapshot, includeEventIds: new Set(plan.selectedEventIds),
    exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
    delivery: { summary: plan.delivery, chainHead: plan.chainHead, scopeVersion: plan.scopeVersion },
    attachments: plan.attachments, pluginLiterals: [], outRoot: path.join(root, 'out', name)
  }
  if (opts.withhold) return { dir, project, plan, options, approval: null as never, bundle: '', previewBytes: Buffer.alloc(0), shellId: shell.id }
  const sessions = rawTranscriptSessions(dir, plan.snapshot, planGate(plan))
  const preview = prepareRawTranscripts(dir, sessions, policy).find((p) => p.path === rel(SESSION_A))
  if (!preview) throw new Error(`no preview: ${JSON.stringify({ sessions, withheld: plan.delivery.withheld })}`)
  const approval = writeRawTranscriptApproval({ projectDir: dir, plan, policy, approved: [{ path: preview.path, sha256: preview.file.sha256 }], who: { engagementId: 'default', operatorId: op } })
  const { outDir } = exportBundle('default', { ...options, bundleVersion: 5, rawTranscripts: { approvalEventId: approval.eventId } })
  return { dir, project, plan, options, approval, bundle: outDir, previewBytes: preview.content, shellId: shell.id }
}

// ── Bundle surgery a holder of the bundle could do ──────────────────────────
const readManifest = (d: string): Record<string, any> => JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8'))
function writeManifest(d: string, m: Record<string, unknown>): void {
  const bytes = JSON.stringify(m, null, 2)
  fs.writeFileSync(path.join(d, 'manifest.json'), bytes)
  fs.writeFileSync(path.join(d, 'manifest.sha256'), sha(bytes) + '\n')
}
function relist(d: string, ...rels: string[]): void {
  const m = readManifest(d)
  for (const r of rels) {
    const bytes = fs.readFileSync(path.join(d, r))
    const entry = m.files.find((f: { path: string }) => f.path === r)
    if (entry) { entry.sha256 = sha(bytes); entry.bytes = bytes.length } else m.files.push({ path: r, bytes: bytes.length, sha256: sha(bytes) })
  }
  writeManifest(d, m)
}
const rows = (d: string): Array<Record<string, any>> => fs.readFileSync(path.join(d, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
function writeRows(d: string, list: Array<Record<string, unknown>>): void {
  fs.writeFileSync(path.join(d, 'events.jsonl'), list.map((r) => JSON.stringify(r)).join('\n') + '\n')
  relist(d, 'events.jsonl')
}
const rehash = (row: Record<string, any>): void => { row.hash = sha(chainedRowCanonical(row as never, JSON.parse(row.data))) }
let n = 0
const copy = (src: string): string => { const d = path.join(root, 'vectors', `v${n++}`); fs.cpSync(src, d, { recursive: true }); return d }
/** The approval row: the line before the seal (these bundles redact no row). */
const approvalAt = (list: Array<Record<string, any>>): number => list.length - 2
function editApproval(src: string, edit: (data: Record<string, any>) => void): string {
  const d = copy(src)
  const list = rows(d), row = list[approvalAt(list)], data = JSON.parse(row.data)
  edit(data)
  row.data = JSON.stringify(data); rehash(row)
  writeRows(d, list)
  return d
}

/** The approval row's data edited as text: a number written as `1.0` stays
 *  so, where JSON.stringify would write `1`. Re-hashed as a holder would. */
function editApprovalText(src: string, edit: (text: string) => string): string {
  const d = copy(src)
  const list = rows(d), row = list[approvalAt(list)]
  const before = row.data as string
  row.data = edit(before)
  expect(row.data).not.toBe(before)
  rehash(row)
  writeRows(d, list)
  return d
}

function judge(dir: string) {
  const ts = verifyBundleDir(dir)
  const py = python ? spawnSync(python, ['-I', VERIFIER, dir], { encoding: 'utf8' }) : null
  return { ts, py: py ? { category: CATEGORY_BY_EXIT[py.status ?? -1], out: py.stdout + py.stderr } : null }
}

let S: Fixture, U: Fixture, W: Fixture, H: Fixture
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-raw-transcripts-'))
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
  S = fixture('signed', { signed: true })
  closeDB(); closeHttpBodyIndex()
  W = fixture('withheld', { signed: false, withhold: 'agent' })
  closeDB(); closeHttpBodyIndex()
  H = fixture('withheld-shell', { signed: false, withhold: 'shell' })
  closeDB(); closeHttpBodyIndex()
  // Left open: the writer's refusals below run against this project.
  U = fixture('unsigned', { signed: false })
}, 120_000)
afterAll(() => {
  closeDB(); closeHttpBodyIndex()
  if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR
  else process.env.REDLOG_KEYS_DIR = keysEnv
  fs.rmSync(root, { recursive: true, force: true })
})

describe('the bundle carries what the preview showed, masked, by the approval', () => {
  it('writes the masked prefix the preview showed, byte for byte, and nothing past the boundary', () => {
    const bytes = fs.readFileSync(path.join(S.bundle, rel(SESSION_A)))
    expect(bytes.equals(S.previewBytes)).toBe(true)
    const text = bytes.toString('utf8')
    expect(text).not.toContain(CANARY)
    expect(text).toContain('[REDACTED:denylist]')
    expect(text).not.toContain('after the boundary')
    // Session B was not approved: declared left out, not carried.
    expect(fs.existsSync(path.join(S.bundle, rel(SESSION_B)))).toBe(false)
    expect(readManifest(S.bundle).omittedAttachments).toContainEqual({ path: rel(SESSION_B), reason: 'raw-transcripts-not-requested' })
  })

  it('names the approval in the manifest, and carries the approval row before the seal', () => {
    const m = readManifest(S.bundle)
    expect(m.bundleVersion).toBe(5)
    expect(m.rawAgentTranscripts).toEqual({ approvalId: S.approval.eventId, files: S.approval.approval.files })
    expect(m.rawAgentTranscripts.files[0]).toMatchObject({ path: rel(SESSION_A), sessionId: SESSION_A, agentKind: 'claude-code', replacements: { denylist: 1 } })
    const list = rows(S.bundle), row = list[approvalAt(list)]
    expect(row.id).toBe(S.approval.eventId)
    expect(row.operator_id).toBe('ai-op')
    expect(row.signature).toEqual(expect.any(String))
    const data = JSON.parse(row.data)
    expect(data).toMatchObject({ subtype: 'raw_transcripts_approved', approvalVersion: 1, exportId: m.seal.exportId, planId: S.plan.id, planFingerprint: S.plan.fingerprint })
    expect(m.unredactable).not.toContain(rel(SESSION_A))
  })

  // Spec 080 FR-004. Review of #271 H1: the gate counted only the session's
  // own agent rows, so a withheld shell command the agent ran left through
  // the transcript, and both verifiers called the bundle verified.
  for (const [what, f] of [['an agent row of another session', () => W], ['a shell command the agent ran', () => H]] as const) {
    it(`closes every transcript while the plan withholds ${what}, and refuses to approve one`, () => {
      const x = f()
      closeDB(); closeHttpBodyIndex()
      initDB(x.dir); bindDBEngagement('default')
      try {
        expect(x.plan.delivery.withheld.operatorExcluded).toBe(1)
        const sessions = rawTranscriptSessions(x.dir, x.plan.snapshot, planGate(x.plan))
        expect(sessions).toHaveLength(2)
        for (const s of sessions) expect(s).toMatchObject({ status: 'withheld-rows', withheldRows: 1 })
        const policy = fileDeliveryPolicy(loadConfig(x.dir), x.plan.snapshot, false, [])
        expect(prepareRawTranscripts(x.dir, sessions, policy)).toEqual([])
        const masked = maskTranscript(fs.readFileSync(path.join(x.dir, rel(SESSION_A))), policy).content.toString('utf8')
        expect(masked).toContain(PRIVATE_HEADER)
        // Re-review of #271: the refusal said `changed`, which sends the operator to reload.
        expect(() => writeRawTranscriptApproval({ projectDir: x.dir, plan: x.plan, policy, approved: [{ path: rel(SESSION_A), sha256: sha(masked) }], who: { engagementId: 'default', operatorId: 'plain-op' } }))
          .toThrow('raw-transcripts-withheld')
      } finally { closeDB(); closeHttpBodyIndex(); initDB(U.dir); bindDBEngagement('default') }
    })
  }

  it('the writer refuses an approved transcript in a bundle that leaves a row out, whatever the plan said', () => {
    closeDB(); closeHttpBodyIndex()
    initDB(H.dir); bindDBEngagement('default')
    try {
      // A plan that says nothing was withheld: the approval is written.
      const lying = { ...H.plan, delivery: { ...H.plan.delivery, withheld: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 } } }
      const policy = fileDeliveryPolicy(loadConfig(H.dir), H.plan.snapshot, false, [])
      const preview = prepareRawTranscripts(H.dir, rawTranscriptSessions(H.dir, H.plan.snapshot, planGate(lying)), policy).find((p) => p.path === rel(SESSION_A))!
      const approval = writeRawTranscriptApproval({ projectDir: H.dir, plan: lying, policy, approved: [{ path: preview.path, sha256: preview.file.sha256 }], who: { engagementId: 'default', operatorId: 'plain-op' } })
      // The bundle's own run leaves the shell row out (a stub), and refuses.
      const options = { ...H.options, delivery: { ...H.options.delivery!, summary: lying.delivery } }
      expect(() => exportBundle('default', { ...options, bundleVersion: 5, rawTranscripts: { approvalEventId: approval.eventId } })).toThrow('raw-transcripts-withheld')
      // Without transcripts the same bundle is written, and the command is not in it.
      const { outDir } = exportBundle('default', { ...H.options, bundleVersion: 5 })
      expect(fs.existsSync(path.join(outDir, 'agent-transcripts'))).toBe(false)
      expect(fs.readFileSync(path.join(outDir, 'events.jsonl'), 'utf8')).not.toContain(PRIVATE_HEADER)
    } finally { closeDB(); closeHttpBodyIndex(); initDB(U.dir); bindDBEngagement('default') }
  })
})

describe('the writer refuses what the approval does not cover', () => {
  const policyOf = (f: Fixture) => fileDeliveryPolicy(loadConfig(f.dir), f.plan.snapshot, false, [])
  it('a second export with the same approval (replay)', () => {
    expect(() => exportBundle('default', { ...U.options, bundleVersion: 5, rawTranscripts: { approvalEventId: U.approval.eventId } }))
      .toThrow('raw-transcripts-approval-used')
  })
  it('an approval made for another plan', () => {
    const other = buildExportPlan(U.project as never, { format: 'bundle' }, { pluginLiterals: [] })
    const fresh = writeRawTranscriptApproval({ projectDir: U.dir, plan: other, policy: policyOf(U), approved: U.approval.approval.files.map((f) => ({ path: f.path, sha256: f.sha256 })), who: { engagementId: 'default', operatorId: 'plain-op' } })
    expect(() => exportBundle('default', { ...U.options, bundleVersion: 5, rawTranscripts: { approvalEventId: fresh.eventId } }))
      .toThrow('raw-transcripts-approval-mismatch')
  })
  it('a row that is not an approval, or no row at all', () => {
    const plain = getDB().prepare(`SELECT id FROM events WHERE agent_type = 'shell' LIMIT 1`).get() as { id: string }
    expect(() => exportBundle('default', { ...U.options, bundleVersion: 5, rawTranscripts: { approvalEventId: plain.id } })).toThrow('raw-transcripts-approval-missing')
    expect(() => exportBundle('default', { ...U.options, bundleVersion: 5, rawTranscripts: { approvalEventId: 'no-such-row' } })).toThrow('raw-transcripts-approval-missing')
  })
  it('an approval row edited in the database after it was written', () => {
    const other = buildExportPlan(U.project as never, { format: 'bundle' }, { pluginLiterals: [] })
    const fresh = writeRawTranscriptApproval({ projectDir: U.dir, plan: other, policy: policyOf(U), approved: U.approval.approval.files.map((f) => ({ path: f.path, sha256: f.sha256 })), who: { engagementId: 'default', operatorId: 'plain-op' } })
    const row = getDB().prepare('SELECT data FROM events WHERE id = ?').get(fresh.eventId) as { data: string }
    const data = JSON.parse(row.data); data.files[0].sha256 = sha('forged')
    // The database refuses the edit; someone holding the file can drop the guard.
    expect(() => getDB().prepare('UPDATE events SET data = ? WHERE id = ?').run(JSON.stringify(data), fresh.eventId)).toThrow(/immutable/)
    const guards = getDB().prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'`).all() as Array<{ name: string }>
    for (const g of guards) getDB().exec(`DROP TRIGGER "${g.name}"`)
    getDB().prepare('UPDATE events SET data = ? WHERE id = ?').run(JSON.stringify(data), fresh.eventId)
    const options = { ...U.options, exportPlan: { ...U.options.exportPlan!, id: other.id, fingerprint: other.fingerprint } }
    expect(() => exportBundle('default', { ...options, bundleVersion: 5, rawTranscripts: { approvalEventId: fresh.eventId } })).toThrow(/raw-transcripts-approval-malformed: hash/)
  })
  it('an approval made under another masking policy (the built-in rules changed since): re-approval, said as such', () => {
    const other = buildExportPlan(U.project as never, { format: 'bundle' }, { pluginLiterals: [] })
    const fresh = writeRawTranscriptApproval({ projectDir: U.dir, plan: other, policy: { ...policyOf(U), policyVersion: '000000000000' }, approved: U.approval.approval.files.map((f) => ({ path: f.path, sha256: f.sha256 })), who: { engagementId: 'default', operatorId: 'plain-op' } })
    const options = { ...U.options, snapshot: other.snapshot, includeEventIds: new Set(other.selectedEventIds),
      exportPlan: { id: other.id, fingerprint: other.fingerprint, counts: other.counts, request: other.request },
      delivery: { summary: other.delivery, chainHead: other.chainHead, scopeVersion: other.scopeVersion } }
    expect(() => exportBundle('default', { ...options, bundleVersion: 5, rawTranscripts: { approvalEventId: fresh.eventId } })).toThrow(/^raw-transcripts-policy-changed$/)
  })
  it('a transcript that gives other bytes than the approved ones', () => {
    const other = buildExportPlan(U.project as never, { format: 'bundle' }, { pluginLiterals: [] })
    const fresh = writeRawTranscriptApproval({ projectDir: U.dir, plan: other, policy: policyOf(U), approved: U.approval.approval.files.map((f) => ({ path: f.path, sha256: f.sha256 })), who: { engagementId: 'default', operatorId: 'plain-op' } })
    const file = path.join(U.dir, rel(SESSION_A)), before = fs.readFileSync(file)
    const changed = Buffer.from(before); changed[2] ^= 1
    fs.writeFileSync(file, changed)
    try {
      const options = { ...U.options, snapshot: other.snapshot, includeEventIds: new Set(other.selectedEventIds),
        exportPlan: { id: other.id, fingerprint: other.fingerprint, counts: other.counts, request: other.request },
        delivery: { summary: other.delivery, chainHead: other.chainHead, scopeVersion: other.scopeVersion } }
      expect(() => exportBundle('default', { ...options, bundleVersion: 5, rawTranscripts: { approvalEventId: fresh.eventId } })).toThrow('raw-transcripts-changed')
    } finally { fs.writeFileSync(file, before) }
  })
  it('an approval the preview did not show (a digest the operator did not see)', () => {
    expect(() => writeRawTranscriptApproval({ projectDir: U.dir, plan: U.plan, policy: policyOf(U), approved: [{ path: rel(SESSION_A), sha256: sha('not what was shown') }], who: { engagementId: 'default', operatorId: 'plain-op' } }))
      .toThrow('raw-transcripts-changed')
  })
  it('a bundle that is not a planned v5 bundle', () => {
    expect(() => exportBundle('default', { ...U.options, bundleVersion: 4, rawTranscripts: { approvalEventId: U.approval.eventId } }))
      .toThrow(/planned bundle of the whole project/)
    expect(() => exportBundle('default', { scope: U.options.scope, outRoot: U.options.outRoot, rawTranscripts: { approvalEventId: U.approval.eventId } }))
      .toThrow(/planned bundle of the whole project/)
  })
})

// Review of #271 M1 and L3: each of these lines left the canary in the
// masked transcript on be4484d6.
describe('masking reads every line as the parsed value, keys included', () => {
  const policy = () => fileDeliveryPolicy(loadConfig(U.dir), U.plan.snapshot, false, [])
  const escaped = CANARY.replace('w', '\\u0077')
  const cases: Array<[string, string]> = [
    ['a key', `{"toolUseResult":{"${CANARY}":"up"}}`],
    ['an array line', `["${CANARY}"]`],
    ['a string line', `"${CANARY}"`],
    ['a value written with a \\u escape', `{"note":"${escaped}"}`],
    ['a key written with a \\u escape', `{"${escaped}":1}`],
    ['a line that is not JSON', `plain ${CANARY} text`]
  ]
  for (const [what, line] of cases) {
    it(`masks ${what}`, () => {
      const m = maskTranscript(Buffer.from(line + '\n'), policy())
      const out = m.content.toString('utf8')
      expect(out).not.toContain(CANARY)
      expect(out).not.toMatch(/\\u0077alrus/)
      expect(out).toContain('[REDACTED:denylist]')
      expect(m.changedLines).toBe(1)
      expect(m.replacements.denylist).toBeGreaterThanOrEqual(1)
    })
  }
  it('does not keep the bytes of a duplicate key the parse dropped', () => {
    expect(maskTranscript(Buffer.from(`{"note":"${CANARY}","note":"x"}\n`), policy()).content.toString('utf8')).toBe('{"note":"x"}\n')
  })
  it('keeps both values when masking makes two keys equal', () => {
    const out = JSON.parse(maskTranscript(Buffer.from(`{"a ${CANARY}":1,"a ${CANARY} ":2,"[REDACTED:denylist]":3}`), policy()).content.toString('utf8'))
    expect(Object.values(out).sort()).toEqual([1, 2, 3])
  })
  it('writes a JSON line again from its parsed value even when nothing is replaced', () => {
    const m = maskTranscript(Buffer.from('{ "a" : 1 }\n'), policy())
    expect(m.content.toString('utf8')).toBe('{"a":1}\n')
    expect(m.changedLines).toBe(0)
  })
  it('refuses bytes that are not UTF-8, and offers such a transcript as not text', () => {
    expect(() => maskTranscript(Buffer.from([0x7b, 0xff, 0x7d, 0x0a]), policy())).toThrow('raw-transcripts-not-text')
    const session = '77777777-0000-0000-0000-000000000000'
    const bytes = Buffer.from([0x7b, 0xff, 0x7d, 0x0a])
    const file = path.join(U.dir, rel(session))
    fs.writeFileSync(file, bytes)
    deliverableInsert(events.insertEvent)('agent', { _ingest: IN_PROCESS, subtype: 'transcript_snapshot', session_id: session, agent: 'claude-code',
      snapshot_path: file, cumulative_bytes: bytes.length, cumulative_sha256: sha(bytes), line_count: 1 }, { operatorId: 'plain-op' })
    const plan = buildExportPlan(U.project as never, { format: 'bundle' }, { pluginLiterals: [] })
    expect(rawTranscriptSessions(U.dir, plan.snapshot, planGate(plan)).find((s) => s.path === rel(session))!.status).toBe('not-text')
    const planPolicy = fileDeliveryPolicy(loadConfig(U.dir), plan.snapshot, false, [])
    expect(() => writeRawTranscriptApproval({ projectDir: U.dir, plan, policy: planPolicy, approved: [{ path: rel(session), sha256: sha(bytes) }], who: { engagementId: 'default', operatorId: 'plain-op' } }))
      .toThrow('raw-transcripts-not-text')
  })
  // Review of #271 L4: the export read a sidecar through a link.
  it('offers a transcript that is a symbolic link as missing', () => {
    const file = path.join(U.dir, rel(SESSION_B)), before = fs.readFileSync(file)
    const outside = path.join(root, 'outside-sidecar.jsonl')
    fs.writeFileSync(outside, before)
    fs.rmSync(file); fs.symlinkSync(outside, file)
    try {
      expect(rawTranscriptSessions(U.dir, U.plan.snapshot, planGate(U.plan)).find((s) => s.path === rel(SESSION_B))!.status).toBe('missing')
    } finally { fs.rmSync(file); fs.writeFileSync(file, before) }
  })
})

describe('no outside writer can create the approval row', () => {
  const data = { subtype: 'raw_transcripts_approved', approvalVersion: 1, exportId: 'x', planId: 'p', planFingerprint: 'f', policyVersion: '000000000000', files: [] }
  it('the operator token, a plugin and a source credential are refused on the API', () => {
    expect(appendRefusal({ class: 'operator' }, 'system', data)).toBe('type')
    expect(appendRefusal({ class: 'plugin', producer: 'plugin:x', kinds: ['system:raw_transcripts_approved', 'system:*'] }, 'system', data)).toBe('type')
    expect(appendRefusal({ class: 'legacy', producer: 'legacy', kinds: null }, 'system', data)).toBe('type')
  })
  it('the legacy token and a spool file are refused at ingest', () => {
    expect(isKindAllowed('legacy', 'system', data)).toBe(false)
    expect(isKindAllowed('legacy-handoff', 'system', data)).toBe(false)
  })
})

// ── Both verifiers ──────────────────────────────────────────────────────────
type Vector = { name: string; expect: VerifyCategory; build: () => string; problem?: RegExp; check?: (ts: ReturnType<typeof verifyBundleDir>, py: string) => void }
const vectors: Vector[] = [
  { name: 'approved transcript, signed', expect: 'verified', build: () => S.bundle,
    check: (ts, py) => {
      expect(ts.rawTranscripts).toMatchObject({ approvalId: S.approval.eventId, operatorId: 'ai-op', files: 1 })
      expect(ts.attachments.bound).toContain(rel(SESSION_A))
      expect(ts.seal).toBe('sealed')
      if (python) expect(py).toContain(`AI transcripts   : ${ts.rawTranscripts!.line}`)
    } },
  { name: 'approved transcript, unsigned', expect: 'notAuthenticated', build: () => U.bundle },
  { name: 'transcript edited after export, manifest recomputed', expect: 'failed', problem: /RAW TRANSCRIPT MISMATCH/, build: () => {
    const d = copy(S.bundle)
    fs.appendFileSync(path.join(d, rel(SESSION_A)), `{"leak":"${CANARY}"}\n`)
    relist(d, rel(SESSION_A))
    return d
  } },
  // Every digest made to agree: only the seal, which the holder cannot redo
  // without the key, tells (a signed bundle fails on the approval's signature).
  { name: 'transcript replaced by the saved unmasked copy, manifest and approval recomputed (unsigned)', expect: 'sealMismatch', build: () => {
    const d = copy(U.bundle)
    const raw = transcript(SESSION_A, true)
    fs.writeFileSync(path.join(d, rel(SESSION_A)), raw)
    relist(d, rel(SESSION_A))
    const list = rows(d), row = list[approvalAt(list)], data = JSON.parse(row.data)
    data.files[0].sha256 = sha(raw); data.files[0].bytes = raw.length
    row.data = JSON.stringify(data); rehash(row)
    writeRows(d, list)
    const m = readManifest(d); m.rawAgentTranscripts.files = data.files; writeManifest(d, m)
    return d
  } },
  { name: 'unapproved transcript added to an approved bundle, listed', expect: 'failed', problem: /RAW TRANSCRIPT NOT APPROVED/, build: () => {
    const d = copy(S.bundle)
    fs.writeFileSync(path.join(d, rel(SESSION_B)), transcript(SESSION_B, false))
    relist(d, rel(SESSION_B))
    return d
  } },
  { name: 'unapproved transcript dropped in, unlisted', expect: 'failed', problem: /RAW TRANSCRIPT NOT APPROVED/, build: () => {
    const d = copy(S.bundle)
    fs.writeFileSync(path.join(d, rel(SESSION_B)), transcript(SESSION_B, false))
    return d
  } },
  { name: 'approval row removed (unsigned, events re-listed)', expect: 'failed', build: () => {
    const d = copy(U.bundle)
    const list = rows(d); list.splice(approvalAt(list), 1)
    writeRows(d, list)
    return d
  } },
  { name: 'approval row and manifest block removed, transcript left in (unsigned)', expect: 'failed', problem: /RAW TRANSCRIPT NOT APPROVED/, build: () => {
    const d = copy(U.bundle)
    const list = rows(d); list.splice(approvalAt(list), 1)
    writeRows(d, list)
    const m = readManifest(d); delete m.rawAgentTranscripts; m.tiers.chained -= 1; writeManifest(d, m)
    return d
  } },
  { name: 'approval replayed: another export id (unsigned, re-hashed)', expect: 'failed',
    build: () => editApproval(U.bundle, (data) => { data.exportId = crypto.randomUUID() }) },
  { name: 'approval of another plan (unsigned, re-hashed)', expect: 'failed', problem: /names another export plan/,
    build: () => editApproval(U.bundle, (data) => { data.planId = 'another-plan' }) },
  { name: 'approval digest changed (unsigned, re-hashed)', expect: 'failed',
    build: () => editApproval(U.bundle, (data) => { data.files[0].sha256 = sha('other') }) },
  { name: 'approval source digest that no snapshot row recorded (unsigned, re-hashed, manifest made to agree)', expect: 'failed', problem: /RAW TRANSCRIPT UNBOUND/, build: () => {
    const d = editApproval(U.bundle, (data) => { data.files[0].sourceSha256 = sha('elsewhere') })
    const list = rows(d), data = JSON.parse(list[approvalAt(list)].data)
    const m = readManifest(d); m.rawAgentTranscripts.files = data.files; writeManifest(d, m)
    return d
  } },
  { name: 'approval row edited in a signed bundle', expect: 'failed', build: () => {
    const d = copy(S.bundle)
    const list = rows(d), row = list[approvalAt(list)], data = JSON.parse(row.data)
    data.files[0].replacements = { denylist: 2 }
    row.data = JSON.stringify(data)
    writeRows(d, list)
    return d
  } },
  { name: 'manifest names other files than the approval', expect: 'failed', problem: /lists other files than the approval/, build: () => {
    const d = copy(S.bundle)
    const m = readManifest(d); m.rawAgentTranscripts.files[0].replacements = {}; writeManifest(d, m)
    return d
  } },
  { name: 'approval row with a field this verifier does not know (unsigned, re-hashed)', expect: 'malformed',
    build: () => editApproval(U.bundle, (data) => { data.scope = 'all' }) },
  { name: 'approval row of a newer version (unsigned, re-hashed)', expect: 'malformed',
    build: () => editApproval(U.bundle, (data) => { data.approvalVersion = 2 }) },
  { name: 'approval with no file (unsigned, re-hashed)', expect: 'failed', problem: /RAW TRANSCRIPT APPROVAL MALFORMED/,
    build: () => editApproval(U.bundle, (data) => { data.files = [] }) },
  // Review of #271 M3: JavaScript reads 1.0 as 1 and Python as a float; the two
  // disagreed. Both now refuse a number that is not written as an integer.
  { name: 'approval version written 1.0 (unsigned, re-hashed)', expect: 'failed', problem: /not an integer at \/approvalVersion/,
    build: () => editApprovalText(U.bundle, (t) => t.replace('"approvalVersion":1,', '"approvalVersion":1.0,')) },
  { name: 'approved byte count written N.0 (unsigned, re-hashed)', expect: 'failed', problem: /not an integer at \/files\/0\/bytes/,
    build: () => editApprovalText(U.bundle, (t) => t.replace(/"bytes":(\d+)/, '"bytes":$1.0')) },
  { name: 'approved byte count written with an exponent (unsigned, re-hashed)', expect: 'failed', problem: /not an integer/,
    build: () => editApprovalText(U.bundle, (t) => t.replace(/"sourceBytes":(\d+)/, '"sourceBytes":$1e0')) },
  // Re-review of #271: JSON.parse and Python's json both keep the last of two
  // equal keys, but the TS check read the text and the Python check the
  // parsed value. Both now refuse a key written twice.
  // Since every row is held to it (#315 B1), the row-level rule names it first.
  { name: 'approval version written twice (unsigned, re-hashed)', expect: 'failed', problem: /malformed events\.jsonl at line \d+: a key is written twice: approvalVersion/,
    build: () => editApprovalText(U.bundle, (t) => t.replace('"approvalVersion":1,', '"approvalVersion":2,"approvalVersion":1,')) },
  { name: 'approval version written 1.0, then 1 (unsigned, re-hashed)', expect: 'failed', problem: /a key is written twice: approvalVersion|RAW TRANSCRIPT APPROVAL MALFORMED/,
    build: () => editApprovalText(U.bundle, (t) => t.replace('"approvalVersion":1,', '"approvalVersion":1.0,"approvalVersion":1,')) },
  { name: 'manifest with a second rawAgentTranscripts block', expect: 'failed', problem: /manifest has a key written twice: rawAgentTranscripts/, build: () => {
    const d = copy(S.bundle)
    const text = fs.readFileSync(path.join(d, 'manifest.json'), 'utf8')
    const edited = text.replace(/^\{/, '{\n  "rawAgentTranscripts": {"approvalId": "x", "files": []},')
    expect(edited).not.toBe(text)
    fs.writeFileSync(path.join(d, 'manifest.json'), edited)
    fs.writeFileSync(path.join(d, 'manifest.sha256'), sha(edited) + '\n')
    return d
  } },
  { name: 'manifest byte count written N.0', expect: 'failed', problem: /manifest\.rawAgentTranscripts has a number that is not an integer/, build: () => {
    const d = copy(S.bundle)
    const text = fs.readFileSync(path.join(d, 'manifest.json'), 'utf8')
    const edited = text.replace(/("rawAgentTranscripts"[\s\S]*?"bytes": )(\d+)/, '$1$2.0')
    expect(edited).not.toBe(text)
    fs.writeFileSync(path.join(d, 'manifest.json'), edited)
    fs.writeFileSync(path.join(d, 'manifest.sha256'), sha(edited) + '\n')
    return d
  } },
  // Review of #271 L4: a link inside a bundle was followed and verified.
  { name: 'approved transcript replaced by a symbolic link to the same bytes', expect: 'failed', problem: /BUNDLE LINK: agent-transcripts\//,
    build: () => {
      const d = copy(S.bundle)
      const target = path.join(root, 'vectors', `outside-${n++}.jsonl`)
      fs.copyFileSync(path.join(d, rel(SESSION_A)), target)
      fs.rmSync(path.join(d, rel(SESSION_A)))
      fs.symlinkSync(target, path.join(d, rel(SESSION_A)))
      return d
    } }
]

describe('both verifiers judge approved transcripts the same way', () => {
  for (const v of vectors) {
    it(v.name, { timeout: 30_000 }, () => {
      const dir = v.build()
      const { ts, py } = judge(dir)
      expect(ts.category, ts.problems.join('\n')).toBe(v.expect)
      expect(ts.exitCode).toBe(VERIFY_EXIT[v.expect])
      if (v.problem) expect(ts.problems.join('\n')).toMatch(v.problem)
      if (py) {
        expect(py.category, py.out).toBe(ts.category)
        if (v.problem) expect(py.out).toMatch(v.problem)
      }
      v.check?.(ts, py?.out ?? '')
    })
  }
})
