import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import crypto from 'crypto'
import { directScope } from './helpers/delivered-fixtures'

// v0.9.10: the evidence bundle is the deliverable — the thing an operator hands
// to a client or a court, and the only artefact a third party ever verifies.
// It had no tests. What matters here is not that files appear, but that the
// manifest describes them truthfully and that nothing sensitive leaks in by
// default.

let initDB: typeof import('../src/core/db/index').initDB
let closeDB: typeof import('../src/core/db/index').closeDB
let insertEventRaw: typeof import('../src/core/db/events').insertEvent
let exportBundle: typeof import('../src/core/bundle-export').exportBundle
let takeExportSnapshot: typeof import('../src/core/export-plan').takeExportSnapshot
let mod: typeof import('../src/core/db/index')
let writeDeliveryMark: typeof import('../src/core/delivery/marks').writeDeliveryMark

let dbAvailable = false
try {
  writeDeliveryMark = (await import('../src/core/delivery/marks')).writeDeliveryMark
  const d = await import('../src/core/db/index')
  const e = await import('../src/core/db/events')
  const b = await import('../src/core/bundle-export')
  const p = await import('../src/core/export-plan')
  initDB = d.initDB; closeDB = d.closeDB; insertEventRaw = e.insertEvent; exportBundle = b.exportBundle; mod = d
  takeExportSnapshot = p.takeExportSnapshot
  dbAvailable = true
} catch { /* better-sqlite3 not built for this Node */ }

const describeDB = dbAvailable ? describe : describe.skip
let dir: string
// `deliver` reads a row's target from the stamp ingest leaves on it, and judges
// it by the scope the caller hands over: rows here name `client.example`, which
// `directScope()` covers, unless the case says otherwise.
const ins = (type: string, data: Record<string, unknown>, opts: { targetId?: string } = {}): ReturnType<typeof insertEventRaw> =>
  insertEventRaw(type, { _ingest: { target_via: 'explicit' }, ...data }, { engagementId: 'eng', operatorId: 'op', targetId: 'client.example', ...opts })
/** The operator's "do not include": one chained delivery mark on these rows. */
const markWithheld = (...ids: string[]): void => {
  writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids } }, { engagementId: 'eng', operatorId: 'op' })
}
const seedFile = (sub: string, name: string, body: string): string => {
  const d = path.join(dir, sub)
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, name), body)
  return path.join(d, name)
}

/** Every spawn below is bounded by this, so a hung interpreter is reported as
 *  the spawn that hung rather than as the test running out of time. */
const SPAWN_MS = 15_000

/**
 * An interpreter that actually runs Python, or null.
 *
 * Not `python3` on faith: on a Windows runner that name can be the Store's App
 * Execution Alias, which runs no Python and need not exit. `spawnSync` then
 * blocks until the test's own budget is gone and vitest reports a bare "Test
 * timed out" with nothing in it about Python — which is how the verifier tests
 * failed on windows-latest while passing on ubuntu, and why raising the budget
 * could not have fixed it.
 *
 * `pythonLocation` is what actions/setup-python exports. It names the
 * interpreter the workflow chose, rather than whatever PATH resolves to.
 */
function findPython(child: typeof import('node:child_process')): string | null {
  const loc = process.env.pythonLocation
  return [
    ...(loc ? [path.join(loc, 'python.exe'), path.join(loc, 'bin', 'python3')] : []),
    'python3', 'python'
  ].find((exe) => {
    const probe = child.spawnSync(exe, ['-c', 'print(1)'], { encoding: 'utf-8', timeout: SPAWN_MS })
    return !probe.error && probe.status === 0 && probe.stdout.trim() === '1'
  }) ?? null
}

