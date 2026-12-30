// C3.2(a) PR B2d-1: re-exporting an imported bundle view (reexport.ts).
// A real bundle is exported, imported as a view, and re-exported; both
// verifiers read the result. Synthetic rows; a real exporter, importer and
// verifiers.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// The crafted loot source (below): an export with its mask turned off, as an
// older or other writer leaves rows. Off only while `maskOff.on` is set.
const maskOff = vi.hoisted(() => ({ on: false }))
vi.mock('../src/core/delivery/file-mask', async (orig) => {
  const real = await orig<typeof import('../src/core/delivery/file-mask')>()
  return { ...real, fileDeliveryMask: (...a: Parameters<typeof real.fileDeliveryMask>) => maskOff.on ? ((row: never) => row) : real.fileDeliveryMask(...a) }
})
import { importBundleFolder } from '../src/core/bundle-import/import'
import { reexportView, ReexportRefused, REEXPORT_SUBTYPE, REEXPORT_NOTE, rewrittenNameProblem, viewLootValues } from '../src/core/bundle-import/reexport'
import { ViewFiles } from '../src/core/bundle-import/resolver'
import { openReadonlyProjectDB, closeDB } from '../src/core/db/index'
import { verifyBundleDir } from '../src/core/bundle-verify'
import { chainedRowCanonical, sealedManifestDigest } from '../src/core/evidence-rules'
import { signEvent } from '../src/core/signing'
import { generateOperatorKeyPair, resetSigningCache } from '../src/core/signing'
import { keyFingerprint } from '../src/core/signer-keys'
import { readViewSummary } from '../src/core/bundle-import/view-summary'
import { requires } from './helpers/requires'
import { exportRealBundle, removeCorpusFolders } from './helpers/bundle-corpus'

