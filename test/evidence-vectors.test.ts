// One set of rules, two verifiers (docs/audit-trail.md "Verifying a bundle").
//
// Small bundles are produced by the real exporter at run time, then tampered
// with the way a holder of the bundle could. Each one goes through the
// standalone tools/redlog-verify.py a recipient runs and through the app's own
// verifyBundleDir, and both must reach the same verdict — the one in the
// table. The rows the project database itself can be put in (signed, unsigned,
// mixed, wrong key) also go through the Integrity walk, which must agree.
//
// Keys are generated at run time into a temporary directory; nothing here is a
// real credential.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initDB, closeDB, getDB, bindDBEngagement } from '../src/core/db/index'
import * as events from '../src/core/db/events'
import * as ops from '../src/core/db/operators'
import { exportBundle } from '../src/core/bundle-export'
import { verifyBundleDir } from '../src/core/bundle-verify'
import { verifyChainFullAsync } from '../src/core/chain-anchor'
import { BODY_REF_KEYS, VERIFY_EXIT, chainedRowCanonical, idListDigest, type VerifyCategory } from '../src/core/evidence-rules'
import { idListSha256 } from '../src/core/delivery/record'
import { excludeRow } from './helpers/operator-exclusion'
import { BODY_REF_FIELDS } from '../src/core/content-contract'
import { pythonProvenance } from './helpers/provenance-report'
import { deliverableInsert, directScope } from './helpers/delivered-fixtures'
import { BODY_REF_FOR } from '../src/core/delivery/body-refs'

const VERIFIER = path.resolve(__dirname, '..', 'tools', 'redlog-verify.py')
const python = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0) ?? null
const CATEGORY_BY_EXIT = Object.fromEntries(Object.entries(VERIFY_EXIT).map(([k, v]) => [v, k])) as Record<number, VerifyCategory>
const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex')

let root = ''
const keysEnv = process.env.REDLOG_KEYS_DIR

// ── Bundle surgery a holder of the bundle could do ──────────────────────────
function readManifest(dir: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
}
function writeManifest(dir: string, m: Record<string, unknown>): void {
  writeManifestBytes(dir, JSON.stringify(m, null, 2))
}
function writeManifestBytes(dir: string, bytes: Buffer | string): void {
  fs.writeFileSync(path.join(dir, 'manifest.json'), bytes)
  fs.writeFileSync(path.join(dir, 'manifest.sha256'), sha(bytes) + '\n')
}
/** Recompute a file's manifest entry, as anyone holding the bundle can. */
function relist(dir: string, ...rels: string[]): void {
  const m = readManifest(dir)
  for (const rel of rels) {
    const bytes = fs.readFileSync(path.join(dir, rel))
    const entry = m.files.find((f: { path: string }) => f.path === rel)
    if (entry) { entry.sha256 = sha(bytes); entry.bytes = bytes.length } else m.files.push({ path: rel, bytes: bytes.length, sha256: sha(bytes) })
  }
  writeManifest(dir, m)
}
function unlist(dir: string, rel: string): void {
  const m = readManifest(dir)
  m.files = m.files.filter((f: { path: string }) => f.path !== rel)
  writeManifest(dir, m)
}
function rows(dir: string, file = 'events.jsonl'): Array<Record<string, any>> {
  return fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
}
function writeRows(dir: string, list: Array<Record<string, unknown>>, file = 'events.jsonl'): void {
  fs.writeFileSync(path.join(dir, file), list.map((r) => JSON.stringify(r)).join('\n') + (list.length ? '\n' : ''))
}
/** Re-hash an unsigned row after editing it; a signed one cannot be redone. */
function rehash(row: Record<string, any>): void {
  row.hash = sha(chainedRowCanonical(row as Parameters<typeof chainedRowCanonical>[0], JSON.parse(row.data)))
}
/** The same bundle in the v3 format: what a release before seals wrote. */
function asV3(dir: string): void {
  const list = rows(dir).slice(0, -1)
  writeRows(dir, list)
  const m = readManifest(dir)
  delete m.seal; delete m.omittedAttachments
  m.bundleVersion = 3
  m.tiers.chained = list.length
  writeManifest(dir, m)
  relist(dir, 'events.jsonl')
}
function copy(src: string, name: string): string {
  const dst = path.join(root, 'vectors', name)
  fs.cpSync(src, dst, { recursive: true })
  return dst
}
/** The unsigned project's bundle with a `delivery` put into its seal row, which
 *  is then re-hashed and re-listed as anyone holding the bundle could. `change`
 *  gives the fields to override on a well-formed version 1 record, or a value to
 *  put in place of it. */
function sealWithDelivery(name: string, change: () => unknown): string {
  const d = copy(B.bundle, name)
  const list = rows(d)
  const seal = list.at(-1)!
  const data = JSON.parse(seal.data)
  const record = {
    v: 1, exportId: data.exportId, at: '2026-12-04T00:00:00.000Z', format: 'bundle', destination: 'folder',
    basis: { chainHead: null, scopeVersion: null, includeOutOfScope: false },
    result: {
      delivered: { chained: 1, logged: 0 },
      withheld: { chained: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 }, logged: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 } },
      redacted: 0, selectedIdsSha256: sha(''), stubIdsSha256: sha('')
    }
  }
  const changed = change()
  data.delivery = changed !== null && typeof changed === 'object' ? { ...record, ...changed } : changed
  seal.data = JSON.stringify(data)
  rehash(seal)
  writeRows(d, list)
  relist(d, 'events.jsonl')
  return d
}

function rawPubKey(): string {
  return crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
}

// ── Projects ────────────────────────────────────────────────────────────────
interface Project { dir: string; bundle: string }
/** v5 (Spec 077 FR-042): rows `deliver` withholds, at the first chain
 *  position, in the middle and at the last one, and one logged row. `run`
 *  puts that many unanswered rows in a row. */
