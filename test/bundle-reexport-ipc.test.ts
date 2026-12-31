// C3.2(a) PR B2d-2: the re-export channels. What the dialog is offered, and
// that main checks every choice again before the folder dialog opens. The
// worker is a stand-in here (bundle-reexport-service.test.ts runs the real one).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerBundleViewIpc, type ReexportDeps } from '../src/main/ipc/bundle-view'
import { viewPolicyOf } from '../src/main/ipc/view-policy'
import { generateOperatorKeyPair, readOperatorPublicKey } from '../src/core/signing'
import { keyFingerprint } from '../src/core/signer-keys'
import type { ProjectMeta } from '../src/core/project-manager'

type Handler = (event: unknown, ...args: unknown[]) => unknown
let root = '', viewDir = '', keysEnv: string | undefined

/** `nested`: the view's bundle is itself a re-export carrying its source's export (B2d-4). */
function view(category: string, nested = false): void {
  fs.mkdirSync(path.join(viewDir, 'bundle'), { recursive: true })
  fs.writeFileSync(path.join(viewDir, 'view-complete.json'), JSON.stringify({ v: 2, completedAt: 1, category, signers: [], signersMore: 0, keyChanges: [], keyChangesMore: 0, rows: 3, stubs: 0, inexact: 0 }))
  fs.writeFileSync(path.join(viewDir, 'bundle', 'manifest.json'), JSON.stringify({ bundleVersion: nested ? 6 : 5, redacted: { rows: nested ? 0 : 2 }, ...(nested ? { source: { manifest: 'source/manifest.json', lines: 3 } } : {}) }))
}
function project(id: string, lastOpened: number, config: string | null, archived = false): ProjectMeta {
  const dir = path.join(root, 'projects', id)
  fs.mkdirSync(dir, { recursive: true })
  if (config !== null) fs.writeFileSync(path.join(dir, 'config.yaml'), config)
  return { id, name: `Project ${id}`, createdAt: 1, lastOpened, path: dir, ...(archived ? { archivedAt: 2 } : {}) }
}
const config = (operator: string, words: string[]): string =>
  ['operator:', `  id: ${operator}`, `  name: ${operator}`, 'redaction:', '  denylist:', ...words.map((w) => `    - ${w}`)].join('\n') + '\n'

function setup(over: { projects?: ProjectMeta[]; pick?: string | null; verifierPath?: () => string } = {}) {
  const map = new Map<string, Handler>()
  const start = vi.fn(async () => ({ ok: true as const, folder: 'bundle-reexport-x', signed: true }))
  const reexporter = { busy: vi.fn(() => false), start, cancel: vi.fn(async () => true), runningView: () => null, shutdown: () => {} }
  const pick = vi.fn(async () => (over.pick === undefined ? path.join(root, 'out') : over.pick))
  const reexport: ReexportDeps = {
    reexporter: reexporter as never,
    forbidden: () => [path.join(root, 'userData'), path.join(root, 'projects')],
    verifierPath: over.verifierPath ?? (() => '/verifier.py'),
    pluginLiterals: () => ['plugin-literal'],
    projects: () => over.projects ?? [],
    log: vi.fn(),
  }
  const session = { open: vi.fn(), close: vi.fn(), current: vi.fn(), list: vi.fn(), delete: vi.fn(), finished: vi.fn((id: unknown) => (id === 'v1' ? { id: 'v1', dir: viewDir, projectDir: path.join(viewDir, 'project') } : null)) }
  registerBundleViewIpc({ handle: (c: string, fn: Handler) => { map.set(c, fn) } } as never,
    { getMainWindow: () => null, importer: {} as never, session: session as never, reexport, pickFolder: pick })
  const call = (channel: string, ...args: unknown[]) => map.get(channel)!({}, ...args)
  return { call, start, pick, reexporter, log: reexport.log as ReturnType<typeof vi.fn> }
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-reexport-ipc-')))
  viewDir = path.join(root, 'views', 'v1')
  keysEnv = process.env.REDLOG_KEYS_DIR
  process.env.REDLOG_KEYS_DIR = path.join(root, 'keys')
})
afterEach(() => {
  if (keysEnv === undefined) delete process.env.REDLOG_KEYS_DIR; else process.env.REDLOG_KEYS_DIR = keysEnv
  fs.rmSync(root, { recursive: true, force: true })
})

