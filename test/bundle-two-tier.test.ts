import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { requires } from './helpers/requires'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { directScope } from './helpers/delivered-fixtures'

// v0.13.0 (docs/design/DESIGN-two-tier-chain.md §7 + §11.4): the bundle carries
// both `events.jsonl` (chained tier) and `events_logged.jsonl`
// (supporting-evidence tier). Manifest bundleVersion bumps 1 → 2 and
// gains a `tiers` field. This test locks the shape.

let initDB: typeof import('../src/core/db/index').initDB

let bindDBEngagement: typeof import('../src/core/db/index').bindDBEngagement
let closeDB: typeof import('../src/core/db/index').closeDB
let events: typeof import('../src/core/db/events')
let ops: typeof import('../src/core/db/operators')
let exportBundle: typeof import('../src/core/bundle-export').exportBundle

let dbAvailable = false
if (requires('better-sqlite3').ok) {
  const dbMod = await import('../src/core/db/index')
  events = await import('../src/core/db/events')
  ops = await import('../src/core/db/operators')
  const bundle = await import('../src/core/bundle-export')
  initDB = dbMod.initDB; bindDBEngagement = dbMod.bindDBEngagement
  closeDB = dbMod.closeDB
  exportBundle = bundle.exportBundle
  dbAvailable = true
}

const describeDB = dbAvailable ? describe : describe.skip

describeDB('bundle export — two tiers (v0.13.0)', () => {
  let tmpDir: string
  let outDir: string
  let operatorId: string

  // `deliver` judges a row by the target ingest stamped on it and the scope the export is handed.
  const ins = (type: string, data: Record<string, unknown>): void => {
    events.insertEvent(type, { _ingest: { target_via: 'explicit' }, ...data }, { operatorId, targetId: 'example.test' })
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bundle-tier-'))
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bundle-tier-out-'))
    initDB(tmpDir); bindDBEngagement('test-engagement')
    const op = ops.ensurePrimaryOperator('bundle-op', 'Bundle Op', 'test-token-' + Math.random())
    operatorId = op.id
  })

  afterEach(() => {
    closeDB()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(outDir, { recursive: true, force: true })
  })

  it('bundle contains events.jsonl AND events_logged.jsonl', () => {
    ins('shell', { subtype: 'command_start', command: 'ls' })
    ins('dns', { subtype: 'dns_query', query_name: 'example.test' })
    ins('scanner', { subtype: 'http_request_start', host: 'api.example.com', method: 'GET' })

    const { outDir: bundleDir } = exportBundle('test-engagement', { ...directScope('example.test'), outRoot: outDir })
    expect(fs.existsSync(path.join(bundleDir, 'events.jsonl'))).toBe(true)
    expect(fs.existsSync(path.join(bundleDir, 'events_logged.jsonl'))).toBe(true)

    const chained = fs.readFileSync(path.join(bundleDir, 'events.jsonl'), 'utf-8')
      .split('\n').filter(Boolean)
    const logged = fs.readFileSync(path.join(bundleDir, 'events_logged.jsonl'), 'utf-8')
      .split('\n').filter(Boolean)
    // shell command_start + the export's logged_tier_digest snapshot: an
    // export over a non-empty logged tier appends one chained digest (§7.5);
    // then the export's seal, always the last line (v4).
    expect(chained).toHaveLength(3)
    expect(JSON.parse(JSON.parse(chained[2]).data).subtype).toBe('export_sealed')
    expect(logged).toHaveLength(2)   // dns + scanner
  })

  it('manifest bundleVersion === 5 and tiers has correct counts', () => {
    ins('shell', { subtype: 'command_start', command: 'a' })
    ins('shell', { subtype: 'command_end', command: 'a', duration_sec: 1 })
    ins('dns', { subtype: 'dns_query', query_name: 'x.test' })
    ins('dns', { subtype: 'dns_query', query_name: 'y.test' })
    ins('dns', { subtype: 'dns_query', query_name: 'z.test' })

    const { outDir: bundleDir } = exportBundle('test-engagement', { ...directScope('example.test'), outRoot: outDir })
    const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf-8'))
    // v3 dropped quickmarks.json; v4 added the export seal; v5 stubs and
    // withheld counts (Spec 077 FR-042). The tier split is unchanged.
    expect(manifest.bundleVersion).toBe(5)
    expect(manifest.tiers).toBeDefined()
    // +1 chained: an export over a non-empty logged tier appends one
    // system.logged_tier_digest snapshot into the chain (§7.5). +1 more: the
    // seal, the last line of events.jsonl.
    expect(manifest.tiers.chained).toBe(4)  // 2 shell + logged_tier_digest + seal
    expect(manifest.tiers.logged).toBe(3)
  })

  it('events_logged.jsonl rows have no chain columns', () => {
    ins('dns', { subtype: 'dns_query', query_name: 'a.test' })
    const { outDir: bundleDir } = exportBundle('test-engagement', { ...directScope('example.test'), outRoot: outDir })
    const logged = fs.readFileSync(path.join(bundleDir, 'events_logged.jsonl'), 'utf-8')
      .split('\n').filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(logged).toHaveLength(1)
    const row = logged[0]
    // Chain columns are absent from the SELECT — they're deliberately
    // NOT in the row shape, not just null. A consumer that iterates
    // Object.keys(row) sees the tier as "the columns that aren't there".
    expect('hash' in row).toBe(false)
    expect('prev_hash' in row).toBe(false)
    expect('signature' in row).toBe(false)
    expect('monotonic_ns' in row).toBe(false)
    expect(row.agent_type).toBe('dns')
    expect((row.data as string).length).toBeGreaterThan(0)
  })

  it('empty tiers still produce a bundle with well-formed manifest', () => {
    // No events inserted → both tables empty. Bundle should still be
    // written; manifest.tiers should show 0/0 apart from the seal, which an
    // empty chain gets too; empty events_logged.jsonl.
    const { outDir: bundleDir } = exportBundle('test-engagement', { ...directScope('example.test'), outRoot: outDir })
    const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf-8'))
    expect(manifest.tiers.chained).toBe(1)
    expect(manifest.chainHead).toBeNull()
    expect(manifest.tiers.logged).toBe(0)
    const logged = fs.readFileSync(path.join(bundleDir, 'events_logged.jsonl'), 'utf-8')
    expect(logged).toBe('')
  })

  it('bundle README explains the tier split', () => {
    const { outDir: bundleDir } = exportBundle('test-engagement', { ...directScope('example.test'), outRoot: outDir })
    const readme = fs.readFileSync(path.join(bundleDir, 'README.md'), 'utf-8')
    expect(readme).toContain('events.jsonl')
    expect(readme).toContain('events_logged.jsonl')
    expect(readme).toContain('primary evidence')
    expect(readme).toContain('supporting')
  })

  it('bundle files entry lists events_logged.jsonl with sha256', () => {
    ins('dns', { subtype: 'dns_query', query_name: 'a.test' })
    const { outDir: bundleDir } = exportBundle('test-engagement', { ...directScope('example.test'), outRoot: outDir })
    const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf-8'))
    const loggedFile = (manifest.files as Array<{ path: string; sha256: string; bytes: number }>)
      .find((f) => f.path === 'events_logged.jsonl')
    expect(loggedFile).toBeDefined()
    expect(loggedFile!.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(loggedFile!.bytes).toBeGreaterThan(0)
  })
})
