// Spec 077 T004 — the target a row really carries, read off rows the pipeline
// really stored.
//
// `target.test.ts` trusts hand-built rows: it says what `classifyTarget` does
// with a `TargetRow`. This file asks the other question — do the rows the
// product writes actually carry what that function reads? Every row here goes
// through the real `ingest()`, with the payload shapes `hooks/shell-zsh-hook.zsh`
// and `hooks/redlog-session.py` send, and the assertion is made against what
// came back out of SQLite.
//
// What the product stores today, measured rather than assumed:
//
//   - `command_start` / `command_end` of `ssh admin@10.0.0.5` carry the target
//     the extractor read from the command, via `extracted`.
//   - The PTY recorder's `session_start` carries the command text, so it gets
//     the same extracted target. Its `session_output` and `session_end` carry
//     no command: they take the target their session's `session_start` row was
//     stored with, via `command` (FR-022 item 3).
//   - A background job's late `command_output` does take its command's target,
//     via `command` (FR-022 item 2), and that is the other case where a row
//     with no command text of its own gets a determined target.
//   - `ssh -J me@jump.mine admin@10.0.0.9` is filed under `jump.mine`, the jump
//     host, not the final destination. That is still T061's, and the case below
//     is `it.fails` until it lands.
//

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { interceptHttp, openRuntime, storedRows, type Item, type StoredRow } from '../helpers/ingest-delivery'
import { requires } from '../helpers/requires'
import { loadConfig, snapshotScope } from '../../src/core/config'
import { classifyTarget, determinedTarget, type SourceLookup, type TargetRow } from '../../src/core/delivery/target'

const sqlite = requires('better-sqlite3')

const T0 = Date.UTC(2026, 11, 4, 9, 0, 0)
const HOST = '10.0.0.5'

/** The project's own configuration, written the way the app stores it. */
function writeProject(dir: string, targets: string[]): void {
  const scope = targets.length === 0
    ? ['scope:', '  targets: []', '  excludeTargets: []']
    : ['scope:', '  targets:', ...targets.map((t) => `    - ${t}`), '  excludeTargets: []']
  fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-equiv', ...scope].join('\n'))
}

const shell = (data: Record<string, unknown>): Item => ({ agent_type: 'shell', data })

/** A row as `classifyTarget` reads it, from a stored one. */
const asTargetRow = (r: StoredRow): TargetRow => ({
  id: String(r.row.id),
  agentType: String(r.row.agent_type),
  targetId: typeof r.row.target_id === 'string' ? r.row.target_id : null,
  data: r.data
})

const ofSubtype = (rows: StoredRow[], subtype: string): StoredRow[] =>
  rows.filter((r) => r.data.subtype === subtype)

const viaOf = (r: StoredRow): unknown => (r.data._ingest as Record<string, unknown> | undefined)?.target_via