describe('the re-export channels in a view', () => {
  it('are allowed in a view, by the owner\'s ruling', () => {
    expect(viewPolicyOf('bundleView:reexport')).toBe('allow')
    expect(viewPolicyOf('bundleView:reexportCancel')).toBe('allow')
    expect(viewPolicyOf('bundleView:reexportSigners')).toBe('allow')
  })
})

describe('bundleView:reexportSigners', () => {
  it('offers this machine\'s signing keys by fingerprint, the live projects most recent first, and their defaults', () => {
    view('verified')
    generateOperatorKeyPair('alice'); generateOperatorKeyPair('bob')
    fs.writeFileSync(path.join(root, 'keys', 'half.pub'), 'x') // a public key alone cannot sign
    const projects = [project('old', 1, config('bob', [])), project('new', 5, config('alice', ['word'])), project('gone', 9, config('bob', []), true)]
    const { call } = setup({ projects })
    expect(call('bundleView:reexportSigners', 'v1')).toEqual({
      ok: true, sourceSigned: true,
      operators: ['alice', 'bob'].map((id) => ({ id, fingerprint: keyFingerprint(readOperatorPublicKey(id)!) })),
      defaultOperatorId: 'alice',
      projects: [{ id: 'new', name: 'Project new' }, { id: 'old', name: 'Project old' }],
      defaultProjectId: 'new',
      blocked: null,
    })
  })

  it('has no default operator when the latest project\'s is not a key here; a re-export of a re-export is blocked before anything runs; a redacted source is not (B2d-4)', () => {
    view('notAuthenticated', true)
    const { call } = setup({ projects: [project('p', 1, config('nobody', []))] })
    expect(call('bundleView:reexportSigners', 'v1')).toMatchObject({ ok: true, sourceSigned: false, operators: [], defaultOperatorId: null, blocked: 'source-nested' })
    expect(call('bundleView:reexportSigners', 'not-a-view')).toEqual({ ok: false, error: 'not-found' })
  })
})

