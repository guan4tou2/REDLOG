// @vitest-environment jsdom
//
// The red item in the status bar used to pause capture on the first click. A
// first-time operator clicked it to read about the recording and stopped
// capture (owner decision 2026-11-19): while recording, the first click now
// shows the state, and pausing is the popover's button.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DashboardIssues } from '../src/renderer/src/components/DashboardIssues'
import { toast } from '../src/renderer/src/components/Toast'
import StatusBar from '../src/renderer/src/components/StatusBar'
import { I18nProvider } from '../src/renderer/src/i18n'
import { _resetCaptureHealth, refreshCaptureHealth } from '../src/renderer/src/lib/captureHealthStore'
import { _resetIssues } from '../src/renderer/src/lib/issues'

vi.mock('../src/renderer/src/components/Toast', async (orig) => ({
  ...(await orig<typeof import('../src/renderer/src/components/Toast')>()),
  toast: vi.fn(),
  toastUndo: vi.fn()
}))

const noop = (): void => {}
const toggle = vi.fn(async () => false)

function installBridge(recording: boolean | 'unknown', options: {
  createdAt?: number
  health?: () => Promise<unknown>
} = {}): void {
  const named: Record<string, Record<string, unknown>> = {
    capture: { health: options.health ?? (async () => ({ verdict: 'healthy', hasRecorded: true, sources: [], lastEventAt: Date.now(), checkedAt: Date.now(), dbErrorTotal: 0, dbErrorFirstAt: null })) },
    project: { active: async () => ({ name: 'acme-internal', createdAt: options.createdAt ?? Date.now() - 65_000 }) },
    recording: { get: recording === 'unknown' ? async () => { throw new Error('ipc') } : async () => recording, onChange: () => noop, toggle },
    overlay: { isVisible: async () => false, onVisibilityChanged: () => noop },
    ip: { getStatus: async () => null, onStatus: () => noop }
  }
  const area = (name: string): unknown => new Proxy(named[name] ?? {}, {
    get: (target, fn: string) => fn in target ? target[fn] : fn.startsWith('on') ? () => noop : async () => undefined
  })
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy({}, { get: (_t, name: string) => area(name) })
}

async function show(recording: boolean | 'unknown', locale = 'en'): Promise<HTMLElement> {
  window.localStorage.setItem('redlog-locale', locale)
  installBridge(recording)
  render(<I18nProvider><StatusBar /></I18nProvider>)
  const want = recording === 'unknown' ? 'unknown' : recording ? 'on' : 'off'
  return waitFor(() => {
    const el = screen.getByTestId('status-bar-recording')
    expect(el.getAttribute('data-recording')).toBe(want)
    return el
  })
}

beforeEach(() => { window.localStorage.clear(); toggle.mockClear(); vi.mocked(toast).mockClear(); _resetCaptureHealth(); _resetIssues() })
afterEach(() => { cleanup(); _resetCaptureHealth(); _resetIssues() })

describe('status bar recording item', () => {
  it('while recording, the first click shows the state and pauses nothing', async () => {
    const item = await show(true)
    fireEvent.click(item)
    const pop = await screen.findByTestId('status-bar-recording-popover')
    expect(toggle).not.toHaveBeenCalled()
    expect(pop.textContent).toContain('Recording into acme-internal')
    expect(pop.textContent).toMatch(/\d:\d\d since the project was created/)
    expect(pop.querySelectorAll('button')).toHaveLength(1)
    expect(screen.getByTestId('status-bar-pause').textContent).toContain('Pause recording')
    expect(item.getAttribute('aria-haspopup')).toBe('dialog')
    expect(item.getAttribute('aria-expanded')).toBe('true')
  })

  it('says the same in Traditional Chinese', async () => {
    const item = await show(true, 'zh-TW')
    fireEvent.click(item)
    const pop = await screen.findByTestId('status-bar-recording-popover')
    expect(pop.textContent).toContain('正在錄製到「acme-internal」')
    expect(screen.getByTestId('status-bar-pause').textContent).toContain('暫停錄製')
  })

  it('the popover button is the second step: it pauses once and closes', async () => {
    const item = await show(true)
    fireEvent.click(item)
    fireEvent.click(await screen.findByTestId('status-bar-pause'))
    await waitFor(() => expect(toggle).toHaveBeenCalledOnce())
    expect(screen.queryByTestId('status-bar-recording-popover')).toBeNull()
    expect(document.activeElement).toBe(item)
  })

  it('while paused, one click resumes at once and opens nothing', async () => {
    const item = await show(false)
    fireEvent.click(item)
    await waitFor(() => expect(toggle).toHaveBeenCalledOnce())
    expect(screen.queryByTestId('status-bar-recording-popover')).toBeNull()
    expect(item.getAttribute('aria-haspopup')).toBeNull()
  })

  it('with the state unknown there is no popover and no toggle', async () => {
    const item = await show('unknown')
    fireEvent.click(item)
    expect(screen.queryByTestId('status-bar-recording-popover')).toBeNull()
    expect(toggle).not.toHaveBeenCalled()
  })

  it('moves focus to the button, and Escape closes and returns focus to the item', async () => {
    const item = await show(true)
    item.focus()
    fireEvent.click(item)
    const button = await screen.findByTestId('status-bar-pause')
    await waitFor(() => expect(document.activeElement).toBe(button))
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(screen.queryByTestId('status-bar-recording-popover')).toBeNull()
    expect(document.activeElement).toBe(item)
    expect(item.getAttribute('aria-expanded')).toBe('false')
    expect(toggle).not.toHaveBeenCalled()
  })

  it('a click outside closes it without pausing', async () => {
    const item = await show(true)
    fireEvent.click(item)
    await screen.findByTestId('status-bar-recording-popover')
    const backdrop = document.querySelector('.fixed.inset-0') as HTMLElement
    fireEvent.click(backdrop)
    expect(screen.queryByTestId('status-bar-recording-popover')).toBeNull()
    expect(toggle).not.toHaveBeenCalled()
  })

  it('its tooltip no longer says the click pauses', async () => {
    const item = await show(true)
    await waitFor(() => expect(item.getAttribute('aria-label')).toMatch(/Show recording state/))
  })
})