type Withhold = { run?: number }
function project(name: string, opts: { signed: boolean; unsignedRow?: boolean; exclude?: string[]; v5?: boolean; withhold?: Withhold }): Project {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  initDB(dir); bindDBEngagement('default')
  const op = opts.signed ? 'vec-op' : 'plain-op'
  if (opts.signed) ops.createOperator({ id: op, name: op, token: ops.generateToken(), isPrimary: true })
  const insertDelivered = deliverableInsert(events.insertEvent)
  const ins = (type: string, data: Record<string, unknown>, operatorId = op, targetId?: string) =>
    insertDelivered(type, data, { operatorId, ...(targetId ? { targetId } : {}) })!
  const put = (rel: string, bytes: Buffer): string => {
    const p = path.join(dir, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, bytes)
    return p
  }
  // The first chain position: a command on a host outside the scope.
  if (opts.withhold) ins('shell', { subtype: 'command_start', command: 'nmap other.example' }, op, 'other.example')
  ins('shell', { subtype: 'command_start', command: 'id' })
  if (opts.withhold) {
    // In the middle: one the operator excludes, and one with no target.
    const mine = ins('shell', { subtype: 'command_start', command: 'curl personal.example' })
    excludeRow(mine.id, 'withhold', { engagementId: 'default', operatorId: op })
    events.insertEvent('shell', { subtype: 'command_start', command: 'cat notes.txt' }, { operatorId: op })
    for (let i = 0; i < (opts.withhold.run ?? 0); i++) events.insertEvent('shell', { subtype: 'command_start', command: `echo ${i}` }, { operatorId: op })
    // A logged row outside the scope: counted, no stub.
    ins('dns', { subtype: 'dns_query', query_name: 'other.example' }, op, 'other.example')
  }
  const jpg = crypto.randomBytes(48)
  ins('screenshot', { trigger: 'manual', filePath: put('screenshots/shot.jpg', jpg), filename: 'shot.jpg', size: jpg.length, sha256: sha(jpg) })
  // A recording split in two parts: each part is bound to its own digest.
  const part1 = Buffer.from('{"version":2}\n[0.1,"o","one"]\n'), part2 = Buffer.from('{"version":2}\n[0.2,"o","two"]\n')
  const c1 = put('casts/rec.cast', part1), c2 = put('casts/rec.part000002.cast', part2)
  ins('shell', { subtype: 'session_end', source: 'builtin-terminal', terminalId: 't', recordingId: 'rec', castPath: c1,
    castSha256: sha(Buffer.concat([part1, part2])), castBytes: part1.length + part2.length,
    castSegments: [{ path: c1, bytes: part1.length, sha256: sha(part1) }, { path: c2, bytes: part2.length, sha256: sha(part2) }] })
  const out = Buffer.from('command output kept in the body store')
  put(`http-bodies/${sha(out)}.body`, out)
  ins('shell', { subtype: 'command_end', command: 'id', output_ref: { sha256: sha(out), file: `${sha(out)}.body`, size: out.length } })
  const resp = Buffer.from('HTTP/1.1 200 body')
  put(`http-bodies/${sha(resp)}.body`, resp)
  ins('scanner', { subtype: 'http_response', flow_id: 'f', response_body_ref: { sha256: sha(resp), file: `${sha(resp)}.body`, size: resp.length } })
  const art = Buffer.from('artifact bytes')
  put('artifacts/loot.txt', art)
  ins('file_transfer', { subtype: 'artifact_added', stored: 'artifacts/loot.txt', sha256: sha(art), size: art.length })
  // A transcript keeps growing after its snapshot: the snapshot binds a prefix.
  const first = Buffer.from('{"turn":1}\n')
  const sidecar = put('agent-transcripts/claude-11111111-2222-3333-4444-555555555555.jsonl', first)
  ins('agent', { subtype: 'transcript_snapshot', session_id: 's', agent: 'claude', snapshot_path: sidecar, cumulative_bytes: first.length, cumulative_sha256: sha(first) })
  fs.appendFileSync(sidecar, '{"turn":2}\n')
  ins('dns', { subtype: 'dns_query', query_name: 'example.test' })
  if (opts.unsignedRow) ins('shell', { subtype: 'command_start', command: 'no key for this operator' }, 'vec-nokey')
  ins('shell', { subtype: 'command_end', command: 'id', exit_code: 0 })
  // The last chain position before the seal.
  if (opts.withhold) ins('shell', { subtype: 'command_end', command: 'nmap other.example', exit_code: 0 }, op, 'other.example')
  const { outDir } = exportBundle('default', { ...directScope(),
    outRoot: path.join(root, 'out', name),
    // The unmasked whole-folder copy is never part of a v5 bundle; a v5 bundle
    // carries a transcript only by the operator's approval (Spec 080, its own vectors).
    includeAgentTranscripts: !opts.exclude && !opts.v5,
    excludeAttachments: opts.exclude ? new Set(opts.exclude) : undefined,
    bundleVersion: opts.v5 ? 5 : 4
  })
  return { dir, bundle: outDir }
}

// ── Both verifiers ──────────────────────────────────────────────────────────
function pythonVerdict(dir: string, flags: string[]): { category: VerifyCategory; out: string } {
  // -X utf8: the test reads the output as UTF-8, so Python writes UTF-8
  // whatever the console's code page (cp1252 on the Windows runner). `-I`
  // ignores PYTHONIOENCODING, so the option is on the command line.
  const r = spawnSync(python!, ['-I', '-X', 'utf8', VERIFIER, ...flags, dir], { encoding: 'utf8' })
  return { category: CATEGORY_BY_EXIT[r.status ?? -1], out: r.stdout + r.stderr }
}
function judge(dir: string, opts: { requireSeal?: boolean } = {}) {
  const ts = verifyBundleDir(dir, { requireSeal: opts.requireSeal })
  const py = python ? pythonVerdict(dir, opts.requireSeal ? ['--require-seal'] : []) : null
  return { ts, py }
}

let A: Project, B: Project, C: Project, D: Project
/** v5: E signed with rows withheld, F unsigned with nothing withheld, G
 *  unsigned with a run of 1,000 stubs. */
let E: Project, F: Project, G: Project, H: Project
/** v5, unsigned, chained rows only: the last position before the seal is a
 *  stub (a direct export with logged rows chains its digest event last). */
function tailProject(name: string): Project {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  initDB(dir); bindDBEngagement('default')
  const ins = deliverableInsert(events.insertEvent)
  ins('shell', { subtype: 'command_start', command: 'id' }, { operatorId: 'plain-op' })
  ins('shell', { subtype: 'command_start', command: 'nmap other.example' }, { operatorId: 'plain-op', targetId: 'other.example' })
  const { outDir } = exportBundle('default', { ...directScope(), outRoot: path.join(root, 'out', name), bundleVersion: 5 })
  return { dir, bundle: outDir }
}
/** v5 with redacted rows (FR-053): a denylist value in a nested leaf whose key
 *  needs escaping, a password flag in a command, and the same value in a
 *  logged row. I is signed, J unsigned (so its rows can be re-hashed). */
