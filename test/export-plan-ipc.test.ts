import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))

import { initDB, closeDB, getDB } from '../src/core/db/index'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import type { IpcContext } from '../src/main/ipc/types'
import type { ProjectMeta } from '../src/core/project-manager'
import { ExportPlanRegistry } from '../src/core/export-plan'
import { addExportEvent, addExportAttachment } from './helpers/export-fixtures'
import { idListSha256 } from '../src/core/delivery/record'
import { loadConfig } from '../src/core/config'
import { observeEffectiveScope } from '../src/core/scope-version'

// `deliver` reads a row's target from the stamp ingest leaves on it, and asks
// about a row of a project with no scope. These rows carry the stamp, and the
// project's scope (written in beforeEach) covers the targets they name.
const addEvent: typeof addExportEvent = (table, id, timestamp, options = {}) => addExportEvent(table, id, timestamp, {
  ...options,
  data: { _ingest: { target_via: 'explicit' }, ...(options.data ?? {}) }
})

type Handler = (_event: unknown, input?: never) => unknown

describe('export plan IPC contract', () => {
  let dir: string
  let active: ProjectMeta | null
  let handlers: Map<string, Handler>
  let now: number
  /** The scope version the open wrote (Spec 077 FR-115): a chained system row,
   *  so every export below carries it. */
  let version: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-plan-ipc-'))
    initDB(dir)
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:',
      '    - example.test', '    - other.test', '    - a.test', '    - b.test'].join('\n'))
    active = { id: 'eng-1', name: 'Test', path: dir, createdAt: 1, lastOpened: 1 }
    handlers = new Map()
    now = Date.now()
    const ipcMain = { handle: (name: string, fn: Handler) => { handlers.set(name, fn) } }
    const ctx = {
      getActiveProject: () => active,
      getMainWindow: () => null,
      getOverlayWindow: () => null,
      getCurrentEngagementId: () => active?.id ?? null,
      getCurrentOperatorId: () => null,
      send: () => undefined,
      triggerBookmark: () => undefined,
      addHudMarker: () => ({ ok: false })
    } as unknown as IpcContext
    registerDataExportIpc(ipcMain as never, ctx, { planRegistry: new ExportPlanRegistry({ now: () => now }) })
    // What opening the project does first (main/index.ts startProject).
    version = observeEffectiveScope(loadConfig(dir), { engagementId: 'eng-1', operatorId: 'op-1' }).id
  })

  afterEach(() => {
    closeDB()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('returns an explicit failure when no project is active', async () => {
    active = null
    expect(await handlers.get('data:resolveExportPlan')?.({}, { format: 'json' } as never)).toEqual({
      ok: false,
      error: 'no-active-project'
    })
  })

  it.each([[], new Map(), new Date(0)])('rejects a malformed selection filter instead of widening it to all events: %s', async filter => {
    addEvent('events', 'must-not-widen', 1000)
    const result = await handlers.get('data:resolveExportPlan')?.({}, { format: 'json', subset: { kind: 'selection', projection: 'events', filter } } as never)
    expect(result).toMatchObject({ ok: false })
  })

  it.each([[], null, new Map()])('rejects malformed HTTP predicates: %s', async http => {
    const result = await handlers.get('data:resolveExportPlan')?.({}, { format: 'har', subset: { kind: 'selection', projection: 'http', filter: {}, http } } as never)
    expect(result).toMatchObject({ ok: false })
  })

  // P1-1a. `export-capabilities.ts` declares piiScrubbing per format, but until
  // now nothing asserted that the declaration is enforced: the plan resolver
  // could have accepted the flag for bundle/HAR and exported unscubbed bytes
  // under a manifest that says nothing about it. The refusal is the contract,
  // so it is what gets tested — not whether scrubbing "works" on a format that
  // has no scrubbing.
  it.each(['bundle'])('refuses operator-PII scrubbing on %s rather than exporting unscubbed', async format => {
    const result = await handlers.get('data:resolveExportPlan')?.({}, { format, scrubPii: true } as never)
    expect(result).toEqual({ ok: false, error: `unsupported-policy: ${format} cannot scrub operator PII` })
  })

  it.each(['json', 'ndjson', 'timeline', 'har'])('accepts operator-PII scrubbing on %s', async format => {
    const result = await handlers.get('data:resolveExportPlan')?.({}, { format, scrubPii: true } as never)
    expect(result).toMatchObject({ ok: true })
  })

  it.each(['json', 'ndjson', 'timeline'])('exports every matching row beyond the first page, frozen at preview, as %s', async format => {
    const wanted = Array.from({ length: 1005 }, (_, n) => `selected-${n}`)
    getDB().transaction(() => {
      for (let n = 0; n < wanted.length; n++) {
        addEvent('events', wanted[n], 1000 + n, { targetId: 'example.test', data: { command: 'selected' } })
        addEvent('events', `other-${n}`, 1000 + n, { targetId: 'other.test', data: { command: 'other' } })
      }
    })()
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format, subset: { kind: 'selection', projection: 'events', filter: { targetId: 'EXAMPLE.TEST', agentType: 'shell', since: 1000, before: 2004 } } } as never) as { ok: true; plan: { id: string; counts: { included: number } } }
    expect(resolved.ok).toBe(true)
    expect(resolved.plan.counts.included).toBe(1005)
    addEvent('events', 'backdated-after-preview', 1500)
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: true; artifactPath: string }
    expect(executed.ok).toBe(true)
    const content = fs.readFileSync(executed.artifactPath, 'utf8')
    const rows = format === 'ndjson' ? content.trim().split('\n').slice(0, -1).map(line => JSON.parse(line)) : JSON.parse(content).events
    expect(rows.map((e: { id: string }) => e.id).sort()).toEqual(wanted.sort())
  })

  it.each(['json', 'ndjson', 'timeline'])('masks secrets and respects the operator-PII toggle in actual %s bytes', async format => {
    const secret = 'TOKEN_not_automatically_sanitized'
    const sensitive = `${os.homedir()}/evidence ${os.hostname()} Authorization: ${secret} Cookie: session=private query=private`
    addEvent('events', 'sensitive-event', 1000, { data: { command: sensitive, stdout: sensitive } })
    for (const scrubPii of [false, true]) {
      const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format, scrubPii } as never) as { ok: boolean; plan: { id: string } }
      expect(resolved.ok).toBe(true)
      const result = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: boolean; artifactPath: string }
      expect(result.ok).toBe(true)
      const content = fs.readFileSync(result.artifactPath, 'utf8')
      expect(content).not.toContain(secret)
      expect(content).toContain('[REDACTED:header]')
      if (scrubPii) {
        expect(content).not.toContain(os.homedir())
        expect(content).not.toContain(os.hostname())
        expect(content).toContain('[REDACTED:pii]')
      } else expect(content).toContain(os.hostname())
    }
  })

  it('exports selected HTTP exchanges with late responses and the latest response update, frozen at preview', async () => {
    const authValue = ['har', 'auth', 'canary'].join('-')
    const addFlow = (id: string, method: string, status: number, ts: number): void => {
      addEvent('events_logged', `${id}-req`, ts, { agentType: 'scanner', subtype: 'http_request_start', data: { flow_id: id, method, host: 'example.test', url: `http://example.test/needle/${id}`, ...(id === 'selected-flow' ? { request_headers: { Authorization: authValue } } : {}) } })
      addEvent('events_logged', `${id}-res`, ts + 500, { agentType: 'scanner', subtype: 'http_response', data: { flow_id: id, status, host: 'example.test', content_type: 'text/plain' } })
    }
    addFlow('selected-flow', 'GET', 500, 1000)
    addEvent('events_logged', 'selected-flow-update', 1600, { agentType: 'scanner', subtype: 'http_response', data: { flow_id: 'selected-flow', status: 201 } })
    addFlow('other-method', 'POST', 201, 1001)
    addFlow('other-status', 'GET', 404, 1002)
    addEvent('events_logged', 'response-only', 1003, { agentType: 'scanner', subtype: 'http_response', data: { flow_id: 'response-only', method: 'GET', status: 202, host: 'example.test', url: 'http://example.test/needle/orphan' } })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'har', subset: { kind: 'selection', projection: 'http', filter: { since: 1000, before: 1010 }, http: { method: 'GET', statusPrefix: '2', host: 'EXAMPLE.TEST', text: 'needle' } } } as never) as { ok: true; plan: { id: string; counts: { included: number; exchanges: number } } }
    expect(resolved.ok).toBe(true)
    expect(resolved.plan.counts).toMatchObject({ included: 4, exchanges: 2, redacted: 1 })
    addEvent('events_logged', 'future-update', 1700, { agentType: 'scanner', subtype: 'http_response', data: { flow_id: 'selected-flow', status: 503 } })
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: true; artifactPath: string }
    expect(executed.ok).toBe(true)
    const bytes = fs.readFileSync(executed.artifactPath, 'utf8')
    expect(bytes).not.toContain(authValue)
    const { log } = JSON.parse(bytes)
    expect(log._redlog.delivery.redacted).toBe(1)
    const entries = log.entries
    expect(entries).toHaveLength(2)
    expect(entries.find((e: any) => e._redlog.flowId === 'selected-flow')).toMatchObject({ response: { status: 201 }, _redlog: { responseEventId: 'selected-flow-update', incomplete: false } })
    expect(entries.find((e: any) => e._redlog.flowId === 'response-only')).toMatchObject({ response: { status: 202 }, _redlog: { requestEventId: null, incomplete: true } })
  })

  it('matches the HAR field preview to the emitted projection, including derived query values', async () => {
    const secret = 'generated-har-test-value'
    const flow_id = 'projected'
    const row = { agentType: 'scanner', targetId: 'example.test' }
    addEvent('events_logged', 'har-req', 1000, { ...row, subtype: 'http_request_start', data: {
      flow_id, method: 'GET', url: `https://example.test/?api_key=${secret}`,
      request_headers: { Authorization: secret },
      request_body_preview: `password=${secret}`,
      notes: `password=${secret}`
    } })
    addEvent('events_logged', 'har-older', 1001, { ...row, subtype: 'http_response', data: {
      flow_id, status: 200, response_headers: { 'Set-Cookie': secret }
    } })
    addEvent('events_logged', 'har-latest', 1002, { ...row, subtype: 'http_response', data: {
      flow_id, status: 200, response_body: { data: 'record ' + os.homedir(), encoding: 'text' }
    } })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'har', scrubPii: true } as never)
    expect(resolved.ok).toBe(true)
    const preview = resolved.plan.redactionPreview
    expect(preview.fields).toBe(4)
    expect(preview.entries.map((row: { field: string }) => row.field).sort()).toEqual(
      ['parameters', 'requestHeaders', 'responseBody', 'url']
    )
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never)
    expect(executed.ok).toBe(true)
    const bytes = fs.readFileSync(executed.artifactPath, 'utf8')
    expect(bytes).not.toContain(secret)
    expect(bytes).not.toContain(os.homedir())
    expect(JSON.parse(bytes).log._redlog.redactedFields).toBe(preview.fields)
  })

  it('counts masked fields once, caps the preview and sends only safe labels and rules', async () => {
    const canary = ['preview', 'private', 'key'].join('-')
    const value = ['preview', 'private', 'value'].join('-')
    const fields = Object.fromEntries(Array.from({ length: 101 }, (_, index) => [
      canary + index, 'password=' + value
    ]))
    addEvent('events', 'preview-shell', 1000, { data: {
      command: `password=${value}\nAuthorization: bearer ${value}`,
      ...fields
    } })
    addEvent('events', 'preview-mark', 1001, { agentType: 'marker', subtype: 'insight', data: {
      bookmark: { context: { lastCommand: 'password=' + value } }
    } })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'json' } as never)
    expect(resolved.ok).toBe(true)
    const preview = resolved.plan.redactionPreview
    expect(preview.fields).toBe(103)
    expect(preview.entries).toHaveLength(100)
    expect(preview.entries).toContainEqual({ at: 1001, source: 'mark', field: 'previousCommand', rules: ['named'] })
    expect(preview.entries).toContainEqual({ at: 1000, source: 'terminal', field: 'command', rules: ['named', 'header'] })
    expect(preview.entries.every((entry: { field: string }) => ['previousCommand', 'command', 'other'].includes(entry.field))).toBe(true)
    const ipc = JSON.stringify(preview)
    for (const text of [canary, value, 'preview-shell', 'preview-mark', '/bookmark/context/lastCommand']) expect(ipc).not.toContain(text)
  })

  it('executes JSON from the approved snapshot and reports matching identity/counts', async () => {
    addEvent('events', 'before-a', 1000)
    addEvent('events_logged', 'before-b', 1001)
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'json' } as never) as {
      ok: true
      plan: { id: string; fingerprint: string; counts: { included: number } }
    }
    expect(resolved.ok).toBe(true)
    expect(resolved.plan.counts.included).toBe(3)

    addEvent('events', 'after-preview', 2000)
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as {
      ok: true
      artifactPath: string
      planId: string
      fingerprint: string
      counts: { included: number }
    }
    expect(executed).toMatchObject({
      ok: true,
      planId: resolved.plan.id,
      fingerprint: resolved.plan.fingerprint,
      counts: { included: 3 }
    })
    const artifact = JSON.parse(fs.readFileSync(executed.artifactPath, 'utf8')) as { events: Array<{ id: string }> }
    expect(artifact.events.map((event) => event.id).sort()).toEqual(['before-a', 'before-b', version].sort())
    const manifest = JSON.parse(fs.readFileSync(`${executed.artifactPath}.manifest.json`, 'utf8')) as {
      exportPlan: { id: string; fingerprint: string; snapshot: unknown }
      actualCounts: { included: number }
    }
    expect(manifest).toMatchObject({
      exportPlan: { id: resolved.plan.id, fingerprint: resolved.plan.fingerprint },
      actualCounts: { included: 3 }
    })
    expect(await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never)).toMatchObject({
      ok: false,
      error: 'plan-already-used'
    })
  })

  it('keeps selected IDs and integrity digests in the main process', async () => {
    addEvent('events', 'private-plan-id', 1000)
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'json' } as never) as {
      ok: true; plan: Record<string, unknown>
    }
    expect(resolved.ok).toBe(true)
    expect(resolved.plan).not.toHaveProperty('selectedEventIds')
    expect(resolved.plan).not.toHaveProperty('selectedEvidenceDigest')
    expect(resolved.plan).not.toHaveProperty('policyFingerprint')
    expect(JSON.stringify(resolved.plan)).not.toContain('private-plan-id')
  })

  // Spec 077 T014 (FR-045): a format with no chain says how many rows it did not carry.
  async function exportedDelivery(format: string): Promise<{ delivery: Record<string, any>; events: Array<{ id: string }> }> {
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format } as never) as { ok: true; plan: { id: string } }
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: true; artifactPath: string }
    expect(executed.ok).toBe(true)
    const content = fs.readFileSync(executed.artifactPath, 'utf8')
    if (format === 'har') return { delivery: JSON.parse(content).log._redlog.delivery, events: [] }
    if (format !== 'ndjson') { const doc = JSON.parse(content); return { delivery: doc.delivery, events: doc.events } }
    const lines = content.trim().split('\n').map(line => JSON.parse(line))
    expect(Object.keys(lines.at(-1)), 'the last line is the summary').toEqual(['_delivery'])
    return { delivery: lines.at(-1)._delivery, events: lines.slice(0, -1) }
  }
  it.each(['json', 'ndjson', 'timeline'])('%s carries the delivery summary of what it left out', async format => {
    addEvent('events', 'row-in', 1000, { targetId: 'example.test' })
    addEvent('events', 'row-out', 1001, { targetId: 'out.test' })
    addEvent('events', 'row-none', 1002, { targetId: null, data: { _ingest: { target_via: 'none' } } })
    const { delivery, events } = await exportedDelivery(format)
    expect(events.map(e => e.id).sort()).toEqual(['row-in', version].sort())
    expect(delivery).not.toHaveProperty('kind')
    expect(delivery.selection).toBe('filtered')
    expect(delivery).toMatchObject({ delivered: 2, withheld: { operatorExcluded: 0, outOfScope: 1, unanswered: 1, cleared: 0 }, selectedIdsSha256: idListSha256(['row-in', version]) })
  })
  it.each(['json', 'ndjson', 'timeline'])('%s carries the summary with zero counts when nothing is withheld', async format => {
    addEvent('events', 'only', 1000, { targetId: 'example.test' })
    const { delivery } = await exportedDelivery(format)
    expect(delivery).toMatchObject({ selection: 'all', delivered: 2, withheld: { operatorExcluded: 0, outOfScope: 0, unanswered: 0, cleared: 0 }, redacted: 0 })
  })

  it.each([
    ['example.test', 'all', 0],
    ['out.test', 'filtered', 1]
  ])('carries HAR selection status and logged-tier omissions for %s', async (host, selection, withheld) => {
    addEvent('events_logged', 'request', 1000, {
      agentType: 'scanner', subtype: 'http_request_start', targetId: host,
      data: { flow_id: 'f1', method: 'GET', url: `https://${host}/` }
    })
    const { delivery } = await exportedDelivery('har')
    expect(delivery).not.toHaveProperty('kind')
    expect(delivery).toMatchObject({ selection, withheld: { outOfScope: withheld } })
  })

  it('executes NDJSON from the approved snapshot', async () => {
    addEvent('events', 'ndjson-before', 1000)
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'ndjson' } as never) as { ok: true; plan: { id: string } }
    addEvent('events_logged', 'ndjson-after', 2000)
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: true; artifactPath: string }
    const content = fs.readFileSync(executed.artifactPath, 'utf8')
    expect(content).toContain('ndjson-before')
    expect(content).not.toContain('ndjson-after')
  })

  it('does not execute an approved plan after the active project changes', async () => {
    addEvent('events', 'before-a', 1000)
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'ndjson' } as never) as { ok: true; plan: { id: string } }
    active = { ...active!, id: 'eng-2' }
    expect(await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never)).toMatchObject({
      ok: false,
      error: 'project-changed'
    })
  })

  it('refuses a bundle when an included attachment changes without changing its byte count', async () => {
    addEvent('events', 'attachment-owner', 1000)
    const file = addExportAttachment(dir, 'casts/frozen.cast', 'before')
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle' } as never) as { ok: true; plan: { id: string } }
    fs.writeFileSync(file, 'change')
    expect(await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never)).toMatchObject({ ok: false, error: 'source-unavailable', check: 'attachment-content' })
  })

  it('returns plan-expired and writes no artifact after the approval lifetime', async () => {
    addEvent('events', 'expiring', 1000)
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'json' } as never) as {
      ok: true; plan: { id: string; expiresAt: number }
    }
    now = resolved.plan.expiresAt + 1
    expect(await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never)).toMatchObject({
      ok: false,
      error: 'plan-expired'
    })
    expect(fs.existsSync(path.join(dir, 'exports'))).toBe(false)
  })

  it('rejects execution when approved evidence disappears', async () => {
    addEvent('events', 'will-disappear', 1000)
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'json' } as never) as { ok: true; plan: { id: string } }
    // Simulate retention/corruption below the normal append-only guard; the
    // exporter must still refuse to claim the previewed artifact was written.
    getDB().exec('DROP TRIGGER no_delete_events')
    getDB().prepare('DELETE FROM events WHERE id = ?').run('will-disappear')
    expect(await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never)).toMatchObject({
      ok: false,
      error: 'source-unavailable',
      check: 'event-count'
    })
    expect(fs.existsSync(path.join(dir, 'exports'))).toBe(false)
  })

  it('rejects a requested protection that the selected format cannot apply', async () => {
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, {
      format: 'bundle',
      scrubPii: true
    } as never)
    expect(resolved).toMatchObject({ ok: false, error: expect.stringContaining('unsupported-policy') })
  })

  it('writes bundle rows and manifest from the approved plan selection', async () => {
    addEvent('events', 'bundle-before', 1000)
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle' } as never) as {
      ok: true; plan: { id: string; fingerprint: string }
    }
    addEvent('events_logged', 'bundle-after', 2000)
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as {
      ok: true; artifactPath: string
    }
    expect(executed.ok).toBe(true)
    const chained = fs.readFileSync(path.join(executed.artifactPath, 'events.jsonl'), 'utf8')
    const logged = fs.readFileSync(path.join(executed.artifactPath, 'events_logged.jsonl'), 'utf8')
    expect(chained).toContain('bundle-before')
    expect(logged).not.toContain('bundle-after')
    const manifest = JSON.parse(fs.readFileSync(path.join(executed.artifactPath, 'manifest.json'), 'utf8')) as {
      exportPlan: { id: string; fingerprint: string }
    }
    expect(manifest.exportPlan).toMatchObject({ id: resolved.plan.id, fingerprint: resolved.plan.fingerprint })
  })

  it.each([true, false])('leaves an out-of-scope screenshot out of the bundle unless includeOutOfScope is %s', async includeOutOfScope => {
    addExportAttachment(dir, 'screenshots/local.jpg')
    addEvent('events', 'local-screenshot', 1000, {
      agentType: 'screenshot', targetId: '127.0.0.1', data: { filename: 'local.jpg' }
    })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle', includeOutOfScope } as never) as {
      ok: true; plan: { id: string; counts: unknown; attachments: unknown[] }
    }
    expect(resolved.ok).toBe(true)
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as {
      ok: true; artifactPath: string; counts: unknown
    }
    expect(executed).toMatchObject({
      ok: true,
      // The scope version row is delivered either way.
      counts: { included: includeOutOfScope ? 2 : 1, outOfScope: 1, includedOutOfScope: includeOutOfScope ? 1 : 0, unanswered: 0 }
    })
    expect(resolved.plan.counts).toEqual(executed.counts)
    // By row id, not by substring: the seal's delivery record names the chain
    // head, which is this row, whether or not the row is in the bundle.
    // A v5 bundle keeps the withheld row's chain position as a stub (Spec 077 FR-042).
    const lines = fs.readFileSync(path.join(executed.artifactPath, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    const row = lines.find((l) => l.id === 'local-screenshot')
    expect(row && 'data' in row).toBe(includeOutOfScope)
    if (!includeOutOfScope) expect(row).toMatchObject({ withheld: 'out-of-scope' })
    // The bundle writer still decides the file (slice D3 rewrites it): it does not carry this one in either case.
    expect(fs.existsSync(path.join(executed.artifactPath, 'screenshots', 'local.jpg'))).toBe(false)
  })

  // #222: a session that moved between two targets. Exporting only target A
  // does not make its recording A-only, so the preview says the cast spans
  // both, and the operator can leave it out of this delivery.
  it('lists a cross-target cast, and leaves it out of the bundle when the operator does', async () => {
    addExportAttachment(dir, 'casts/term-1.cast', 'A and B typed here')
    addExportAttachment(dir, 'casts/term-2.cast', 'A only')
    addEvent('events', 'on-a', 1000, { targetId: 'a.test', data: { terminalId: 't1', io: { stream: 'cast', ref: path.join(dir, 'casts', 'term-1.cast'), off: 0, len: 3 } } })
    addEvent('events', 'on-b', 1001, { targetId: 'b.test', data: { terminalId: 't1', io: { stream: 'cast', ref: path.join(dir, 'casts', 'term-1.cast'), off: 3, len: 3 } } })
    addEvent('events', 'only-a', 1002, { targetId: 'a.test', data: { terminalId: 't2', io: { stream: 'cast', ref: path.join(dir, 'casts', 'term-2.cast'), off: 0, len: 3 } } })

    type Plan = { id: string; fingerprint: string; request: { excludeAttachments: string[] }; counts: { attachmentsIncluded: number; attachmentsExcludedByOperator: number }; attachments: Array<{ id: string; targets: string[]; attribution: string; status: string }> }
    const first = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle' } as never) as { ok: true; plan: Plan }
    const cast = first.plan.attachments.find((a) => a.id === 'casts/term-1.cast')
    expect(cast).toMatchObject({ targets: ['a.test', 'b.test'], attribution: 'cross-target', status: 'included' })

    const second = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle', excludeAttachments: ['casts/term-1.cast'] } as never) as { ok: true; plan: Plan }
    expect(second.plan.fingerprint).not.toBe(first.plan.fingerprint)
    expect(second.plan.counts.attachmentsExcludedByOperator).toBe(1)
    expect(second.plan.counts.attachmentsIncluded).toBe(first.plan.counts.attachmentsIncluded - 1)
    expect(second.plan.attachments.find((a) => a.id === 'casts/term-1.cast')?.status).toBe('excluded-by-operator')

    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: second.plan.id } as never) as { ok: true; artifactPath: string }
    expect(executed.ok).toBe(true)
    expect(fs.existsSync(path.join(executed.artifactPath, 'casts', 'term-1.cast'))).toBe(false)
    expect(fs.existsSync(path.join(executed.artifactPath, 'casts', 'term-2.cast'))).toBe(true)
    // The original recording is never trimmed or deleted.
    expect(fs.readFileSync(path.join(dir, 'casts', 'term-1.cast'), 'utf8')).toBe('A and B typed here')
    const manifest = JSON.parse(fs.readFileSync(path.join(executed.artifactPath, 'manifest.json'), 'utf8')) as {
      attachments: { excludedByOperator: string[]; casts: Array<{ path: string; targets: string[]; attribution: string }> }
      files: Array<{ path: string }>
    }
    expect(manifest.attachments.excludedByOperator).toEqual(['casts/term-1.cast'])
    expect(manifest.attachments.casts).toEqual([{ path: 'casts/term-2.cast', targets: ['a.test'], attribution: 'target' }])
    expect(manifest.files.map((f) => f.path)).not.toContain('casts/term-1.cast')
  })

  // A live terminal keeps appending to its cast. Hashing the whole file made the
  // digest stale the moment the terminal printed, so the export was refused
  // ("source-unavailable") for as long as anything was running.
  it('preserves approved cast bytes including operator identifiers when the format cannot scrub PII', async () => {
    const name = 'casts/identity.cast'
    const cast = JSON.stringify({ version: 2, env: { HOME: os.homedir(), USER: os.userInfo().username } }) + '\n'
      + JSON.stringify([0.1, 'o', `${os.homedir()} ${os.hostname()} ${os.userInfo().username} ${'中文'.repeat(20000)}\r\n`]) + '\n'
    const source = addExportAttachment(dir, name, cast)
    addEvent('events', 'identity-command', 1000, {
      data: { terminalId: 'identity', io: { stream: 'cast', ref: source, off: 0, len: Buffer.byteLength(cast) } }
    })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle', scrubPii: false } as never) as {
      ok: true; plan: { id: string; capabilities: { piiScrubbing: boolean } }
    }
    expect(resolved.ok).toBe(true)
    expect(resolved.plan.capabilities.piiScrubbing).toBe(false)
    fs.appendFileSync(source, '[0.2,"o","after preview"]\n')
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as {
      ok: true; artifactPath: string
    }
    expect(executed.ok).toBe(true)
    expect(fs.readFileSync(path.join(executed.artifactPath, name))).toEqual(Buffer.from(cast))
    expect(fs.readFileSync(source, 'utf8')).toContain('after preview')
  })

  it('exports a cast that grew after the preview, with exactly the part that was previewed', async () => {
    const castFile = path.join(dir, 'casts', 'live.cast')
    addExportAttachment(dir, 'casts/live.cast', '{"version":2}\n[0.1,"o","one"]\n[0.2,"o","tw')
    addEvent('events', 'live', 1000, { targetId: 'a.test', data: { terminalId: 't9', io: { stream: 'cast', ref: castFile, off: 0, len: 3 } } })
    type Plan = { id: string; attachments: Array<{ id: string; bytes: number; frozenBytes?: number }> }
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle' } as never) as { ok: true; plan: Plan }
    // Frozen at the last complete line, not at the half-written one.
    const row = resolved.plan.attachments.find((a) => a.id === 'casts/live.cast')
    expect(row).toMatchObject({ bytes: 30, frozenBytes: 30 })

    fs.appendFileSync(castFile, 'o"]\n[0.3,"o","three"]\n')    // the terminal went on
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: true; artifactPath: string }
    expect(executed.ok).toBe(true)
    expect(fs.readFileSync(path.join(executed.artifactPath, 'casts', 'live.cast'), 'utf8')).toBe('{"version":2}\n[0.1,"o","one"]\n')
    // The recording itself is untouched.
    expect(fs.readFileSync(castFile, 'utf8')).toContain('three')
  })

  it('still refuses when the previewed part of a cast was rewritten', async () => {
    const castFile = path.join(dir, 'casts', 'live.cast')
    addExportAttachment(dir, 'casts/live.cast', '{"version":2}\n[0.1,"o","one"]\n')
    addEvent('events', 'live', 1000, { targetId: 'a.test', data: { terminalId: 't9', io: { stream: 'cast', ref: castFile, off: 0, len: 3 } } })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle' } as never) as { ok: true; plan: { id: string } }
    fs.writeFileSync(castFile, '{"version":2}\n[0.1,"o","ONE"]\n[0.2,"o","more"]\n')
    expect(await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never)).toMatchObject({ ok: false, error: 'source-unavailable' })
  })

  it('refuses when the cast was cut shorter than what was previewed', async () => {
    const castFile = path.join(dir, 'casts', 'live.cast')
    addExportAttachment(dir, 'casts/live.cast', '{"version":2}\n[0.1,"o","one"]\n')
    addEvent('events', 'live', 1000, { targetId: 'a.test', data: { terminalId: 't9', io: { stream: 'cast', ref: castFile, off: 0, len: 3 } } })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle' } as never) as { ok: true; plan: { id: string } }
    fs.writeFileSync(castFile, '{"version":2}\n')
    expect(await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never)).toMatchObject({ ok: false, error: 'source-unavailable', check: 'attachment-content' })
  })

  it('carries an operator-added artifact with its event, and leaves it out when the operator does (#221)', async () => {
    addExportAttachment(dir, 'artifacts/abc-report.xml', '<nmaprun/>')
    addExportAttachment(dir, 'artifacts/def-stray.txt', 'no event added this')
    addEvent('events', 'art', 1000, { agentType: 'file_transfer', subtype: 'artifact_added', data: { stored: 'artifacts/abc-report.xml', sha256: 'x' } })

    type Plan = { id: string; attachments: Array<{ id: string; kind: string; status: string }> }
    const first = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle' } as never) as { ok: true; plan: Plan }
    expect(first.plan.attachments.filter((a) => a.kind === 'artifact')).toEqual([
      expect.objectContaining({ id: 'artifacts/abc-report.xml', status: 'included' })
    ])
    const kept = await handlers.get('data:executeExportPlan')?.({}, { planId: first.plan.id } as never) as { ok: true; artifactPath: string }
    expect(fs.readFileSync(path.join(kept.artifactPath, 'artifacts', 'abc-report.xml'), 'utf8')).toBe('<nmaprun/>')
    expect(fs.existsSync(path.join(kept.artifactPath, 'artifacts', 'def-stray.txt'))).toBe(false)
    const manifest = JSON.parse(fs.readFileSync(path.join(kept.artifactPath, 'manifest.json'), 'utf8')) as { attachments: { artifacts: number }; files: Array<{ path: string }> }
    expect(manifest.attachments.artifacts).toBe(1)
    expect(manifest.files.map((f) => f.path)).toContain('artifacts/abc-report.xml')

    const second = await handlers.get('data:resolveExportPlan')?.({}, { format: 'bundle', excludeAttachments: ['artifacts/abc-report.xml'] } as never) as { ok: true; plan: Plan }
    const dropped = await handlers.get('data:executeExportPlan')?.({}, { planId: second.plan.id } as never) as { ok: true; artifactPath: string }
    expect(dropped.ok).toBe(true)
    expect(fs.existsSync(path.join(dropped.artifactPath, 'artifacts', 'abc-report.xml'))).toBe(false)
  })

  it('uses the approved raw out-of-scope policy in both bundle preview and execution', async () => {
    fs.writeFileSync(path.join(dir, 'config.yaml'), [
      'engagement:',
      '  id: eng-1',
      'scope:',
      '  targets:',
      '    - allowed.test',
      '  excludeTargets: []',
      '  personalDomains: []'
    ].join('\n'))
    addEvent('events', 'outside', 1000, {
      targetId: 'outside.test',
      data: { command: 'curl https://outside.test/private' }
    })

    const resolved = await handlers.get('data:resolveExportPlan')?.({}, {
      format: 'bundle', includeOutOfScope: true
    } as never) as { ok: true; plan: { id: string; counts: { outOfScope: number; includedOutOfScope: number } } }
    expect(resolved.plan.counts).toMatchObject({ outOfScope: 1, includedOutOfScope: 1 })

    const executed = await handlers.get('data:executeExportPlan')?.({}, {
      planId: resolved.plan.id
    } as never) as { ok: true; artifactPath: string }
    // The approved row, then the export's seal (bundle version 4). The config
    // rewritten above is a new scope version, written before the plan; the
    // scope version rows are left aside here.
    const [row, seal] = fs.readFileSync(path.join(executed.artifactPath, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { data: string })
      .filter((l) => JSON.parse(l.data).subtype !== 'config_changed')
    expect(JSON.parse(row.data).command).toBe('curl https://outside.test/private')
    expect(JSON.parse(seal.data).subtype).toBe('export_sealed')
  })

  it('keeps HAR inside the approved target, time and snapshot bounds', async () => {
    addEvent('events_logged', 'req-before', 1000, { agentType: 'scanner', subtype: 'http_request_start', data: { flow_id: 'f1', method: 'GET', url: 'https://example.test/a' } })
    addEvent('events_logged', 'res-before', 1100, { agentType: 'scanner', subtype: 'http_response', data: { flow_id: 'f1', status: 200 } })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, {
      format: 'har', subset: { kind: 'time-range', since: 900, before: 1500, targetId: 'example.test' }
    } as never) as { ok: true; plan: { id: string } }
    addEvent('events_logged', 'req-after', 1200, { agentType: 'scanner', subtype: 'http_request_start', data: { flow_id: 'f2', method: 'GET', url: 'https://example.test/b' } })
    addEvent('events_logged', 'res-after', 1300, { agentType: 'scanner', subtype: 'http_response', data: { flow_id: 'f2', status: 201 } })

    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: true; artifactPath: string }
    const har = JSON.parse(fs.readFileSync(executed.artifactPath, 'utf8')) as { log: { entries: Array<{ request: { url: string } }> } }
    expect(har.log.entries.map((entry) => entry.request.url)).toEqual(['https://example.test/a'])
  })

  it('streams approved markers and corrections once and does not add unapproved later corrections', async () => {
    addEvent('events', 'marker', 1000, { agentType: 'marker', data: { title: 'original' } })
    // An amendment is stored with `_causes: [markerId]` (`marker-amend.ts`), and delivery follows that link (spec S45).
    addEvent('events', 'inside-correction', 1100, { agentType: 'marker', subtype: 'amended', data: { markerId: 'marker', _causes: ['marker'], title: 'corrected' } })
    addEvent('events', 'outside-correction', 2000, { agentType: 'marker', subtype: 'amended', data: { markerId: 'marker', _causes: ['marker'], title: 'outside approval' } })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'timeline', subset: { kind: 'time-range', since: 900, before: 1500 } } as never) as { ok: boolean; plan: { id: string } }
    expect(resolved.ok).toBe(true)
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: boolean; artifactPath: string }
    expect(executed.ok).toBe(true)
    const document = JSON.parse(fs.readFileSync(executed.artifactPath, 'utf8'))
    expect(document.events.map((e: { id: string }) => e.id).sort()).toEqual(['inside-correction', 'marker'])
    expect(document.amendments).toEqual([])
    expect(fs.readFileSync(executed.artifactPath, 'utf8')).not.toContain('outside approval')
  })

  it('keeps Timeline slice inside the approved time and snapshot bounds', async () => {
    addEvent('events', 'timeline-before', 1000)
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, {
      format: 'timeline', subset: { kind: 'time-range', since: 900, before: 1500 }
    } as never) as { ok: true; plan: { id: string } }
    addEvent('events', 'timeline-after', 1200)

    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: true; artifactPath: string }
    const content = fs.readFileSync(executed.artifactPath, 'utf8')
    expect(content).toContain('timeline-before')
    expect(content).not.toContain('timeline-after')
  })
  // The Timeline slice offered "PII scrubbed" and its manifest recorded
  // scrubPii: true, but the slice path never ran the scrub.
  it.each([[true, false], [false, true]])('Timeline slice with scrubPii=%s keeps the operator home path: %s', async (scrubPii, kept) => {
    const home = os.homedir()
    addEvent('events', 'timeline-pii', 1000, { data: { command: `cat ${home}/notes.txt` } })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, {
      format: 'timeline', scrubPii, subset: { kind: 'time-range', since: 900, before: 1500 }
    } as never) as { ok: true; plan: { id: string } }
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: true; artifactPath: string }
    const content = fs.readFileSync(executed.artifactPath, 'utf8')
    expect(content).toContain('notes.txt')
    // The file is JSON: a Windows path appears with its backslashes escaped.
    expect(content.includes(JSON.stringify(home).slice(1, -1))).toBe(kept)
    const manifest = JSON.parse(fs.readFileSync(`${executed.artifactPath}.manifest.json`, 'utf8')) as { exportPlan: { request: { scrubPii: boolean } } }
    expect(manifest.exportPlan.request.scrubPii).toBe(scrubPii)
  })
  // A JSON export embedded the whole config, including the operator's own IPs
  // and the domains the export itself drops as personal.
  it('JSON export carries the scope but not the operator-private configuration', async () => {
    fs.writeFileSync(path.join(dir, 'config.yaml'), [
      'engagement:',
      '  id: eng-1',
      'operator:',
      '  id: op-1',
      '  name: Ada Operator',
      'network:',
      '  blacklist:',
      '    - 203.0.113.7',
      '  whitelist:',
      '    - 198.51.100.9',
      'scope:',
      '  targets:',
      '    - client.test',
      '  excludeTargets:',
      '    - admin.client.test',
      '  personalDomains:',
      '    - my-private-blog.test'
    ].join('\n'))
    addEvent('events', 'e1', 1000, { targetId: 'client.test', data: { command: 'id' } })
    const resolved = await handlers.get('data:resolveExportPlan')?.({}, { format: 'json' } as never) as { ok: true; plan: { id: string } }
    const executed = await handlers.get('data:executeExportPlan')?.({}, { planId: resolved.plan.id } as never) as { ok: true; artifactPath: string }
    const text = fs.readFileSync(executed.artifactPath, 'utf8')
    for (const secret of ['203.0.113.7', '198.51.100.9', 'my-private-blog.test', 'Ada Operator']) expect(text).not.toContain(secret)
    const doc = JSON.parse(text) as { config: { engagement: { id: string }; scope: { targets: string[]; excludeTargets: string[] } }; events: unknown[] }
    expect(doc.config.engagement.id).toBe('eng-1')
    expect(doc.config.scope).toEqual({ targets: ['client.test'], excludeTargets: ['admin.client.test'] })
    expect(doc.events.length).toBeGreaterThan(0)
  })
})
