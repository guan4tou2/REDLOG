import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  causeBridgeState, causeBridgeStatus, causeCommand, claudeSettingsPath, refreshCauseScripts, setCauseBridge, withCauseHooks, withoutCauseHooks,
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

  it('is not offered on Windows', () => {
    const win = { ...paths, platform: 'win32' as const }
    expect(causeBridgeStatus(win).supported).toBe(false)
    expect(() => setCauseBridge(true, win)).toThrow(/Windows/)
    expect(fs.existsSync(paths.settingsPath)).toBe(false)
  })
})
