// The v5 bundle writer (Spec 077 FR-042, T041/T043; Spec 072 FR-060–FR-064).
//
// A project with rows `deliver` withholds is exported as v5 by both the
// planned path (an approved whole-project plan, as data-export.ts hands it to
// the worker) and the direct path. Each position of the chain is in
// events.jsonl as its row or as a stub, the stubs are the ones the plan's
// summary names, and the two derived files are rebuilt from the delivered
// rows only. What v5 cannot carry yet is refused before anything is written.
// Rows with replaced values are masked as every other format masks them and
// declared by the export's `system.redacted` row (FR-051–FR-053).

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDB, getDB, initDB, bindDBEngagement } from '../src/core/db/index'
import * as events from '../src/core/db/events'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { buildExportPlan } from '../src/core/export-planning'
import { exportBundle } from '../src/core/bundle-export'
import { verifyBundleDir } from '../src/core/bundle-verify'
import { deliverableInsert, directScope, DELIVERED_TARGET } from './helpers/delivered-fixtures'
import { excludeRow } from './helpers/operator-exclusion'

let dir = ''
const ids: Record<string, string> = {}
const OP = { operatorId: 'op' }
const project = { id: 'eng-1', name: 'p', path: '', createdAt: 1, lastOpened: 1 }

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bundle-v5-'))
  project.path = dir
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', `    - ${DELIVERED_TARGET}`].join('\n'))
  initDB(dir); bindDBEngagement('default')
  const ins = deliverableInsert(events.insertEvent)
  ids.out = ins('shell', { subtype: 'command_start', command: 'nmap other.example' }, { ...OP, targetId: 'other.example' })!.id
  ids.start = ins('shell', { subtype: 'command_start', command: 'id', command_id: 'c1' }, OP)!.id
  ids.mine = ins('shell', { subtype: 'command_start', command: 'curl personal.example' }, OP)!.id
  excludeRow(ids.mine, 'withhold', { engagementId: 'default', operatorId: 'op' })
  ids.bare = events.insertEvent('shell', { subtype: 'command_start', command: 'cat notes.txt' }, OP)!.id
  ids.end = ins('shell', { subtype: 'command_end', command: 'id', command_id: 'c1', exit_code: 0 }, OP)!.id
})
afterEach(() => { closeDB(); closeHttpBodyIndex(); fs.rmSync(dir, { recursive: true, force: true }) })

