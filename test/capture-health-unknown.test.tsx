// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DashboardView } from '../src/renderer/src/components/DashboardView'
import { I18nProvider } from '../src/renderer/src/i18n'
import { _resetCaptureHealth } from '../src/renderer/src/lib/captureHealthStore'
import { _resetIssues, snapshotIssues } from '../src/renderer/src/lib/issues'
import { toast } from '../src/renderer/src/components/Toast'

// A failed capture-health read used to leave the last verdict on screen as if
// it were current: the dashboard card kept its headline. After a failure the screen has to say what it can no longer say.

vi.mock('../src/renderer/src/components/Toast', async (orig) => ({
  ...(await orig<typeof import('../src/renderer/src/components/Toast')>()),
  toast: vi.fn()
}))

const snap = (verdict: 'healthy' | 'partial' | 'dark'): CaptureHealthInfo => ({
  verdict, hasRecorded: true, sources: [], lastEventAt: Date.now(), checkedAt: Date.now(),
  dbErrorTotal: 0, dbErrorFirstAt: null
} as unknown as CaptureHealthInfo)

const noop = (): void => {}
let health: ReturnType<typeof vi.fn>
let batch: () => void

// Anything the component does not care about answers with an empty value; the
// two calls under test are `capture.health` and `events.onNewBatch`.
function installBridge(): void {
  const named: Record<string, Record<string, unknown>> = {
    capture: { health },
    events: { getCount: async () => 0, onNewBatch: (cb: () => void) => { batch = cb; return noop } },
    chain: { length: async () => 0, anchors: async () => [] },
    project: { active: async () => ({ createdAt: Date.now() - 60_000 }) },
    ip: { getStatus: async () => null, onStatus: () => noop },
    recording: { get: async () => true, onChange: () => noop },
    overlay: { isVisible: async () => false, onVisibilityChanged: () => noop },
    scope: { getObservationCount: async () => 0, isConfigured: async () => true, getLastRecompute: async () => null },
    loot: { getCount: async () => 0 },
    config: { get: async () => ({}) }
  }
  const area = (name: string): unknown => new Proxy(named[name] ?? {}, {
    get: (target, fn: string) => fn in target
      ? target[fn]
      : fn.startsWith('on') ? () => noop : async () => undefined
  })
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy({}, { get: (_t, name: string) => area(name) })
}

const show = (ui: React.ReactElement): void => { render(<I18nProvider>{ui}</I18nProvider>) }
beforeEach(() => {
  window.localStorage.clear()
  window.localStorage.setItem('redlog-locale', 'en')
  vi.mocked(toast).mockClear()
  _resetCaptureHealth(); _resetIssues()
  health = vi.fn()
  installBridge()
  vi.spyOn(globalThis, 'setInterval')
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); _resetCaptureHealth(); _resetIssues() })

describe('Dashboard capture card', () => {
  const card = (): HTMLElement => screen.getByTestId('capture-unknown')

  it('after a failed read it replaces the old headline with the last confirmed time', async () => {
    health.mockResolvedValueOnce(snap('healthy')).mockRejectedValue(new Error('ipc'))
    show(<DashboardView onNavigate={noop} projectName="p" />)
    await screen.findByText('Capture is working')
    expect(screen.queryByTestId('capture-unknown')).toBeNull()

    await act(async () => { batch() })
    await waitFor(() => expect(card().textContent).toMatch(/Last confirmed healthy \d{1,2}:\d{2}.*; current state unknown/))
    expect(screen.queryByText('Capture is working')).toBeNull()
  })

  it('does not leave a cached command source running after the health read fails', async () => {
    const last = { ...snap('healthy'), sources: [{ id: 'terminal', label: 'Terminal', installed: true, state: 'ready', lastEventAt: Date.now() }] }
    health.mockResolvedValueOnce(last).mockRejectedValue(new Error('ipc'))
    show(<DashboardView onNavigate={noop} projectName="p" />)
    await waitFor(() => expect(screen.getByTestId('capture-core-commands').getAttribute('data-state')).toBe('ready'))
    await act(async () => { batch() })
    await waitFor(() => expect(screen.getByTestId('capture-core-commands').getAttribute('data-state')).toBe('unknown'))
    expect(screen.getByTestId('capture-core-commands').textContent).not.toContain('Running')
  })

  it('says so when the first read failed and nothing was ever confirmed', async () => {
    health.mockRejectedValue(new Error('ipc'))
    show(<DashboardView onNavigate={noop} projectName="p" />)
    await waitFor(() => expect(card().textContent).toMatch(/never confirmed/i))
  })

  it('goes back to the verdict once a read succeeds', async () => {
    health.mockResolvedValueOnce(snap('healthy')).mockRejectedValueOnce(new Error('ipc')).mockResolvedValue(snap('healthy'))
    show(<DashboardView onNavigate={noop} projectName="p" />)
    await screen.findByText('Capture is working')
    await act(async () => { batch() })
    await waitFor(() => card())
    // Live batches are paced to one read a second, so the read that recovers
    // starts a second after the failed one. Waiting that second out in real
    // time raced the runner's load; the pacing clock is driven instead.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await act(async () => { batch() })
    expect(card()).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(screen.getByText('Capture is working')).toBeTruthy()
    expect(screen.queryByTestId('capture-unknown')).toBeNull()
  })
})

describe('Dashboard capture card (Stitch 08)', () => {
  it('offers a retry beside the unknown headline, and it reads again', async () => {
    health.mockResolvedValueOnce(snap('healthy')).mockRejectedValue(new Error('ipc'))
    show(<DashboardView onNavigate={noop} projectName="p" />)
    await screen.findByText('Capture is working')
    await act(async () => { batch() })
    await screen.findByTestId('capture-unknown')
    const calls = health.mock.calls.length
    health.mockResolvedValue(snap('healthy'))
    await act(async () => { screen.getByTestId('capture-unknown-retry').click() })
    await waitFor(() => expect(health.mock.calls.length).toBeGreaterThan(calls))
  })
})


it('shows the dashboard command capture as paused without implying a hook failure', async () => {
  health.mockResolvedValue({ ...snap('healthy'), sources: [{ id: 'terminal', installed: true, state: 'ready' }] })
  window.redlog.recording.get = async () => false
  show(<DashboardView onNavigate={noop} projectName="p" />)
  const row = await screen.findByTestId('capture-core-commands')
  await waitFor(() => expect(row.textContent).toContain('PAUSED'))
  expect(row.textContent).not.toContain('Running')
})
