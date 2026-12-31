// @vitest-environment jsdom
//
// The conditions (capture, integrity, scope, IP lookup) are raised by one
// component that draws nothing and is mounted on every view. It used to be the
// bottom status bar, so what it raises had to survive the bar's removal.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DashboardIssues } from '../src/renderer/src/components/DashboardIssues'
import { IssueMonitor } from '../src/renderer/src/components/IssueMonitor'
import { toast } from '../src/renderer/src/components/Toast'
import { I18nProvider } from '../src/renderer/src/i18n'
import { _resetCaptureHealth, refreshCaptureHealth } from '../src/renderer/src/lib/captureHealthStore'
import { _resetIssues, snapshotIssues } from '../src/renderer/src/lib/issues'

vi.mock('../src/renderer/src/components/Toast', async (orig) => ({
  ...(await orig<typeof import('../src/renderer/src/components/Toast')>()),
  toast: vi.fn(),
  toastUndo: vi.fn()
}))

const noop = (): void => {}
let health: ReturnType<typeof vi.fn>
let pushIp: (s: unknown) => void
let ip: unknown
let scopeSet: boolean
let chainLength: number

const snap = (verdict: 'healthy' | 'partial' | 'dark', extra: Record<string, unknown> = {}): unknown =>
  ({ verdict, hasRecorded: true, sources: [], lastEventAt: Date.now(), checkedAt: Date.now(), dbErrorTotal: 0, dbErrorFirstAt: null, ...extra })

function installBridge(): void {
  const named: Record<string, Record<string, unknown>> = {
    capture: { health },
    events: { getCount: async () => 5, onNewBatch: () => noop },
    chain: { length: async () => chainLength, anchors: async () => [] },
    ip: { getStatus: async () => ip, onStatus: (cb: (s: unknown) => void) => { pushIp = cb; return noop } },
    scope: { getObservationCount: async () => 0, isConfigured: async () => scopeSet, getLastRecompute: async () => null },
    loot: { getCount: async () => 0 }
  }
  const area = (name: string): unknown => new Proxy(named[name] ?? {}, {
    get: (target, fn: string) => fn in target ? target[fn] : fn.startsWith('on') ? () => noop : async () => undefined
  })
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy({}, { get: (_t, name: string) => area(name) })
}

const issue = (id: string): ReturnType<typeof snapshotIssues>[number] | undefined => snapshotIssues().find((i) => i.id === id)
const show = (ui: React.ReactElement = <IssueMonitor />): ReturnType<typeof render> => render(<I18nProvider>{ui}</I18nProvider>)
const readAgain = async (): Promise<void> => { await act(async () => { refreshCaptureHealth() }) }

beforeEach(() => {
  window.localStorage.clear()
  window.localStorage.setItem('redlog-locale', 'en')
  vi.mocked(toast).mockClear()
  _resetCaptureHealth(); _resetIssues()
  health = vi.fn().mockResolvedValue(snap('healthy'))
  ip = null; scopeSet = true; chainLength = 5
  installBridge()
})
afterEach(() => { cleanup(); _resetCaptureHealth(); _resetIssues() })

describe('IssueMonitor', () => {
  it('draws nothing', async () => {
    const { container } = show()
    await act(async () => {})
    expect(container.innerHTML).toBe('')
  })

  it('a failed health read after a healthy one raises no issue and fires no toast', async () => {
    health.mockReset().mockResolvedValueOnce(snap('healthy')).mockRejectedValue(new Error('ipc'))
    show()
    await waitFor(() => expect(health).toHaveBeenCalledTimes(1))
    await readAgain()
    expect(health).toHaveBeenCalledTimes(2)
    expect(issue('capture')).toBeUndefined()
    expect(toast).not.toHaveBeenCalled()
  })

  it('a failed health read does not clear a capture issue a real read raised; a healthy one does', async () => {
    health.mockReset().mockResolvedValueOnce(snap('partial')).mockRejectedValueOnce(new Error('ipc')).mockResolvedValue(snap('healthy'))
    show()
    await waitFor(() => expect(issue('capture')).toBeTruthy())
    await readAgain()
    expect(health).toHaveBeenCalledTimes(2)
    expect(issue('capture')).toBeTruthy()
    await readAgain()
    expect(issue('capture')).toBeUndefined()
  })

  it('raises a chain fault and sends it to the evidence view', async () => {
    chainLength = 9
    show()
    await waitFor(() => expect(issue('integrity')).toMatchObject({ tier: 'attention', view: 'evidence' }))
  })

  it('raises an unset scope as pending, and nothing once it is set', async () => {
    scopeSet = false
    show()
    await waitFor(() => expect(issue('scope')).toMatchObject({ tier: 'pending', view: 'settings/scope' }))
    cleanup(); _resetIssues()
    scopeSet = true
    show()
    await act(async () => {})
    expect(issue('scope')).toBeUndefined()
  })

  it('raises a pending issue while the external IP lookup is erroring, and clears it after', async () => {
    ip = { externalIP: null, internalIP: '10.0.0.2', ipSafety: 'unknown', lastCheck: Date.now(), error: 'timeout' }
    show()
    await waitFor(() => expect(issue('ip')?.tier).toBe('pending'))
    act(() => pushIp({ externalIP: '203.0.113.7', internalIP: '10.0.0.2', ipSafety: 'unknown', lastCheck: Date.now(), error: null }))
    await waitFor(() => expect(issue('ip')).toBeUndefined())
  })
})

describe('partial capture notification', () => {
  it.each([true, false])('names the failing sources, and toasts only when the overview is not showing them (onDashboard=%s)', async (onDashboard) => {
    window.localStorage.setItem('redlog-locale', 'zh-TW')
    health.mockReset().mockResolvedValueOnce(snap('healthy')).mockResolvedValue(snap('partial', {
      sources: [
        { id: 'screenshot', state: 'error' },
        { id: 'plugin.producer', label: 'Test producer', state: 'ready', stalled: true }
      ],
      managedHttpProxy: { state: 'failed' }
    }))
    show(<>
      {onDashboard && <DashboardIssues onNavigate={noop} />}
      <IssueMonitor dashboardIssuesVisible={onDashboard} />
    </>)
    await waitFor(() => expect(health).toHaveBeenCalledTimes(1))
    await act(async () => {})
    await readAgain()
    const title = '擷取失敗：螢幕截圖、Test producer、mitmproxy（HTTP + DNS）'
    expect(issue('capture')?.title).toBe(title)
    if (onDashboard) {
      expect(screen.getByTestId('dashboard-issue-capture').textContent).toContain(title)
      expect(toast).not.toHaveBeenCalled()
    } else {
      expect(toast).toHaveBeenCalledExactlyOnceWith(title, expect.objectContaining({ type: 'warning' }))
    }
  })
})
