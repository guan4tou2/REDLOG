// C3.2(a) PR B2d-1: re-exporting an imported bundle view (reexport.ts).
// A real bundle is exported, imported as a view, and re-exported; both
// verifiers read the result. Synthetic rows; a real exporter, importer and
// verifiers.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// The crafted loot source (below): an export with its mask turned off, as an
// older or other writer leaves rows. Off only while `maskOff.on` is set.
const maskOff = vi.hoisted(() => ({ on: false }))
vi.mock('../src/core/delivery/file-mask', async (orig) => {
  const real = await orig<typeof import('../src/core/delivery/file-mask')>()
  return { ...real, fileDeliveryMask: (...a: Parameters<typeof real.fileDeliveryMask>) => maskOff.on ? ((row: never) => row) : real.fileDeliveryMask(...a) }
})
import { importBundleFolder } from '../src/core/bundle-import/import'
import { reexportView, reexportPrecheck, ReexportRefused, REEXPORT_SUBTYPE, REEXPORT_NOTE, rewrittenNameProblem, viewLootValues } from '../src/core/bundle-import/reexport'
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
    // B2d-4: the source's export leaves as its first lines, its seal last among them.
    const srcSeal = src[src.length - 1]
    expect(rows.slice(0, src.length).map((r) => r.id)).toEqual(src.map((r) => r.id))
    expect(fs.readFileSync(done.outDir + '/events.jsonl').subarray(0, fs.statSync(path.join(viewDir, 'bundle', 'events.jsonl')).size)
      .equals(fs.readFileSync(path.join(viewDir, 'bundle', 'events.jsonl')))).toBe(true)
    const m = JSON.parse(fs.readFileSync(path.join(done.outDir, 'manifest.json'), 'utf8')) as Record<string, any>
    expect(m.bundleVersion).toBe(6)
    expect(m.source).toEqual({ manifest: 'source/manifest.json', lines: src.length })
    expect(fs.readFileSync(path.join(done.outDir, 'source', 'manifest.json')).equals(fs.readFileSync(path.join(viewDir, 'bundle', 'manifest.json')))).toBe(true)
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

  it('a row planted as the local operator and redacted by the source is vouched for by the source\'s seal, not the local key (#465 probe, B2d-4)', () => {
    const planted = exportRealBundle(path.join(root, 'planted'), { noSecret: true, plant: SIGNER.operatorId }).bundle
    const src = verifyBundleDir(planted)
    expect(src.redacted?.rows ?? 0).toBeGreaterThan(0)
    const done = reexport({ viewDir: importView(planted) })
    const v = verifyBundleDir(done.outDir)
    expect(v.problems).toEqual([])
    expect(v.category).toBe('verified')
    // The re-exporter declares nothing: its redaction row and its Redacted line are absent.
    expect(v.redacted).toBeUndefined()
    expect(v.source?.redactedRows).toBe(src.redacted!.rows)
    expect(v.source?.signer).toEqual({ operatorId: 'op-imp', signed: true, fingerprint: keyFingerprint(fs.readFileSync(path.join(process.env.REDLOG_KEYS_DIR!, 'op-imp.pub'), 'utf8').trim()) })
    expect(v.source?.lines[0]).toContain('sealed by op-imp sha256:')
    expect(v.source?.lines.join('\n')).not.toContain(SIGNER.operatorId)
    if (PY) {
      const py = spawnSync(PY, [VERIFIER, done.outDir], { encoding: 'utf8' })
      expect(py.status).toBe(0)
      for (const line of v.source!.lines) expect(py.stdout).toContain(`Source           : ${line}`)
      expect(py.stdout).not.toContain('Redacted         :')
    }
  })

  it('logged rows leave as the source sealed them: a source logged row claiming the local operator is vouched for by the source\'s seal, not the local one (#465 probe, B2d-4)', () => {
    const planted = exportRealBundle(path.join(root, 'planted-logged'), { noSecret: true, plantLogged: SIGNER.operatorId }).bundle
    const srcLogged = lines(planted, 'events_logged.jsonl')
    const claim = srcLogged.find((r) => r.operator_id === SIGNER.operatorId)!
    expect(claim).toBeDefined()
    const srcTiers = (JSON.parse(fs.readFileSync(path.join(planted, 'manifest.json'), 'utf8')) as { tiers: { loggedDigest: unknown } }).tiers
    const done = reexport({ viewDir: importView(planted) })
    expect(fs.readFileSync(path.join(done.outDir, 'events_logged.jsonl')).equals(fs.readFileSync(path.join(planted, 'events_logged.jsonl')))).toBe(true)
    const manifest = JSON.parse(fs.readFileSync(path.join(done.outDir, 'manifest.json'), 'utf8')) as { tiers: Record<string, unknown> }
    expect(manifest.tiers.logged).toBe(srcLogged.length)
    // The local seal does not digest them: only the source's manifest does.
    expect(manifest.tiers.loggedDigest).toBeUndefined()
    const prov = dataOf(lines(done.outDir).find((r) => typeof r.data === 'string' && dataOf(r).subtype === REEXPORT_SUBTYPE)!)
    expect((prov.source as Record<string, unknown>).logged).toEqual({ count: srcLogged.length, loggedDigest: srcTiers.loggedDigest, carried: true })
    const v = verifyBundleDir(done.outDir)
    expect(v.category).toBe('verified')
    expect(v.source?.lines).toContain(`${srcLogged.length} logged rows carried as the source sealed them`)
    if (PY) expect(spawnSync(PY, [VERIFIER, done.outDir], { encoding: 'utf8' }).status).toBe(0)
  })

  it('logged rows the mask would change are all left out, declared withheld by the operator, and both verifiers print it (#465 review, B2d-4)', () => {
    const srcLogged = lines(path.join(viewDir, 'bundle'), 'events_logged.jsonl').length
    expect(srcLogged).toBeGreaterThan(0)
    // The DNS lookup's qname: a logged row only.
    const done = reexport({ denylist: ['client.example'] })
    expect(fs.readFileSync(path.join(done.outDir, 'events_logged.jsonl'), 'utf8')).toBe('')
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
    expect(v.source?.lines).toContain(`${srcLogged} logged rows withheld by the re-exporter`)
    if (PY) {
      const py = spawnSync(PY, [VERIFIER, done.outDir], { encoding: 'utf8' })
      expect(py.status).toBe(0)
      expect(py.stdout).toContain(expected)
      expect(py.stdout).toContain(`Source           : ${srcLogged} logged rows withheld by the re-exporter`)
    }
  })

  it('a body only a logged row references leaves with the logged rows; a mask word in it leaves both out, the body counted uncarried (#465 review, B2d-4)', () => {
    const src = exportRealBundle(path.join(root, 'logged-body'), { noSecret: true, loggedBody: 'HTTP/1.1 200 OK\n\nplain body' }).bundle
    const srcFiles = (JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8')) as { files: Array<{ path: string }> }).files.map((f) => f.path)
    const body = srcFiles.find((f) => f.startsWith('http-bodies/'))!
    expect(body).toBeDefined()
    const view = importView(src)
    const outFilesOf = (dir: string) => (JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { files: Array<{ path: string }> }).files.map((f) => f.path)
    const provOf = (dir: string) => dataOf(lines(dir).find((r) => typeof r.data === 'string' && dataOf(r).subtype === REEXPORT_SUBTYPE)!)
    const kept = reexport({ viewDir: view })
    expect(fs.readFileSync(path.join(kept.outDir, body), 'utf8')).toBe('HTTP/1.1 200 OK\n\nplain body')
    expect(outFilesOf(kept.outDir)).toContain(body)
    expect((provOf(kept.outDir).source as Record<string, unknown>).uncarriedFiles).toBe(0)
    expect(verifyBundleDir(kept.outDir).attachments.bound).toContain(body)
    // The word is only in the body: the logged row that references it would change.
    const done = reexport({ viewDir: view, denylist: ['plain body'] })
    expect(fs.existsSync(path.join(done.outDir, body))).toBe(false)
    expect(outFilesOf(done.outDir)).not.toContain(body)
    expect(outFilesOf(done.outDir)).toEqual(expect.arrayContaining(['kinds.json', 'intervals.jsonl']))
    expect(fs.readFileSync(path.join(done.outDir, 'events_logged.jsonl'), 'utf8')).toBe('')
    expect((provOf(done.outDir).source as Record<string, unknown>).uncarriedFiles).toBe(1)
    for (const dir of [kept.outDir, done.outDir]) {
      expect(verifyBundleDir(dir).category).toBe('verified')
      if (PY) expect(spawnSync(PY, [VERIFIER, dir], { encoding: 'utf8' }).status).toBe(0)
    }
  })

  it('kinds.json and intervals.jsonl are rebuilt from the carried rows: a kind only a logged row had leaves no trace when the logged rows are left out (#465 review)', () => {
    const src = path.join(viewDir, 'bundle')
    expect(fs.readFileSync(path.join(src, 'kinds.json'), 'utf8')).toContain('dns_query')
    expect(fs.readFileSync(path.join(reexport().outDir, 'kinds.json'), 'utf8')).toContain('dns_query')
    const done = reexport({ denylist: ['client.example'] })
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
    expect(String(prov.description)).toContain('checked against the source\'s seal with the source\'s key')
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
    expect(prov.reexportVersion).toBe(3)
    expect(prov.description).toBe(REEXPORT_NOTE)
    expect(String(prov.description)).toContain('A text body in the body store is masked as a live export masks it')
    // The text body and the raw terminal copy: carried without the word, left out with it.
    expect((prov.source as { uncarriedFiles: number }).uncarriedFiles).toBe((plain.source as { uncarriedFiles: number }).uncarriedFiles + 2)
  })
})