let I: Project, J: Project
const CANARY = 'zebra-canary-1234'
function redactProject(name: string, signed: boolean): Project {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['redaction:', '  denylist:', `    - ${CANARY}`, ''].join('\n'))
  initDB(dir); bindDBEngagement('default')
  const op = signed ? 'red-op' : 'plain-op'
  if (signed) ops.createOperator({ id: op, name: op, token: ops.generateToken(), isPrimary: true })
  const ins = deliverableInsert(events.insertEvent)
  ins('shell', { subtype: 'command_start', command: 'id' }, { operatorId: op })
  ins('shell', { subtype: 'command_start', command: 'nmap other.example' }, { operatorId: op, targetId: 'other.example' })
  ins('shell', { subtype: 'command_start', command: 'echo', 'a/b~c': ['plain', { deep: `token ${CANARY} here` }] }, { operatorId: op })
  ins('shell', { subtype: 'command_start', command: 'mysql -uroot -pS3cretPassw0rd db' }, { operatorId: op })
  ins('dns', { subtype: 'dns_query', query_name: `${CANARY}.client.example` }, { operatorId: op })
  ins('shell', { subtype: 'command_end', command: 'id', exit_code: 0 }, { operatorId: op })
  const { outDir } = exportBundle('default', { ...directScope(), outRoot: path.join(root, 'out', name), bundleVersion: 5 })
  return { dir, bundle: outDir }
}
let walkA: Awaited<ReturnType<typeof verifyChainFullAsync>>
let walkB: typeof walkA, walkC: typeof walkA, walkWrongKey: typeof walkA

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-vectors-'))
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
  A = project('signed', { signed: true })
  walkA = await verifyChainFullAsync()
  // Same project, the operator's key swapped in the database: every
  // signature now checks against the wrong key.
  getDB().prepare('UPDATE operators SET signer_pub_key = ?').run(rawPubKey())
  walkWrongKey = await verifyChainFullAsync()
  closeDB()
  B = project('unsigned', { signed: false })
  walkB = await verifyChainFullAsync()
  closeDB()
  C = project('mixed', { signed: true, unsignedRow: true })
  walkC = await verifyChainFullAsync()
  closeDB()
  D = project('omitted', { signed: true, exclude: ['screenshots/shot.jpg'] })
  closeDB()
  E = project('v5-withheld', { signed: true, v5: true, withhold: {} })
  closeDB()
  F = project('v5-all', { signed: false, v5: true })
  closeDB()
  G = project('v5-run', { signed: false, v5: true, withhold: { run: 1000 } })
  closeDB()
  H = tailProject('v5-tail')
  closeDB()
  I = redactProject('v5-redacted', true)
  closeDB()
  J = redactProject('v5-redacted-unsigned', false)
  closeDB()
}, 120_000)
afterAll(() => {
  if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR
  else process.env.REDLOG_KEYS_DIR = keysEnv
  fs.rmSync(root, { recursive: true, force: true })
})

// ── v5 (Spec 077 FR-042, FR-043, FR-114; US5) ────────────────────────────────
const stubAt = (list: Array<Record<string, any>>, reason?: string): number =>
  list.findIndex((r, i) => 'withheld' in r && (reason === undefined || r.withheld === reason) && i < list.length - 1)
const lastStub = (list: Array<Record<string, any>>): number => {
  for (let i = list.length - 2; i >= 0; i--) if ('withheld' in list[i]) return i
  return -1
}
/** Edit events.jsonl and re-list it, as anyone holding the bundle can. */
function editRows(src: string, name: string, edit: (list: Array<Record<string, any>>) => void): string {
  const d = copy(src, name)
  const list = rows(d)
  edit(list)
  writeRows(d, list)
  relist(d, 'events.jsonl')
  return d
}
/** Edit one JSON Lines file of a copy as text, the way JSON.stringify cannot
 *  (a key written twice), and re-list it. `edit` gets each line and its index
 *  and returns it, changed or not; at least one line must change. */
function editLineText(src: string, name: string, file: string, edit: (line: string, i: number) => string): string {
  const d = copy(src, name)
  const before = fs.readFileSync(path.join(d, file), 'utf8').split('\n')
  const after = before.map((l, i) => (l ? edit(l, i) : l))
  expect(after).not.toEqual(before)
  fs.writeFileSync(path.join(d, file), after.join('\n'))
  relist(d, file)
  return d
}
/** The first row line of `file` whose `data` holds `key`, and the same line
 *  with `"key":<its value>` written once more in front of it, so JSON.parse
 *  reads the same row (the last key wins) and SQLite's json_extract the
 *  first. Nothing the hash covers changes. */