describeDB('evidence bundle export', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bundle-'))
    initDB(dir)
    ins('shell', { subtype: 'command_end', command: 'whoami', exit_code: 0 })
    ins('marker', { title: 'finding', severity: 'info' })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('every file in the manifest exists and matches its recorded sha256', () => {
    seedFile('screenshots', 'a.jpg', 'jpegbytes')
    seedFile('casts', 's.cast', '{"version":2}\n')
    const { outDir, manifest } = exportBundle('eng', directScope())

    expect(manifest.files.length).toBeGreaterThan(0)
    for (const f of manifest.files) {
      const p = path.join(outDir, f.path)
      expect(fs.existsSync(p), `${f.path} listed in manifest but missing`).toBe(true)
      const actual = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
      expect(actual, `${f.path} sha256 does not match the manifest`).toBe(f.sha256)
      expect(fs.statSync(p).size).toBe(f.bytes)
    }
  })

  // Spec 077 FR-046: a screenshot whose own row is withheld does not travel.
  // `excludedOutOfScope` counts what scope policy leaves out — a personal
  // domain — and not the operator's own mark, which is a different reason, so
  // the count separates the two verdicts. Neither file is declared in
  // `omittedAttachments`: that list says a *delivered* row refers to a file the
  // bundle does not carry, and a withheld row is not delivered. The same rule
  // already governs an HTTP body whose only ref was on a withheld row.
  it('leaves out a marked screenshot and a personal-domain one, counting only the scope verdict', () => {
    seedFile('screenshots', 'marked.jpg', 'marked')
    seedFile('screenshots', 'personal.jpg', 'personal')
    const marked = ins('screenshot', { subtype: 'screenshot', filename: 'marked.jpg' }, { targetId: 'client.example' })
    ins('screenshot', { subtype: 'screenshot', filename: 'personal.jpg' }, { targetId: '127.0.0.1' })
    markWithheld(marked!.id)
    const { outDir, manifest } = exportBundle('eng', {
      scope: { targets: ['client.example'], excludeTargets: [], personalDomains: ['127.0.0.0/8'] }
    })
    expect(fs.existsSync(path.join(outDir, 'screenshots', 'marked.jpg'))).toBe(false)
    expect(fs.existsSync(path.join(outDir, 'screenshots', 'personal.jpg'))).toBe(false)
    expect(manifest.files.some((f) => f.path.startsWith('screenshots/'))).toBe(false)
    expect(manifest.omittedAttachments).toEqual([])
    expect(manifest.attachmentScopePolicy!.screenshots.excludedOutOfScope).toBe(1)
  })

  // APFS, ext4 and NTFS list a directory in different orders, and `files` is
  // in the sealed manifest. The listing is code-unit order whatever the
  // filesystem says: here it says the reverse.
  it('lists attachments in code-unit order, not the order the filesystem returns', () => {
    const names = ['B.jpg', 'a.jpg', 'a_b.jpg', 'a-b.jpg', 'aa0e8400.jpg', 'b0b0b0b0.jpg']
    for (const n of names) seedFile('screenshots', n, n)
    for (const n of ['Z.cast', 'a.cast', 'b.cast']) seedFile('casts', n, '{"version":2}\n')
    for (const n of ['ff.body', '0a.body', 'Ab.body']) seedFile('http-bodies', n, n)
    // Each body is referenced by a delivered row: a body no row refs is not the
    // bundle's to carry (Spec 077 FR-046), and this test is about the order the
    // files are listed in, not about which ones travel.
    for (const hash of ['ff', '0a', 'Ab']) ins('scanner', { subtype: 'http_response', flow_id: `f-${hash}`, response_body_ref: { sha256: hash, file: `${hash}.body`, size: 2 } })
    const prefixed = (files: Array<{ path: string }>, d: string): string[] =>
      files.map((f) => f.path).filter((p) => p.startsWith(`${d}/`))
    const want = {
      screenshots: ['screenshots/B.jpg', 'screenshots/a-b.jpg', 'screenshots/a.jpg', 'screenshots/a_b.jpg', 'screenshots/aa0e8400.jpg', 'screenshots/b0b0b0b0.jpg'],
      casts: ['casts/Z.cast', 'casts/a.cast', 'casts/b.cast'],
      'http-bodies': ['http-bodies/0a.body', 'http-bodies/Ab.body', 'http-bodies/ff.body']
    }
    const natural = exportBundle('eng', directScope()).manifest.files

    const real = fs.readdirSync.bind(fs) as (p: fs.PathLike) => string[]
    const listed: string[] = []
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, o?: unknown) => {
      if (o !== undefined) return (real as (p: fs.PathLike, o: unknown) => string[])(p, o)
      const d = path.basename(String(p))
      if (!(d in want)) return real(p)
      listed.push(d)
      return real(p).sort().reverse()
    }) as typeof fs.readdirSync)
    const reversed = exportBundle('eng', directScope()).manifest.files
    vi.restoreAllMocks()

    expect(listed, 'the stand-in filesystem order was used').toEqual(expect.arrayContaining(Object.keys(want)))
    for (const [d, order] of Object.entries(want)) {
      expect(prefixed(reversed, d), d).toEqual(order)
      expect(prefixed(natural, d), d).toEqual(order)
    }
    expect(reversed.map((f) => f.path)).toEqual(natural.map((f) => f.path))
  })

  it('refuses to export, leaving nothing behind, when the verifier cannot be found', () => {
    // A packaged build that lost tools/redlog-verify.py used to skip the
    // verifier, its wrappers and the README silently. A bundle sold as
    // "with verifier" must not be produced without one.
    const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bundle-out-'))
    const realExists = fs.existsSync
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => String(p).endsWith('redlog-verify.py') ? false : realExists(p))
    try {
      expect(() => exportBundle('eng', { ...directScope(), outRoot })).toThrow(/verifier/i)
      expect(fs.readdirSync(outRoot)).toEqual([])
    } finally {
      fs.rmSync(outRoot, { recursive: true, force: true })
    }
  })

  it('ships a self-contained verifier so a third party needs nothing from us', () => {
    const { outDir } = exportBundle('eng', directScope())
    for (const f of ['events.jsonl', 'manifest.json', 'manifest.sha256', 'redlog-verify.py', 'README.md']) {
      expect(fs.existsSync(path.join(outDir, f)), `${f} missing from bundle`).toBe(true)
    }
    // One of the two OS wrappers must be there for a double-clickable check.
    expect(
      fs.existsSync(path.join(outDir, 'verify.sh')) || fs.existsSync(path.join(outDir, 'verify.cmd'))
    ).toBe(true)
  })

  it('manifest.sha256 covers manifest.json exactly', () => {
    const { outDir } = exportBundle('eng', directScope())
    const declared = fs.readFileSync(path.join(outDir, 'manifest.sha256'), 'utf-8').trim().split(/\s+/)[0]
    const actual = crypto.createHash('sha256')
      .update(fs.readFileSync(path.join(outDir, 'manifest.json'))).digest('hex')
    expect(declared).toBe(actual)
  })

  it('publishes the final bundle name only after the manifest is complete', () => {
    const outRoot = path.join(dir, 'atomic-out')
    const write = fs.writeFileSync.bind(fs)
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: never) => {
      if (typeof file === 'string' && path.basename(file) === 'manifest.json') throw new Error('simulated manifest failure')
      return write(file, data, options)
    }) as typeof fs.writeFileSync)

    expect(() => exportBundle('eng', { ...directScope(), outRoot })).toThrow('simulated manifest failure')
    const names = fs.readdirSync(outRoot)
    expect(names.some((name) => /^bundle-.*\.partial-/.test(name))).toBe(true)
    expect(names.every((name) => name.includes('.partial-'))).toBe(true)
  })

  it('events.jsonl holds one parseable event per line, oldest first', () => {
    const { outDir } = exportBundle('eng', directScope())
    const lines = fs.readFileSync(path.join(outDir, 'events.jsonl'), 'utf-8').trim().split('\n')
    expect(lines.length).toBeGreaterThanOrEqual(2)
    const parsed = lines.map((l) => JSON.parse(l) as { createdAt?: number; created_at?: number })
    const ts = parsed.map((p) => p.createdAt ?? p.created_at ?? 0)
    expect([...ts].sort((a, b) => a - b), 'export must be in insertion order').toEqual(ts)
  })

  it('leaves the recording search index out of the bundle', () => {
    // cast-index.db is derived, mutable and rebuildable — it is a search
    // cache over the recordings, not evidence about them. Shipping it would
    // make a bundle's bytes change for reasons unrelated to the engagement,
    // and it duplicates terminal output into a file the verifier says
    // nothing about.
    //
    // Today it stays out because the export copies named subdirectories
    // rather than walking the project root. This test is here so a later
    // "just copy the whole project" simplification cannot quietly include it.
    fs.writeFileSync(path.join(dir, 'cast-index.db'), 'not evidence')
    const { outDir } = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'out2') })
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
      .flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [e.name])
    expect(walk(outDir)).not.toContain('cast-index.db')
  })

  it('excludes agent transcripts by default — they can contain pasted secrets', () => {
    seedFile('agent-transcripts', 'claude-1.jsonl', '{"text":"my api key is sk-SECRET"}\n')
    const { outDir, manifest } = exportBundle('eng', directScope())
    expect(fs.existsSync(path.join(outDir, 'agent-transcripts'))).toBe(false)
    expect(JSON.stringify(manifest.files)).not.toContain('agent-transcripts')
  })

  it('includes agent transcripts only when explicitly opted in', () => {
    seedFile('agent-transcripts', 'claude-1.jsonl', '{"text":"hello"}\n')
    const { outDir } = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'exports2'), includeAgentTranscripts: true })
    expect(fs.existsSync(path.join(outDir, 'agent-transcripts', 'claude-1.jsonl'))).toBe(true)
  })

  // The sidecar is one whole file per conversation. A selection approved by an
  // ExportPlan names exact events; shipping the whole sidecar beside it would
  // carry every line the selection left out.
  // A row the delivery leaves out of events.jsonl would still be in the raw
  // transcript beside it.
  it('refuses raw agent transcripts while the delivery withholds a row', () => {
    seedFile('agent-transcripts', 'claude-1.jsonl', '{"text":"curl http://out-of-scope.example"}\n')
    const scope = { targets: ['in-scope.example'], excludeTargets: [] }
    expect(() => exportBundle('eng', { outRoot: path.join(dir, 'masked'), includeAgentTranscripts: true, scope }))
      .toThrow(/agent transcripts.*withholds rows/i)
    expect(fs.existsSync(path.join(dir, 'masked'))).toBe(false)
    const { outDir } = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'unmasked'), includeAgentTranscripts: true })
    expect(fs.existsSync(path.join(outDir, 'agent-transcripts', 'claude-1.jsonl'))).toBe(true)
  })

  it('refuses raw agent transcripts beside a plan-approved selection, and writes nothing', () => {
    seedFile('agent-transcripts', 'claude-1.jsonl', '{"text":"outside the selection"}\n')
    const outRoot = path.join(dir, 'refused')
    expect(() => exportBundle('eng', { ...directScope(), outRoot, includeAgentTranscripts: true, includeEventIds: new Set(['evt-1']) }))
      .toThrow(/agent transcripts.*selection/i)
    const walk = (d: string): string[] => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true })
      .flatMap((e) => [e.name, ...(e.isDirectory() ? walk(path.join(d, e.name)) : [])]) : []
    expect(walk(outRoot)).toEqual([])
  })

  // Every other way the events are narrowed has the same flaw: the sidecar is
  // copied whole, so whatever the events leave out is still in it.
  describe('raw agent transcripts beside any other narrowing of the events', () => {
    const allNames = (d: string): string[] => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true })
      .flatMap((e) => [e.name, ...(e.isDirectory() ? allNames(path.join(d, e.name)) : [])]) : []

    it('refuses a snapshot, which drops every event recorded after it', () => {
      seedFile('agent-transcripts', 'claude-1.jsonl', '{"text":"said after the snapshot"}\n')
      const snapshot = takeExportSnapshot()
      ins('marker', { title: 'later', severity: 'info' })
      const outRoot = path.join(dir, 'snap')
      expect(() => exportBundle('eng', { ...directScope(), outRoot, includeAgentTranscripts: true, snapshot }))
        .toThrow(/agent transcripts.*snapshot/i)
      expect(allNames(outRoot)).toEqual([])
    })

    it('refuses personal domains, which drop events instead of masking them', () => {
      seedFile('agent-transcripts', 'claude-1.jsonl', '{"text":"curl http://mine.local"}\n')
      const scope = { targets: ['in-scope.example'], excludeTargets: [], personalDomains: ['mine.local'] }
      const outRoot = path.join(dir, 'personal')
      expect(() => exportBundle('eng', { outRoot, includeAgentTranscripts: true, scope }))
        .toThrow(/agent transcripts.*personal domains/i)
      expect(allNames(outRoot)).toEqual([])
    })

    it('refuses while any event is marked do-not-export', () => {
      seedFile('agent-transcripts', 'claude-1.jsonl', '{"text":"the operator kept this out"}\n')
      const kept = ins('marker', { title: 'keep out', severity: 'info' })
      markWithheld(kept!.id)
      const outRoot = path.join(dir, 'dne')
      expect(() => exportBundle('eng', { ...directScope(), outRoot, includeAgentTranscripts: true }))
        .toThrow(/agent transcripts.*withholds rows/i)
      expect(allNames(outRoot)).toEqual([])
      // The marked row is dropped from a bundle that carries no sidecar.
      const { outDir } = exportBundle('eng', { ...directScope(), outRoot })
      expect(fs.readFileSync(path.join(outDir, 'events.jsonl'), 'utf-8')).not.toContain('keep out')
    })

    it('still includes the sidecars in a full export where every row is delivered', () => {
      seedFile('agent-transcripts', 'claude-1.jsonl', '{"text":"hello"}\n')
      const { outDir, manifest } = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'full'), includeAgentTranscripts: true })
      expect(fs.readFileSync(path.join(outDir, 'agent-transcripts', 'claude-1.jsonl'), 'utf-8')).toBe('{"text":"hello"}\n')
      expect(manifest.rawAgentTranscripts?.files.map((f) => f.path)).toEqual(['agent-transcripts/claude-1.jsonl'])
    })
  })

  it('exports only the sidecar transcripts, never the tailer checkpoints beside them', () => {
    const id = '0f1e2d3c-4b5a-4968-8776-655443322110'
    seedFile('agent-transcripts', `claude-code-${id}.jsonl`, '{"text":"hello"}\n')
    seedFile('agent-transcripts', `claude-code-${id}.jsonl.offset.json`, '{"base":0}')
    seedFile('agent-transcripts', '.recording-boundary.json', '{"paused":false}')
    seedFile('agent-transcripts', 'notes.txt', 'not a transcript')
    const { outDir, manifest } = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'exports3'), includeAgentTranscripts: true })
    expect(fs.readdirSync(path.join(outDir, 'agent-transcripts'))).toEqual([`claude-code-${id}.jsonl`])
    expect(manifest.files.filter((f) => f.path.startsWith('agent-transcripts/')).map((f) => f.path)).toEqual([`agent-transcripts/claude-code-${id}.jsonl`])
  })

  it('discloses each raw transcript in the manifest and marks it unredacted', () => {
    const id = '0f1e2d3c-4b5a-4968-8776-655443322110'
    const body = '{"text":"sk-LIVE-KEY"}\n'
    seedFile('agent-transcripts', `claude-code-${id}-1700000000000.jsonl`, body)
    seedFile('agent-transcripts', 'odd-name.jsonl', 'x\n')
    const { outDir, manifest } = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'exports4'), includeAgentTranscripts: true })
    const onDisk = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf-8')) as typeof manifest
    expect(onDisk.rawAgentTranscripts?.redacted).toBe(false)
    expect(onDisk.rawAgentTranscripts?.files).toEqual([
      { path: 'agent-transcripts/claude-code-0f1e2d3c-4b5a-4968-8776-655443322110-1700000000000.jsonl', sha256: crypto.createHash('sha256').update(body).digest('hex'), bytes: Buffer.byteLength(body), agentKind: 'claude-code', sessionId: id },
      { path: 'agent-transcripts/odd-name.jsonl', sha256: crypto.createHash('sha256').update('x\n').digest('hex'), bytes: 2 }
    ])
  })

  it('does not mention raw agent transcripts in the manifest when none were requested', () => {
    seedFile('agent-transcripts', 'claude-1.jsonl', '{"text":"hello"}\n')
    const { manifest } = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'exports5') })
    expect(manifest.rawAgentTranscripts).toBeUndefined()
  })

  it('never exports operator token hashes', () => {
    const { outDir } = exportBundle('eng', directScope())
    const opsPath = path.join(outDir, 'operators.json')
    if (!fs.existsSync(opsPath)) return
    const raw = fs.readFileSync(opsPath, 'utf-8')
    expect(raw).not.toContain('tokenHash')
    expect(raw).not.toContain('token_hash')
  })

  it('records the chain head so the bundle can be tied to the live chain', () => {
    const { manifest } = exportBundle('eng', directScope())
    expect(manifest.chainHead?.hash).toMatch(/^[a-f0-9]{64}$/)
    expect(manifest.chainHead?.eventCount).toBeGreaterThanOrEqual(2)
  })

  it('copies screenshots and casts alongside their hashes', () => {
    seedFile('screenshots', 'shot.jpg', 'IMG')
    seedFile('casts', 'term.cast', 'CAST')
    const { outDir, manifest } = exportBundle('eng', directScope())
    expect(fs.readFileSync(path.join(outDir, 'screenshots', 'shot.jpg'), 'utf-8')).toBe('IMG')
    expect(fs.readFileSync(path.join(outDir, 'casts', 'term.cast'), 'utf-8')).toBe('CAST')
    const listed = manifest.files.map((f) => f.path)
    expect(listed.some((p) => p.includes('shot.jpg'))).toBe(true)
    expect(listed.some((p) => p.includes('term.cast'))).toBe(true)
  })

  // An export seals itself into the chain (v4), so the chain the next export
  // sees has moved by exactly that one row, and it is the first one's seal.
  it('a second export\'s head moves by exactly the first export\'s seal', () => {
    const a = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'e1') })
    const b = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'e2') })
    expect(b.manifest.chainHead!.eventCount).toBe(a.manifest.chainHead!.eventCount + 1)
    const rowsA = fs.readFileSync(path.join(a.outDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const rowsB = fs.readFileSync(path.join(b.outDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rowsB[a.manifest.chainHead!.eventCount]).toEqual(rowsA.at(-1))
    expect(rowsB.at(-1).id).not.toBe(rowsA.at(-1).id)
  })
})

