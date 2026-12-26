import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  causeBridgeFootprint, causeBridgeState, causeBridgeStatus, causeCommand, claudeSettingsPath, refreshCauseScripts, removeCauseBridgeHooks,
  setCauseBridge, withCauseHooks, withoutCauseHooks,
  type BridgePaths, type ClaudeSettings
} from '../src/core/agent-cause-bridge'

// #15: what turning the Claude Code cause bridge on and off does to Claude
// Code's settings. The operator's own hooks are never touched, an entry is
// RedLog's only by its exact command, and nothing the agent waits on is added
// except the two steps that must happen before a command runs.

const SCRIPT = '/home/op/.redlog/agent-cause/redlog-agent-cause.sh'
const OPERATOR: ClaudeSettings = {
  model: 'opus',
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/home/op/bin/my-guard.sh' }] }],
    // Contains RedLog's path as a substring: still the operator's.
    PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `echo ${SCRIPT} done` }] }]
  }
}

describe('the settings entries', () => {
  it('adds one entry per step, after the operator\'s, and only two that Claude Code waits for', () => {
    const next = withCauseHooks(OPERATOR, SCRIPT)
    expect(next.model).toBe('opus')
    const hooks = next.hooks as Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>
    expect(hooks.PreToolUse[0]).toEqual((OPERATOR.hooks as Record<string, unknown[]>).PreToolUse[0])
    expect(hooks.PreToolUse[1]).toEqual({ matcher: 'Bash', hooks: [{ type: 'command', command: `sh '${SCRIPT}' pre`, timeout: 5 }] })
    const ours = Object.entries(hooks).flatMap(([event, groups]) => groups.flatMap((g) => g.hooks
      .filter((h) => typeof h.command === 'string' && h.command.startsWith('sh '))
      .map((h) => ({ event, async: h.async === true }))))
    expect(ours.filter((h) => !h.async).map((h) => h.event).sort()).toEqual(['PreToolUse', 'SessionStart'])
    expect(ours).toHaveLength(7)
    expect(causeBridgeState(next, SCRIPT)).toBe('on')
  })

  it('adds nothing twice', () => {
    const once = withCauseHooks(OPERATOR, SCRIPT)
    expect(withCauseHooks(once, SCRIPT)).toEqual(once)
  })

  it('takes out exactly its own entries, and the groups that held only them', () => {
    expect(withoutCauseHooks(withCauseHooks(OPERATOR, SCRIPT), SCRIPT)).toEqual(OPERATOR)
    expect(withoutCauseHooks(withCauseHooks({}, SCRIPT), SCRIPT)).toEqual({ hooks: {} })
  })

  it('reads a settings file with some entries gone as partial', () => {
    const next = withCauseHooks({}, SCRIPT)
    delete (next.hooks as Record<string, unknown>).Stop
    expect(causeBridgeState(next, SCRIPT)).toBe('partial')
    expect(causeBridgeState(OPERATOR, SCRIPT)).toBe('off')
  })

  it('refuses a path it would have to escape', () => {
    expect(() => causeCommand("/home/o'p/x.sh", 'pre')).toThrow(/single quote/)
  })

  it('finds Claude Code\'s settings where CLAUDE_CONFIG_DIR puts them', () => {
    expect(claudeSettingsPath({ CLAUDE_CONFIG_DIR: '/cfg' }, '/home/op')).toBe(path.join('/cfg', 'settings.json'))
    expect(claudeSettingsPath({}, '/home/op')).toBe(path.join('/home/op', '.claude', 'settings.json'))
  })
})