describe('bundleView:reexport checks the choice again', () => {
  it('runs with the chosen signer and the chosen project\'s mask words plus the plugin literals', async () => {
    view('verified')
    generateOperatorKeyPair('alice')
    const elsewhere = { ...project('far', 0, null, true), path: path.join(root, 'elsewhere', 'far') }
    const { call, start } = setup({ projects: [project('p', 1, config('alice', ['Secret-Word'])), elsewhere] })
    expect(await call('bundleView:reexport', 'v1', { operatorId: 'alice', maskProjectId: 'p' })).toEqual({ ok: true, folder: 'bundle-reexport-x', signed: true })
    // Every project folder in the index is refused as an output, archived ones and those outside the projects root too.
    expect(start).toHaveBeenCalledWith({
      viewDir, outRoot: path.join(root, 'out'),
      forbidden: [path.join(root, 'userData'), path.join(root, 'projects'), path.join(root, 'projects', 'p'), path.join(root, 'elsewhere', 'far')],
      signer: { operatorId: 'alice', operatorName: 'alice' }, denylist: ['Secret-Word', 'plugin-literal'], verifierPath: '/verifier.py',
    })
  })

  it('the appended signer keeps the name a project here gives that operator, else the id', async () => {
    view('verified')
    generateOperatorKeyPair('alice'); generateOperatorKeyPair('bob')
    const named = ['operator:', '  id: alice', '  name: Alice Chen', ''].join('\n')
    const { call, start } = setup({ projects: [project('p', 1, named)] })
    await call('bundleView:reexport', 'v1', { operatorId: 'alice', maskProjectId: null })
    await call('bundleView:reexport', 'v1', { operatorId: 'bob', maskProjectId: null })
    expect(start.mock.calls.map((c) => (c[0] as { signer: unknown }).signer)).toEqual([
      { operatorId: 'alice', operatorName: 'Alice Chen' }, { operatorId: 'bob', operatorName: 'bob' },
    ])
  })

  it('a signed source with no key here runs unsigned only when the operator ticked Export unsigned anyway', async () => {
    view('verified')
    const { call, start, pick } = setup()
    expect(await call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: null })).toEqual({ ok: false, error: 'unsigned-not-confirmed' })
    expect(await call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: null, unsignedAnyway: 'yes' })).toEqual({ ok: false, error: 'unsigned-not-confirmed' })
    expect(pick).not.toHaveBeenCalled()
    expect(await call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: null, unsignedAnyway: true })).toMatchObject({ ok: true })
    expect(start.mock.calls[0][0]).toMatchObject({ signer: null })
  })

  it('a build without its verifier answers reexport-failed before the folder dialog; the paths go to the main log only', async () => {
    view('notAuthenticated')
    const { call, pick, start, log } = setup({ verifierPath: () => { throw new Error('verifier not found. Tried: /secret/place/tools/redlog-verify.py') } })
    expect(await call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: null })).toEqual({ ok: false, error: 'reexport-failed' })
    expect(pick).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(log.mock.calls[0][0]).toContain('/secret/place')
  })

  it('built-in rules only: the plugin literals and nothing from a project', async () => {
    view('verified')
    generateOperatorKeyPair('alice')
    const { call, start } = setup({ projects: [project('p', 1, config('alice', ['w']))] })
    await call('bundleView:reexport', 'v1', { operatorId: 'alice', maskProjectId: null })
    expect(start.mock.calls[0][0]).toMatchObject({ denylist: ['plugin-literal'] })
  })

  it('refuses a signer this machine cannot sign as, an unsigned choice when it can, and a signer for an unsigned source', async () => {
    view('verified')
    generateOperatorKeyPair('alice')
    const { call, start, pick } = setup()
    expect(await call('bundleView:reexport', 'v1', { operatorId: 'mallory', maskProjectId: null })).toEqual({ ok: false, error: 'signer-invalid' })
    expect(await call('bundleView:reexport', 'v1', { operatorId: '../alice', maskProjectId: null })).toEqual({ ok: false, error: 'signer-invalid' })
    expect(await call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: null })).toEqual({ ok: false, error: 'signer-invalid' })
    view('notAuthenticated')
    expect(await call('bundleView:reexport', 'v1', { operatorId: 'alice', maskProjectId: null })).toEqual({ ok: false, error: 'signer-invalid' })
    expect(pick).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    // Unsigned source, unsigned choice: runs, with no signer.
    expect(await call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: null })).toMatchObject({ ok: true })
    expect(start.mock.calls[0][0]).toMatchObject({ signer: null })
  })

  it('refuses a mask project that is not live or whose config cannot be read, before the folder dialog', async () => {
    view('notAuthenticated')
    const projects = [project('archived', 1, config('a', []), true), project('broken', 2, '- a list\n- not a mapping\n'), project('ok', 3, null)]
    const { call, pick } = setup({ projects })
    for (const id of ['archived', 'broken', 'unknown', 7]) {
      expect(await call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: id })).toEqual({ ok: false, error: 'mask-project-invalid' })
    }
    expect(pick).not.toHaveBeenCalled()
    // No config.yaml: the defaults, which hold no mask words.
    expect(await call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: 'ok' })).toMatchObject({ ok: true })
  })

  it('refuses a re-export of a re-export before the folder dialog; answers not-picked, not-found and busy', async () => {
    view('notAuthenticated', true)
    const s = setup()
    expect(await s.call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: null })).toEqual({ ok: false, error: 'source-nested' })
    expect(s.pick).not.toHaveBeenCalled()
    view('notAuthenticated')
    expect(await setup({ pick: null }).call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: null })).toEqual({ ok: false, error: 'not-picked' })
    expect(await s.call('bundleView:reexport', 'v2', { operatorId: null, maskProjectId: null })).toEqual({ ok: false, error: 'not-found' })
    s.reexporter.busy.mockReturnValue(true)
    expect(await s.call('bundleView:reexport', 'v1', { operatorId: null, maskProjectId: null })).toEqual({ ok: false, error: 'busy' })
  })

  it('cancel goes to the running re-export', async () => {
    const s = setup()
    expect(await s.call('bundleView:reexportCancel')).toEqual({ ok: true })
    expect(s.reexporter.cancel).toHaveBeenCalled()
  })
})
