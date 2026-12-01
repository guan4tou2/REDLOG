// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import CaptureControlPage from '../src/renderer/src/components/settings/CaptureControlPage'
import AgentsPanel from '../src/renderer/src/components/settings/AgentsPanel'
import type { ConfigState } from '../src/renderer/src/components/settings/SettingsShared'

// #590: a link that names a source lands on that source's row — the row is
// focused (and scrolled to), not just on the same page.

const agent = { agentKind: 'claude-code', pluginId: 'official-ai-claude-code', name: 'Claude Code', state: 'installed', installationId: 'i1' }
const config = { engagement: { id: 'p1' }, packs: { hostMonitors: true }, packMembers: {}, screenshot: {}, agentTailer: { sources: {} } } as unknown as ConfigState

function stubBridge(): void {
  Object.assign(window, { redlog: {
    platform: 'linux',
    plugins: { officialAgents: async () => [agent], list: async () => [
      { id: 'official-ai-claude-code', status: 'active', source: 'bundled' }, { id: 'pack-host-monitors', status: 'active', source: 'bundled' }
    ] },
    agents: { sources: async () => [{ id: 'claude-code', label: 'Claude Code', root: '/x', detected: true }], sessions: async () => [] },
    capture: { health: async () => ({ sources: [] }) },
    hooks: { detect: async () => [] },
    events: { onNewBatch: () => () => {} }
  } })
  Element.prototype.scrollIntoView = vi.fn()
}

function page(focusSource: string | null, onFocusHandled = vi.fn()): ReturnType<typeof render> {
  return render(<I18nProvider><CaptureControlPage config={config} setConfig={() => {}} t={k => k} focusSource={focusSource} onFocusHandled={onFocusHandled} /></I18nProvider>)
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })
describe('Capture sources page: landing on a source row', () => {
  it('focuses the screenshot group for the screenshot source', async () => {
    stubBridge()
    const onFocusHandled = vi.fn()
    const { container } = page('screenshot', onFocusHandled)
    const row = container.querySelector<HTMLElement>('[data-source-id="screenshot"]')!
    await waitFor(() => expect(document.activeElement).toBe(row))
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    expect(onFocusHandled).toHaveBeenCalled()
  })

  // The AI tools have a page of their own; Settings sends an `agent-<kind>`
  // link there (renderer-smoke covers the routing) and the panel lands on the row.
  it('focuses the agent row for agent-<kind> once the catalog has loaded', async () => {
    stubBridge()
    const onFocusHandled = vi.fn()
    const { container } = render(<I18nProvider><AgentsPanel config={config} setConfig={() => {}} t={k => k} focusAgentKind="claude-code" onFocusHandled={onFocusHandled} /></I18nProvider>)
    await waitFor(() => expect(document.activeElement).toBe(container.querySelector('[data-source-id="agent-claude-code"]')))
    expect(document.activeElement?.getAttribute('data-testid')).toBe('agent-source-claude-code')
    await waitFor(() => expect(onFocusHandled).toHaveBeenCalled())
  })

  it('draws no AI row on the capture sources page, and does not hold an agent link', async () => {
    stubBridge()
    const onFocusHandled = vi.fn()
    const { container } = page('agent-claude-code', onFocusHandled)
    await waitFor(() => expect(container.querySelector('[data-source-id="file-watcher"]')).not.toBeNull())
    expect(container.querySelector('[data-source-id^="agent-"]')).toBeNull()
  })

  it('focuses a host-monitor member row', async () => {
    stubBridge()
    const { container } = page('file-watcher')
    await waitFor(() => expect(document.activeElement).toBe(container.querySelector('[data-source-id="file-watcher"]')))
  })

  // The jump bar (#557) was four buttons whose labels were the four group
  // titles right below them: an index of a page that fits its own titles.
  it('draws no jump bar above the groups', async () => {
    stubBridge()
    const { container } = page(null)
    await waitFor(() => expect(container.querySelector('[data-source-id="screenshot"]')).not.toBeNull())
    expect(container.querySelector('nav')).toBeNull()
    expect(container.querySelector('[data-testid^="capture-jump-"]')).toBeNull()
  })

  it('does not move focus when no source is named', async () => {
    stubBridge()
    const onFocusHandled = vi.fn()
    page(null, onFocusHandled)
    await new Promise(r => setTimeout(r, 50))
    expect(document.activeElement).toBe(document.body)
    expect(onFocusHandled).not.toHaveBeenCalled()
  })
})
