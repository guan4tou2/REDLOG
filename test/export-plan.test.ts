import { afterEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  ExportPlanRegistry,
  foldEvents,
  referencedAttachmentsFold,
  createExportPlan,
  normalizeExportRequest,
  type ExportCounts,
  type ExportSnapshot
} from '../src/core/export-plan'
import { capabilitiesFor } from '../src/core/export-capabilities'
import { closeDB, initDB } from '../src/core/db/index'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { buildExportPlan } from '../src/core/export-planning'
import { addExportEvent } from './helpers/export-fixtures'
import { withheldAttachments } from '../src/core/export-attachments'
import { countExportAttachments } from './helpers/export-attachment-folds'
import type { DeliverySummary } from '../src/core/delivery/deliver'

const snapshot: ExportSnapshot = { chainedMaxRowId: 12, loggedMaxRowId: 7, takenAt: 1000 }
const withheldNone = { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 }
const delivery: DeliverySummary = {
  kind: 'summary', delivered: 15, withheld: { ...withheldNone, operatorExcluded: 1, outOfScope: 2, unanswered: 1 },
  includedOutOfScope: 0, deliveredByDecision: 0, redacted: 3,
  tiers: { chained: { delivered: 15, withheld: withheldNone }, logged: { delivered: 0, withheld: withheldNone } },
  marks: { marksNotUnderstood: 0, selectorsNotUnderstood: 0, selectorsUnresolvable: 0 },
  selectedIdsSha256: 'a'.repeat(64), stubIdsSha256: 'b'.repeat(64)
}
const counts: ExportCounts = {
  examined: 19,
  included: 15,
  inScope: 15,
  outOfScope: 2,
  includedOutOfScope: 0,
  deliveredByDecision: 0,
  unanswered: 1,
  operatorExcluded: 1,
  cleared: 0,
  reclassified: 0,
  redacted: 3,
  attachmentsIncluded: 2,
  attachmentsMissing: 1,
  attachmentsUnattributed: 0,
  attachmentsExcludedByOperator: 0,
  unsupported: 0
}

