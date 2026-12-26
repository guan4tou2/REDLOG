// @vitest-environment jsdom
import { useState } from 'react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/react'
import AgentsPanel from '../src/renderer/src/components/settings/AgentsPanel'

// #15: the cause bridge's row on the Claude Code integration. Off until the
// operator ticks it, machine-wide, and every state says what it is: loading,
// off, on, partly there, not offered on Windows, and a settings file it could
// not read.

const t = (key: string, vars?: Record<string, string | number>): string => vars ? `${key} ${JSON.stringify(vars)}` : key
const installed = { agentKind: 'claude-code', pluginId: 'official-ai-claude-code', name: 'Claude Code', state: 'installed', installationId: 'receipt-1' }
const OFF = { supported: true, state: 'off', settingsPath: '/home/op/.claude/settings.json' }
let status: ReturnType<typeof vi.fn>
let setBridge: ReturnType<typeof vi.fn>

function Harness() {
  const [config, setConfig] = useState({ engagement: { id: 'project-a' }, agentTailer: { sources: {} } })
  return <AgentsPanel t={t} config={config as never} setConfig={c => setConfig(c as never)} />
}
beforeEach(() => {
  status = vi.fn(async () => OFF)
  setBridge = vi.fn(async (on: boolean) => ({ ...OFF, state: on ? 'on' : 'off' }))
  ; (window as unknown as { redlog: unknown }).redlog = {
    plugins: { officialAgents: async () => [installed], list: async () => [{ id: 'official-ai-claude-code', status: 'active' }] },
    agents: { sessions: async () => [], sources: async () => [{ id: 'claude-code', label: 'Claude Code', root: '/h/.claude/projects', detected: true }], causeBridge: status, setCauseBridge: setBridge },
    hookConfig: { pickPath: async () => null },
    capture: { health: async () => ({ verdict: 'healthy', hasRecorded: false, sources: [], lastEventAt: null, checkedAt: Date.now(), dbErrorTotal: 0, dbErrorFirstAt: null }) }
  }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const toggle = (): HTMLInputElement => screen.getByTestId('agent-cause-bridge-toggle') as HTMLInputElement

describe('the cause bridge row', () => {
  it('is disabled while its state loads, then off, and says where the hooks go', async () => {
    // The panel can mount the row more than once while its own lists load, so
    // every pending read is answered and the row is looked up afresh.
    const pending: Array<(v: unknown) => void> = []
    status.mockImplementation(() => new Promise(r => { pending.push(r) }))
    render(<Harness />)
    const loading = await screen.findByTestId('agent-cause-bridge')
    expect(loading.getAttribute('data-state')).toBe('loading')
    expect(toggle().disabled).toBe(true)
    await waitFor(() => expect(pending.length).toBeGreaterThan(0))
    for (const resolve of pending.splice(0)) resolve(OFF)
    status.mockImplementation(async () => OFF)
    await waitFor(() => expect(screen.getByTestId('agent-cause-bridge').getAttribute('data-state')).toBe('off'))
    const row = screen.getByTestId('agent-cause-bridge')
    expect(toggle().checked).toBe(false)
    expect(toggle().disabled).toBe(false)
    expect(within(row).getByText(/settings\.agents\.causeBridgeNote/).textContent).toContain('/home/op/.claude/settings.json')
    expect(setBridge).not.toHaveBeenCalled()
  })

  it('turns on and off only when ticked', async () => {
    render(<Harness />)
    await waitFor(() => expect(screen.getByTestId('agent-cause-bridge').getAttribute('data-state')).toBe('off'))
    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().checked).toBe(true))
    expect(setBridge).toHaveBeenLastCalledWith(true)
    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().checked).toBe(false))
    expect(setBridge).toHaveBeenLastCalledWith(false)
  })

  it('says when some hooks are missing', async () => {
    status.mockResolvedValue({ ...OFF, state: 'partial' })
    render(<Harness />)
    expect((await screen.findByText('settings.agents.causeBridgePartial')).getAttribute('role')).toBe('status')
    expect(toggle().checked).toBe(false)
  })

  it('is not offered on Windows', async () => {
    status.mockResolvedValue({ ...OFF, supported: false })
    render(<Harness />)
    await screen.findByText('settings.agents.causeBridgeUnsupported')
    expect(toggle().disabled).toBe(true)
  })

  it('shows why the settings could not be read, and why a change failed', async () => {
    status.mockResolvedValue({ ...OFF, error: 'settings.json is not a JSON object' })
    const { unmount } = render(<Harness />)
    expect((await screen.findByRole('alert')).textContent).toBe('settings.agents.causeBridgeError settings.json is not a JSON object')
    expect(toggle().disabled).toBe(true)
    unmount()
    status.mockResolvedValue(OFF)
    setBridge.mockRejectedValue(new Error('EACCES'))
    render(<Harness />)
    await waitFor(() => expect(toggle().disabled).toBe(false))
    fireEvent.click(toggle())
    expect((await screen.findByRole('alert')).textContent).toBe('settings.agents.causeBridgeError EACCES')
    expect(toggle().checked).toBe(false)
  })

  it('is only on the Claude Code row', async () => {
    const codex = { ...installed, agentKind: 'codex', pluginId: 'official-ai-codex', name: 'Codex' }
    const redlog = (window as unknown as { redlog: { plugins: { officialAgents: unknown } } }).redlog
    redlog.plugins.officialAgents = async () => [codex]
    render(<Harness />)
    await screen.findByTestId('agent-source-codex')
    expect(screen.queryByTestId('agent-cause-bridge')).toBeNull()
    expect(status).not.toHaveBeenCalled()
  })
})