describe('elapsed recording time', () => {
  it.each([
    ['en', 'REC', 'Recording', '1 d'],
    ['zh-TW', '錄製', '錄製', '1 天']
  ])('switches to whole days and a minute tick after 24 hours (%s)', async (locale, shortLabel, longLabel, days) => {
    vi.useFakeTimers()
    const timer = vi.spyOn(globalThis, 'setTimeout')
    try {
      const now = new Date('2026-11-30T12:00:00').getTime()
      vi.setSystemTime(now)
      window.localStorage.setItem('redlog-locale', locale)
      installBridge(true, { createdAt: now - 86_399_000 })
      await act(async () => { render(<I18nProvider><StatusBar /></I18nProvider>) })
      const uptime = screen.getByTestId('statusbar-uptime')
      const recording = screen.getByTestId('status-bar-recording')
      expect(uptime.textContent).toBe('23:59:59')
      expect(recording.textContent).toContain(shortLabel)
      timer.mockClear()
      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(uptime.textContent).toBe(days)
      expect(recording.textContent).toContain(longLabel)
      expect(timer).toHaveBeenCalledWith(expect.any(Function), 60_000)
      expect(timer).not.toHaveBeenCalledWith(expect.any(Function), 1000)
    } finally {
      timer.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('partial capture notification', () => {
  it.each([true, false])('uses the current page when capture starts failing (onDashboard=%s)', async (onDashboard) => {
    window.localStorage.setItem('redlog-locale', 'zh-TW')
    const health = vi.fn()
      .mockResolvedValueOnce({ verdict: 'healthy', sources: [], lastEventAt: Date.now() })
      .mockResolvedValue({
        verdict: 'partial',
        sources: [
          { id: 'screenshot', state: 'error' },
          { id: 'plugin.producer', label: 'Test producer', state: 'ready', stalled: true }
        ],
        lastEventAt: Date.now(),
        managedHttpProxy: { state: 'failed' }
      })
    installBridge(true, { health })
    render(
      <I18nProvider>
        {onDashboard && <DashboardIssues onNavigate={noop} />}
        <StatusBar onDashboard={onDashboard} />
      </I18nProvider>
    )
    const item = screen.getByTestId('status-bar-recording')
    await waitFor(() => expect(item.dataset.capture).toBe('healthy'))
    await act(async () => { refreshCaptureHealth() })
    expect(item.dataset.capture).toBe('partial')
    const offDashboard = '有擷取來源失敗了 —— 到儀表板看是哪一個'

    if (onDashboard) {
      const issue = screen.getByTestId('dashboard-issue-capture')
      expect(issue.textContent).toContain('擷取失敗：螢幕截圖、Test producer、mitmproxy（HTTP + DNS）')
      expect(issue.textContent).not.toContain('到儀表板')
      expect(item.getAttribute('title')).not.toContain('到儀表板')
      expect(toast).not.toHaveBeenCalled()
    } else {
      expect(item.getAttribute('title')).toContain(offDashboard)
      expect(toast).toHaveBeenCalledExactlyOnceWith(offDashboard, expect.objectContaining({ type: 'warning' }))
    }
  })
})
