import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeRuntimeStateOnUninstall } from '../src/main/uninstall-cleanup'

// After an uninstall, ~/.redlog kept api-port and active-identity.json, and a
// shell that still had the hook loaded read them as a RedLog running with a
// project open (#102).

describe('removeRuntimeStateOnUninstall', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

  const home = (files: Record<string, string>): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-uninstall-'))
    dirs.push(dir)
    for (const [name, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
      fs.writeFileSync(path.join(dir, name), body)
    }
    return dir
  }

  it('removes what says RedLog is running, and the empty scratch files a hook left', () => {
    const dir = home({
      'api-port': '6660', 'active-identity.json': '{"engagementId":"e"}',
      '.curl-auth.123': '', '.reply.456': '',
      'api-token': 'tok', 'shell-hook.ps1': '#', 'pending/1.json': '{}', '.reply.789': 'still being written'
    })
    expect(removeRuntimeStateOnUninstall(dir).sort()).toEqual(['.curl-auth.123', '.reply.456', 'active-identity.json', 'api-port'])
    expect(fs.readdirSync(dir).sort()).toEqual(['.reply.789', 'api-token', 'pending', 'shell-hook.ps1'])
  })

  // Security review of #354, low 5: the uninstaller takes the cause bridge's
  // scripts too. Restore keeps them, as it keeps the rest of ~/.redlog.
  it('removes the Claude Code cause bridge\'s scripts', () => {
    const dir = home({ 'agent-cause/redlog-agent-cause.sh': '#', 'agent-cause/settings-path': '/x', 'api-token': 'tok' })
    expect(removeRuntimeStateOnUninstall(dir)).toEqual(['agent-cause'])
    expect(fs.readdirSync(dir)).toEqual(['api-token'])
  })

  // Re-review of #354, fix 1: while a settings file may still hold the
  // bridge's hooks, its scripts and record stay, so the hooks stay quiet.
  it('keeps the cause bridge\'s scripts while its hooks may still be on', () => {
    const dir = home({ 'agent-cause/redlog-agent-cause.sh': '#', 'agent-cause/settings-path': '/x/settings.json', 'api-port': '6660' })
    expect(removeRuntimeStateOnUninstall(dir, { keepCauseBridge: true })).toEqual(['api-port'])
    expect(fs.readdirSync(path.join(dir, 'agent-cause')).sort()).toEqual(['redlog-agent-cause.sh', 'settings-path'])
  })

  it('does nothing where there is no ~/.redlog', () => {
    expect(removeRuntimeStateOnUninstall(path.join(os.tmpdir(), 'redlog-no-such-dir-' + process.pid))).toEqual([])
  })
})