describe('turning it on and off', () => {
  let dir: string
  let paths: BridgePaths
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-bridge-'))
    paths = {
      settingsPath: path.join(dir, 'claude', 'settings.json'),
      installDir: path.join(dir, 'redlog', 'agent-cause'),
      hooksDir: path.resolve(__dirname, '../hooks'),
      platform: process.platform === 'win32' ? 'linux' : process.platform
    }
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('copies the scripts, writes the entries, and keeps the operator\'s settings', () => {
    fs.mkdirSync(path.dirname(paths.settingsPath), { recursive: true })
    fs.writeFileSync(paths.settingsPath, JSON.stringify(OPERATOR))
    const on = setCauseBridge(true, paths)
    expect(on).toMatchObject({ supported: true, state: 'on' })
    for (const name of ['redlog-agent-cause.sh', 'redlog-agent-cause-env.sh']) {
      expect(fs.readFileSync(path.join(paths.installDir, name), 'utf-8')).toBe(fs.readFileSync(path.join(paths.hooksDir, name), 'utf-8'))
    }
    const off = setCauseBridge(false, paths)
    expect(off.state).toBe('off')
    expect(JSON.parse(fs.readFileSync(paths.settingsPath, 'utf-8'))).toEqual(OPERATOR)
  })

  it('refreshes the installed scripts at launch only while it is on', () => {
    expect(refreshCauseScripts(paths)).toBe(false)
    expect(fs.existsSync(paths.installDir)).toBe(false)
    setCauseBridge(true, paths)
    const installed = path.join(paths.installDir, 'redlog-agent-cause.sh')
    expect(refreshCauseScripts(paths)).toBe(false)
    fs.writeFileSync(installed, 'old')
    expect(refreshCauseScripts(paths)).toBe(true)
    expect(fs.readFileSync(installed, 'utf-8')).toBe(fs.readFileSync(path.join(paths.hooksDir, 'redlog-agent-cause.sh'), 'utf-8'))
  })

  it('leaves a settings file that is not JSON alone and says why', () => {
    fs.mkdirSync(path.dirname(paths.settingsPath), { recursive: true })
    fs.writeFileSync(paths.settingsPath, '{ not json')
    expect(() => setCauseBridge(true, paths)).toThrow()
    expect(fs.readFileSync(paths.settingsPath, 'utf-8')).toBe('{ not json')
    expect(causeBridgeStatus(paths)).toMatchObject({ state: 'off', error: expect.any(String) })
  })

  // Security review of #354 (d0365330), low 2: a settings file that is a
  // symlink (a dotfiles checkout) stays a link; the real file is written.
  it.skipIf(process.platform === 'win32')('writes through a symlinked settings file and keeps the link', () => {
    const real = path.join(dir, 'dotfiles', 'claude-settings.json')
    fs.mkdirSync(path.dirname(real), { recursive: true })
    fs.writeFileSync(real, JSON.stringify(OPERATOR))
    fs.mkdirSync(path.dirname(paths.settingsPath), { recursive: true })
    fs.symlinkSync(real, paths.settingsPath)
    const script = path.join(paths.installDir, 'redlog-agent-cause.sh')
    setCauseBridge(true, paths)
    expect(fs.lstatSync(paths.settingsPath).isSymbolicLink()).toBe(true)
    expect(causeBridgeState(JSON.parse(fs.readFileSync(real, 'utf-8')), script)).toBe('on')
    setCauseBridge(false, paths)
    expect(fs.lstatSync(paths.settingsPath).isSymbolicLink()).toBe(true)
    expect(JSON.parse(fs.readFileSync(real, 'utf-8'))).toEqual(OPERATOR)
    for (const d of [path.dirname(real), path.dirname(paths.settingsPath)]) {
      expect(fs.readdirSync(d).filter((f) => f.endsWith('.tmp'))).toEqual([])
    }
  })

  // Low 3: an edit Claude Code makes while RedLog writes is not lost, and a
  // failed write leaves no temporary file.
  it('works the change out again when the file changes before the rename', () => {
    fs.mkdirSync(path.dirname(paths.settingsPath), { recursive: true })
    fs.writeFileSync(paths.settingsPath, JSON.stringify(OPERATOR))
    const write = fs.writeFileSync
    let raced = false
    const spy = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, opts) => {
      write(file, data, opts)
      if (!raced && /settings\.json\.redlog-.*\.tmp$/.test(String(file))) {
        raced = true
        write(paths.settingsPath, JSON.stringify({ ...OPERATOR, theme: 'dark' }))
      }
    })
    try { setCauseBridge(true, paths) } finally { spy.mockRestore() }
    const after = JSON.parse(fs.readFileSync(paths.settingsPath, 'utf-8')) as ClaudeSettings
    expect(after.theme).toBe('dark')
    expect(causeBridgeState(after, path.join(paths.installDir, 'redlog-agent-cause.sh'))).toBe('on')
    expect(fs.readdirSync(path.dirname(paths.settingsPath)).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('removes its temporary file when the rename fails, and leaves the settings as they were', () => {
    fs.mkdirSync(path.dirname(paths.settingsPath), { recursive: true })
    fs.writeFileSync(paths.settingsPath, JSON.stringify(OPERATOR))
    const rename = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(to)) === 'settings.json') throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' })
      rename(from, to)
    })
    try { expect(() => setCauseBridge(true, paths)).toThrow(/EXDEV/) } finally { spy.mockRestore() }
    expect(JSON.parse(fs.readFileSync(paths.settingsPath, 'utf-8'))).toEqual(OPERATOR)
    expect(fs.readdirSync(path.dirname(paths.settingsPath))).toEqual(['settings.json'])
  })

  // Low 1: the settings path at removal may not be the one at install (a
  // Finder-launched app does not see the shell's CLAUDE_CONFIG_DIR). The
  // file the entries went to is recorded, and removal reads it.
  it('removes the entries from the file it wrote them to, wherever the settings path points now', () => {
    const other = path.join(dir, 'config-dir', 'settings.json')
    const script = path.join(paths.installDir, 'redlog-agent-cause.sh')
    setCauseBridge(true, { ...paths, settingsPath: other })
    expect(removeCauseBridgeHooks(paths)).toEqual({ removed: [other], unreadable: [], failed: [] })
    expect(causeBridgeState(JSON.parse(fs.readFileSync(other, 'utf-8')), script)).toBe('off')
  })

  it('without the record, looks at both the CLAUDE_CONFIG_DIR file and the home default', () => {
    const home = path.join(dir, 'home', '.claude', 'settings.json')
    setCauseBridge(true, { ...paths, settingsPath: home })
    fs.rmSync(path.join(paths.installDir, 'settings-path'))
    expect(removeCauseBridgeHooks({ ...paths, homeSettingsPath: home })).toEqual({ removed: [home], unreadable: [], failed: [] })
  })

  // Low 4: a settings file that is not JSON is left as it was, and the caller
  // is told the bridge may still be on there.
  it('says where the bridge may still be on when its settings file is not JSON', () => {
    setCauseBridge(true, paths)
    fs.writeFileSync(paths.settingsPath, '{ broken')
    expect(removeCauseBridgeHooks(paths)).toEqual({ removed: [], unreadable: [paths.settingsPath], failed: [] })
    expect(fs.readFileSync(paths.settingsPath, 'utf-8')).toBe('{ broken')
    expect(causeBridgeFootprint(paths)).toMatchObject({ files: [], unreadable: [paths.settingsPath] })
  })

  it('names only the file it wrote to, not another settings file that is not JSON', () => {
    const home = path.join(dir, 'home', '.claude', 'settings.json')
    fs.mkdirSync(path.dirname(home), { recursive: true })
    fs.writeFileSync(home, '{ broken')
    const withHome = { ...paths, homeSettingsPath: home }
    setCauseBridge(true, paths)
    expect(causeBridgeFootprint(withHome)).toMatchObject({ files: [paths.settingsPath], unreadable: [] })
    expect(removeCauseBridgeHooks(withHome)).toEqual({ removed: [paths.settingsPath], unreadable: [], failed: [] })
    // Turned on before RedLog kept a record: any file it may be in is named.
    setCauseBridge(true, paths)
    fs.rmSync(path.join(paths.installDir, 'settings-path'))
    expect(causeBridgeFootprint(withHome).unreadable).toEqual([home])
  })

  // Re-review of #354, fix 2: a write that fails is its own reason, not "not
  // JSON", and the record stays so a later Restore finds the file.
  it('reports a settings file it could not write apart from one that is not JSON', () => {
    setCauseBridge(true, paths)
    const rename = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(to)) === 'settings.json') throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      rename(from, to)
    })
    let result
    try { result = removeCauseBridgeHooks(paths) } finally { spy.mockRestore() }
    expect(result).toEqual({ removed: [], unreadable: [], failed: [{ file: paths.settingsPath, reason: 'EACCES: permission denied' }] })
    expect(fs.existsSync(path.join(paths.installDir, 'settings-path'))).toBe(true)
  })

  // Re-review of #354, fix 3: the record is trusted only as an absolute path
  // to a file called settings.json.
  it('ignores a record that names anything but an absolute settings.json', () => {
    const script = path.join(paths.installDir, 'redlog-agent-cause.sh')
    setCauseBridge(true, paths)
    setCauseBridge(false, paths)
    const decoy = path.join(dir, 'elsewhere', 'other.json')
    fs.mkdirSync(path.dirname(decoy), { recursive: true })
    const held = JSON.stringify(withCauseHooks(OPERATOR, script))
    fs.writeFileSync(decoy, held)
    const marker = path.join(paths.installDir, 'settings-path')
    for (const text of [decoy, 'claude/settings.json', path.join(dir, 'settings.json.bak')]) {
      fs.writeFileSync(marker, `${text}\n`)
      expect(causeBridgeFootprint(paths).files).toEqual([])
      expect(removeCauseBridgeHooks(paths).removed).toEqual([])
    }
    expect(fs.readFileSync(decoy, 'utf-8')).toBe(held)
  })

  it('is not offered on Windows', () => {
    const win = { ...paths, platform: 'win32' as const }
    expect(causeBridgeStatus(win).supported).toBe(false)
    expect(() => setCauseBridge(true, win)).toThrow(/Windows/)
    expect(fs.existsSync(paths.settingsPath)).toBe(false)
  })
})
