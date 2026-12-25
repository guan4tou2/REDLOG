// The container share, ~/.redlog/container (#176, docs/container-capture.md).
//
// A container records through the spool: its hook sees a `~/.redlog` that holds
// the open project's identity and the spool directory and nothing else, finds
// no token, and keeps each command for RedLog to replay. This checks the layout
// RedLog writes, and drives the real bash and zsh adapters in a PTY against
// that layout.
//
// What this has not run: Docker. A bind mount is stood in for by symbolic
// links (the share as the shell's `~/.redlog`, `~/.redlog/pending` over the
// share's empty mount point), which the hook follows like the directories they
// name. The Docker run is recorded in the PR and in the guide.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { requires } from './helpers/requires'
import { clearContainerIdentity, containerShareDirectory, writeContainerIdentity } from '../src/core/active-identity'
import { removeRuntimeStateOnUninstall } from '../src/main/uninstall-cleanup'
import { hookPath, runZsh, type ShellTarget } from './helpers/zsh-pty'

const A = { engagementId: 'eng-container-a', operatorId: 'op-a' }
const B = { engagementId: 'eng-container-b', operatorId: 'op-b' }
const FAKE_TOKEN = 'container-share-test-token-not-real'

const dirs: string[] = []
const tmp = (label: string): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `redlog-cs-${label}-`)); dirs.push(d); return d }
afterAll(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

describe('the container share RedLog writes', () => {
  it('holds the identity and an empty mount point, and nothing else', () => {
    const redlog = path.join(tmp('layout'), '.redlog')
    fs.mkdirSync(redlog)
    fs.writeFileSync(path.join(redlog, 'api-token'), FAKE_TOKEN)
    writeContainerIdentity(redlog, A)
    const share = containerShareDirectory(redlog)
    expect(share).toBe(path.join(redlog, 'container'))
    expect(fs.readdirSync(share).sort()).toEqual(['active-identity.json', 'pending'])
    expect(fs.readdirSync(path.join(share, 'pending'))).toEqual([])
    expect(JSON.parse(fs.readFileSync(path.join(share, 'active-identity.json'), 'utf8'))).toEqual(A)
    if (process.platform !== 'win32') {
      expect(fs.statSync(share).mode & 0o777).toBe(0o700)
      expect(fs.statSync(path.join(share, 'active-identity.json')).mode & 0o777).toBe(0o600)
    }
  })

  it('follows a switch, and the identity goes when the project closes while the directory stays', () => {
    const redlog = path.join(tmp('switch'), '.redlog')
    writeContainerIdentity(redlog, A)
    writeContainerIdentity(redlog, B)
    const file = path.join(containerShareDirectory(redlog), 'active-identity.json')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(B)
    clearContainerIdentity(redlog)
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.readdirSync(containerShareDirectory(redlog))).toEqual(['pending'])
    clearContainerIdentity(redlog) // twice is fine
  })

  it('is cleared by the uninstaller with the main identity file', () => {
    const redlog = path.join(tmp('uninstall'), '.redlog')
    writeContainerIdentity(redlog, A)
    expect(removeRuntimeStateOnUninstall(redlog)).toContain(path.join('container', 'active-identity.json'))
    expect(fs.existsSync(path.join(containerShareDirectory(redlog), 'active-identity.json'))).toBe(false)
  })
})

// --- The real adapters against the share --------------------------------

const target: ShellTarget = { prefix: [], toShellPath: (p) => p, label: 'local' }
const sqlite = requires('better-sqlite3')
const pty = requires('pty')