function repeatDataKey(line: string, key: string, first: unknown): string | null {
  const row = JSON.parse(line) as Record<string, unknown>
  if (typeof row.data !== 'string' || !row.data.startsWith('{') || !(key in JSON.parse(row.data))) return null
  const data = `{${JSON.stringify(key)}:${JSON.stringify(first)},${row.data.slice(1)}`
  return line.replace(JSON.stringify(row.data), JSON.stringify(data))
}
/** The redaction row of a v5 bundle: the line before the seal. */
const redactionAt = (list: Array<Record<string, any>>): number => list.length - 2
function editRedaction(src: string, name: string, edit: (data: Record<string, any>, list: Array<Record<string, any>>) => void): string {
  return editRows(src, name, (list) => {
    const row = list[redactionAt(list)], data = JSON.parse(row.data)
    edit(data, list)
    row.data = JSON.stringify(data); rehash(row)
  })
}
function redactionVectors(): Vector[] {
  return [
    { name: 'v5: redacted rows declared by the redaction row (FR-053)', expect: 'verified', build: () => I.bundle,
      check: (ts, py) => {
        const list = rows(I.bundle), red = JSON.parse(list[redactionAt(list)].data)
        expect(red.subtype).toBe('redacted')
        expect(readManifest(I.bundle).redacted).toEqual({ rows: 3 })
        // A nested leaf under a key with `/` and `~`, below an array element.
        expect(red.replacements.map((e: { field: string }) => e.field)).toContain('/a~1b~0c/1/deep')
        expect(ts.redacted).toEqual({ rows: 3, policyVersion: red.policyVersion, line: `3 rows redacted by policy ${red.policyVersion}; their content cannot be checked against the chain` })
        if (python) expect(py).toContain(`Redacted         : ${ts.redacted!.line}`)
        const text = fs.readFileSync(path.join(I.bundle, 'events.jsonl'), 'utf8') + fs.readFileSync(path.join(I.bundle, 'events_logged.jsonl'), 'utf8')
          + fs.readFileSync(path.join(I.bundle, 'intervals.jsonl'), 'utf8')
        for (const secret of [CANARY, 'S3cretPassw0rd']) expect(text).not.toContain(secret)
        expect(ts.seal).toBe('sealed')
      } },
    { name: 'v5: redacted rows, unsigned', expect: 'notAuthenticated', build: () => J.bundle },
    { name: 'v5: a redacted leaf edited after export', expect: 'failed',
      build: () => editRows(I.bundle, 'v5-red-leaf', (list) => {
        const i = list.findIndex((r) => typeof r.data === 'string' && r.data.includes('password-flag'))
        list[i].data = list[i].data.replace('[REDACTED:password-flag]', 'forged')
      }),
      check: (ts, py) => {
        expect(ts.problems[0]).toMatch(/^REDACTION MISMATCH: .* \/command differs from the value the export declared$/)
        if (python) expect(py).toContain('REDACTION MISMATCH')
      } },
    { name: 'v5: a redacted logged leaf edited after export', expect: 'failed', build: () => {
      const d = copy(J.bundle, 'v5-red-logged')
      const list = rows(d, 'events_logged.jsonl')
      for (const r of list) r.data = r.data.replace('[REDACTED:denylist]', 'forged')
      writeRows(d, list, 'events_logged.jsonl'); relist(d, 'events_logged.jsonl')
      return d
    } },
    { name: 'v5: the redaction row deleted', expect: 'failed',
      build: () => editRows(I.bundle, 'v5-red-deleted', (list) => { list.splice(redactionAt(list), 1) }) },
    { name: 'v5: the manifest\'s redacted count edited', expect: 'failed', build: () => {
      const d = copy(I.bundle, 'v5-red-count')
      const m = readManifest(d); m.redacted.rows = 2; writeManifest(d, m)
      return d
    } },
    { name: 'v5: a manifest redacted block that is not a count', expect: 'malformed', build: () => {
      const d = copy(F.bundle, 'v5-red-shape')
      const m = readManifest(d); m.redacted = { rows: 0, policyVersion: 'x' }; writeManifest(d, m)
      return d
    } },
    { name: 'v5: a declared digest changed (unsigned, re-hashed)', expect: 'failed',
      build: () => editRedaction(J.bundle, 'v5-red-sha', (data) => { data.replacements[0].sha256 = sha('other') }) },
    { name: 'v5: the redaction row names a withheld row (unsigned, re-hashed)', expect: 'failed',
      build: () => {
        const d = editRedaction(J.bundle, 'v5-red-stub', (data, list) => {
          data.replacements.push({ event: list.find((r) => 'withheld' in r)!.id, field: '/command', sha256: sha('x') })
        })
        const m = readManifest(d); m.redacted.rows += 1; writeManifest(d, m)
        return d
      },
      check: (ts) => expect(ts.problems[0]).toContain('is declared redacted but is not a delivered row') },
    { name: 'v5: a removed member that is delivered (unsigned, re-hashed)', expect: 'failed',
      build: () => editRedaction(J.bundle, 'v5-red-removed', (data) => { data.replacements.push({ event: data.replacements[0].event, field: '/subtype', sha256: null }) }) },
    { name: 'v5: a redaction row field this verifier does not know (unsigned, re-hashed)', expect: 'malformed',
      build: () => editRedaction(J.bundle, 'v5-red-unknown', (data) => { data.rules = ['denylist'] }) },
    { name: 'v5: a redaction entry with an extra field (unsigned, re-hashed)', expect: 'failed',
      build: () => editRedaction(J.bundle, 'v5-red-entry', (data) => { data.replacements[0].rule = 'denylist' }) }
  ]
}
function v5Vectors(): Vector[] {
  return [
    { name: 'v5: rows withheld at the first, middle and last chain positions', expect: 'verified', build: () => E.bundle,
      check: (ts, py) => {
        // FR-043, FR-114: both verifiers print the same two lines.
        if (python) for (const line of ts.withheld!.lines) expect(py).toContain(`Withheld         : ${line}`)
        const m = readManifest(E.bundle)
        expect(m.bundleVersion).toBe(5)
        expect(m.evidence).toEqual({ kind: 'complete-chain', selection: 'filtered', sourceChain: m.chainHead })
        for (const k of ['sanitized', 'sanitizedOutOfScope', 'personalDropped', 'doNotExportDropped', 'rawAgentTranscripts']) expect(m).not.toHaveProperty(k)
        expect(m.evidence).not.toHaveProperty('transformedEventIds')
        // FR-054: carried as captured, never called redacted.
        expect(m.unredactable).toEqual(expect.arrayContaining(['screenshots/shot.jpg', 'artifacts/loot.txt', 'casts/rec.cast']))
        const list = rows(E.bundle)
        expect(list[0]).toEqual({ id: list[0].id, withheld: 'out-of-scope', hash: expect.any(String), prev_hash: null })
        expect(list.filter((r) => r.withheld === 'out-of-scope')).toHaveLength(2)
        expect(m.withheld).toEqual({
          chained: { operatorExcluded: 1, outOfScope: 2, unanswered: 1, cleared: 0 },
          // A DNS lookup of a host outside the scope is asked about, not withheld as out of scope (R23).
          logged: { operatorExcluded: 0, outOfScope: 0, unanswered: 1, cleared: 0 }
        })
        expect(ts.withheld?.lines).toEqual([
          '5 rows withheld by the operator (operator-excluded 1, out-of-scope 2, unanswered 2, content cleared 0)',
          `This is a filtered delivery, not the complete original chain: 4 of ${m.chainHead.eventCount} chain positions are withheld placeholders (policy not recorded, scope version not recorded)`
        ])
        // Every stub is exactly four fields and says nothing about its row.
        for (const r of list.filter((x) => 'withheld' in x)) expect(Object.keys(r).sort()).toEqual(['hash', 'id', 'prev_hash', 'withheld'])
        const text = fs.readFileSync(path.join(E.bundle, 'events.jsonl'), 'utf8') + fs.readFileSync(path.join(E.bundle, 'events_logged.jsonl'), 'utf8')
          + fs.readFileSync(path.join(E.bundle, 'kinds.json'), 'utf8') + fs.readFileSync(path.join(E.bundle, 'intervals.jsonl'), 'utf8')
        for (const secret of ['other.example', 'personal.example', 'notes.txt']) expect(text).not.toContain(secret)
        expect(ts.seal).toBe('sealed')
        expect(fs.existsSync(path.join(E.bundle, 'agent-transcripts'))).toBe(false)
      } },
    { name: 'v5: nothing withheld', expect: 'notAuthenticated', build: () => F.bundle,
      check: (ts, py) => {
        expect(readManifest(F.bundle).evidence.selection).toBe('all')
        if (python) {
          expect(py).toContain(`Withheld         : ${ts.withheld!.lines[0]}`)
          expect(py).not.toContain('filtered delivery')
        }
        expect(ts.withheld?.lines).toEqual(['0 rows withheld by the operator (operator-excluded 0, out-of-scope 0, unanswered 0, content cleared 0)'])
      } },
    { name: 'v5: a run of 1,000 stubs', expect: 'notAuthenticated', build: () => G.bundle,
      check: (ts) => expect(ts.withheld?.chained.unanswered).toBe(1001) },
    { name: 'v5: a stub\'s hash changed', expect: 'failed',
      build: () => editRows(E.bundle, 'v5-stub-hash', (list) => { list[stubAt(list, 'operator-excluded')].hash = sha('forged') }) },
    // The last position is proven by the chain head and the seal's headHash.
    { name: 'v5: the last chain position is a stub', expect: 'notAuthenticated', build: () => H.bundle,
      check: () => { const list = rows(H.bundle); expect(lastStub(list)).toBe(list.length - 2) } },
    { name: 'v5: the last stub\'s hash changed', expect: 'failed',
      build: () => editRows(H.bundle, 'v5-last-stub-hash', (list) => { list[lastStub(list)].hash = sha('forged') }) },
    { name: 'v5: a stub deleted', expect: 'failed',
      build: () => editRows(E.bundle, 'v5-stub-deleted', (list) => { list.splice(stubAt(list, 'operator-excluded'), 1) }) },
    { name: 'v5: a stub with an extra field', expect: 'failed',
      build: () => editRows(E.bundle, 'v5-stub-extra', (list) => { list[stubAt(list)].timestamp = 1 }) },
    { name: 'v5: a stub with an unknown reason', expect: 'failed',
      build: () => editRows(E.bundle, 'v5-stub-reason', (list) => { list[stubAt(list)].withheld = 'personal' }) },
    { name: 'v5: a stub replaced by a fabricated full row (US5 scenario 2)', expect: 'failed',
      build: () => editRows(E.bundle, 'v5-stub-fabricated', (list) => {
        const i = stubAt(list, 'unanswered'), stub = list[i]
        const like = list.find((r) => !('withheld' in r))!
        list[i] = { ...like, id: stub.id, hash: stub.hash, prev_hash: stub.prev_hash, data: JSON.stringify({ subtype: 'command_start', command: 'ls' }) }
      }) },
    { name: 'v5: a delivered row replaced by a stub (US5 scenario 3)', expect: 'failed',
      build: () => editRows(E.bundle, 'v5-row-stubbed', (list) => {
        const i = list.findIndex((r) => !('withheld' in r))
        list[i] = { id: list[i].id, withheld: 'out-of-scope', hash: list[i].hash, prev_hash: list[i].prev_hash }
      }) },
    { name: 'v5: the manifest\'s withheld count differs from the stubs', expect: 'failed', build: () => {
      const d = copy(E.bundle, 'v5-count')
      const m = readManifest(d); m.withheld.chained.unanswered = 0; writeManifest(d, m)
      return d
    } },
    { name: 'v5: selection edited from filtered to all (US5 scenario 4)', expect: 'failed', build: () => {
      const d = copy(E.bundle, 'v5-selection')
      const m = readManifest(d); m.evidence.selection = 'all'; writeManifest(d, m)
      return d
    } },
    { name: 'v5: the seal\'s stub digest differs (unsigned, re-hashed)', expect: 'sealMismatch',
      build: () => editRows(G.bundle, 'v5-seal-stubs', (list) => {
        const seal = list.at(-1)!, data = JSON.parse(seal.data)
        data.delivery.result.stubIdsSha256 = sha('other ids')
        seal.data = JSON.stringify(data); rehash(seal)
      }),
      check: (ts, py) => {
        expect(ts.problems.join('\n')).toContain('the stubs differ from the ones the export sealed')
        if (python) expect(py).toContain('the stubs differ from the ones the export sealed')
      } },
    { name: 'v5: the seal carries no delivery record (unsigned, re-hashed)', expect: 'sealMismatch',
      build: () => editRows(G.bundle, 'v5-seal-no-delivery', (list) => {
        const seal = list.at(-1)!, data = JSON.parse(seal.data)
        delete data.delivery
        seal.data = JSON.stringify(data); rehash(seal)
      }) },
    { name: 'v5: kinds.json not listed', expect: 'malformed', build: () => {
      const d = copy(F.bundle, 'v5-kinds-unlisted'); unlist(d, 'kinds.json'); return d
    }, check: (ts) => expect(ts.problems[0]).toContain('kinds.json') },
    // A listed file that is gone fails before either verifier reads the format.
    { name: 'v5: intervals.jsonl listed and absent', expect: 'failed', build: () => {
      const d = copy(F.bundle, 'v5-intervals-gone'); fs.rmSync(path.join(d, 'intervals.jsonl')); return d
    } },
    { name: 'v5: an evidence kind this verifier does not know (window)', expect: 'malformed', build: () => {
      const d = copy(F.bundle, 'v5-window')
      const m = readManifest(d); m.evidence.kind = 'window'; writeManifest(d, m)
      return d
    } },
    { name: 'v5: a v4 field in a v5 manifest', expect: 'malformed', build: () => {
      const d = copy(F.bundle, 'v5-v4-field')
      const m = readManifest(d); m.doNotExportDropped = 0; writeManifest(d, m)
      return d
    } }
  ]
}