const lines = (d: string, f: string) => fs.readFileSync(path.join(d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

function planned(request: Parameters<typeof buildExportPlan>[1] = { format: 'bundle' }) {
  const plan = buildExportPlan(project as never, request)
  return {
    plan,
    options: {
      scope: plan.scopeSnapshot,
      snapshot: plan.snapshot,
      includeEventIds: new Set(plan.selectedEventIds),
      exportPlan: { id: plan.id, fingerprint: plan.fingerprint, counts: plan.counts, request: plan.request },
      delivery: { summary: plan.delivery, chainHead: plan.chainHead },
      attachments: plan.attachments,
      outRoot: path.join(dir, 'exports')
    }
  }
}

describe('a v5 bundle of an approved whole-project plan', () => {
  it('holds every chain position, as the row or a stub naming why, and verifies', () => {
    const { options, plan } = planned()
    const { outDir, manifest } = exportBundle('default', { ...options, bundleVersion: 5 })
    const rows = lines(outDir, 'events.jsonl')
    const byId = new Map(rows.map((r) => [r.id, r]))
    expect(byId.get(ids.out)).toEqual({ id: ids.out, withheld: 'out-of-scope', hash: expect.any(String), prev_hash: null })
    expect(byId.get(ids.mine)).toMatchObject({ withheld: 'operator-excluded' })
    expect(byId.get(ids.bare)).toMatchObject({ withheld: 'unanswered' })
    expect(byId.get(ids.start)).toHaveProperty('data')
    // Every chained row of the plan's snapshot, plus the seal.
    expect(rows).toHaveLength(plan.snapshot.chainedMaxRowId + 1)
    expect(manifest).toMatchObject({
      bundleVersion: 5,
      evidence: { kind: 'complete-chain', selection: 'filtered' },
      withheld: { chained: { operatorExcluded: 1, outOfScope: 1, unanswered: 1, cleared: 0 } },
      redacted: { rows: 0 }
    })
    const verdict = verifyBundleDir(outDir)
    expect(verdict.category, verdict.problems.join('\n')).toBe('notAuthenticated')
    expect(verdict.withheld?.stubs).toBe(3)
    expect(verdict.withheld?.lines[1]).toMatch(/^This is a filtered delivery, not the complete original chain: 3 of \d+ chain positions/)
  })

  it('rebuilds kinds.json and intervals.jsonl from the delivered rows only (Spec 072 FR-062, FR-063)', () => {
    const { outDir, manifest } = exportBundle('default', { ...planned().options, bundleVersion: 5 })
    const listed = manifest.files.map((f) => f.path)
    expect(listed).toEqual(expect.arrayContaining(['kinds.json', 'intervals.jsonl']))
    const intervals = lines(outDir, 'intervals.jsonl')
    const withheldIds = [ids.out, ids.mine, ids.bare]
    for (const span of intervals) {
      expect(withheldIds).not.toContain(span.start_id)
      expect(withheldIds).not.toContain(span.end_id)
    }
    expect(intervals.some((s) => s.interval === 'command' && s.start_id === ids.start && s.end_id === ids.end)).toBe(true)
    const text = fs.readFileSync(path.join(outDir, 'kinds.json'), 'utf8') + fs.readFileSync(path.join(outDir, 'intervals.jsonl'), 'utf8')
    for (const id of withheldIds) expect(text).not.toContain(id)
  })

  it('writes v5 by default, and v4 when asked for it', () => {
    expect(exportBundle('default', planned().options).manifest.bundleVersion).toBe(5)
    expect(exportBundle('default', { ...planned().options, bundleVersion: 4 }).manifest.bundleVersion).toBe(4)
  })

  it('falls back to v4 by default where v5 cannot be written yet, and says nothing it cannot show', () => {
    const { options } = planned({ format: 'bundle', subset: { kind: 'time-range', since: 0, before: Date.now() + 1000 } })
    const { outDir, manifest } = exportBundle('default', options)
    expect(manifest.bundleVersion).toBe(4)
    expect(verifyBundleDir(outDir).category).toBe('notAuthenticated')
  })
})

describe('the direct path', () => {
  it('writes the same stubs from its own delivery walk', () => {
    const { outDir } = exportBundle('default', { ...directScope(), outRoot: path.join(dir, 'exports'), bundleVersion: 5 })
    const stubs = lines(outDir, 'events.jsonl').filter((r) => 'withheld' in r)
    expect(stubs.map((s) => s.withheld).sort()).toEqual(['operator-excluded', 'out-of-scope', 'unanswered'])
    expect(verifyBundleDir(outDir).category).toBe('notAuthenticated')
  })
})

describe('what a v5 bundle cannot carry yet is refused before anything is written', () => {
  const nothingWritten = () => expect(fs.existsSync(path.join(dir, 'exports')) ? fs.readdirSync(path.join(dir, 'exports')) : []).toEqual([])

  it('a narrowed selection: its left-out rows have no stub reason', () => {
    const { options } = planned({ format: 'bundle', subset: { kind: 'time-range', since: 0, before: Date.now() + 1000 } })
    expect(() => exportBundle('default', { ...options, bundleVersion: 5 })).toThrow(/time-range selection is not the whole chain/)
    nothingWritten()
  })

  it('the unmasked whole-folder transcript copy: a v5 bundle carries transcripts only by approval (Spec 080)', () => {
    expect(() => exportBundle('default', { ...directScope(), outRoot: path.join(dir, 'exports'), includeAgentTranscripts: true, bundleVersion: 5 }))
      .toThrow(/the unmasked whole-folder transcript copy is never part of a v5 bundle/)
    nothingWritten()
  })

})

// ── FR-051–FR-053: redacted rows travel in v5, declared on the chain ────────
const CANARY = 'zebra-canary-1234'
const BODY = `HTTP/1.1 200 OK\n\nsession ${CANARY} issued`
const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex')

function secretRows(): void {
  fs.appendFileSync(path.join(dir, 'config.yaml'), ['', 'redaction:', '  denylist:', `    - ${CANARY}`].join('\n') + '\n')
  const ins = deliverableInsert(events.insertEvent)
  ids.flag = ins('shell', { subtype: 'command_start', command: 'mysql -uroot -pS3cretPassw0rd db' }, OP)!.id
  ids.nested = ins('shell', { subtype: 'command_start', command: 'echo', 'a/b~c': ['plain', `token ${CANARY} here`] }, OP)!.id
  fs.mkdirSync(path.join(dir, 'http-bodies'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'http-bodies', `${sha(BODY)}.body`), BODY)
  ids.body = ins('scanner', { subtype: 'http_response', flow_id: 'f1',
    response_body_ref: { sha256: sha(BODY), file: `${sha(BODY)}.body`, size: BODY.length, encoding: 'text' } }, OP)!.id
  ids.logged = ins('dns', { subtype: 'dns_query', query_name: `${CANARY}.client.example` }, OP)!.id
  // A replacement the operator made with the old sanitize action.
  getDB().prepare(`INSERT INTO delivery_replacements (event_id, field, value, value_sha256, created_at, audit_event_id)
    VALUES (?, 'command', '[manually masked]', ?, 1, 'none')`).run(ids.start, sha('[manually masked]'))
}

function bundleText(d: string): string {
  let text = ''
  const walk = (p: string): void => {
    for (const name of fs.readdirSync(p)) {
      const f = path.join(p, name)
      if (fs.statSync(f).isDirectory()) walk(f)
      else if (name !== 'redlog-verify.py') text += fs.readFileSync(f, 'utf8')
    }
  }
  walk(d)
  return text
}

function expectRedactedBundle(outDir: string, manifest: Record<string, any>): void {
  expect(manifest.bundleVersion).toBe(5)
  const rows = lines(outDir, 'events.jsonl')
  const seal = rows.at(-1)!, red = rows.at(-2)!
  expect(JSON.parse(seal.data).subtype).toBe('export_sealed')
  const record = JSON.parse(red.data)
  expect(record).toMatchObject({ subtype: 'redacted', exportId: manifest.seal.exportId, policyVersion: expect.stringMatching(/^[0-9a-f]{12}$/) })
  const redactedIds = new Set(record.replacements.map((e: { event: string }) => e.event))
  expect([...redactedIds].sort()).toEqual([ids.start, ids.flag, ids.nested, ids.body, ids.logged].sort())
  expect(manifest.redacted).toEqual({ rows: 5 })
  // The text body was read and masked; nothing unreadable travels.
  expect(manifest.unredactable).toEqual([])
  // Pointers from `data`, escaped (RFC 6901); a removed member is declared null.
  expect(record.replacements).toEqual(expect.arrayContaining([
    { event: ids.nested, field: '/a~1b~0c/1', sha256: sha(`token [REDACTED:denylist] here`) },
    { event: ids.start, field: '/command', sha256: sha('[manually masked]') },
    { event: ids.body, field: '/response_body_ref', sha256: null }
  ]))
  const byId = new Map([...rows, ...lines(outDir, 'events_logged.jsonl')].map((r) => [r.id, r]))
  const body = JSON.parse(byId.get(ids.body)!.data)
  expect(body.response_body.data).toBe('HTTP/1.1 200 OK\n\nsession [REDACTED:denylist] issued')
  expect(body).not.toHaveProperty('response_body_ref')
  expect(fs.existsSync(path.join(outDir, 'http-bodies', `${sha(BODY)}.body`))).toBe(false)
  const text = bundleText(outDir)
  for (const secret of [CANARY, 'S3cretPassw0rd']) expect(text).not.toContain(secret)
  const verdict = verifyBundleDir(outDir)
  expect(verdict.category, verdict.problems.join('\n')).toBe('notAuthenticated')
  expect(verdict.redacted).toEqual({ rows: 5, policyVersion: record.policyVersion,
    line: `5 rows redacted by policy ${record.policyVersion}; their content cannot be checked against the chain` })
  expect(verdict.seal).toBe('sealed')
}

describe('redacted rows (FR-051–FR-053)', () => {
  it('an approved plan: masked as the plan counted them, and declared before the seal', () => {
    secretRows()
    const { options, plan } = planned()
    expect(plan.delivery.redacted).toBe(5)
    // The preview counts what the current policy replaces: the four rows
    // other than the manual replacement.
    expect(plan.redactionPreview?.fields).toBe(4)
    const { outDir, manifest } = exportBundle('default', options)
    expectRedactedBundle(outDir, manifest)
    // The seal's delivery record says what was written.
    expect(JSON.parse(lines(outDir, 'events.jsonl').at(-1)!.data).delivery.result.redacted).toBe(5)
  })

  it('the direct path masks the same rows', () => {
    secretRows()
    const { outDir, manifest } = exportBundle('default', { ...directScope(), outRoot: path.join(dir, 'exports') })
    expectRedactedBundle(outDir, manifest)
  })

  it('nothing replaced: no redaction row, and the seal follows the boundary', () => {
    const { outDir, manifest } = exportBundle('default', planned().options)
    expect(manifest.redacted).toEqual({ rows: 0 })
    expect(lines(outDir, 'events.jsonl').filter((r) => typeof r.data === 'string' && JSON.parse(r.data).subtype === 'redacted')).toEqual([])
    expect(verifyBundleDir(outDir).redacted).toBeUndefined()
  })

  it('a narrowed selection, still written as v4, masks the same rows and lists them as transformed', () => {
    secretRows()
    const { outDir, manifest } = exportBundle('default', planned({ format: 'bundle', subset: { kind: 'time-range', since: 0, before: Date.now() + 1000 } }).options)
    expect(manifest.bundleVersion).toBe(4)
    expect((manifest as { evidence: { transformedEventIds: string[] } }).evidence.transformedEventIds.sort())
      .toEqual([ids.start, ids.flag, ids.nested, ids.body, ids.logged].sort())
    const text = bundleText(outDir)
    for (const secret of [CANARY, 'S3cretPassw0rd']) expect(text).not.toContain(secret)
    expect(verifyBundleDir(outDir).category).toBe('notAuthenticated')
  })
})