describeDB('what the bundle leaves out', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bm-'))
    initDB(dir)
  })
  afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

  const insT = (data: Record<string, unknown>, targetId: string): void => {
    ins('shell', data, { targetId })
  }

  // An out-of-scope row is not delivered at all (Spec 077 FR-004): the bundle
  // carries no masked copy of it, and the manifest counts none as masked.
  it('leaves an out-of-scope event out of the bundle (A2)', () => {
    insT({ subtype: 'command_end', command: 'curl https://in.example.com', output: 'IN-SCOPE-BODY' }, 'in.example.com')
    insT({ subtype: 'command_end', command: 'curl https://out.evil.com', output: 'OUT-OF-SCOPE-SECRET' }, 'out.evil.com')

    const { outDir, manifest } = exportBundle('eng', { outRoot: path.join(dir, 'a2'), scope: { targets: ['*.example.com'] } })
    const text = fs.readFileSync(path.join(outDir, 'events.jsonl'), 'utf-8')
    const lines = text.trim().split('\n').map((l) => JSON.parse(l))
    const inRow = lines.find((r) => r.target_id === 'in.example.com')
    expect(JSON.parse(inRow.data).output).toBe('IN-SCOPE-BODY')
    expect(lines.some((r) => r.target_id === 'out.evil.com')).toBe(false)
    expect(text).not.toContain('OUT-OF-SCOPE-SECRET')
    // Its chain position is a stub, counted as withheld (Spec 077 FR-042).
    expect(lines.filter((r) => r.withheld === 'out-of-scope')).toHaveLength(1)
    expect(manifest).toMatchObject({ withheld: { chained: { outOfScope: 1 } }, redacted: { rows: 0 } })
  })

  it('carries no body of an out-of-scope event, and its ref is not in the bundle (#489)', () => {
    const ref = { sha256: 'a'.repeat(64), file: `${'a'.repeat(64)}.body`, size: 5_000_000, encoding: 'base64' }
    insT({ subtype: 'http_response', flow_id: 'f1', response_body_ref: ref }, 'out.evil.com')
    insT({ subtype: 'http_response', flow_id: 'f2', response_body_ref: { ...ref, sha256: 'b'.repeat(64), file: `${'b'.repeat(64)}.body` } }, 'in.example.com')

    const { outDir } = exportBundle('eng', { outRoot: path.join(dir, 'a489'), scope: { targets: ['*.example.com'] } })
    const rows = fs.readFileSync(path.join(outDir, 'events.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows.some((r) => r.target_id === 'out.evil.com')).toBe(false)
    expect(JSON.parse(rows.find((r) => r.target_id === 'in.example.com').data).response_body_ref).toBeDefined()
    expect(fs.readFileSync(path.join(outDir, 'events.jsonl'), 'utf-8')).not.toContain('a'.repeat(64))
  })

  it('delivers a row as recorded when the project scope covers it, and counts nothing as masked', () => {
    insT({ subtype: 'command_end', command: 'curl https://out.evil.com', output: 'STILL-HERE' }, 'out.evil.com')
    const { outDir, manifest } = exportBundle('eng', { ...directScope('client.example', 'out.evil.com'), outRoot: path.join(dir, 'a2b') })
    const lines = fs.readFileSync(path.join(outDir, 'events.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
    const row = lines.find((r) => r.target_id === 'out.evil.com')
    expect(JSON.parse(row.data).output).toBe('STILL-HERE')
    expect(manifest).toMatchObject({ redacted: { rows: 0 } })
  })

  // The offline verifier (tools/redlog-verify.py) is what a recipient runs.
  // Before the manifest-file check it walked only the event chain, so a
  // swapped screenshot passed "chain intact". These two tests pin the fix:
  // an untouched bundle verifies, a tampered evidence file fails.
  it('both verifiers judge a bundle with cleanup to-dos as they judge it without (Spec 081 FR-012)', async () => {
    const { verifyBundleDir } = await import('../src/core/bundle-verify')
    const child = require('node:child_process') as typeof import('node:child_process')
    const python = findPython(child)
    const judge = (outDir: string): { category: string; python: number | null } => {
      const verifier = path.join(outDir, 'redlog-verify.py')
      const run = python && fs.existsSync(verifier) ? child.spawnSync(python, [verifier, '--hash-only', outDir], { encoding: 'utf-8', timeout: SPAWN_MS }) : null
      return { category: verifyBundleDir(outDir).category, python: run ? run.status : null }
    }
    const without = judge(exportBundle('eng', directScope()).outDir)
    ins('marker', { title: 'Delete /var/www/html/shell.php', notes: 'uploaded 14:02', category: 'cleanup' })
    ins('marker', { title: 'Remove user tmpadmin', category: 'cleanup' })
    const { outDir } = exportBundle('eng', directScope())
    const rows = fs.readFileSync(path.join(outDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    expect(rows.filter((r) => typeof r.data === 'string' && JSON.parse(r.data).category === 'cleanup')).toHaveLength(2)
    const withTodos = judge(outDir)
    expect(withTodos).toEqual(without)
    if (withTodos.python !== null) expect(withTodos.python).toBe(0)
  })

  it('a to-do whose category is changed or deleted in the bundle breaks the chain for both verifiers (Spec 081, #331 review)', async () => {
    const { verifyBundleDir } = await import('../src/core/bundle-verify')
    const child = require('node:child_process') as typeof import('node:child_process')
    const python = findPython(child)
    ins('marker', { title: 'Delete /var/www/html/shell.php', category: 'cleanup' })
    ins('marker', { title: 'Remove user tmpadmin', category: 'cleanup' })
    const edits: Array<[string, (line: string) => string]> = [
      ['changed', (line) => line.replace('\\"category\\":\\"cleanup\\"', '\\"category\\":\\"other\\"')],
      ['deleted', (line) => line.replace(/,\\"category\\":\\"cleanup\\"|\\"category\\":\\"cleanup\\",?/, '')]
    ]
    for (const [name, edit] of edits) {
      const { outDir } = exportBundle('eng', directScope())
      const file = path.join(outDir, 'events.jsonl')
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      const at = lines.findIndex((l) => l.includes('Remove user tmpadmin'))
      const edited = edit(lines[at])
      expect(edited, name).not.toBe(lines[at])
      lines[at] = edited
      fs.writeFileSync(file, lines.join('\n'))
      const verdict = verifyBundleDir(outDir)
      expect(verdict.exitCode, `${name}: ${verdict.problems.join('; ')}`).not.toBe(0)
      expect(verdict.problems.join('\n'), name).toMatch(/CHAIN BROKEN/)
      const verifier = path.join(outDir, 'redlog-verify.py')
      if (!python || !fs.existsSync(verifier)) continue
      const run = child.spawnSync(python, [verifier, '--hash-only', outDir], { encoding: 'utf-8', timeout: SPAWN_MS })
      expect(run.status, `${name}: ${run.stdout}${run.stderr}`).toBe(1)
      expect(run.stdout + run.stderr, name).toMatch(/CHAIN BROKEN/)
    }
  }, 60_000)

  it('the python verifier passes a clean bundle and fails a tampered evidence file', () => {
    seedFile('screenshots', 'shot.jpg', 'REAL-IMAGE-BYTES')
    const { outDir } = exportBundle('eng', directScope())
    const child = require('node:child_process') as typeof import('node:child_process')
    const verifier = path.join(outDir, 'redlog-verify.py')
    if (!fs.existsSync(verifier)) return // verifier not embedded in this build shape

    const python = findPython(child)
    if (!python) return // no usable Python on this runner — skip, as before

    // About file digests, and the fixture's events are unsigned: hash-only.
    const clean = child.spawnSync(python, [verifier, '--hash-only', outDir], { encoding: 'utf-8', timeout: SPAWN_MS })
    expect(clean.error, String(clean.error)).toBeUndefined()
    expect(clean.status, clean.stdout + clean.stderr).toBe(0)
    expect(clean.stdout).toContain('NOT AUTHENTICATED')
    expect(clean.stdout).toMatch(/Manifest files\s+:\s+\d+ verified/)

    // Swap the bytes of a listed evidence file without touching the manifest.
    fs.writeFileSync(path.join(outDir, 'screenshots', 'shot.jpg'), 'SWAPPED-IMAGE')
    const tampered = child.spawnSync(python, [verifier, '--hash-only', outDir], { encoding: 'utf-8', timeout: SPAWN_MS })
    expect(tampered.error, String(tampered.error)).toBeUndefined()
    expect(tampered.status).toBe(1)
    expect(tampered.stdout + tampered.stderr).toMatch(/MISMATCH|sha256 differs/)
  }, 60_000) // a probe and two verifier runs, each bounded at 15s above; this is
  // the budget they add up to, so a hang is reported as the spawn that hung
  // rather than as the test running out of time.
})

describeDB('the chain head a recipient verifies', () => {
  // The Export menu previews a plan and then runs it against the plan's
  // snapshot, so every bundle an operator makes takes the snapshot branch of
  // the head computation. That branch wrote the last event's own hash as
  // chainHead.hash, where computeChainHead() and redlog-verify.py both use
  // sha256(lastHash || eventCount). So a bundle nobody had touched reported
  // "Chain-head match : NO" and verify.sh / verify.cmd exited 1 (#226). Every
  // other test here exports without a snapshot, and the verifier test above
  // runs on an empty chain, where the head check does not apply.
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-head-'))
    initDB(dir)
    ins('shell', { subtype: 'command_end', command: 'whoami', exit_code: 0 })
    ins('marker', { title: 'finding', severity: 'info' })
    ins('shell', { subtype: 'command_end', command: 'id', exit_code: 0 })
  })
  afterEach(() => { closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })

  it('a planned export records the same chain head as an unplanned one, in the verifier\'s form', () => {
    // Snapshot first: each export appends its own seal, and the planned one
    // must describe the chain as it was when its snapshot was taken.
    const snapshot = takeExportSnapshot()
    const unplanned = exportBundle('eng', { ...directScope(), outRoot: path.join(dir, 'unplanned') })
    const planned = exportBundle('eng', { ...directScope(), snapshot, outRoot: path.join(dir, 'planned') })
    expect(planned.manifest.chainHead).toEqual(unplanned.manifest.chainHead)

    // chainHead describes the delivered chain before the seal (the last line).
    const lines = fs.readFileSync(path.join(planned.outDir, 'events.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l)).slice(0, -1)
    const last = lines[lines.length - 1]
    const recomputed = crypto.createHash('sha256').update(last.hash).update(String(lines.length)).digest('hex')
    expect(planned.manifest.chainHead).toEqual({ hash: recomputed, eventCount: lines.length })
  })

  it('the python verifier passes a planned bundle and an unplanned one, chain head included', () => {
    const child = require('node:child_process') as typeof import('node:child_process')
    const python = findPython(child)
    if (!python) return // no usable Python on this runner — skip
    const snapshot = takeExportSnapshot()
    for (const [label, opts] of [
      ['planned', { ...directScope(), snapshot, outRoot: path.join(dir, 'planned') }],
      ['unplanned', { ...directScope(), outRoot: path.join(dir, 'unplanned') }]
    ] as const) {
      const { outDir } = exportBundle('eng', opts)
      const verifier = path.join(outDir, 'redlog-verify.py')
      if (!fs.existsSync(verifier)) return // verifier not embedded in this build shape
      // About the chain head; the fixture's events are unsigned: hash-only.
      const run = child.spawnSync(python, [verifier, '--hash-only', outDir], { encoding: 'utf-8', timeout: SPAWN_MS })
      expect(run.error, String(run.error)).toBeUndefined()
      expect(run.stdout, label).toContain('NOT AUTHENTICATED')
      // Three rows and this export's seal; the unplanned one, made second,
      // also carries the planned export's seal as an ordinary row.
      expect(run.stdout, label).toMatch(label === 'planned' ? /Events walked\s+:\s+4/ : /Events walked\s+:\s+5/)
      expect(run.stdout, label).toMatch(/Seal\s+: CONSISTENT, SIGNATURE NOT VERIFIED/)
      expect(run.stdout, label).toMatch(/Chain-head match\s+:\s+yes/)
      expect(run.status, `${label}: ${run.stdout}${run.stderr}`).toBe(0)
    }
  }, 60_000) // a probe and two verifier runs, each bounded at SPAWN_MS
})