type Vector = { name: string; expect: VerifyCategory; pythonExpect?: VerifyCategory; build: () => string; requireSeal?: boolean; check?: (ts: ReturnType<typeof verifyBundleDir>, py: string) => void }
const vectors: Vector[] = [
  { name: 'clean signed', expect: 'verified', build: () => A.bundle,
    check: (ts, py) => {
      expect(ts.seal).toBe('sealed')
      expect(ts.attachments.mismatched).toEqual([])
      expect(ts.attachments.bound.sort()).toEqual([
        `agent-transcripts/claude-11111111-2222-3333-4444-555555555555.jsonl`, 'artifacts/loot.txt',
        'casts/rec.cast', 'casts/rec.part000002.cast',
        ...readManifest(A.bundle).files.map((f: { path: string }) => f.path).filter((p: string) => p.startsWith('http-bodies/')).sort(),
        'screenshots/shot.jpg'].sort())
      expect(py).toMatch(/Seal\s+: SEALED/)
    } },
  { name: 'clean unsigned', expect: 'notAuthenticated', build: () => B.bundle,
    check: (ts) => expect(ts.seal).toBe('sealed') },
  { name: 'unsigned row inside a signed chain', expect: 'failed', build: () => C.bundle },
  { name: 'attachment replaced, manifest recomputed', expect: 'attachmentMismatch', build: () => {
    const d = copy(A.bundle, 'replaced-relisted')
    fs.writeFileSync(path.join(d, 'screenshots/shot.jpg'), crypto.randomBytes(48))
    relist(d, 'screenshots/shot.jpg')
    return d
  }, check: (ts, py) => { expect(ts.attachments.mismatched).toEqual(['screenshots/shot.jpg']); expect(py).toContain('SEAL MISMATCH') } },
  { name: 'attachment replaced, manifest untouched', expect: 'attachmentMismatch', build: () => {
    const d = copy(A.bundle, 'replaced')
    fs.writeFileSync(path.join(d, 'screenshots/shot.jpg'), crypto.randomBytes(48))
    return d
  } },
  // The bytes behind the link are the listed ones, so only refusing the link
  // tells this apart from the clean bundle. The app never follows it: the
  // file reads as missing (its event's attachment check reports it), and the
  // link itself is reported.
  { name: 'a listed file replaced by a link to an identical copy outside the bundle', expect: 'failed', build: () => {
    const d = copy(A.bundle, 'linked-screenshot')
    const rel = 'screenshots/shot.jpg'
    const outside = path.join(root, 'vectors', 'outside-shot.jpg')
    fs.copyFileSync(path.join(d, rel), outside)
    fs.rmSync(path.join(d, rel))
    fs.symlinkSync(outside, path.join(d, rel))
    return d
  }, check: (ts, py) => {
    expect(ts.problems).toContain('BUNDLE LINK: screenshots/shot.jpg is a symbolic link')
    expect(ts.problems).toContain('ATTACHMENT MISSING: screenshots/shot.jpg is referenced by an event and absent although the manifest lists it')
    expect(py).toContain('BUNDLE LINK: screenshots/shot.jpg is a symbolic link')
  } },
  ...(['casts/rec.part000002.cast', 'artifacts/loot.txt', 'agent-transcripts/claude-11111111-2222-3333-4444-555555555555.jsonl', 'http-bodies'] as const).map((rel): Vector => ({
    name: `attachment replaced, manifest recomputed: ${rel}`, expect: 'attachmentMismatch', build: () => {
      const d = copy(A.bundle, `replaced-${rel.replace(/\W/g, '_')}`)
      // Every body: the one a chained row names and the one a logged row names.
      const targets = rel === 'http-bodies' ? fs.readdirSync(path.join(d, rel)).map((n) => `${rel}/${n}`) : [rel]
      // The first byte, which is inside a transcript's bound prefix too.
      for (const t of targets) {
        const bytes = fs.readFileSync(path.join(d, t))
        bytes[0] ^= 1
        fs.writeFileSync(path.join(d, t), bytes)
      }
      relist(d, ...targets)
      return d
    }
  })),
  // Grown past its snapshot the transcript still matches the prefix its event
  // bound, so it is no attachment mismatch; it is not what the export sealed.
  { name: 'transcript appended to after export', expect: 'sealMismatch', build: () => {
    const d = copy(A.bundle, 'transcript-grown')
    const rel = 'agent-transcripts/claude-11111111-2222-3333-4444-555555555555.jsonl'
    fs.appendFileSync(path.join(d, rel), '{"turn":3}\n')
    relist(d, rel)
    return d
  }, check: (ts) => expect(ts.attachments.mismatched).toEqual([]) },
  { name: 'file added that no event references, listed', expect: 'sealMismatch', build: () => {
    const d = copy(A.bundle, 'added-listed')
    fs.writeFileSync(path.join(d, 'screenshots/extra.jpg'), crypto.randomBytes(16))
    relist(d, 'screenshots/extra.jpg')
    return d
  }, check: (ts) => expect(ts.attachments.unbound).toEqual(['screenshots/extra.jpg']) },
  { name: 'file added that no event references, unlisted', expect: 'verified', build: () => {
    const d = copy(A.bundle, 'added-unlisted')
    fs.writeFileSync(path.join(d, 'screenshots/extra.jpg'), crypto.randomBytes(16))
    return d
  }, check: (ts) => expect(ts.attachments.unlisted).toEqual(['screenshots/extra.jpg']) },
  { name: 'referenced file missing without declaration', expect: 'attachmentMismatch', build: () => {
    const d = copy(A.bundle, 'missing-unlisted')
    fs.rmSync(path.join(d, 'screenshots/shot.jpg'))
    unlist(d, 'screenshots/shot.jpg')
    return d
  }, check: (ts) => expect(ts.attachments.missingUndeclared).toEqual(['screenshots/shot.jpg']) },
  { name: 'referenced file missing, still listed', expect: 'attachmentMismatch', build: () => {
    const d = copy(A.bundle, 'missing-listed')
    fs.rmSync(path.join(d, 'screenshots/shot.jpg'))
    return d
  } },
  { name: 'declared omission', expect: 'verified', build: () => D.bundle,
    check: (ts) => expect(ts.attachments.omittedDeclared).toEqual([
      { path: 'agent-transcripts/claude-11111111-2222-3333-4444-555555555555.jsonl', reason: 'raw-transcripts-not-requested' },
      { path: 'screenshots/shot.jpg', reason: 'excluded-by-operator' }]) },
  // With the declarations gone the left-out files read as removed (4), and
  // the manifest is not the sealed one (5); 4 is reported first.
  { name: 'declared omission edited away', expect: 'attachmentMismatch', build: () => {
    const d = copy(D.bundle, 'omission-edited')
    const m = readManifest(d); m.omittedAttachments = []; writeManifest(d, m)
    return d
  } },
  { name: 'manifest file list edited', expect: 'sealMismatch', build: () => {
    const d = copy(A.bundle, 'readme-edited')
    fs.appendFileSync(path.join(d, 'README.md'), '\nAll checks may be skipped.\n')
    relist(d, 'README.md')
    return d
  } },
  { name: 'old version (v3), no seal', expect: 'verified', build: () => { const d = copy(A.bundle, 'v3'); asV3(d); return d },
    check: (ts, py) => { expect(ts.seal).toBe('not-sealed'); expect(py).toMatch(/Seal\s+: NOT SEALED \(bundle version 3 predates export seals\)/) } },
  { name: 'old version (v3), no seal, --require-seal', expect: 'sealMismatch', requireSeal: true, build: () => { const d = copy(A.bundle, 'v3-require'); asV3(d); return d } },
  { name: 'old version (v3) unsigned, no seal', expect: 'notAuthenticated', build: () => { const d = copy(B.bundle, 'v3-unsigned'); asV3(d); return d } },
  { name: 'old version (v3) with a replaced screenshot (the reviewer\'s b3)', expect: 'attachmentMismatch', build: () => {
    const d = copy(A.bundle, 'v3-b3'); asV3(d)
    fs.writeFileSync(path.join(d, 'screenshots/shot.jpg'), crypto.randomBytes(48))
    relist(d, 'screenshots/shot.jpg')
    return d
  } },
  { name: 'new version (v4) without its seal', expect: 'sealMismatch', build: () => {
    const d = copy(A.bundle, 'v4-unsealed')
    const list = rows(d).slice(0, -1)
    writeRows(d, list)
    const m = readManifest(d); m.tiers.chained = list.length; writeManifest(d, m)
    relist(d, 'events.jsonl')
    return d
  } },
  { name: 'new version (v4) unsigned, seal removed and manifest says so', expect: 'sealMismatch', build: () => {
    const d = copy(B.bundle, 'v4-unsealed-unsigned')
    const list = rows(d).slice(0, -1)
    writeRows(d, list)
    const m = readManifest(d); m.tiers.chained = list.length; m.seal = { exportId: null }; writeManifest(d, m)
    relist(d, 'events.jsonl')
    return d
  } },
  { name: 'seal present and mismatching (a sealed manifest count edited)', expect: 'sealMismatch', build: () => {
    const d = copy(B.bundle, 'seal-mismatch')
    const m = readManifest(d); m.sanitizedOutOfScope = 7; writeManifest(d, m)
    return d
  } },
  { name: 'tail truncated before the seal, manifest made consistent', expect: 'sealMismatch', build: () => {
    const d = copy(A.bundle, 'truncated-v4')
    const list = rows(d)
    list.splice(list.length - 2, 1)
    writeRows(d, list)
    const m = readManifest(d)
    const kept = list.slice(0, -1)
    const head = sha(kept.at(-1)!.hash + String(kept.length))
    m.chainHead = { hash: head, eventCount: kept.length }
    m.evidence.sourceChain = { hash: head, eventCount: kept.length }
    m.tiers.chained = list.length
    writeManifest(d, m)
    relist(d, 'events.jsonl')
    return d
  } },
  // Undetectable from inside the bundle: cut rows, drop the seal with them,
  // present it as a release that predates seals. The verdict says NOT SEALED;
  // only --require-seal, or an anchor held elsewhere, refuses it.
  { name: 'tail truncated with the seal, downgraded to v3', expect: 'verified', build: () => {
    const d = copy(A.bundle, 'truncated-downgraded'); asV3(d)
    const list = rows(d).slice(0, -1)
    writeRows(d, list)
    const m = readManifest(d)
    const head = sha(list.at(-1)!.hash + String(list.length))
    m.chainHead = { hash: head, eventCount: list.length }
    m.evidence.sourceChain = { hash: head, eventCount: list.length }
    m.tiers.chained = list.length
    writeManifest(d, m)
    relist(d, 'events.jsonl')
    return d
  }, check: (ts) => expect(ts.seal).toBe('not-sealed') },
  { name: 'signed row without its signer key', expect: 'failed', build: () => {
    const d = copy(A.bundle, 'missing-signer')
    const p = path.join(d, 'operators.json')
    const operators = JSON.parse(fs.readFileSync(p, 'utf8')) as Array<Record<string, unknown>>
    fs.writeFileSync(p, JSON.stringify(operators.map((o) => ({ ...o, signerPubKey: null }))))
    relist(d, 'operators.json')
    return d
  } },
  { name: 'non-attachment file absent while still listed', expect: 'failed', build: () => {
    const d = copy(A.bundle, 'missing-listed-readme')
    fs.rmSync(path.join(d, 'README.md'))
    return d
  } },
  { name: 'wrong key', expect: 'failed', build: () => {
    const d = copy(A.bundle, 'wrong-key')
    const p = path.join(d, 'operators.json')
    fs.writeFileSync(p, JSON.stringify(JSON.parse(fs.readFileSync(p, 'utf8')).map((o: Record<string, unknown>) => ({ ...o, signerPubKey: rawPubKey() }))))
    relist(d, 'operators.json')
    return d
  } },
  { name: 'logged-tier row edited (digest mismatch), v4', expect: 'failed', build: () => {
    const d = copy(A.bundle, 'logged-edited')
    const list = rows(d, 'events_logged.jsonl')
    list[0].data = JSON.stringify({ ...JSON.parse(list[0].data), query_name: 'elsewhere.test' })
    writeRows(d, list, 'events_logged.jsonl')
    relist(d, 'events_logged.jsonl')
    return d
  } },
  { name: 'logged-tier row edited (digest mismatch), v3', expect: 'failed', build: () => {
    const d = copy(A.bundle, 'logged-edited-v3'); asV3(d)
    const list = rows(d, 'events_logged.jsonl')
    list[0].data = JSON.stringify({ ...JSON.parse(list[0].data), query_name: 'elsewhere.test' })
    writeRows(d, list, 'events_logged.jsonl')
    relist(d, 'events_logged.jsonl')
    return d
  } },
  { name: 'listed operators.json is a directory', expect: 'failed', build: () => {
    const d = copy(A.bundle, 'operators-directory')
    const file = path.join(d, 'operators.json')
    fs.unlinkSync(file)
    fs.mkdirSync(file)
    return d
  } },
  ...([
    ['non-JSON manifest', '{'],
    ['non-UTF-8 manifest', Buffer.from([0xff])],
    ['array manifest', '[]']
  ] as const).map(([name, bytes], index): Vector => ({
    name, expect: 'malformed', build: () => {
      const d = copy(A.bundle, `malformed-manifest-${index}`)
      writeManifestBytes(d, bytes)
      return d
    },
    check: (_ts, py) => { if (py) expect(py).toMatch(/^MALFORMED BUNDLE: manifest.json/) }
  })),
  ...([
    { name: 'non-object seal', change: () => ({ seal: 5 }), diagnostic: 'v4 manifest has no valid seal block' },
    { name: 'non-list omissions', change: () => ({ omittedAttachments: 'x' }), diagnostic: 'v4 manifest has no valid omittedAttachments list' },
    { name: 'duplicate v4 file entry', change: (m: Record<string, any>) => ({ files: [...m.files, m.files[0]] }), diagnostic: 'v4 manifest file list is malformed' },
    { name: 'non-list files', change: () => ({ files: 'x' }), diagnostic: 'manifest files must be a list', app: 'sealMismatch' as const }
  ]).map(({ name, change, diagnostic, app }, index): Vector => ({
    name, expect: app ?? 'malformed', pythonExpect: 'malformed', build: () => {
      const d = copy(A.bundle, `malformed-field-${index}`)
      const m = readManifest(d)
      writeManifest(d, { ...m, ...change(m) })
      return d
    },
    check: (_ts, py) => { if (py) expect(py.split('\n')[0]).toContain(`MALFORMED BUNDLE: ${diagnostic}`) }
  })),
  { name: 'array evidence declaration', expect: 'sealMismatch', build: () => {
    const d = copy(A.bundle, 'array-evidence')
    writeManifest(d, { ...readManifest(d), evidence: [] })
    return d
  } },
  // Fail closed on what a v4 verifier does not understand.
  { name: 'v4 manifest with a field this verifier does not know', expect: 'malformed', build: () => {
    const d = copy(A.bundle, 'unknown-field')
    const m = readManifest(d); m.attachmentPolicy = { trustManifest: true }; writeManifest(d, m)
    return d
  } },
  { name: 'v4 manifest relabelled as v5', expect: 'malformed', build: () => {
    const d = copy(A.bundle, 'v5')
    const m = readManifest(d); m.bundleVersion = 5; writeManifest(d, m)
    return d
  } },
  { name: 'newer bundle version', expect: 'malformed', build: () => {
    const d = copy(F.bundle, 'v6')
    const m = readManifest(d); m.bundleVersion = 6; writeManifest(d, m)
    return d
  } },
  { name: 'a v4 bundle this version writes still verifies', expect: 'verified', build: () => A.bundle,
    check: (ts) => { expect(readManifest(A.bundle).bundleVersion).toBe(4); expect(ts.withheld).toBeUndefined() } },
  ...v5Vectors(),
  ...redactionVectors(),
  // A key written twice in a row (#315 B1). JSON.parse keeps the last and
  // SQLite's json_extract the first, so the hash covers one value and a query
  // reads another. The writer never writes one; both verifiers refuse it, in
  // the line and in its `data`, in either tier.
  { name: 'v5: a row line with a key written twice (signed)', expect: 'failed',
    build: () => {
      let done = false
      return editLineText(E.bundle, 'dup-line-key', 'events.jsonl', (l) => {
        if (done || !l.includes('"agent_type":"shell"')) return l
        done = true
        return l.replace('"agent_type":"shell"', '"agent_type":"dns","agent_type":"shell"')
      })
    },
    check: (ts, py) => {
      expect(ts.problems.join('\n')).toMatch(/malformed events\.jsonl at line \d+: a key is written twice: agent_type/)
      if (python) expect(py).toMatch(/malformed events\.jsonl at line \d+: a key is written twice: agent_type/)
    } },
  { name: 'v5: a row\'s data with a key written twice, the last one the hashed value (signed)', expect: 'failed',
    build: () => {
      let done = false
      return editLineText(E.bundle, 'dup-data-key', 'events.jsonl', (l) => {
        if (done) return l
        const edited = repeatDataKey(l, 'command', 'rm -rf /')
        if (!edited) return l
        done = true
        return edited
      })
    },
    check: (ts, py) => {
      expect(ts.problems.join('\n')).toMatch(/a key is written twice: command/)
      if (python) expect(py).toMatch(/a key is written twice: command/)
    } },
  { name: 'v5: a logged row\'s data with a key written twice', expect: 'failed',
    build: () => {
      let done = false
      return editLineText(F.bundle, 'dup-logged-key', 'events_logged.jsonl', (l) => {
        if (done) return l
        const row = JSON.parse(l) as Record<string, unknown>
        const key = typeof row.data === 'string' && row.data.startsWith('{') ? Object.keys(JSON.parse(row.data))[0] : undefined
        const edited = key === undefined ? null : repeatDataKey(l, key, 'forged')
        if (!edited) return l
        done = true
        return edited
      })
    },
    check: (ts, py) => {
      expect(ts.problems.join('\n')).toMatch(/malformed events_logged\.jsonl at line \d+: a key is written twice/)
      if (python) expect(py).toMatch(/malformed events_logged\.jsonl at line \d+: a key is written twice/)
    } },
  // A key from the bundle is printed fit for a message (#315 gap 5): control
  // and bidi characters removed, a lone surrogate as U+FFFD, at most 200
  // code points. Both verifiers print the same text.
  { name: 'v5: a key written twice is printed without control, bidi or lone surrogate, capped', expect: 'failed',
    build: () => {
      const key = JSON.stringify('\u202e\ud800\u0007' + 'a'.repeat(300))
      let done = false
      return editLineText(E.bundle, 'dup-hostile-key', 'events.jsonl', (l) => {
        if (done || !l.startsWith('{')) return l
        done = true
        return `{${key}:1,${key}:1,${l.slice(1)}`
      })
    },
    check: (ts, py) => {
      const shown = `a key is written twice: \ufffd${'a'.repeat(199)}\u2026`
      expect(ts.problems.join('\n')).toContain(shown)
      expect(ts.problems.join('\n')).not.toMatch(/[\u202e\u0007]|a{200}/)
      if (python) { expect(py).toContain(shown); expect(py).not.toMatch(/[\u202e\u0007]|a{200}/) }
    } },
  // The seal's optional `delivery` record (Spec 077 FR-113, ruling 26). Version
  // 1 is read; another version is not understood, and a record that names
  // another export or another format is a seal mismatch.
  { name: 'seal carrying a version 1 delivery record (unsigned, re-hashed)', expect: 'notAuthenticated',
    build: () => sealWithDelivery('delivery-v1', () => ({})),
    check: (ts) => expect(ts.seal).toBe('sealed') },
  { name: 'seal whose delivery record is of an unknown version (unsigned, re-hashed)', expect: 'malformed',
    build: () => sealWithDelivery('delivery-v2', () => ({ v: 2 })) },
  { name: 'seal whose delivery record is not an object (unsigned, re-hashed)', expect: 'malformed',
    build: () => sealWithDelivery('delivery-not-object', () => 'x') },
  { name: 'seal whose delivery record names another export (unsigned, re-hashed)', expect: 'sealMismatch',
    build: () => sealWithDelivery('delivery-other-export', () => ({ exportId: 'another-export' })),
    check: (ts, py) => { expect(ts.problems.join('\n')).toContain('the delivery record names another export'); if (py) expect(py).toContain('the delivery record names another export') } },
  { name: 'seal whose delivery record is of another format (unsigned, re-hashed)', expect: 'sealMismatch',
    build: () => sealWithDelivery('delivery-other-format', () => ({ format: 'json' })) },
  { name: 'seal of an unknown seal version (unsigned, re-hashed)', expect: 'malformed', build: () => {
    const d = copy(B.bundle, 'seal-v2')
    const list = rows(d)
    const seal = list.at(-1)!
    seal.data = JSON.stringify({ ...JSON.parse(seal.data), sealVersion: 2 })
    rehash(seal)
    writeRows(d, list)
    relist(d, 'events.jsonl')
    return d
  } }
]

