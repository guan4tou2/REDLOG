// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import AgentsPanel from '../src/renderer/src/components/settings/AgentsPanel'
import PluginsPanel from '../src/renderer/src/components/settings/PluginsPanel'
import { _resetCaptureHealth } from '../src/renderer/src/lib/captureHealthStore'
import en from '../src/renderer/src/i18n/en.json'

// The Plugins page and the AI agent capture page install through one helper.
// What that means to the operator: the same refusal reads the same on both.

const t = (key: string, vars?: Record<string, string | number>): string =>
  ((en as Record<string, string>)[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars?.[k] ?? ''))

vi.mock('../src/renderer/src/hooks/useContainerWidth', () => ({ useContainerWidth: () => [() => undefined, NaN] }))
const toasts: Array<{ message: string; opts: { detail?: string } }> = []
vi.mock('../src/renderer/src/components/Toast', () => ({
  toast: (message: string, opts: { detail?: string }) => { toasts.push({ message, opts }) },
  toastUndo: () => undefined
}))

const entry = { agentKind: 'codex', pluginId: 'official-ai-codex', name: 'Codex', source: {}, state: 'not-installed' }
const api = {
  list: vi.fn(), reload: vi.fn(), openFolder: vi.fn(), setEnabled: vi.fn(), grant: vi.fn(), revoke: vi.fn(),
  officialAgents: vi.fn(), installOfficialAgent: vi.fn(), uninstallOfficialAgent: vi.fn()
}
const snapshot = { verdict: 'healthy', hasRecorded: false, sources: [], lastEventAt: null, checkedAt: Date.now(), dbErrorTotal: 0, dbErrorFirstAt: null }
const config = { engagement: { id: 'p' }, agentTailer: { sources: {} } } as never

describe('one install helper behind two pages', () => {
  beforeEach(() => {
    _resetCaptureHealth(); toasts.length = 0
    Object.values(api).forEach((f) => f.mockReset())
    api.list.mockResolvedValue([]); api.officialAgents.mockResolvedValue([entry])
    ;(window as unknown as { redlog: unknown }).redlog = {
      plugins: api, capture: { health: vi.fn(async () => snapshot) },
      agents: { sessions: async () => [], sources: async () => [] }, hookConfig: { pickPath: vi.fn() }
    }
  })
  afterEach(() => cleanup())

  for (const failure of [
    { name: 'a refused install', arrange: () => api.installOfficialAgent.mockResolvedValue({ ok: false, error: 'disk full' }), detail: 'disk full' },
    { name: 'a thrown install', arrange: () => api.installOfficialAgent.mockRejectedValue(new Error('ipc closed')), detail: 'ipc closed' }
  ]) {
    it(`${failure.name} reads the same on both pages`, async () => {
      failure.arrange()
      const plugins = render(<PluginsPanel t={t} config={config} />)
      fireEvent.click(await screen.findByTestId('plugin-details-official-ai-codex'))
      fireEvent.click(screen.getByTestId('plugin-install-official-ai-codex'))
      await waitFor(() => expect(toasts).toHaveLength(1))
      const onPlugins = toasts[0]
      plugins.unmount(); cleanup()

      render(<AgentsPanel t={t} config={config} setConfig={() => undefined} />)
      fireEvent.click(await screen.findByTestId('agent-install-codex'))
      const row = screen.getByTestId('agent-source-codex')
      await waitFor(() => expect(within(row).getByRole('alert')).toBeTruthy())
      const text = within(row).getByRole('alert').textContent ?? ''
      expect(onPlugins.message).toBe('Could not install Codex')
      expect(onPlugins.opts.detail).toBe(failure.detail)
      expect(text).toContain(onPlugins.message)
      expect(text).toContain(onPlugins.opts.detail)
      expect(toasts).toHaveLength(1)
    })
  }
})
