// @vitest-environment jsdom
//
// The first-run HTTP capture card (HttpCaptureStep). Opening a project starts
// no capture (Spec 019), so the card is where the operator starts it. Two things
// must hold: a failed start stays visible, and a stopped proxy offers Start.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { HttpCaptureStep } from '../src/renderer/src/components/HttpCaptureStep'

const proxy = (over: Partial<ManagedProxyStatus> = {}): ManagedProxyStatus =>
  ({ state: 'stopped', url: null, ...over }) as ManagedProxyStatus

function mount(status: ManagedProxyStatus, options: { missing?: boolean } = {}): { start: ReturnType<typeof vi.fn>; prepare: ReturnType<typeof vi.fn> } {
  const start = vi.fn(async () => proxy({ state: 'running', url: 'http://127.0.0.1:8080' }))
  const prepare = vi.fn()
  ;(window as unknown as { redlog: unknown }).redlog = {
    runtime: {
      preflight: vi.fn(async () => ({
        platform: 'linux',
        shell: { name: 'zsh', hookId: 'shell-zsh' },
        checks: [{ id: 'mitmdump', found: !options.missing, neededFor: ['mitmproxy'], remediation: 'uv tool install mitmproxy' }]
      })),
      install: vi.fn()
    },
    httpCapture: {
      status: vi.fn(async () => status),
      start,
      stop: vi.fn(),
      verifyInBrowser: vi.fn(),
      onVerify: () => () => {}
    },
    config: { get: async () => ({}), save: vi.fn(async () => true) },
    clipboard: { writeText: vi.fn(async () => true), readText: async () => '' },
    app: { openExternal: vi.fn() }
  }
  render(<I18nProvider><HttpCaptureStep onPrepare={prepare} /></I18nProvider>)
  return { start, prepare }
}

beforeEach(() => { localStorage.setItem('redlog-locale', 'zh-TW') })
afterEach(() => { cleanup(); localStorage.clear() })

describe('the HTTP card after the start button', () => {
  it('returns missing HTTP tools to the same preparation entry without claiming verification', async () => {
    const { prepare } = mount(proxy({ state: 'unavailable' }), { missing: true })
    ;(await screen.findByTestId('first-run-http-prepare')).click()
    expect(prepare).toHaveBeenCalledOnce()
    expect(window.redlog.runtime.install).not.toHaveBeenCalled()
    expect(screen.getByTestId('first-run-http-status').textContent).toBe('○ 尚未驗證')
  })

  it('does not offer to start a proxy that is already running', async () => {
    mount(proxy({ state: 'running', url: 'http://127.0.0.1:8080' }))
    await screen.findByTestId('first-run-http-checks')
    expect(screen.queryByText('開始 HTTP 擷取')).toBeNull()
  })

  it('offers Start when stopped, matching the settings control', async () => {
    const { start } = mount(proxy({ state: 'stopped' }))
    const restart = await screen.findByTestId('first-run-http-restart')
    expect(restart.textContent).toBe('啟動 HTTP 擷取')
    expect(screen.queryByText('開始 HTTP 擷取')).toBeNull()
    restart.click()
    await waitFor(() => expect(start).toHaveBeenCalled())
  })

  it('offers Retry after installing the dependency if proxy status is still unavailable', async () => {
    const { start } = mount(proxy({ state: 'unavailable', error: 'mitmdump was missing at project open' }))
    // The card renders with a stopped status (Start) until its first check
    // returns, so wait for the status it was given before reading the label.
    await waitFor(() => expect(screen.getByTestId('first-run-http-restart').textContent).toBe('重試'))
    screen.getByTestId('first-run-http-restart').click()
    await waitFor(() => expect(start).toHaveBeenCalledOnce())
    expect(screen.queryByTestId('first-run-http-prepare')).toBeNull()
  })

  it('shows why a failed start failed, beside the restart', async () => {
    mount(proxy({ state: 'failed', error: 'port 8080 held by burpsuite (pid 4412)' }))
    const card = await screen.findByTestId('first-run-http')
    expect(card.textContent).toContain('burpsuite')
    expect(await screen.findByTestId('first-run-http-restart')).toBeTruthy()
  })
})