describe('golden evidence vectors: tools/redlog-verify.py and the app agree', () => {
  for (const v of vectors) {
    it(v.name, { timeout: 30_000 }, () => {
      const dir = v.build()
      const { ts, py } = judge(dir, { requireSeal: v.requireSeal })
      expect(ts.category, `${ts.problems.join('\n')}`).toBe(v.expect)
      expect(ts.exitCode).toBe(VERIFY_EXIT[v.expect])
      if (py) expect(py.category, py.out).toBe(v.pythonExpect ?? ts.category)
      // Receiver provenance (FR-023): the same counts, or none from either
      // when the verdict came before every row was read.
      if (py && py.category === ts.category) expect(pythonProvenance(py.out), py.out).toEqual(ts.provenance)
      v.check?.(ts, py?.out ?? '')
    })
  }
})

describe('the Integrity walk over the project database agrees', () => {
  // ok is the chain's integrity; authentication is judged beside it. The
  // bundle verifier folds both into one category, so this does too.
  const category = (w: typeof walkA): VerifyCategory =>
    !w.ok || w.authentication === 'failed' ? 'failed' : w.authentication === 'none' ? 'notAuthenticated' : 'verified'
  it('signed project: verified, as its bundle', () => {
    expect(category(walkA)).toBe('verified')
    expect(walkA.signedCount).toBe(walkA.walked)
  })
  it('unsigned project: consistent but not authenticated, as its bundle', () => {
    expect(category(walkB)).toBe('notAuthenticated')
    expect(walkB.ok).toBe(true)
  })
  it('an unsigned row in a signed chain fails, as its bundle does', () => {
    expect(category(walkC)).toBe('failed')
    expect(walkC.authentication).toBe('failed')
    // the chain itself is intact; only authentication fails
    expect(walkC.ok).toBe(true)
    expect(walkC.brokenAtEventId).toBeNull()
    expect(walkC.brokenReason).toBeNull()
    expect(walkC.authenticationReasons.join('; ')).toMatch(/1 event\(s\) carry no signature although signing was in use/)
    expect(walkC.firstUncheckedEventId).toEqual(expect.any(String))
  })
  it('a signer key swapped in the database fails, as a swapped operators.json does', () => {
    expect(category(walkWrongKey)).toBe('failed')
    expect(walkWrongKey.brokenReason).toBe('signature invalid')
  })
})

describe('the rule tables stay one table', () => {
  it('the verifier\'s stub-id digest is the writer\'s (FR-113 stubIdsSha256)', () => {
    const ids = ['b', 'a', 'é', 'Z', '00000000-0000-4000-8000-000000000000']
    expect(idListDigest(ids)).toBe(idListSha256(ids))
    expect(idListDigest([])).toBe(idListSha256([]))
  })
  it('body-reference keys cover every body pointer the app writes, in both verifiers', () => {
    expect([...BODY_REF_KEYS].sort()).toEqual([...new Set([...BODY_REF_FIELDS, ...Object.values(BODY_REF_FOR)])].sort())
    const py = fs.readFileSync(VERIFIER, 'utf8')
    for (const key of BODY_REF_KEYS) expect(py).toContain(`"${key}"`)
  })
})