describe('ExportPlan domain contract', () => {
  it('normalizes the request and rejects invalid time bounds', () => {
    expect(normalizeExportRequest({ format: 'json', scrubPii: true })).toMatchObject({
      format: 'json',
      scrubPii: true,
      subset: { kind: 'all' }
    })
    expect(() => normalizeExportRequest({
      format: 'timeline',
      subset: { kind: 'time-range', since: 20, before: 10 }
    })).toThrow(/time range/i)
  })

  it('declares what each format can do, with no scope-masking choice', () => {
    expect(capabilitiesFor('bundle')).toMatchObject({ attachments: true, snapshot: true })
    expect(capabilitiesFor('har')).toMatchObject({ attachments: false, snapshot: true })
    for (const format of ['json', 'ndjson', 'bundle', 'har', 'timeline'] as const) {
      expect(capabilitiesFor(format)).not.toHaveProperty('scopeMasking')
    }
  })

  it('does not include out-of-scope rows unless the request says so', () => {
    for (const format of ['json', 'ndjson', 'bundle', 'har', 'timeline'] as const) {
      expect(normalizeExportRequest({ format }).includeOutOfScope).toBe(false)
      expect(normalizeExportRequest({ format, includeOutOfScope: false }).includeOutOfScope).toBe(false)
      expect(normalizeExportRequest({ format, includeOutOfScope: true }).includeOutOfScope).toBe(true)
    }
  })

  it('creates a frozen plan with a deterministic evidence fingerprint', () => {
    const input = {
      projectId: 'eng-1',
      request: normalizeExportRequest({ format: 'json', scrubPii: true }),
      snapshot,
      scopeFile: null, scopeFileState: 'none',
      scopeSnapshot: { targets: ['example.test'], excludeTargets: [], personalDomains: [] },
      counts, delivery, chainHead: null,
      selectedEventIds: ['b', 'a']
    }
    const first = createExportPlan(input, { id: 'plan-a', now: 2000, ttlMs: 5000 })
    const second = createExportPlan({ ...input, selectedEventIds: ['a', 'b'] }, { id: 'plan-b', now: 2000, ttlMs: 5000 })

    expect(first.id).toBe('plan-a')
    expect(first.expiresAt).toBe(7000)
    expect(first.fingerprint).toBe(second.fingerprint)
    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.isFrozen(first.request)).toBe(true)
  })

  // FR-041: the fingerprint covers the delivery's basis. A plan worked out at
  // another chain head, or with another "include out of scope this time", is
  // another plan.
  it('gives plans that differ only in their chain head, or only in includeOutOfScope, other fingerprints', () => {
    const input = {
      projectId: 'eng-1',
      request: normalizeExportRequest({ format: 'json' }),
      snapshot,
      scopeFile: null, scopeFileState: 'none' as const,
      scopeSnapshot: { targets: ['example.test'], excludeTargets: [], personalDomains: [] },
      counts, delivery, chainHead: { id: 'row-1', hash: 'a'.repeat(64) },
      selectedEventIds: ['a']
    }
    const fingerprint = (changes: Partial<typeof input>) => createExportPlan({ ...input, ...changes }, { id: 'p', now: 2000 }).fingerprint
    expect(fingerprint({})).toBe(fingerprint({ chainHead: { id: 'row-1', hash: 'a'.repeat(64) } }))
    expect(fingerprint({ chainHead: { id: 'row-2', hash: 'a'.repeat(64) } })).not.toBe(fingerprint({}))
    expect(fingerprint({ chainHead: { id: 'row-1', hash: 'b'.repeat(64) } })).not.toBe(fingerprint({}))
    expect(fingerprint({ chainHead: null })).not.toBe(fingerprint({}))
    expect(fingerprint({ request: normalizeExportRequest({ format: 'json', includeOutOfScope: true }) })).not.toBe(fingerprint({}))
  })

  it('expires plans, binds them to a project and permits one successful claim', () => {
    let now = 2000
    const registry = new ExportPlanRegistry({ now: () => now, maxPlans: 2 })
    const plan = createExportPlan({
      projectId: 'eng-1',
      request: normalizeExportRequest({ format: 'ndjson' }),
      snapshot,
      scopeFile: null, scopeFileState: 'none',
      scopeSnapshot: { targets: [], excludeTargets: [], personalDomains: [] },
      counts, delivery, chainHead: null,
      selectedEventIds: ['a']
    }, { id: 'plan-a', now, ttlMs: 100 })

    registry.put(plan)
    expect(registry.claim('plan-a', 'other')).toMatchObject({ ok: false, error: 'project-changed' })
    expect(registry.claim('plan-a', 'eng-1')).toMatchObject({ ok: true, plan: { id: 'plan-a' } })
    expect(registry.claim('plan-a', 'eng-1')).toMatchObject({ ok: false, error: 'plan-already-used' })

    const expiring = createExportPlan({ ...plan, selectedEventIds: ['b'] }, { id: 'plan-b', now, ttlMs: 100 })
    registry.put(expiring)
    now = 2200
    expect(registry.claim('plan-b', 'eng-1')).toMatchObject({ ok: false, error: 'plan-expired' })
  })

  it('counts attachment files, missing refs and unattributed sidecars separately', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-plan-files-'))
    fs.mkdirSync(path.join(dir, 'screenshots'))
    fs.mkdirSync(path.join(dir, 'http-bodies'))
    fs.mkdirSync(path.join(dir, 'casts'))
    fs.writeFileSync(path.join(dir, 'screenshots', 'seen.png'), 'image')
    fs.writeFileSync(path.join(dir, 'screenshots', 'orphan.png'), 'image')
    fs.writeFileSync(path.join(dir, 'http-bodies', 'body-ok.body'), 'body')
    fs.writeFileSync(path.join(dir, 'casts', 'session.cast'), 'cast')
    const base = { timestamp: 1, engagementId: 'e', sessionId: 's', operatorId: 'o', hostname: '', sourceIP: null, targetId: 'example.test', hash: null, prevHash: null, signature: null, createdAt: 1 }
    const events = [
      { ...base, id: 'shot-ok', agentType: 'screenshot', data: { filename: 'seen.png' } },
      { ...base, id: 'shot-missing', agentType: 'screenshot', data: { filename: 'missing.png' } },
      { ...base, id: 'http', agentType: 'scanner', data: { request_body_ref: { sha256: 'body-ok' }, response_body_ref: { sha256: 'body-missing' } } }
    ]
    expect(countExportAttachments(dir, events)).toEqual({ included: 4, missing: 2, unattributed: 2, excludedByOperator: 0 })
    expect(foldEvents(referencedAttachmentsFold(), events)).toBe(4)
    // #222: a file the operator left out is counted as such, not as included.
    expect(countExportAttachments(dir, events, { exclude: new Set(['casts/session.cast', 'screenshots/seen.png']) }))
      .toEqual({ included: 2, missing: 2, unattributed: 1, excludedByOperator: 2 })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // Spec 077 FR-046: a recording that holds a withheld row is not counted as
  // included or unattributed, and a withheld screenshot is not counted at all.
  it('counts neither a recording that holds a withheld row nor a withheld screenshot', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-plan-withheld-'))
    fs.mkdirSync(path.join(dir, 'screenshots'))
    fs.mkdirSync(path.join(dir, 'casts'))
    fs.writeFileSync(path.join(dir, 'screenshots', 'seen.png'), 'image')
    fs.writeFileSync(path.join(dir, 'screenshots', 'marked.png'), 'image')
    fs.writeFileSync(path.join(dir, 'casts', 'held.cast'), 'cast')
    fs.writeFileSync(path.join(dir, 'casts', 'clean.cast'), 'cast')
    const base = { timestamp: 1, engagementId: 'e', sessionId: 's', operatorId: 'o', hostname: '', sourceIP: null, targetId: 'example.test', hash: null, prevHash: null, signature: null, createdAt: 1 }
    const events = [
      { ...base, id: 'shot-ok', agentType: 'screenshot', data: { filename: 'seen.png' } },
      { ...base, id: 'shot-marked', agentType: 'screenshot', data: { filename: 'marked.png' } },
      { ...base, id: 'session', agentType: 'shell', data: { subtype: 'session_end', terminalId: 't1', castPath: 'casts/held.cast' } },
      { ...base, id: 'marked', agentType: 'shell', data: { subtype: 'command_end', terminalId: 't1', command_id: 'c1' } }
    ]
    const withheld = withheldAttachments(() => events as never, { verdict: (row) => (['shot-marked', 'marked'].includes(row.id) ? 'do-not-export' : null), anyDoNotExport: true })
    expect(countExportAttachments(dir, events, { withheld }))
      .toEqual({ included: 2, missing: 0, unattributed: 1, excludedByOperator: 0 })
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('the plan asks deliver() about every selected row', () => {
  let dir = ''
  afterEach(() => { closeDB(); closeHttpBodyIndex(); fs.rmSync(dir, { recursive: true, force: true }) })

  it('withholds out-of-scope and targetless rows, and delivers the out-of-scope one only when asked', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-plan-deliver-'))
    initDB(dir)
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - in.test'].join('\n'))
    addExportEvent('events', 'row-in', 1000, { targetId: 'in.test', data: { _ingest: { target_via: 'explicit' } } })
    addExportEvent('events', 'row-out', 1001, { targetId: 'out.test', data: { _ingest: { target_via: 'explicit' } } })
    addExportEvent('events', 'row-none', 1002, { targetId: null, data: { _ingest: { target_via: 'none' } } })
    const project = { id: 'eng-1', name: 'plan', path: dir, createdAt: 1, lastOpened: 1 } as never

    const closed = buildExportPlan(project, { format: 'json' })
    expect(closed.counts).toMatchObject({ examined: 3, inScope: 1, outOfScope: 1, includedOutOfScope: 0, unanswered: 1, included: 1 })
    expect([...closed.selectedEventIds]).toEqual(['row-in'])

    const open = buildExportPlan(project, { format: 'json', includeOutOfScope: true })
    expect(open.counts).toMatchObject({ examined: 3, inScope: 1, outOfScope: 1, includedOutOfScope: 1, unanswered: 1, included: 2 })
    expect([...open.selectedEventIds]).toEqual(['row-in', 'row-out'])
  })

  // D39: a scope entry covers every port on its host. With 127.0.0.1 in scope a
  // forwarded port and an unrelated local service are both delivered, and the
  // plan says how many of its in-scope rows are this machine's own.
  it('counts the in-scope rows on a local address, and leaves the count out when there are none', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-plan-local-'))
    initDB(dir)
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - in.test', '    - 127.0.0.1'].join('\n'))
    addExportEvent('events', 'row-in', 1000, { targetId: 'in.test', data: { _ingest: { target_via: 'explicit' } } })
    addExportEvent('events', 'row-forward', 1001, { targetId: '127.0.0.1', data: { _ingest: { target_via: 'explicit' } } })
    addExportEvent('events', 'row-other', 1002, { targetId: 'localhost', data: { _ingest: { target_via: 'explicit' } } })
    const project = { id: 'eng-1', name: 'plan', path: dir, createdAt: 1, lastOpened: 1 } as never

    const listed = buildExportPlan(project, { format: 'json' })
    expect(listed.counts).toMatchObject({ examined: 3, included: 3, inScope: 3, localInScope: 2 })

    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', '    - in.test'].join('\n'))
    const unlisted = buildExportPlan(project, { format: 'json' })
    expect(unlisted.counts.inScope).toBe(1)
    expect('localInScope' in unlisted.counts).toBe(false)
  })
})