// B2d-4 (specs/077-personal-content-and-delivery/reexport-nested-source.md):
// every re-export carries the source's export as its first lines, the source's
// manifest as source/manifest.json, and the source's logged rows as the source
// wrote them; both verifiers check that section with the source's key.
describeDB('re-exporting a bundle view: the source section (B2d-4)', () => {
  const CATEGORY_BY_EXIT: Record<number, string> = { 0: 'verified', 1: 'failed', 2: 'malformed', 3: 'notAuthenticated', 4: 'attachmentMismatch', 5: 'sealMismatch', 6: 'keyChangeUnendorsed' }
  const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')
  let redView = '', redSrc = ''
  beforeAll(() => {
    if (!sqlite.ok) return
    // The default corpus: a bearer value the export redacts, so the source has a redaction row.
    redSrc = exportRealBundle(path.join(root, 'red'), {}).bundle
    expect(verifyBundleDir(redSrc).redacted?.rows ?? 0).toBeGreaterThan(0)
    redView = importView(redSrc)
  })
  /** Both verifiers' verdicts on `dir`, which must agree. */
  const both = (dir: string): { ts: ReturnType<typeof verifyBundleDir>; py: string } => {
    const ts = verifyBundleDir(dir)
    if (!PY) return { ts, py: '' }
    const py = spawnSync(PY, [VERIFIER, dir], { encoding: 'utf8' })
    expect(CATEGORY_BY_EXIT[py.status ?? -1], `${ts.problems.join('\n')}\n${py.stdout}${py.stderr}`).toBe(ts.category)
    return { ts, py: py.stdout + py.stderr }
  }
  /** A re-export changed and sealed again with the local key, as a holder of
   *  that key (a re-exporter) could: the outer layer verifies again, so only
   *  the source section can catch it. */
  function resealOuter(src: string, name: string, change: { lines?: (texts: string[]) => void; files?: Record<string, Buffer | string>; manifest?: (m: Record<string, any>) => void }): string {
    const dir = path.join(root, 'tampered', name)
    fs.cpSync(src, dir, { recursive: true })
    const texts = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean)
    change.lines?.(texts)
    for (const [rel, bytes] of Object.entries(change.files ?? {})) fs.writeFileSync(path.join(dir, rel), bytes)
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Record<string, any>
    change.manifest?.(m)
    for (const f of m.files as Array<{ path: string; sha256: string; bytes: number }>) {
      if (f.path === 'events.jsonl' || !(change.files ?? {})[f.path]) continue
      const b = fs.readFileSync(path.join(dir, f.path))
      f.sha256 = sha(b); f.bytes = b.length
    }
    const seal = JSON.parse(texts[texts.length - 1]) as Record<string, any>
    const prefix = Buffer.from(texts.slice(0, -1).map((t) => t + '\n').join(''))
    const data = JSON.parse(seal.data)
    data.events = { ...data.events, bytes: prefix.length, sha256: sha(prefix) }
    data.manifestSha256 = sealedManifestDigest(m as never)
    seal.data = JSON.stringify(data)
    const canonical = chainedRowCanonical(seal as never, data)
    seal.hash = sha(canonical)
    seal.signature = signEvent(canonical, String(seal.operator_id))
    // The chain head names the row before the seal's tail: unchanged here.
    texts[texts.length - 1] = JSON.stringify(seal)
    const ev = Buffer.from(texts.map((t) => t + '\n').join(''))
    fs.writeFileSync(path.join(dir, 'events.jsonl'), ev)
    const entry = m.files.find((f: { path: string }) => f.path === 'events.jsonl')
    entry.sha256 = sha(ev); entry.bytes = ev.length
    const bytes = JSON.stringify(m, null, 2)
    fs.writeFileSync(path.join(dir, 'manifest.json'), bytes)
    fs.writeFileSync(path.join(dir, 'manifest.sha256'), sha(bytes) + '\n')
    return dir
  }
  /** Change line `i` (0-based) of `texts` as a row; `resign` names it as operator `as`, re-hashes it and signs it with `key`'s key. */
  const editLineAt = (texts: string[], i: number, edit: (row: Record<string, any>, data: Record<string, any>) => void, resign?: { as: string; key: string }) => {
    const row = JSON.parse(texts[i]) as Record<string, any>
    const data = JSON.parse(row.data)
    edit(row, data)
    row.data = JSON.stringify(data)
    if (resign) {
      row.operator_id = resign.as
      const canonical = chainedRowCanonical(row as never, data)
      row.hash = sha(canonical)
      row.signature = signEvent(canonical, resign.key)
    }
    texts[i] = JSON.stringify(row)
  }
  const srcLines = () => fs.readFileSync(path.join(redView, 'bundle', 'events.jsonl'), 'utf8').split('\n').filter(Boolean)

  it('a source with redacted rows re-exports; both verifiers pass and print the source\'s policy and counts apart from the re-export\'s', () => {
    const done = reexport({ viewDir: redView })
    const { ts, py } = both(done.outDir)
    expect(ts.problems).toEqual([])
    expect(ts.category).toBe('verified')
    const srcV = verifyBundleDir(redSrc)
    const m = JSON.parse(fs.readFileSync(path.join(done.outDir, 'manifest.json'), 'utf8')) as Record<string, any>
    expect(m.bundleVersion).toBe(6)
    expect(m.redacted).toEqual({ rows: 0 })
    expect(ts.redacted).toBeUndefined()
    expect(ts.source).toMatchObject({ redactedRows: srcV.redacted!.rows, policyVersion: srcV.redacted!.policyVersion, stubs: srcV.withheld!.stubs, loggedCarried: true, remasked: 0 })
    expect(ts.source!.lines[1]).toBe(`${srcV.withheld!.positions} chain positions, ${srcV.withheld!.stubs} withheld placeholders; ${srcV.redacted!.rows} rows redacted by policy ${srcV.redacted!.policyVersion}`)
    if (PY) for (const line of ts.source!.lines) expect(py).toContain(`Source           : ${line}`)
    // The import opens it, and its banner reads the verdict reached at import.
    expect(readViewSummary(importView(done.outDir), 'view-complete.json')!.category).toBe('verified')
  })

  it('a mask word that would change a row of a source with redacted rows refuses the re-export (source-sealed-masked)', () => {
    let thrown: unknown
    try { reexport({ viewDir: redView, denylist: ['nmap'] }) } catch (e) { thrown = e }
    expect((thrown as ReexportRefused | undefined)?.code).toBe('source-sealed-masked')
    expect(fs.readdirSync(out).filter((n) => n.includes('.partial-'))).toEqual([])
  })

  it('a source without redacted rows is re-masked; both verifiers say the source\'s seal is not checked against the bytes before it', () => {
    const done = reexport({ denylist: ['nmap'] })
    const { ts, py } = both(done.outDir)
    expect(ts.category).toBe('verified')
    expect(ts.redacted?.rows).toBe(done.redactedRows)
    expect(ts.source?.remasked).toBe(done.redactedRows)
    expect(ts.source?.lines.at(-1)).toBe(`the re-export changed ${done.redactedRows} of the source's rows: what those rows hold and which reason each withheld placeholder gives are the re-exporter's claims, and the source's seal is not checked against the bytes before it`)
    if (PY) expect(py).toContain(`Source           : ${ts.source!.lines.at(-1)}`)
  })

  it('a source-redacted row changed after import fails both verifiers, though the outer layer is sealed again', () => {
    const done = reexport({ viewDir: redView })
    const redaction = JSON.parse(JSON.parse(srcLines().at(-2)!).data) as { replacements: Array<{ event: string }> }
    const target = srcLines().findIndex((l) => JSON.parse(l).id === redaction.replacements[0].event)
    const dir = resealOuter(done.outDir, 'redacted-row', { lines: (t) => editLineAt(t, target, (row) => { row.operator_id = SIGNER.operatorId }) })
    const { ts } = both(dir)
    expect(ts.category).toBe('failed')
    expect(ts.problems.join('\n')).toContain('SOURCE')
  })

  it('a self-signed source row changed after import fails both verifiers', () => {
    const done = reexport({ viewDir: redView })
    const i = srcLines().findIndex((l) => l.includes('nmap -sV'))
    const dir = resealOuter(done.outDir, 'signed-row', { lines: (t) => editLineAt(t, i, (_r, d) => { d.command = 'nmap -sV 192.0.2.11' }) })
    expect(both(dir).ts.category).toBe('failed')
  })

  it('the source\'s redaction row altered, even signed again by the local key, fails both verifiers', () => {
    const done = reexport({ viewDir: redView })
    const i = srcLines().length - 2
    const dir = resealOuter(done.outDir, 'redaction-row', { lines: (t) => editLineAt(t, i, (_r, d) => { d.policyVersion = '000000000000' }, { as: SIGNER.operatorId, key: SIGNER.operatorId }) })
    expect(both(dir).ts.category).toBe('failed')
  })

  it('a source seal that claims the local operator, signed by the source\'s key, fails both verifiers: it is checked with that operator\'s key', () => {
    const done = reexport({ viewDir: redView })
    const i = srcLines().length - 1
    const dir = resealOuter(done.outDir, 'seal-claims-local', { lines: (t) => editLineAt(t, i, () => {}, { as: SIGNER.operatorId, key: 'op-imp' }) })
    const { ts } = both(dir)
    expect(ts.category).toBe('failed')
  })

  it('a logged row or the source manifest changed after import fails both verifiers', () => {
    const done = reexport({ viewDir: redView })
    const logged = fs.readFileSync(path.join(done.outDir, 'events_logged.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((l) => l.replace('"qtype\\":\\"A\\"', '"qtype\\":\\"AAAA\\"'))
    expect(logged.join('\n')).toContain('AAAA')
    const a = resealOuter(done.outDir, 'logged-row', { files: { 'events_logged.jsonl': logged.map((l) => l + '\n').join('') } })
    expect(both(a).ts.category).toBe('failed')
    const sm = JSON.parse(fs.readFileSync(path.join(done.outDir, 'source', 'manifest.json'), 'utf8')) as Record<string, any>
    sm.redacted.rows += 1
    const b = resealOuter(done.outDir, 'source-manifest', { files: { 'source/manifest.json': JSON.stringify(sm, null, 2) } })
    expect(both(b).ts.category).toBe('failed')
    // Dropping the source section from the manifest leaves a v6 bundle without one.
    const c = path.join(root, 'tampered', 'no-source')
    fs.cpSync(done.outDir, c, { recursive: true })
    const m = JSON.parse(fs.readFileSync(path.join(c, 'manifest.json'), 'utf8')) as Record<string, any>
    delete m.source
    const bytes = JSON.stringify(m, null, 2)
    fs.writeFileSync(path.join(c, 'manifest.json'), bytes)
    fs.writeFileSync(path.join(c, 'manifest.sha256'), sha(bytes) + '\n')
    expect(both(c).ts.category).toBe('malformed')
  })

  it('a re-export changing a row of a source with redacted rows, and declaring it, fails both verifiers', () => {
    // Mode 2 needs a source with no redaction row: here the source has one.
    const done = reexport({ viewDir: redView })
    const i = srcLines().findIndex((l) => l.includes('nmap -sV'))
    const texts = fs.readFileSync(path.join(done.outDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean)
    const id = JSON.parse(texts[i]).id as string
    const dir = resealOuter(done.outDir, 'declared-change', { lines: (t) => {
      editLineAt(t, i, (_r, d) => { d.command = 'masked' })
      outerRedaction(t, [{ event: id, field: '/command', sha256: sha('masked') }])
    }, manifest: (m) => { m.redacted = { rows: 1 }; m.tiers.chained += 1 } })
    const { ts } = both(dir)
    expect(ts.category).toBe('failed')
    expect(ts.problems.join('\n')).toContain('SOURCE')
  })

  /** A re-exporter's own redaction row, appended before the outer seal, declaring `replacements`. */
  const outerRedaction = (t: string[], replacements: unknown[]): void => {
    const seal = t.pop()!
    const prov = JSON.parse(t[t.length - 1]) as Record<string, any>
    const row: Record<string, any> = { ...prov, id: crypto.randomUUID(), data: JSON.stringify({ subtype: 'redacted', exportId: JSON.parse(JSON.parse(seal).data).exportId, policyVersion: '0123456789ab', replacements, description: 'x' }) }
    const canonical = chainedRowCanonical(row as never, JSON.parse(row.data))
    row.hash = sha(canonical); row.signature = signEvent(canonical, String(row.operator_id))
    t.push(JSON.stringify(row), seal)
  }

  it('the source\'s redaction row swapped for an approval row, its entries moved to the re-export\'s, fails both verifiers (review, attack A)', () => {
    const done = reexport({ viewDir: redView })
    const k = srcLines().length
    const replacements = (JSON.parse(JSON.parse(srcLines()[k - 2]).data) as { replacements: unknown[] }).replacements
    const dir = resealOuter(done.outDir, 'redaction-swapped', { lines: (t) => {
      editLineAt(t, k - 2, (_r, d) => { for (const key of Object.keys(d)) if (key !== 'exportId') delete d[key]; d.subtype = 'raw_transcripts_approved' }, { as: SIGNER.operatorId, key: SIGNER.operatorId })
      outerRedaction(t, replacements)
    }, manifest: (m) => { m.redacted = { rows: new Set(replacements.map((e) => (e as { event: string }).event)).size }; m.tiers.chained += 1 } })
    const { ts } = both(dir)
    expect(ts.category).toBe('failed')
    expect(ts.problems.join('\n')).toContain('SOURCE MISMATCH')
  })

  it('source/manifest.json missing, cut short, or not UTF-8 fails both verifiers with exit 1, the outer digest left or resealed (review)', () => {
    const done = reexport({ viewDir: redView })
    const file = (d: string) => path.join(d, 'source', 'manifest.json')
    const gone = path.join(root, 'tampered', 'source-manifest-gone')
    fs.cpSync(done.outDir, gone, { recursive: true }); fs.rmSync(file(gone))
    const cut = path.join(root, 'tampered', 'source-manifest-cut')
    fs.cpSync(done.outDir, cut, { recursive: true }); fs.writeFileSync(file(cut), fs.readFileSync(file(cut)).subarray(0, -5))
    const bad = fs.readFileSync(file(done.outDir))
    const at = bad.indexOf('"hostname": "') + '"hostname": "'.length
    const notUtf8 = resealOuter(done.outDir, 'source-manifest-not-utf8', { files: { 'source/manifest.json': Buffer.concat([bad.subarray(0, at), Buffer.from([0xff]), bad.subarray(at)]) } })
    for (const dir of [gone, cut, notUtf8]) {
      const { ts } = both(dir)
      expect(ts.category, dir).toBe('failed')
      expect(ts.problems.join('\n')).toMatch(/SOURCE (MISMATCH|MANIFEST MALFORMED)/)
    }
  })

  it('the source\'s operators changed in operators.json, or source/operators.json missing, fails both verifiers (review)', () => {
    const done = reexport({ viewDir: redView })
    const ops = JSON.parse(fs.readFileSync(path.join(done.outDir, 'operators.json'), 'utf8')) as Array<Record<string, unknown>>
    const imp = ops.find((o) => o.id === 'op-imp')!
    imp.name = 'someone else'
    const renamed = resealOuter(done.outDir, 'source-operator-renamed', { files: { 'operators.json': JSON.stringify(ops, null, 2) } })
    const { ts } = both(renamed)
    expect(ts.category).toBe('failed')
    expect(ts.problems.join('\n')).toContain('does not list the source\'s operator op-imp as the source did')
    const gone = path.join(root, 'tampered', 'source-operators-gone')
    fs.cpSync(done.outDir, gone, { recursive: true }); fs.rmSync(path.join(gone, 'source', 'operators.json'))
    expect(both(gone).ts.category).toBe('failed')
  })

  it('the verifiers of main before v6 (e6f26b72) stop with exit 2 on a v6 bundle, not 1', async () => {
    const OLD = 'e6f26b72'
    const base = path.resolve(__dirname, '..', 'out', '.old-verifiers', OLD)
    if (!fs.existsSync(path.join(base, 'tools', 'redlog-verify.py'))) {
      const tar = spawnSync('git', ['archive', '--format=tar', OLD, 'src', 'tools/redlog-verify.py'], { cwd: path.resolve(__dirname, '..'), maxBuffer: 1 << 30 })
      expect(tar.status, String(tar.stderr)).toBe(0)
      fs.mkdirSync(base, { recursive: true })
      expect(spawnSync('tar', ['-x', '-C', base], { input: tar.stdout }).status).toBe(0)
    }
    const done = reexport({ viewDir: redView })
    const old = await import(pathToFileURL(path.join(base, 'src', 'core', 'bundle-verify.ts')).href) as typeof import('../src/core/bundle-verify')
    const v = old.verifyBundleDir(done.outDir)
    expect(v.exitCode).toBe(2)
    expect(v.problems[0]).toContain('bundle version 6 is newer than this verifier understands')
    if (PY) {
      const py = spawnSync(PY, [path.join(base, 'tools', 'redlog-verify.py'), done.outDir], { encoding: 'utf8' })
      expect(py.status, py.stdout + py.stderr).toBe(2)
      expect(py.stdout + py.stderr).toContain('unsupported bundle version 6')
    }
  })

  it('a re-export of a re-export is refused (source-nested), and the precheck says so before anything runs', () => {
    const done = reexport({ viewDir: redView })
    const again = importView(done.outDir)
    expect(reexportPrecheck(again)).toBe('source-nested')
    expect(reexportPrecheck(redView)).toBeNull()
    let thrown: unknown
    try { reexport({ viewDir: again }) } catch (e) { thrown = e }
    expect((thrown as ReexportRefused | undefined)?.code).toBe('source-nested')
  })

  it('both verifiers agree on every re-export made above', () => {
    const dirs = [...fs.readdirSync(out).map((n) => path.join(out, n)), ...(fs.existsSync(path.join(root, 'tampered')) ? fs.readdirSync(path.join(root, 'tampered')).map((n) => path.join(root, 'tampered', n)) : [])]
    expect(dirs.length).toBeGreaterThan(10)
    for (const dir of dirs) both(dir)
  }, 180_000) // two verifiers on some 30 bundles: minutes on the Windows runner
})