describe('T004: the rows the pipeline stores carry a determined target', () => {
  const dirs: string[] = []
  const tmp = (label: string): string => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `redlog-${label}`))
    dirs.push(d)
    return d
  }

  beforeEach(() => {
    interceptHttp()
    vi.useFakeTimers({ toFake: ['Date'], now: T0 })
  })
  afterEach(() => {
    vi.useRealTimers()
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })

  /** A project whose allow-list is `targets`, and the rows sent into it. */
  async function ingestInto(label: string, targets: string[], items: Item[]): Promise<{ rows: StoredRow[]; dir: string }> {
    const dir = tmp(label)
    writeProject(dir, targets)
    const rt = await openRuntime(dir)
    try {
      for (const item of items) rt.inProcess(item)
    } finally {
      await rt.close()
    }
    return { rows: await storedRows(dir), dir }
  }

  const scopeOf = (dir: string): ReturnType<typeof snapshotScope> => snapshotScope(loadConfig(dir))

  /** The five rows `ssh admin@<host>` and its PTY session send: the shell hook's
   *  start and end, and hooks/redlog-session.py's three. Shared by the two
   *  cases that read them, so the pair cannot drift apart. */
  const sshSessionRows = (command: string): Item[] => [
    shell({ subtype: 'command_start', command, command_id: 'c1', terminalId: 't1', cwd: '/home/op' }),
    // hooks/redlog-session.py's Recorder: session_start carries the command
    // it was started for, every later row carries only the command id.
    shell({ subtype: 'session_start', command, source: 'external-session', terminalId: 'sess-1', captured_by: 'redlog-session', command_id: 'c1', segmentBytes: 65536, stdout_stderr: 'merged' }),
    shell({ subtype: 'session_output', stdout: `admin@${HOST}:~$ id\r\n`, sequence: 1, bytes: 26, source: 'external-session', terminalId: 'sess-1', captured_by: 'redlog-session', command_id: 'c1' }),
    shell({ subtype: 'session_end', exitCode: 0, source: 'external-session', terminalId: 'sess-1', captured_by: 'redlog-session', command_id: 'c1' }),
    shell({ subtype: 'command_end', command, command_id: 'c1', terminalId: 't1', exit_code: 0, duration_sec: 30, cwd: '/home/op' })
  ]

  sqlite.it('ssh to an in-scope host: start and end are in scope, by the extractor', async () => {
    const command = `ssh admin@${HOST}`
    const { rows, dir } = await ingestInto('ssh-in', [HOST], [
      shell({ subtype: 'command_start', command, command_id: 'c1', terminalId: 't1', cwd: '/home/op' }),
      shell({ subtype: 'command_end', command, command_id: 'c1', terminalId: 't1', exit_code: 0, duration_sec: 12, cwd: '/home/op' })
    ])
    const scope = scopeOf(dir)
    const start = ofSubtype(rows, 'command_start')
    const end = ofSubtype(rows, 'command_end')
    expect(start).toHaveLength(1)
    expect(end).toHaveLength(1)

    for (const r of [start[0], end[0]]) {
      // What the receiver stamped, before asking the classifier anything.
      expect(viaOf(r), 'the shell hook sends no target; the extractor found one').toBe('extracted')
      expect(r.row.target_id).toBe(HOST)
      expect(classifyTarget(asTargetRow(r), scope)).toEqual({
        relation: 'in-scope', target: HOST, basis: 'extracted', matchedBy: HOST
      })
    }
  })

  sqlite.it('the interactive output of ssh: what the product really stores', async () => {
    const command = `ssh admin@${HOST}`
    const { rows, dir } = await ingestInto('ssh-session', [HOST], sshSessionRows(command))
    const scope = scopeOf(dir)

    // session_start repeats the command text, so the extractor reads it and the
    // row keeps the target.
    const start = ofSubtype(rows, 'session_start')
    expect(start).toHaveLength(1)
    expect(viaOf(start[0])).toBe('extracted')
    expect(classifyTarget(asTargetRow(start[0]), scope)).toMatchObject({ relation: 'in-scope', target: HOST })

    // The output and the end carry no command of their own: they take the
    // target their session's start row was stored with, via `command`.
    for (const subtype of ['session_output', 'session_end']) {
      const found = ofSubtype(rows, subtype)
      expect(found, subtype).toHaveLength(1)
      expect(viaOf(found[0]), `${subtype} takes its session's target`).toBe('command')
      expect(found[0].row.target_id, subtype).toBe(HOST)
      expect(classifyTarget(asTargetRow(found[0]), scope)).toMatchObject({ relation: 'in-scope', target: HOST, basis: 'session-command' })
    }
  })

  // FR-022 item 3: the whole interaction is that command's output, and it takes
  // the command's target.
  sqlite.it('the output rows of an in-scope session command are in scope by that command', async () => {
    const command = `ssh admin@${HOST}`
    const { rows, dir } = await ingestInto('ssh-session-output', [HOST], sshSessionRows(command))
    const scope = scopeOf(dir)

    for (const subtype of ['session_output', 'session_end']) {
      const found = ofSubtype(rows, subtype)
      expect(found, subtype).toHaveLength(1)
      expect(viaOf(found[0]), subtype).toBe('command')
      expect(found[0].row.target_id, subtype).toBe(HOST)
      expect(classifyTarget(asTargetRow(found[0]), scope), subtype).toMatchObject({ relation: 'in-scope', target: HOST, basis: 'session-command' })
    }
  })

  sqlite.it('a background job late output takes its command target, via command', async () => {
    // FR-022 item 2, the one case where a row with no command text of its own
    // gets a determined target: the command it belongs to was filed under one.
    const command = 'nmap -sV 10.0.0.12'
    const { rows, dir } = await ingestInto('bg-output', ['10.0.0.12'], [
      shell({ subtype: 'command_start', command, command_id: 'c2', terminalId: 't1' }),
      shell({ subtype: 'command_end', command, command_id: 'c2', terminalId: 't1', exit_code: 0, duration_sec: 1, late_output: true }),
      shell({ subtype: 'command_output', command_id: 'c2', terminalId: 't1', stdout: 'PORT 22 open\n', seq: 1, stream: 'stdout' })
    ])
    const scope = scopeOf(dir)
    const chunk = ofSubtype(rows, 'command_output')
    expect(chunk).toHaveLength(1)
    expect(viaOf(chunk[0])).toBe('command')
    expect(classifyTarget(asTargetRow(chunk[0]), scope)).toEqual({
      relation: 'in-scope', target: '10.0.0.12', basis: 'command', matchedBy: '10.0.0.12'
    })
  })

  sqlite.it('nc -lvnp has no determined target', async () => {
    const { rows, dir } = await ingestInto('nc', [HOST], [
      shell({ subtype: 'command_start', command: 'nc -lvnp 4444', command_id: 'c3', terminalId: 't1' }),
      shell({ subtype: 'command_end', command: 'nc -lvnp 4444', command_id: 'c3', terminalId: 't1', exit_code: 0, duration_sec: 5 })
    ])
    const scope = scopeOf(dir)
    const found = [...ofSubtype(rows, 'command_start'), ...ofSubtype(rows, 'command_end')]
    expect(found).toHaveLength(2)
    for (const r of found) {
      expect(viaOf(r)).toBe('none')
      expect(classifyTarget(asTargetRow(r), scope)).toEqual({ relation: 'no-target', why: 'none' })
    }
  })

  sqlite.it('a companion the pipeline derived gets its source row answer', async () => {
    // A URL with credentials in it makes ingest emit a `credential_use`
    // companion (step 8) naming the host, with a `_causes` pointing at the
    // source row. (It was `ssh admin@host` and its `pivot` companion until
    // ingest stopped writing pivot rows, decision 2026-12-25 §1.)
    const command = `git clone https://admin:pw@${HOST}/r.git`
    const { rows, dir } = await ingestInto('companion', [HOST], [
      shell({ subtype: 'command_start', command, command_id: 'c4', terminalId: 't1' })
    ])
    const scope = scopeOf(dir)
    const source = ofSubtype(rows, 'command_start')
    expect(source).toHaveLength(1)
    const companions = rows.filter((r) => r.row.agent_type === 'credential_use')
    expect(companions.length, 'ingest emitted no companion; step 8 changed').toBeGreaterThan(0)

    const byId = new Map(rows.map((r) => [String(r.row.id), asTargetRow(r)]))
    const sourceOf: SourceLookup = (id) => byId.get(id)
    const companion = companions[0]
    expect((companion.data._ingest as Record<string, unknown>).producer).toBe('derived')
    expect(companion.data._causes).toEqual([String(source[0].row.id)])

    // The source's answer, not the companion's own fields: the companion is
    // stamped `explicit` by the pipeline, and the answer must say `extracted`.
    expect(determinedTarget(asTargetRow(companion), sourceOf)).toEqual({ target: HOST, basis: 'extracted' })
    expect(classifyTarget(asTargetRow(companion), scope, sourceOf)).toEqual({
      relation: 'in-scope', target: HOST, basis: 'extracted', matchedBy: HOST
    })
  })

  // FR-022 item 3, and its boundary. The built-in terminal writes a
  // `session_start` and a `session_end` with the same `terminalId` and no
  // command anywhere (src/main/terminal-manager.ts; it writes no
  // `session_output`), so both stay `none`: the rule reads a start row's stored
  // target, and that start row has none to hand on. A PTY pane is not a
  // session opened against a host.
  sqlite.it('a built-in terminal\'s session rows stay none: its start row has no target to hand on', async () => {
    const { rows } = await ingestInto('builtin-session', [HOST], [
      shell({ subtype: 'session_start', source: 'builtin-terminal', terminalId: 'pty-1', shell: '/bin/zsh', pid: 41 }),
      shell({ subtype: 'session_end', source: 'builtin-terminal', terminalId: 'pty-1', exitCode: 0, pid: 41 })
    ])
    for (const subtype of ['session_start', 'session_end']) {
      const found = ofSubtype(rows, subtype)
      expect(found, subtype).toHaveLength(1)
      expect(viaOf(found[0]), subtype).toBe('none')
      expect(found[0].row.target_id, subtype).toBeNull()
    }
  })

  // T061: the recorded target is the final destination.
  sqlite.it('T061: ssh -J is filed under the final destination, never the jump host', async () => {
    const command = 'ssh -J me@jump.mine admin@10.0.0.9'
    const { rows, dir } = await ingestInto('ssh-jump', ['10.0.0.9'], [
      shell({ subtype: 'command_start', command, command_id: 'c5', terminalId: 't1' })
    ])
    const scope = scopeOf(dir)
    const start = ofSubtype(rows, 'command_start')
    expect(start).toHaveLength(1)
    expect(classifyTarget(asTargetRow(start[0]), scope)).toMatchObject({ relation: 'in-scope', target: '10.0.0.9' })
    expect(JSON.stringify(classifyTarget(asTargetRow(start[0]), scope))).not.toContain('jump.mine')
  })

  sqlite.it('a pivot command is filed under the pivot host, and proxychains under the tool target', async () => {
    // The second half of T004's point 6, and it already holds: `ssh -D` names
    // the operator's own pivot as its own target (FR-022 item 4), and the
    // command run through it is classified by the tool's argument.
    const { rows, dir } = await ingestInto('pivot', ['10.0.0.12'], [
      shell({ subtype: 'command_start', command: 'ssh -D 1080 me@pivot.mine', command_id: 'c6', terminalId: 't1' }),
      shell({ subtype: 'command_start', command: 'proxychains nmap 10.0.0.12', command_id: 'c7', terminalId: 't1' })
    ])
    const scope = scopeOf(dir)
    const starts = ofSubtype(rows, 'command_start')
    expect(starts).toHaveLength(2)
    const pivot = starts.find((r) => String(r.data.command).includes('-D 1080'))
    const proxied = starts.find((r) => String(r.data.command).startsWith('proxychains'))
    expect(pivot, 'the pivot command row is missing').toBeTruthy()
    expect(proxied, 'the proxychains row is missing').toBeTruthy()

    expect(classifyTarget(asTargetRow(pivot!), scope)).toMatchObject({ relation: 'out-of-scope', target: 'pivot.mine' })
    expect(classifyTarget(asTargetRow(proxied!), scope)).toEqual({
      relation: 'in-scope', target: '10.0.0.12', basis: 'extracted', matchedBy: '10.0.0.12'
    })
    expect(JSON.stringify(classifyTarget(asTargetRow(proxied!), scope))).not.toContain('pivot.mine')
  })
})