const sqlite = requires('better-sqlite3')
const python = requires('python')
const describeDB = sqlite.ok ? describe : describe.skip
const PY = python.ok ? (['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0) ?? null) : null
const VERIFIER = path.resolve(__dirname, '..', 'tools', 'redlog-verify.py')

let root = '', views = '', projects = '', out = '', keysEnv: string | undefined
let viewDir = '', bundle = ''
const SIGNER = { operatorId: 'local-op', operatorName: 'Local' }

/** Every file under `dir` with its content hash and mtime. */
function snapshot(dir: string): Record<string, string> {
  const s: Record<string, string> = {}
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue
    const full = path.join(e.parentPath, e.name)
    s[path.relative(dir, full)] = `${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}:${fs.statSync(full).mtimeMs}`
  }
  return s
}
const lines = (dir: string, file = 'events.jsonl') => fs.readFileSync(path.join(dir, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
const dataOf = (row: Record<string, unknown>) => JSON.parse(String(row.data)) as Record<string, unknown>
const reexport = (over: Partial<Parameters<typeof reexportView>[0]> = {}) => reexportView({
  viewDir, outRoot: out, forbidden: [views, projects], signer: SIGNER, denylist: [], lootValues: [], verifierPath: VERIFIER, ...over,
})
/** Change a bundle's manifest and seal it again with the source key, as a
 *  writer would have written it: the import still verifies it. */
function reseal(dir: string, change: (m: Record<string, any>) => void): void {
  const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Record<string, any>
  change(m)
  const list = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, any>)
  const seal = list[list.length - 1]
  const data = JSON.parse(seal.data)
  data.manifestSha256 = sealedManifestDigest(m as never)
  seal.data = JSON.stringify(data)
  const canonical = chainedRowCanonical(seal as never, data)
  seal.hash = sha(canonical)
  seal.signature = signEvent(canonical, String(seal.operator_id))
  fs.writeFileSync(path.join(dir, 'events.jsonl'), list.map((r) => JSON.stringify(r)).join('\n') + '\n')
  const ev = fs.readFileSync(path.join(dir, 'events.jsonl'))
  const entry = m.files.find((f: { path: string }) => f.path === 'events.jsonl')
  entry.sha256 = sha(ev); entry.bytes = ev.length
  const bytes = JSON.stringify(m, null, 2)
  fs.writeFileSync(path.join(dir, 'manifest.json'), bytes)
  fs.writeFileSync(path.join(dir, 'manifest.sha256'), sha(bytes) + '\n')
}
function importView(src: string): string {
  const v = importBundleFolder(src, views, { projectsRoot: projects })
  return path.join(views, v.id)
}

beforeAll(() => {
  if (!sqlite.ok) return
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-reexport-')))
  keysEnv = process.env.REDLOG_KEYS_DIR
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
  views = path.join(root, 'views'); projects = path.join(root, 'projects'); out = path.join(root, 'out')
  fs.mkdirSync(projects); fs.mkdirSync(out)
  // No secret in it, so the source export redacts no row (a redacted source is refused).
  bundle = exportRealBundle(path.join(root, 'src'), { noSecret: true }).bundle
  viewDir = importView(bundle)
  generateOperatorKeyPair(SIGNER.operatorId)
})
afterAll(() => {
  if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR; else process.env.REDLOG_KEYS_DIR = keysEnv
  if (root) fs.rmSync(root, { recursive: true, force: true })
  removeCorpusFolders()
})

describeDB('re-exporting a bundle view', () => {
  it('both verifiers accept it; the source rows keep their keys and the new rows are the local key\'s', () => {
    const before = snapshot(viewDir)
    const done = reexport()
    expect(done.signed).toBe(true)
    expect(snapshot(viewDir)).toEqual(before) // the view is not written
    const v = verifyBundleDir(done.outDir)
    expect(v.problems).toEqual([])
    expect(v.category).toBe('verified')
    if (PY) {
      const py = spawnSync(PY, [VERIFIER, done.outDir], { encoding: 'utf8' })
      expect(py.stdout + py.stderr).not.toMatch(/FAILED|MISMATCH|BROKEN/)
      expect(py.status).toBe(0)
    }
    const rows = lines(done.outDir)
    const src = lines(path.join(viewDir, 'bundle'))
    // The source's tail (its redaction row and seal) is left out; its positions are all there.
    const srcSeal = src[src.length - 1]
    expect(rows.some((r) => r.id === srcSeal.id)).toBe(false)
    const prov = rows.find((r) => typeof r.data === 'string' && dataOf(r).subtype === REEXPORT_SUBTYPE)!
    expect(prov.operator_id).toBe(SIGNER.operatorId)
    expect(typeof prov.signature).toBe('string')
    const p = dataOf(prov)
    expect(p.description).toBe(REEXPORT_NOTE)
    const summary = readViewSummary(viewDir, 'view-complete.json')!
    expect(p.source).toMatchObject({ category: summary.category, verifiedAt: summary.completedAt, seal: { rowId: srcSeal.id, exportId: dataOf(srcSeal).exportId } })
    expect((p.source as { signers: unknown[] }).signers).toEqual(summary.signers)
    // The seal is the last line, signed by the local key.
    const seal = rows[rows.length - 1]
    expect(dataOf(seal).subtype).toBe('export_sealed')
    expect(seal.operator_id).toBe(SIGNER.operatorId)
    // Importing the re-export back lists both the source's key and the local one.
    const back = readViewSummary(importView(done.outDir), 'view-complete.json')!
    expect(back.category).toBe('verified')
    const local = fs.readFileSync(path.join(process.env.REDLOG_KEYS_DIR!, `${SIGNER.operatorId}.pub`), 'utf8').trim()
    expect(back.signers.map((s) => s.fingerprint)).toEqual(expect.arrayContaining([...summary.signers.map((s) => s.fingerprint), keyFingerprint(local)]))
  })

  it('a source with a redacted row is refused: a row planted as the local operator, redacted by the source, would read as verified (#465 probe)', () => {
    const planted = exportRealBundle(path.join(root, 'planted'), { noSecret: true, plant: SIGNER.operatorId }).bundle
    const src = verifyBundleDir(planted)
    expect(src.redacted?.rows ?? 0).toBeGreaterThan(0)
    const view = importView(planted)
    let thrown: unknown
    try { reexport({ viewDir: view }) } catch (e) { thrown = e }
    expect(thrown).toBeInstanceOf(ReexportRefused)
    expect((thrown as ReexportRefused).code).toBe('source-redacted')
    expect(fs.readdirSync(out).filter((n) => n.includes('.partial-'))).toEqual([])
  })

  it('logged rows are not carried: a source logged row claiming the local operator does not leave vouched for by the local seal (#465 probe)', () => {
    const planted = exportRealBundle(path.join(root, 'planted-logged'), { noSecret: true, plantLogged: SIGNER.operatorId }).bundle
    const srcLogged = lines(planted, 'events_logged.jsonl')
    const claim = srcLogged.find((r) => r.operator_id === SIGNER.operatorId)!
    expect(claim).toBeDefined()
    const srcTiers = (JSON.parse(fs.readFileSync(path.join(planted, 'manifest.json'), 'utf8')) as { tiers: { loggedDigest: unknown } }).tiers
    const done = reexport({ viewDir: importView(planted) })
    expect(fs.readFileSync(path.join(done.outDir, 'events_logged.jsonl'), 'utf8')).toBe('')
    expect(fs.readFileSync(path.join(done.outDir, 'events.jsonl'), 'utf8')).not.toContain(String(claim.id))
    const manifest = JSON.parse(fs.readFileSync(path.join(done.outDir, 'manifest.json'), 'utf8')) as { tiers: Record<string, unknown> }
    expect(manifest.tiers.logged).toBe(0)
    expect(manifest.tiers.loggedDigest).toBeUndefined()
    const prov = dataOf(lines(done.outDir).find((r) => typeof r.data === 'string' && dataOf(r).subtype === REEXPORT_SUBTYPE)!)
    expect((prov.source as Record<string, unknown>).logged).toEqual({ count: srcLogged.length, loggedDigest: srcTiers.loggedDigest, carried: false })
    expect(String(prov.description)).toContain('logged rows are not carried')
    expect(verifyBundleDir(done.outDir).category).toBe('verified')
    if (PY) expect(spawnSync(PY, [VERIFIER, done.outDir], { encoding: 'utf8' }).status).toBe(0)
  })

  it('the logged rows left out are declared withheld by the operator, and both verifiers print it (#465 review)', () => {
    const srcLogged = lines(path.join(viewDir, 'bundle'), 'events_logged.jsonl').length
    expect(srcLogged).toBeGreaterThan(0)
    const done = reexport()
    const manifest = JSON.parse(fs.readFileSync(path.join(done.outDir, 'manifest.json'), 'utf8')) as Record<string, any>
    expect(manifest.evidence.selection).toBe('filtered')
    expect(manifest.withheld.logged.operatorExcluded).toBe(srcLogged)
    const seal = dataOf(lines(done.outDir).at(-1)!) as Record<string, any>
    expect(seal.delivery.result.withheld).toEqual(manifest.withheld)
    const w = manifest.withheld
    const total = (k: string) => w.chained[k] + w.logged[k]
    const expected = `${['operatorExcluded', 'outOfScope', 'unanswered', 'cleared'].reduce((n, k) => n + total(k), 0)} rows withheld by the operator (operator-excluded ${total('operatorExcluded')}, out-of-scope ${total('outOfScope')}, unanswered ${total('unanswered')}, content cleared ${total('cleared')})`
    const v = verifyBundleDir(done.outDir)
    expect(v.category).toBe('verified')
    expect(v.withheld?.lines).toContain(expected)
    // They leave no stub, so a view of the re-export counts them apart from
    // the stubs, from the verdict reached at import.
    const back = readViewSummary(importView(done.outDir), 'view-complete.json')!
    expect(back.loggedWithheld).toBe(['operatorExcluded', 'outOfScope', 'unanswered', 'cleared'].reduce((n, k) => n + w.logged[k], 0))
    expect(back.loggedWithheld).toBeGreaterThanOrEqual(srcLogged)
    expect(back.stubs).toBe(v.withheld?.stubs)
    if (PY) {
      const py = spawnSync(PY, [VERIFIER, done.outDir], { encoding: 'utf8' })
      expect(py.status).toBe(0)
      expect(py.stdout).toContain(expected)
    }
  })

  it('copies only the files a carried row references: a body only a logged row named is counted, not carried (#465 review)', () => {
    const src = exportRealBundle(path.join(root, 'logged-body'), { noSecret: true, loggedBody: 'HTTP/1.1 200 OK\n\nplain body' }).bundle
    const srcFiles = (JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8')) as { files: Array<{ path: string }> }).files.map((f) => f.path)
    const body = srcFiles.find((f) => f.startsWith('http-bodies/'))!
    expect(body).toBeDefined()
    const done = reexport({ viewDir: importView(src) })
    expect(fs.existsSync(path.join(done.outDir, body))).toBe(false)
    const outFiles = (JSON.parse(fs.readFileSync(path.join(done.outDir, 'manifest.json'), 'utf8')) as { files: Array<{ path: string }> }).files.map((f) => f.path)
    expect(outFiles).not.toContain(body)
    expect(outFiles).toEqual(expect.arrayContaining(['kinds.json', 'intervals.jsonl']))
    const prov = dataOf(lines(done.outDir).find((r) => typeof r.data === 'string' && dataOf(r).subtype === REEXPORT_SUBTYPE)!)
    expect((prov.source as Record<string, unknown>).uncarriedFiles).toBe(1)
    expect(verifyBundleDir(done.outDir).category).toBe('verified')
    if (PY) expect(spawnSync(PY, [VERIFIER, done.outDir], { encoding: 'utf8' }).status).toBe(0)
  })

  it('kinds.json and intervals.jsonl are rebuilt from the carried rows: a kind only a logged row had leaves no trace (#465 review)', () => {
    const src = path.join(viewDir, 'bundle')
    expect(fs.readFileSync(path.join(src, 'kinds.json'), 'utf8')).toContain('dns_query')
    const done = reexport()
    const kinds = fs.readFileSync(path.join(done.outDir, 'kinds.json'), 'utf8')
    expect(kinds).not.toContain('dns_query')
    expect(kinds).toContain('command_end')
    expect(fs.readFileSync(path.join(done.outDir, 'intervals.jsonl'), 'utf8')).not.toContain('dns')
    expect(verifyBundleDir(done.outDir).category).toBe('verified')
  })

  it('a source field out of shape is refused as source-malformed, not embedded (#465 review)', () => {
    const cases: Array<[string, (m: Record<string, any>) => void]> = [
      ['a string over 256 characters', (m) => { m.omittedAttachments = [{ path: 'screenshots/gone.png', reason: 'x'.repeat(257) }] }],
      ['a digest that is not 64 hex', (m) => { m.evidence.sourceChain = { hash: 'abc', eventCount: 1 } }],
      ['a count that is not a safe integer', (m) => { m.includedOutOfScope = 2 ** 60 }],
    ]
    for (const [what, change] of cases) {
      const src = exportRealBundle(path.join(root, `malformed-${cases.findIndex((c) => c[0] === what)}`), { noSecret: true }).bundle
      reseal(src, change)
      const view = importView(src)
      let thrown: unknown
      try { reexport({ viewDir: view }) } catch (e) { thrown = e }
      expect((thrown as ReexportRefused | undefined)?.code, what).toBe('source-malformed')
    }
    expect(fs.readdirSync(out).filter((n) => n.includes('.partial-'))).toEqual([])
  })

  it('the provenance row names the source seal by its line\'s sha256, and says the stubs are the source\'s claims', () => {
    const done = reexport()
    const srcText = fs.readFileSync(path.join(viewDir, 'bundle', 'events.jsonl'), 'utf8').trim().split('\n')
    const sealLine = srcText[srcText.length - 1]
    const prov = dataOf(lines(done.outDir).find((r) => typeof r.data === 'string' && dataOf(r).subtype === REEXPORT_SUBTYPE)!)
    expect((prov.source as { seal: Record<string, unknown> }).seal).toMatchObject({
      lineSha256: crypto.createHash('sha256').update(sealLine).digest('hex'), rowHash: (JSON.parse(sealLine) as { hash: string }).hash,
    })
    expect(String(prov.description)).toContain('the re-exporter\'s key does not attest them')
  })

  it('a masked row holding a value JS cannot hold exactly (an integer above 2^53) is refused, not re-serialized', () => {
    const src = fs.readFileSync(path.join(viewDir, 'bundle', 'events.jsonl'), 'utf8')
    const odd = src.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>).find((r) => typeof r.data === 'string' && dataOf(r).title === 'odd values')!
    expect(Number.isSafeInteger(dataOf(odd).big)).toBe(false) // 2^60 + 1, as the writer kept it
    let thrown: unknown
    try { reexport({ denylist: ['odd values'] }) } catch (e) { thrown = e }
    expect(thrown).toBeInstanceOf(ReexportRefused)
    expect((thrown as ReexportRefused).code).toBe('source-inexact')
    expect(fs.readdirSync(out).filter((n) => n.includes('.partial-'))).toEqual([])
  })

  it('loot values are masked as a live export masks them: a value left in a source row comes out masked', () => {
    const done = reexport({ lootValues: ['22/tcp open ssh'] })
    expect(done.remasked).toBeGreaterThan(0)
    expect(verifyBundleDir(done.outDir).category).toBe('verified')
    expect(fs.readFileSync(path.join(done.outDir, 'events.jsonl'), 'utf8')).not.toContain('22/tcp open ssh')
    expect(fs.readFileSync(path.join(viewDir, 'bundle', 'events.jsonl'), 'utf8')).toContain('22/tcp open ssh')
  })

  it('a loot value an older writer left unmasked in another row comes out masked, through the real view open (#465 review)', () => {
    const LOOT = 'Zq9vLm3kP7wX2nB4'
    maskOff.on = true
    let src: string
    try { src = exportRealBundle(path.join(root, 'loot'), { noSecret: true, loot: LOOT }).bundle } finally { maskOff.on = false }
    const srcText = fs.readFileSync(path.join(src, 'events.jsonl'), 'utf8')
    expect(srcText.split(LOOT).length - 1).toBe(2) // in the cause row and in the second row
    expect(verifyBundleDir(src).redacted).toBeUndefined() // nothing redacted: a view this writer can re-export
    const view = importView(src)
    const files = ViewFiles.open(view)!
    openReadonlyProjectDB(path.join(view, 'project'), files.manifestEngagement ?? 'eng', { archived: true, view: true, viewFiles: files })
    let loot: string[]
    try { loot = viewLootValues() } finally { closeDB() }
    expect(loot).toContain(LOOT)
    // Control: without the loot values the bare copy would leave as it is.
    expect(fs.readFileSync(path.join(reexport({ viewDir: view, lootValues: [] }).outDir, 'events.jsonl'), 'utf8')).toContain(`config.yml: ${LOOT}`)
    const done = reexport({ viewDir: view, lootValues: loot })
    expect(verifyBundleDir(done.outDir).category).toBe('verified')
    const rows = lines(done.outDir)
    expect(fs.readFileSync(path.join(done.outDir, 'events.jsonl'), 'utf8')).not.toContain(LOOT)
    const bare = rows.find((r) => typeof r.data === 'string' && String(dataOf(r).command) === 'grep -r key .')!
    const redaction = dataOf(rows[rows.length - 2])
    expect(redaction.subtype).toBe('redacted')
    expect((redaction.replacements as Array<{ event: string; field: string }>)).toContainEqual(expect.objectContaining({ event: bare.id, field: '/stdout' }))
  })

  it('viewLootValues reads the loot of the view\'s own read-only database', () => {
    const files = ViewFiles.open(viewDir)!
    openReadonlyProjectDB(path.join(viewDir, 'project'), files.manifestEngagement ?? 'eng', { archived: true, view: true, viewFiles: files })
    try { expect(Array.isArray(viewLootValues())).toBe(true) } finally { closeDB() }
  })

  it('the signer already in the source with the same key is not listed twice; with another key it is refused', () => {
    const done = reexport({ signer: { operatorId: 'op-imp', operatorName: 'op-imp' } })
    const ops = JSON.parse(fs.readFileSync(path.join(done.outDir, 'operators.json'), 'utf8')) as Array<{ id: string }>
    expect(ops.filter((o) => o.id === 'op-imp')).toHaveLength(1)
    expect(verifyBundleDir(done.outDir).category).toBe('verified')
    const keys = process.env.REDLOG_KEYS_DIR
    process.env.REDLOG_KEYS_DIR = path.join(root, 'other-keys')
    resetSigningCache()
    try {
      generateOperatorKeyPair('op-imp')
      expect(() => reexport({ signer: { operatorId: 'op-imp', operatorName: 'op-imp' } })).toThrow('signer-conflict')
    } finally { process.env.REDLOG_KEYS_DIR = keys; resetSigningCache() }
  })

  it('each re-export takes a folder name of its own', () => {
    const a = reexport().outDir, b = reexport().outDir
    expect(a).not.toBe(b)
    expect(fs.existsSync(path.join(a, 'manifest.json')) && fs.existsSync(path.join(b, 'manifest.json'))).toBe(true)
  })

  it('a source file named as one the re-export writes, in another case, is refused; manifest.hmac is never copied', () => {
    expect(rewrittenNameProblem('Verify.sh')).toBe('case')
    expect(rewrittenNameProblem('readme.md')).toBe('case')
    expect(rewrittenNameProblem('MANIFEST.HMAC')).toBe('case')
    expect(rewrittenNameProblem('manifest.hmac')).toBe('rewritten')
    expect(rewrittenNameProblem('verify.sh')).toBe('rewritten')
    expect(rewrittenNameProblem('http-bodies/abc.body')).toBeNull()
  })

  it('a mask word added since the import re-masks the rows, and the redaction row declares it', () => {
    const done = reexport({ denylist: ['nmap'] })
    expect(done.remasked).toBeGreaterThan(0)
    expect(verifyBundleDir(done.outDir).category).toBe('verified')
    const text = fs.readFileSync(path.join(done.outDir, 'events.jsonl'), 'utf8')
    expect(text).not.toMatch(/nmap -sV/)
    const rows = lines(done.outDir)
    const redaction = dataOf(rows[rows.length - 2])
    expect(redaction.subtype).toBe('redacted')
    expect((redaction.replacements as unknown[]).length).toBeGreaterThan(0)
  })

  it('stubs leave as the source wrote them, and the flagged values byte for byte', () => {
    const done = reexport()
    const srcText = fs.readFileSync(path.join(viewDir, 'bundle', 'events.jsonl'), 'utf8').split('\n')
    const outText = new Set(fs.readFileSync(path.join(done.outDir, 'events.jsonl'), 'utf8').split('\n'))
    const stubs = srcText.filter((l) => l.includes('"withheld"'))
    expect(stubs.length).toBeGreaterThan(0)
    for (const s of stubs) expect(outText.has(s)).toBe(true)
    const odd = srcText.find((l) => l.includes('odd values'))!
    expect(outText.has(odd)).toBe(true)
  })

  it('never reads better than the source: an unsigned source stays unsigned', () => {
    // A bundle exported with no operator: no row is signed.
    const keys = process.env.REDLOG_KEYS_DIR
    process.env.REDLOG_KEYS_DIR = path.join(root, 'no-keys')
    resetSigningCache()
    let dir: string
    try { dir = exportRealBundle(path.join(root, 'unsigned'), { unsigned: true, noSecret: true }).bundle } finally { process.env.REDLOG_KEYS_DIR = keys; resetSigningCache() }
    const unsigned = verifyBundleDir(dir)
    expect(unsigned.problems).toEqual([])
    expect(unsigned.category).toBe('notAuthenticated')
    const view = importView(dir)
    const done = reexport({ viewDir: view })
    expect(done.signed).toBe(false)
    expect(verifyBundleDir(done.outDir).category).toBe('notAuthenticated')
  })

  it('Cancel is checked before the source is verified again and at every line of that walk; nothing is made', () => {
    const before = fs.readdirSync(out)
    class Stop extends Error {}
    expect(() => reexport({ checkCancelled: () => { throw new Stop() } })).toThrow(Stop)
    let calls = 0
    expect(() => reexport({ checkCancelled: () => { if (++calls === 3) throw new Stop() } })).toThrow(Stop)
    expect(calls).toBe(3)
    expect(fs.readdirSync(out)).toEqual(before)
  })

  it('refuses an output in or under the views, the projects or the view', () => {
    for (const bad of [views, projects, viewDir, path.join(viewDir, 'bundle')]) {
      expect(() => reexport({ outRoot: bad }), bad).toThrow(ReexportRefused)
    }
    expect(() => reexport({ outRoot: path.join(root, 'missing') })).toThrow('output-not-a-folder')
  })
})

// B2d-3: a text body in the body store is masked by the same delivery mask a
// live export uses. Where the mask replaces something, the masked text leaves
// in the row and the row's reference to the stored body is removed (the
// redaction row declares both); a body stored as bytes leaves as imported and
// is listed in `unredactable`.
describeDB('re-exporting a bundle view: bodies in the body store (B2d-3)', () => {
  const WORD = 'Ravenclaw-7731'
  const TEXT = `user=admin\nnote: ${WORD} is the vault word\n`
  const BINARY = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]), Buffer.from(WORD), Buffer.from([0x00, 0xfe, 0x01])])
  const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')
  const textFile = `http-bodies/${sha(TEXT)}.body`, binaryFile = `http-bodies/${sha(BINARY)}.body`
  let bodiesView = ''
  const manifestOf = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { files: Array<{ path: string; sha256: string }>; unredactable: string[] }
  /** The carried rows whose data once referenced the text body, by command or url. */
  const bodyRows = (dir: string) => lines(dir).filter((r) => typeof r.data === 'string' && /^cat notes\.txt(?: again)?$|\/notes$/.test(String(dataOf(r).command ?? dataOf(r).url ?? '')))
  const rowOf = (dir: string, command: string) => dataOf(lines(dir).find((r) => typeof r.data === 'string' && dataOf(r).command === command)!)
  const rawFile = `http-bodies/${sha(`\u001b[1m${TEXT}\u001b[0m`)}.body`
  const provenanceOf = (dir: string) => dataOf(lines(dir).find((r) => typeof r.data === 'string' && dataOf(r).subtype === REEXPORT_SUBTYPE)!)
  /** A copy of the view, to change. */
  const copyView = (name: string) => { const dir = path.join(root, name); fs.cpSync(bodiesView, dir, { recursive: true }); return dir }
  const bothVerify = (dir: string) => {
    const v = verifyBundleDir(dir)
    expect(v.problems).toEqual([])
    expect(v.category).toBe('verified')
    if (PY) {
      const py = spawnSync(PY, [VERIFIER, dir], { encoding: 'utf8' })
      expect(py.stdout + py.stderr).not.toMatch(/FAILED|MISMATCH|BROKEN/)
      expect(py.status).toBe(0)
    }
    return v
  }
  beforeAll(() => {
    if (!sqlite.ok) return
    const src = exportRealBundle(path.join(root, 'bodies'), { noSecret: true, chainedBodies: { text: TEXT, binary: BINARY } }).bundle
    // The source carries both bodies as files, unmasked: the word was no rule at its export.
    const files = manifestOf(src).files.map((f) => f.path)
    expect(files).toEqual(expect.arrayContaining([textFile, binaryFile]))
    bodiesView = importView(src)
  })

  it('without a new mask word the text body is carried as imported, and only the binary one is unredactable', () => {
    const done = reexport({ viewDir: bodiesView })
    bothVerify(done.outDir)
    const m = manifestOf(done.outDir)
    expect(m.files.map((f) => f.path)).toEqual(expect.arrayContaining([textFile, binaryFile]))
    expect(fs.readFileSync(path.join(done.outDir, textFile), 'utf8')).toBe(TEXT)
    expect(m.unredactable).toContain(binaryFile)
    expect(m.unredactable).not.toContain(textFile)
  })

  it('a mask word added since the import is masked in a text body; every row that referenced it is changed and the body file is not carried', () => {
    const before = snapshot(bodiesView)
    const done = reexport({ viewDir: bodiesView, denylist: [WORD] })
    expect(snapshot(bodiesView)).toEqual(before) // the view is not written
    bothVerify(done.outDir)
    // Nothing carries the word as text: not the rows, not a body file.
    expect(fs.readFileSync(path.join(done.outDir, 'events.jsonl'), 'utf8')).not.toContain(WORD)
    expect(fs.existsSync(path.join(done.outDir, textFile))).toBe(false)
    const m = manifestOf(done.outDir)
    expect(m.files.map((f) => f.path)).not.toContain(textFile)
    // The three rows that referenced the one body: each holds the masked text, none the reference.
    const rows = bodyRows(done.outDir)
    expect(rows).toHaveLength(3)
    for (const r of rows) {
      const d = dataOf(r)
      expect(d.stdout_ref ?? d.response_body_ref).toBeUndefined()
      const delivered = d.command ? d.stdout as string : (d.response_body as { data: string }).data
      expect(delivered).toContain('user=admin')
      expect(delivered).not.toContain(WORD)
    }
    // Those three, the row with text beside its ref, and the raw terminal row.
    expect(done.remasked).toBe(5)
  })

  it('a row holding its own text beside a ref to a body the mask replaces in: the text stays, the ref is removed', () => {
    const done = reexport({ viewDir: bodiesView, denylist: [WORD] })
    const d = rowOf(done.outDir, 'cat notes.txt inline')
    expect(d.stdout).toBe('see the saved copy\n')
    expect(d.stdout_ref).toBeUndefined()
  })

  it('raw terminal output kept as bytes: its ref is removed when its text holds a mask word, otherwise it is carried and listed unredactable', () => {
    const plain = reexport({ viewDir: bodiesView })
    expect(rowOf(plain.outDir, 'cat notes.txt raw').output_body_ref).toBeDefined()
    expect(manifestOf(plain.outDir).unredactable).toContain(rawFile)
    const done = reexport({ viewDir: bodiesView, denylist: [WORD] })
    expect(rowOf(done.outDir, 'cat notes.txt raw').output_body_ref).toBeUndefined()
    expect(fs.existsSync(path.join(done.outDir, rawFile))).toBe(false)
    expect(manifestOf(done.outDir).files.map((f) => f.path)).not.toContain(rawFile)
    bothVerify(done.outDir)
  })

  it('a body file that is not the bytes its ref names, a link, or under a linked folder, is refused as view-changed; nothing is made', () => {
    const before = fs.readdirSync(out)
    const swapped = copyView('swapped-body')
    fs.writeFileSync(path.join(swapped, 'bundle', textFile), TEXT.replace(WORD, 'x'.repeat(WORD.length)))
    const linked = copyView('linked-body')
    const target = path.join(root, 'linked-target.body')
    fs.copyFileSync(path.join(linked, 'bundle', textFile), target)
    fs.rmSync(path.join(linked, 'bundle', textFile))
    fs.symlinkSync(target, path.join(linked, 'bundle', textFile))
    // The folder a link: the file under it is a plain file, reached through the link.
    const linkedDir = copyView('linked-dir')
    const dirTarget = path.join(root, 'linked-dir-target')
    fs.cpSync(path.join(linkedDir, 'bundle', 'http-bodies'), dirTarget, { recursive: true })
    fs.rmSync(path.join(linkedDir, 'bundle', 'http-bodies'), { recursive: true })
    fs.symlinkSync(dirTarget, path.join(linkedDir, 'bundle', 'http-bodies'), 'dir')
    for (const view of [swapped, linked, linkedDir]) {
      let thrown: unknown
      try { reexport({ viewDir: view, denylist: [WORD] }) } catch (e) { thrown = e }
      expect((thrown as ReexportRefused | undefined)?.code, view).toBe('view-changed')
    }
    expect(fs.readdirSync(out)).toEqual(before)
  })

  it('the redaction row declares each replaced body: the sha256 of the text the row carries, and the reference removed', () => {
    const done = reexport({ viewDir: bodiesView, denylist: [WORD] })
    const all = lines(done.outDir)
    const redaction = dataOf(all[all.length - 2])
    expect(redaction.subtype).toBe('redacted')
    const entries = redaction.replacements as Array<{ event: string; field: string; sha256: string | null }>
    for (const r of bodyRows(done.outDir)) {
      const d = dataOf(r)
      const mine = entries.filter((e) => e.event === r.id)
      if (d.command) {
        expect(mine).toContainEqual({ event: r.id, field: '/stdout', sha256: sha(d.stdout as string) })
        expect(mine).toContainEqual({ event: r.id, field: '/stdout_ref', sha256: null })
      } else {
        expect(mine).toContainEqual({ event: r.id, field: '/response_body/data', sha256: sha((d.response_body as { data: string }).data) })
        expect(mine).toContainEqual({ event: r.id, field: '/response_body_ref', sha256: null })
      }
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(done.outDir, 'manifest.json'), 'utf8')) as { redacted: { rows: number } }
    expect(manifest.redacted.rows).toBe(new Set(entries.map((e) => e.event)).size)
  })

  it('a body stored as bytes is copied byte for byte and listed unredactable, its row unchanged', () => {
    const done = reexport({ viewDir: bodiesView, denylist: [WORD] })
    expect(fs.readFileSync(path.join(done.outDir, binaryFile)).equals(BINARY)).toBe(true)
    const m = manifestOf(done.outDir)
    expect(m.files.find((f) => f.path === binaryFile)?.sha256).toBe(sha(BINARY))
    expect(m.unredactable).toContain(binaryFile)
    const srcLine = fs.readFileSync(path.join(bodiesView, 'bundle', 'events.jsonl'), 'utf8').split('\n').find((l) => l.includes('logo.png'))!
    expect(fs.readFileSync(path.join(done.outDir, 'events.jsonl'), 'utf8').split('\n')).toContain(srcLine)
  })

  it('the README and the provenance row say which attachments the mask read; a text body no row references any more is counted uncarried', () => {
    const plain = provenanceOf(reexport({ viewDir: bodiesView }).outDir)
    const done = reexport({ viewDir: bodiesView, denylist: [WORD] })
    const readme = fs.readFileSync(path.join(done.outDir, 'README.md'), 'utf8')
    expect(readme).not.toContain('not to attachments')
    expect(readme).toContain('Text bodies (HTTP bodies, command output kept as a file) are masked')
    const prov = provenanceOf(done.outDir)
    expect(prov.reexportVersion).toBe(2)
    expect(prov.description).toBe(REEXPORT_NOTE)
    expect(String(prov.description)).toContain('A text body in the body store is masked as a live export masks it')
    // The text body and the raw terminal copy: carried without the word, left out with it.
    expect((prov.source as { uncarriedFiles: number }).uncarriedFiles).toBe((plain.source as { uncarriedFiles: number }).uncarriedFiles + 2)
  })
})