/** A host ~/.redlog with a token beside the share, and the shell's view of it. */
function host(label: string): { redlog: string; pending: string; share: string } {
  const redlog = path.join(tmp(label), '.redlog')
  fs.mkdirSync(path.join(redlog, 'pending'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(redlog, 'api-token'), FAKE_TOKEN, { mode: 0o600 })
  fs.writeFileSync(path.join(redlog, 'api-port'), '1')
  writeContainerIdentity(redlog, A)
  const share = containerShareDirectory(redlog)
  // The second mount: ~/.redlog/pending over the share's mount point.
  fs.rmdirSync(path.join(share, 'pending'))
  fs.symlinkSync(path.join(redlog, 'pending'), path.join(share, 'pending'))
  return { redlog, pending: path.join(redlog, 'pending'), share }
}

type Spooled = { agent_type: string; data: Record<string, unknown>; _identity?: Record<string, unknown> }
const spooled = (pending: string): Spooled[] =>
  fs.readdirSync(pending).filter((n) => n.endsWith('.json')).sort()
    .map((n) => JSON.parse(fs.readFileSync(path.join(pending, n), 'utf8')) as Spooled)
const commands = (rows: Spooled[], subtype: string): string[] =>
  rows.filter((r) => r.data.subtype === subtype).map((r) => String(r.data.command))

function run(kind: 'bash' | 'zsh', share: string, lines: string[]): ReturnType<typeof runZsh> {
  return runZsh(target, {
    shellKind: kind,
    rc: `ln -sfn '${share}' "$HOME/.redlog"\nsource ${hookPath(target, kind === 'bash' ? 'shell-bash-hook.sh' : 'shell-zsh-hook.zsh')}`,
    commands: lines,
    timeoutSeconds: 30
  })
}

for (const kind of ['bash', 'zsh'] as const) {
  const shell = requires(kind)
  const runs = process.platform !== 'win32' && pty.ok && shell.ok
  ;(runs ? describe : describe.skip)(`a ${kind} hook whose ~/.redlog is the container share`, () => {
    let h: ReturnType<typeof host>
    beforeAll(() => { h = host(`${kind}-pty`) })

    it('keeps every command in the host spool, stamped with the open project, and sees no token', async () => {
      const report = await run(kind, h.share, [`echo ${kind}-in-container`, 'ls -a "$HOME/.redlog/"'])
      expect(report.ok, report.error).toBe(true)
      expect(report.steps[1].output).not.toContain('api-token')
      const rows = spooled(h.pending)
      expect(commands(rows, 'command_start')).toEqual(expect.arrayContaining([`echo ${kind}-in-container`]))
      expect(commands(rows, 'command_end')).toEqual(expect.arrayContaining([`echo ${kind}-in-container`]))
      for (const r of rows) {
        expect(r.agent_type).toBe('shell')
        expect(r._identity).toEqual(A)
        expect(JSON.stringify(r)).not.toContain(FAKE_TOKEN)
      }
      // The same event shape as the local hook's spool: nothing added for the container.
      const start = rows.find((r) => r.data.subtype === 'command_start' && r.data.command === `echo ${kind}-in-container`)!
      expect(Object.keys(start.data).sort()).toEqual(expect.arrayContaining(['command', 'command_id', 'cwd', 'pid', 'shell', 'source', 'source_timestamp', 'subtype', 'terminalId']))
      expect(start.data.shell).toBe(kind)
    }, 120_000)

    it('keeps nothing once the project closes, and stamps the next project after a switch', async () => {
      const before = fs.readdirSync(h.pending).length
      clearContainerIdentity(h.redlog)
      const closed = await run(kind, h.share, [`echo ${kind}-while-closed`])
      expect(closed.ok, closed.error).toBe(true)
      expect(fs.readdirSync(h.pending).length).toBe(before)

      writeContainerIdentity(h.redlog, B)
      const switched = await run(kind, h.share, [`echo ${kind}-after-switch`])
      expect(switched.ok, switched.error).toBe(true)
      const rows = spooled(h.pending).filter((r) => r.data.command === `echo ${kind}-after-switch`)
      expect(rows.length).toBeGreaterThan(0)
      for (const r of rows) expect(r._identity).toEqual(B)
    }, 120_000)
  })
}

// --- What the drain makes of it -------------------------------------------

const bash = requires('bash')
;(process.platform !== 'win32' && pty.ok && bash.ok && sqlite.ok ? describe : describe.skip)('a container\'s spooled commands, drained', () => {
  let dir = ''
  let dbMod: typeof import('../src/core/db/index')
  let ingestMod: typeof import('../src/core/ingest')
  let drain: typeof import('./helpers/spool-drain-as-main')
  beforeAll(async () => {
    dbMod = await import('../src/core/db/index')
    ingestMod = await import('../src/core/ingest')
    drain = await import('./helpers/spool-drain-as-main')
    dir = tmp('db')
    dbMod.initDB(dir)
    dbMod.bindDBEngagement(A.engagementId)
    ingestMod._resetIngest()
  })
  afterAll(async () => {
    ;(await import('../src/core/http-body-index')).closeHttpBodyIndex()
    dbMod.closeDB()
  })

  it('are written to the open project as shell rows through the spool door', async () => {
    const h = host('drain')
    const report = await run('bash', h.share, ['echo drained-from-container'])
    expect(report.ok, report.error).toBe(true)
    const result = drain.drainSpoolAsMain(h.pending, A)
    expect(result?.replayed).toBeGreaterThan(0)
    const rows = dbMod.getDB().prepare(`SELECT subtype, data FROM events WHERE agent_type = 'shell' AND json_extract(data, '$.command') = ?`)
      .all('echo drained-from-container') as Array<{ subtype: string; data: string }>
    expect(rows.map((r) => r.subtype).sort()).toEqual(['command_end', 'command_start'])
    for (const r of rows) expect((JSON.parse(r.data) as { _ingest: { door: string } })._ingest.door).toBe('legacy-handoff')
    expect(fs.readdirSync(h.pending).filter((n) => n.endsWith('.json'))).toEqual([])
  }, 120_000)
})
