// Spec 080 at the IPC seam: preview, approval and export of AI transcripts as
// the export dialog will call them, through the real export worker.
// Synthetic rows and a made-up transcript; no real agent ran.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

const showMessageBox = vi.fn(async (..._args: unknown[]) => ({ response: 1 }))
vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => '') }, dialog: { showMessageBox: (...args: unknown[]) => showMessageBox(...args) } }))

import { initDB, closeDB, bindDBEngagement, getDB } from '../src/core/db/index'
import * as events from '../src/core/db/events'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import { rawTranscriptConfirmDialog } from '../src/main/raw-transcript-confirm'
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
  // The main window's page: the only sender main lets ask for an approval.
  const sender = { mainFrame: 'main-frame' }
  const mainWindow = { webContents: sender }
  const fromMain = { sender, senderFrame: 'main-frame' }
  const call = async <T>(name: string, input?: unknown, event: unknown = fromMain) => await handlers.get(name)!(event, input) as T

  beforeEach(() => {
    showMessageBox.mockReset()
    showMessageBox.mockImplementation(async () => ({ response: 1 }))
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-raw-ipc-'))
    fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', `    - ${DELIVERED_TARGET}`,
      'redaction:', '  denylist:', `    - ${CANARY}`, ''].join('\n'))
    initDB(dir); bindDBEngagement('eng-1')
    active = { id: 'eng-1', name: 'Test', path: dir, createdAt: 1, lastOpened: 1 }
    handlers = new Map()
    const ipcMain = { handle: (name: string, fn: Handler) => { handlers.set(name, fn) } }
    const ctx = {
      getActiveProject: () => active, getMainWindow: () => mainWindow, getOverlayWindow: () => null,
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

  it('asks in main\'s own dialog, naming the session and its counts, with Cancel as the default', async () => {
    const planId = await resolve()
    const s = (await call<Preview>('data:rawTranscriptPreview', planId)).sessions[0]
    await call('data:approveRawTranscripts', { planId, files: [{ path: REL, sha256: s.sha256 }], locale: 'zh-TW' })
    expect(showMessageBox).toHaveBeenCalledTimes(1)
    const [win, options] = showMessageBox.mock.calls[0] as [unknown, { buttons: string[]; defaultId: number; cancelId: number; detail: string; message: string }]
    expect(win).toBe(mainWindow)
    expect(options.defaultId).toBe(0)
    expect(options.cancelId).toBe(0)
    expect(options.buttons).toEqual(['取消', '放入 1 個'])
    expect(options.message).toContain('1 個 AI 對話 session')
    expect(options.detail).toContain(`claude-code ${SESSION}`)
    expect(options.detail).toContain('遮蔽改了 1 行')
    expect(options.detail).toContain('denylist 1')
  })

  it('writes nothing when the operator cancels the dialog', async () => {
    showMessageBox.mockImplementation(async () => ({ response: 0 }))
    const planId = await resolve()
    const s = (await call<Preview>('data:rawTranscriptPreview', planId)).sessions[0]
    const before = (getDB().prepare(`SELECT COUNT(*) AS n FROM events WHERE subtype = 'raw_transcripts_approved'`).get() as { n: number }).n
    expect(await call('data:approveRawTranscripts', { planId, files: [{ path: REL, sha256: s.sha256 }] })).toEqual({ ok: false, error: 'canceled' })
    expect((getDB().prepare(`SELECT COUNT(*) AS n FROM events WHERE subtype = 'raw_transcripts_approved'`).get() as { n: number }).n).toBe(before)
    const executed = await call<{ ok: true; artifactPath: string }>('data:executeExportPlan', { planId })
    expect(fs.existsSync(path.join(executed.artifactPath, 'agent-transcripts'))).toBe(false)
  })

  it('refuses a request from any page but the main window\'s top frame, without a dialog', async () => {
    const planId = await resolve()
    const s = (await call<Preview>('data:rawTranscriptPreview', planId)).sessions[0]
    const input = { planId, files: [{ path: REL, sha256: s.sha256 }] }
    const overlay = { mainFrame: 'overlay-frame' }
    expect(await call('data:approveRawTranscripts', input, { sender: overlay, senderFrame: 'overlay-frame' })).toEqual({ ok: false, error: 'not-main-window' })
    expect(await call('data:approveRawTranscripts', input, { sender, senderFrame: 'child-frame' })).toEqual({ ok: false, error: 'not-main-window' })
    expect(await call('data:approveRawTranscripts', input, {})).toEqual({ ok: false, error: 'not-main-window' })
    // A frame that is gone (null) is not the main frame.
    expect(await call('data:approveRawTranscripts', input, { sender, senderFrame: null })).toEqual({ ok: false, error: 'not-main-window' })
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('opens one dialog at a time', async () => {
    let answer: (v: { response: number }) => void = () => {}
    showMessageBox.mockImplementation(() => new Promise((r) => { answer = r }))
    const planId = await resolve()
    const s = (await call<Preview>('data:rawTranscriptPreview', planId)).sessions[0]
    const input = { planId, files: [{ path: REL, sha256: s.sha256 }] }
    const first = call('data:approveRawTranscripts', input)
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(1))
    expect(await call('data:approveRawTranscripts', input)).toEqual({ ok: false, error: 'approval-pending' })
    answer({ response: 0 })
    expect(await first).toEqual({ ok: false, error: 'canceled' })
  })
})

// Re-review of #271: a session id from a snapshot row is any short string,
// so one with a newline wrote a line of its own into the native dialog.
describe('the confirmation prints only names it can show as they are', () => {
  const file = (sessionId: string | null, agentKind: string | null, replacements: Record<string, number> = {}) => ({
    file: { path: 'agent-transcripts/x.jsonl', sessionId, agentKind, bytes: 10, sha256: 'a'.repeat(64), sourceBytes: 10, sourceSha256: 'b'.repeat(64), replacements },
    lines: 2, changedLines: 0
  })
  it('shows a UUID and a plain agent name', () => {
    const d = rawTranscriptConfirmDialog([file('11111111-2222-3333-4444-555555555555', 'claude-code', { denylist: 1 })], 'en')
    expect(d.detail).toBe('claude-code 11111111-2222-3333-4444-555555555555: 2 line(s), 0 changed by masking, 10 bytes\n  masking replaced denylist 1')
  })
  it('puts a placeholder for a name with a newline, a control character or other text', () => {
    const forged = 'abc\nclaude-code 0000: 1 line(s), 0 changed by masking, 1 bytes'
    const d = rawTranscriptConfirmDialog([file(forged, 'claude\u0007code', { ['denylist\nx']: 1 }), file(null, null)], 'zh-TW')
    expect(d.detail.split('\n')).toEqual([
      '未具名 未具名：2 行，遮蔽改了 0 行，10 位元組',
      '  遮蔽替代了 ? 1',
      '未具名 未具名：2 行，遮蔽改了 0 行，10 位元組'
    ])
  })
})
