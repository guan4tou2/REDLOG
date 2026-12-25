// C2.1: the read-only environment scan. Each probe answers on its own; a
// result is "found" or "set up", never "verified".
import { describe, expect, it, vi } from 'vitest'
import { scanEnvironment, UPSTREAM_PORT, type EnvironmentProbes } from '../src/core/environment-scan'

const shellHook = (id: string, name: string, installed: boolean, extra: Partial<{ builtin: boolean; available: boolean; agentType: string }> = {}) =>
  ({ id, name, agentType: 'shell', builtin: true, available: true, installed, ...extra })

function probes(over: Partial<EnvironmentProbes> = {}): EnvironmentProbes {
  return {
    hooks: async () => [shellHook('shell-zsh', 'zsh', false), shellHook('shell-bash', 'bash', true)],
    onPath: (cmd) => cmd === 'tmux',
    listening: async () => true,
    holder: async () => 'java (PID 4242)',
    agentSources: async () => [
      { id: 'claude-code', root: '/h/.claude/projects', detected: true },
      { id: 'codex', root: '/h/.codex/sessions', detected: false }
    ],
    agentConnected: async (id) => id === 'claude-code',
    loginShell: '/bin/zsh',
    now: () => 1_700_000_000_000,
    ...over
  }
}

const byId = async (p: EnvironmentProbes) => Object.fromEntries((await scanEnvironment(p)).items.map((i) => [i.id, i]))

describe('scanEnvironment', () => {
  it('answers every item, in a fixed order', async () => {
    const scan = await scanEnvironment(probes())
    expect(scan.checkedAt).toBe(1_700_000_000_000)
    expect(scan.items.map((i) => i.id)).toEqual(['shell', 'tmux', 'proxy-8080', 'claude-code', 'codex'])
  })

  it('says set up, not verified, for a shell with its hook and an AI tool that is on', async () => {
    const items = await byId(probes())
    expect(items.shell).toMatchObject({ state: 'set-up', loginShell: 'zsh', action: 'settings/hooks',
      shells: [{ id: 'shell-zsh', name: 'zsh', installed: false }, { id: 'shell-bash', name: 'bash', installed: true }] })
    expect(items['claude-code']).toMatchObject({ state: 'set-up', root: '/h/.claude/projects', action: 'settings/agents' })
    expect(items.codex).toMatchObject({ state: 'absent', root: '/h/.codex/sessions' })
    for (const item of Object.values(items)) expect(['found', 'set-up', 'absent', 'unknown']).toContain(item.state)
  })

  it('lists only the built-in shell hooks this machine can run', async () => {
    const items = await byId(probes({ hooks: async () => [
      shellHook('shell-zsh', 'zsh', false),
      shellHook('shell-powershell', 'PowerShell', false, { available: false }),
      shellHook('plugin-shell', 'Plugin shell', true, { builtin: false }),
      { ...shellHook('mitmproxy', 'mitmproxy', true), agentType: 'http' }
    ] }))
    expect(items.shell).toMatchObject({ state: 'found', shells: [{ id: 'shell-zsh', name: 'zsh', installed: false }] })
  })

  it('finds the 8080 listener on 127.0.0.1 only, and keeps it when the holder cannot be named', async () => {
    const listening = vi.fn(async () => true)
    const items = await byId(probes({ listening, holder: async () => { throw new Error('lsof missing') } }))
    expect(listening).toHaveBeenCalledWith(UPSTREAM_PORT)
    expect(items['proxy-8080']).toEqual({ id: 'proxy-8080', state: 'found', action: 'settings/browser' })
    expect((await byId(probes({ listening: async () => false })))['proxy-8080'].state).toBe('absent')
  })

  it('a probe that throws is unknown with its reason, and the others still answer', async () => {
    const items = await byId(probes({
      hooks: async () => { throw new Error('rc read failed\nsecond line') },
      agentSources: async () => { throw new Error('plugin dir unreadable') }
    }))
    expect(items.shell).toEqual({ id: 'shell', state: 'unknown', error: 'rc read failed', action: 'settings/hooks' })
    expect(items['claude-code']).toMatchObject({ state: 'unknown', error: 'plugin dir unreadable' })
    expect(items.codex).toMatchObject({ state: 'unknown', error: 'plugin dir unreadable' })
    expect(items.tmux.state).toBe('found')
    expect(items['proxy-8080'].state).toBe('found')
  })

  it('without a project to ask, a detected AI tool is found, not set up', async () => {
    const items = await byId(probes({ agentConnected: undefined }))
    expect(items['claude-code'].state).toBe('found')
  })
})
