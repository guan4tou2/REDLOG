// Spec 080 at the IPC seam: preview, approval and export of AI transcripts as
// the export dialog will call them, through the real export worker.
// Synthetic rows and a made-up transcript; no real agent ran.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') } }))

import { initDB, closeDB, bindDBEngagement, getDB } from '../src/core/db/index'
import * as events from '../src/core/db/events'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import type { IpcContext } from '../src/main/ipc/types'
import type { ProjectMeta } from '../src/core/project-manager'
import { ExportPlanRegistry } from '../src/core/export-plan'
import { loadConfig } from '../src/core/config'
import { observeEffectiveScope } from '../src/core/scope-version'
import { verifyBundleDir } from '../src/core/bundle-verify'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { deliverableInsert, DELIVERED_TARGET } from './helpers/delivered-fixtures'

type Handler = (_event: unknown, input?: unknown) => unknown
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')
const SESSION = '11111111-2222-3333-4444-555555555555'
const REL = `agent-transcripts/claude-code-${SESSION}.jsonl`
const CANARY = 'heron-canary-2468'

describe('AI transcripts through the export IPC (Spec 080)', () => {
  let dir: string
  let active: ProjectMeta | null
  let handlers: Map<string, Handler>
  const call = async <T>(name: string, input?: unknown) => await handlers.get(name)!({}, input) as T

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-raw-ipc-'))
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', `    - ${DELIVERED_TARGET}`,
      'redaction:', '  denylist:', `    - ${CANARY}`, ''].join('\n'))
    initDB(dir); bindDBEngagement('eng-1')
    active = { id: 'eng-1', name: 'Test', path: dir, createdAt: 1, lastOpened: 1 }
    handlers = new Map()
    const ipcMain = { handle: (name: string, fn: Handler) => { handlers.set(name, fn) } }
    const ctx = {
      getActiveProject: () => active, getMainWindow: () => null, getOverlayWindow: () => null,
      getCurrentEngagementId: () => active?.id ?? null, getCurrentOperatorId: () => 'op-1',
      send: () => undefined, triggerBookmark: () => undefined, addHudMarker: () => ({ ok: false })
    } as unknown as IpcContext
    registerDataExportIpc(ipcMain as never, ctx, { planRegistry: new ExportPlanRegistry() })
    observeEffectiveScope(loadConfig(dir), { engagementId: 'eng-1', operatorId: 'op-1' })
    const ins = deliverableInsert(events.insertEvent)
    const stamp = { producer: 'in-process', target_via: 'explicit' }
    ins('agent', { _ingest: stamp, subtype: 'user_message', session_id: SESSION, agent: 'claude-code', text: 'hi' }, { operatorId: 'op-1' })
    const bytes = Buffer.from(`{"type":"user","message":"the key is ${CANARY}"}\n{"type":"assistant","message":"ok"}\n`)
    fs.mkdirSync(path.join(dir, 'agent-transcripts'))
    fs.writeFileSync(path.join(dir, REL), bytes)
    ins('agent', { _ingest: stamp, subtype: 'transcript_snapshot', session_id: SESSION, agent: 'claude-code', snapshot_path: path.join(dir, REL),
      cumulative_bytes: bytes.length, cumulative_sha256: sha(bytes) }, { operatorId: 'op-1' })
  })
  afterEach(() => { closeDB(); closeHttpBodyIndex(); fs.rmSync(dir, { recursive: true, force: true }) })

  type Preview = { ok: true; policyVersion: string; sessions: Array<{ path: string; status: string; sha256?: string; content?: string; replacements?: Record<string, number> }> }
  const resolve = async (request: unknown = { format: 'bundle' }) => (await call<{ ok: true; plan: { id: string } }>('data:resolveExportPlan', request)).plan.id

  it('previews the masked transcript, records the approval, and exports exactly what was previewed', async () => {
    const planId = await resolve()
    const preview = await call<Preview>('data:rawTranscriptPreview', planId)
    expect(preview.ok).toBe(true)
    const s = preview.sessions.find((x) => x.path === REL)!
    expect(s).toMatchObject({ status: 'available', replacements: { denylist: 1 } })
    expect(s.content).not.toContain(CANARY)
    const approved = await call<{ ok: true; approvalId: string; exportId: string }>('data:approveRawTranscripts', { planId, files: [{ path: REL, sha256: s.sha256 }] })
    expect(approved.ok).toBe(true)
    const row = getDB().prepare('SELECT operator_id, data FROM events WHERE id = ?').get(approved.approvalId) as { operator_id: string; data: string }
    expect(row.operator_id).toBe('op-1')
    expect(JSON.parse(row.data)).toMatchObject({ subtype: 'raw_transcripts_approved', planId, exportId: approved.exportId })
    const executed = await call<{ ok: true; artifactPath: string }>('data:executeExportPlan', { planId })
    expect(executed.ok, JSON.stringify(executed)).toBe(true)
    expect(fs.readFileSync(path.join(executed.artifactPath, REL), 'utf8')).toBe(s.content)
    const verdict = verifyBundleDir(executed.artifactPath)
    expect(verdict.category, verdict.problems.join('\n')).toBe('notAuthenticated')
    expect(verdict.rawTranscripts).toMatchObject({ approvalId: approved.approvalId, files: 1 })
  })

  it('exports no transcript without an approval, and none after the approval is withdrawn', async () => {
    const planId = await resolve()
    const s = (await call<Preview>('data:rawTranscriptPreview', planId)).sessions[0]
    await call('data:approveRawTranscripts', { planId, files: [{ path: REL, sha256: s.sha256 }] })
    expect(await call('data:withdrawRawTranscripts', planId)).toBe(true)
    const executed = await call<{ ok: true; artifactPath: string }>('data:executeExportPlan', { planId })
    expect(fs.existsSync(path.join(executed.artifactPath, 'agent-transcripts'))).toBe(false)
    expect(JSON.parse(fs.readFileSync(path.join(executed.artifactPath, 'manifest.json'), 'utf8'))).not.toHaveProperty('rawAgentTranscripts')
  })

  it('refuses an approval of bytes the preview did not show', async () => {
    const planId = await resolve()
    expect(await call('data:approveRawTranscripts', { planId, files: [{ path: REL, sha256: sha('other') }] })).toEqual({ ok: false, error: 'raw-transcripts-changed' })
  })

  it('offers transcripts only for a bundle of the whole project', async () => {
    const json = await resolve({ format: 'json' })
    expect(await call('data:rawTranscriptPreview', json)).toEqual({ ok: false, error: 'raw-transcripts-need-whole-bundle' })
    const ranged = await resolve({ format: 'bundle', subset: { kind: 'time-range', since: 0, before: Date.now() + 1000 } })
    expect(await call('data:approveRawTranscripts', { planId: ranged, files: [{ path: REL, sha256: sha('x') }] })).toEqual({ ok: false, error: 'raw-transcripts-need-whole-bundle' })
  })

  it('refuses malformed requests and unknown plans', async () => {
    expect(await call('data:rawTranscriptPreview', 'no-such-plan')).toMatchObject({ ok: false })
    const planId = await resolve()
    expect(await call('data:approveRawTranscripts', { planId, files: [] })).toEqual({ ok: false, error: 'invalid-request' })
    expect(await call('data:approveRawTranscripts', { planId, files: [{ path: 1 }] })).toEqual({ ok: false, error: 'invalid-request' })
  })
})
