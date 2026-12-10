// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import BrowserPanel from '../src/renderer/src/components/settings/BrowserPanel'
import CaptureControlPage from '../src/renderer/src/components/settings/CaptureControlPage'
import type { ConfigState } from '../src/renderer/src/components/settings/SettingsShared'
import en from '../src/renderer/src/i18n/en.json'
import zh from '../src/renderer/src/i18n/zh-TW.json'

// #6, owner ruling 70 (2026-12-10): what HTTP capture cannot record is stated
// beside the switch that starts it, closed until asked for. The same ruling
// adds the poll interval to the connection monitor's warning.

const key = (k: string): string => k
const words = (table: Record<string, string>) => (k: string, params?: Record<string, unknown>): string =>
  (table[k] ?? k).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? ''))

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('settings: what HTTP capture does not see', () => {
  it('lists the four cases under one line that starts closed', async () => {
    Object.assign(window, { redlog: {
      browser: { detect: async () => null },
      httpCapture: { status: async () => ({ state: 'stopped', url: null }) }
    } })
    render(<I18nProvider><BrowserPanel t={key} config={{} as never} setConfig={() => {}} /></I18nProvider>)
    const box = await screen.findByTestId('http-capture-limits') as HTMLDetailsElement
    expect(box.open).toBe(false)
    expect(box.querySelector('summary')?.textContent).toBe('settings.httpCaptureLimits')
    expect([...box.querySelectorAll('li')].map(li => li.textContent)).toEqual([
      'settings.httpCaptureLimitsNoProxy',
      'settings.httpCaptureLimitsUntrusted',
      'settings.httpCaptureLimitsHttp3',
      'settings.httpCaptureLimitsDns'
    ])
  })
})

describe('settings: the connection monitor says how often it reads', () => {
  const shows = async (pollMs: number | undefined, table: Record<string, string>, text: string): Promise<void> => {
    Object.assign(window, { redlog: {
      platform: 'linux',
      plugins: { officialAgents: async () => [], list: async () => [{ id: 'pack-host-monitors', status: 'active', source: 'bundled' }] },
      agents: { sources: async () => [], sessions: async () => [] },
      capture: { health: async () => ({ sources: [] }) },
      hooks: { detect: async () => [] },
      events: { onNewBatch: () => () => {} }
    } })
    Element.prototype.scrollIntoView = vi.fn()
    const config = {
      engagement: { id: 'p1' }, packs: { hostMonitors: true }, packMembers: {}, screenshot: {},
      agentTailer: { sources: {} }, connectionMonitor: pollMs === undefined ? {} : { pollMs }
    } as unknown as ConfigState
    const { container } = render(<I18nProvider><CaptureControlPage config={config} setConfig={() => {}} t={words(table)} focusSource={null} onFocusHandled={() => {}} /></I18nProvider>)
    await waitFor(() => expect(container.textContent).toContain(text))
    cleanup()
  }

  it('quotes the default of two seconds, in both languages', async () => {
    await shows(undefined, en, 'read every 2 s, and a shorter connection can be missed')
    await shows(undefined, zh, '每 2 秒讀一次，更短的連線可能漏掉')
  })

  it('quotes the configured interval, and the one-second floor below it', async () => {
    await shows(5000, en, 'read every 5 s')
    await shows(200, en, 'read every 1 s')
  })
})
