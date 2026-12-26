// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'
import { LaunchBrowserButton } from '../src/renderer/src/components/DashboardView'
import BrowserPanel from '../src/renderer/src/components/settings/BrowserPanel'
import { ToastContainer } from '../src/renderer/src/components/Toast'

// #109: a launch RedLog cannot read is not "launched through proxy". Both
// launch buttons say so, and the Dashboard's stays disabled while the call is
// out -- it now waits up to ten seconds for the browser's first answer.

const SAYS_STARTED = 'Browser launched through proxy'
const SAYS_UNRECORDED = 'Browser opened. RedLog is not recording it.'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const bridge = (launch: () => Promise<unknown>): void => {
  ;(window as unknown as { redlog: unknown }).redlog = {
    browser: { status: async () => ({ running: false }), onExited: () => () => {}, detect: async () => null, list: async () => [], launch, stop: vi.fn() },
    httpCapture: { status: async () => ({ state: 'stopped', url: null }) }
  }
}

describe('Dashboard launch button', () => {
  const draw = async (): Promise<HTMLButtonElement> => {
    render(<I18nProvider><LaunchBrowserButton onNavigate={() => {}} /><ToastContainer /></I18nProvider>)
    return await screen.findByRole('button', { name: 'Launch capture browser' }) as HTMLButtonElement
  }

  it('warns, and does not claim the proxy, when the browser started but is not recorded', async () => {
    bridge(async () => ({ ok: true, transport: 'none', unrecorded: true }))
    fireEvent.click(await draw())
    expect(await screen.findByText(SAYS_UNRECORDED)).toBeTruthy()
    expect(screen.queryByText(SAYS_STARTED)).toBeNull()
  })

  it('keeps the launched message for a browser that answered, and for one the operator turned the pipe off on', async () => {
    bridge(async () => ({ ok: true, transport: 'pipe', product: 'Chrome/158' }))
    fireEvent.click(await draw())
    expect(await screen.findByText(SAYS_STARTED)).toBeTruthy()
    cleanup()
    bridge(async () => ({ ok: true, transport: 'none' }))
    fireEvent.click(await draw())
    expect(await screen.findByText(SAYS_STARTED)).toBeTruthy()
    expect(screen.queryByText(SAYS_UNRECORDED)).toBeNull()
  })

  it('is disabled while the browser has not answered yet', async () => {
    let answer: (r: unknown) => void = () => {}
    bridge(() => new Promise((resolve) => { answer = resolve }))
    const button = await draw()
    fireEvent.click(button)
    await waitFor(() => expect(button.disabled).toBe(true))
    await act(async () => { answer({ ok: true, transport: 'pipe' }) })
    await waitFor(() => expect(button.disabled).toBe(false))
  })
})

describe('settings launch button', () => {
  const press = async (launch: () => Promise<unknown>): Promise<void> => {
    bridge(launch)
    render(<I18nProvider><BrowserPanel t={(k: string) => k} config={{} as never} setConfig={() => {}} /><ToastContainer /></I18nProvider>)
    fireEvent.click(await screen.findByRole('button', { name: 'browser.launch' }))
  }

  it('warns when the browser is not recorded', async () => {
    await press(async () => ({ ok: true, transport: 'none', unrecorded: true }))
    expect(await screen.findByText('browser.launchedUnrecorded')).toBeTruthy()
    expect(screen.queryByText('browser.launched')).toBeNull()
  })

  it('reports a launch that was recorded as it did before', async () => {
    await press(async () => ({ ok: true, transport: 'pipe', product: 'Chrome/158' }))
    expect(await screen.findByText('browser.launched')).toBeTruthy()
  })

  it('shows the reason a launch failed', async () => {
    await press(async () => ({ ok: false, error: 'The browser ended before RedLog could read it.' }))
    expect(await screen.findByText('The browser ended before RedLog could read it.')).toBeTruthy()
  })
})

describe('a Firefox launch says what is recorded (browser choice)', () => {
  it('names HTTP only, and warns when Firefox cannot trust the capture CA', async () => {
    render(<I18nProvider><LaunchBrowserButton onNavigate={() => {}} /><ToastContainer /></I18nProvider>)
    bridge(async () => ({ ok: true, transport: 'none', reason: 'not_chromium', family: 'firefox', caTrust: 'imported' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Launch capture browser' }))
    expect(await screen.findByText('Firefox launched through the proxy. RedLog records its HTTP traffic only.')).toBeTruthy()
    cleanup()
    render(<I18nProvider><LaunchBrowserButton onNavigate={() => {}} /><ToastContainer /></I18nProvider>)
    bridge(async () => ({ ok: true, transport: 'none', reason: 'not_chromium', family: 'firefox', caTrust: 'no-certutil' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Launch capture browser' }))
    expect(await screen.findByText(/does not trust RedLog's certificate: NSS certutil is not installed/)).toBeTruthy()
    expect(screen.queryByText(SAYS_STARTED)).toBeNull()
  })
})

describe('a launch that did not start says why in the operator\'s language', () => {
  it('translates the launcher\'s code, with the browser\'s name, and not its English', async () => {
    localStorage.setItem('redlog-locale', 'zh-TW')
    try {
      bridge(async () => ({ ok: false, code: 'chosen-missing', name: 'Brave', error: 'Brave is not installed here. Choose another browser in Settings.' }))
      render(<I18nProvider><TranslatedPanel /><ToastContainer /></I18nProvider>)
      fireEvent.click(await screen.findByRole('button', { name: '啟動擷取瀏覽器' }))
      expect(await screen.findByText('這台電腦沒有安裝 Brave。請在設定中改選其他瀏覽器。')).toBeTruthy()
      expect(screen.queryByText(/is not installed here/)).toBeNull()
    } finally { localStorage.removeItem('redlog-locale') }
  })
})

function TranslatedPanel(): JSX.Element {
  const { t } = useI18n()
  return <BrowserPanel t={t} config={{} as never} setConfig={() => {}} />
}
