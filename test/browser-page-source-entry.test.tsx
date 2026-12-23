// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'
import BrowserPage from '../src/renderer/src/components/settings/BrowserPage'
// The page hands the panel its verification step and the manual steps to draw
// inside its groups; the stand-in draws them in the same order.
vi.mock('../src/renderer/src/components/settings/BrowserPanel', () => ({ default: ({ afterState, afterListener }: { afterState?: React.ReactNode; afterListener?: React.ReactNode }) => <div>web-capture-settings{afterState}{afterListener}</div> }))
vi.mock('../src/renderer/src/components/HttpCaptureStep', () => ({ HttpCaptureStep: () => <div>https-verification-flow</div> }))
afterEach(cleanup)
it('offers HTTPS verification as a visible button that opens the verification flow', async () => {
  ;(window as any).redlog = { hooks: { detect: vi.fn().mockResolvedValue([]) } }
  render(<BrowserPage config={{} as any} setConfig={vi.fn()} t={key => key} />)
  const button = screen.getByRole('button', { name: 'firstRun.http.verifySettings' })
  expect(button.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(button)
  expect(screen.getByText('https-verification-flow')).toBeTruthy()
  expect(button.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(button)
  expect(screen.queryByText('https-verification-flow')).toBeNull()
})
it('keeps optional proxy setup and removal beside web capture', async () => {
  ;(window as any).redlog = { hooks: { detect: vi.fn().mockResolvedValue([
    { id: 'mitmproxy', manualSteps: [{ label: 'DNS setup', command: 'synthetic-dns-setup' }], removalSteps: [{ label: 'DNS removal', command: 'synthetic-dns-removal' }] }
  ]) } }
  render(<BrowserPage config={{} as any} setConfig={vi.fn()} t={key => key} />)
  const summary = await screen.findByText('settings.hookOptionalSteps')
  fireEvent.click(summary)
  expect(screen.getByText('DNS setup')).toBeTruthy()
  fireEvent.click(screen.getByTestId('teardown-toggle'))
  expect(screen.getByText('DNS removal')).toBeTruthy()
  expect(screen.getByText('web-capture-settings')).toBeTruthy()
})

it('keeps web settings available after a source read failure and retries without installing', async () => {
  const detect = vi.fn().mockRejectedValueOnce(new Error('source unavailable')).mockResolvedValue([])
  const install = vi.fn()
  ;(window as any).redlog = { hooks: { detect, install } }
  render(<BrowserPage config={{} as any} setConfig={vi.fn()} t={key => key} />)
  expect((await screen.findByRole('alert')).textContent).toContain('source unavailable')
  expect(screen.getByText('web-capture-settings')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))
  await screen.findByText('web-capture-settings')
  await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(detect).toHaveBeenCalledTimes(2)
  expect(install).not.toHaveBeenCalled()
  expect(screen.queryByText('settings.hookOptionalSteps')).toBeNull()
})

it('retries a disconnected and a rejected check before showing the current tab result', async () => {
  const getTab = vi.fn().mockResolvedValueOnce({connected:false}).mockRejectedValueOnce(Error('bridge offline')).mockResolvedValueOnce({connected:true, title:'Test tab'})
  Object.assign(window,{redlog:{hooks:{detect:async()=>[]},cdp:{setPort:vi.fn(),getTab}}})
  render(<BrowserPage config={{} as any} setConfig={vi.fn()} t={key=>key} />)
  fireEvent.click(screen.getByRole('button',{name:'settings.testConnection'}))
  await screen.findByText('settings.cdpNotConnected')
  fireEvent.click(screen.getByRole('button',{name:'common.retry'}))
  await screen.findByText('bridge offline')
  fireEvent.click(screen.getByRole('button',{name:'common.retry'}))
  await screen.findByText('settings.cdpConnected')
  expect(screen.queryByRole('alert')).toBeNull()
})
it('times out an unanswered check and ignores its late result after recovery', async () => {
  vi.useFakeTimers()
  try {
    let finish!: (value: {connected:boolean}) => void
    const getTab = vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockResolvedValue({connected:true})
    Object.assign(window,{redlog:{hooks:{detect:async()=>[]},cdp:{setPort:vi.fn(),getTab}}})
    render(<BrowserPage config={{} as any} setConfig={vi.fn()} t={key=>key} />)
    fireEvent.click(screen.getByRole('button',{name:'settings.testConnection'}))
    expect((screen.getByRole('button',{name:'common.loading'}) as HTMLButtonElement).disabled).toBe(true)
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000)})
    expect(screen.getByText('settings.cdpTimeout')).toBeTruthy()
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'common.retry'})))
    await act(async()=>finish({connected:false}))
    expect(screen.getByText('settings.cdpConnected')).toBeTruthy()
  } finally { vi.useRealTimers() }
})

function BrowserWithLocale(): JSX.Element {
  const { t } = useI18n()
  return <BrowserPage config={{ browser: { cdpPort: 9229 } } as any} setConfig={vi.fn()} t={t} />
}

it.each([
  ['win32', 'chrome.exe', '%TEMP%\\redlog-chrome'],
  ['darwin', 'open -a "Google Chrome" --args', '/tmp/redlog-chrome'],
  ['linux', 'google-chrome', '/tmp/redlog-chrome']
])('shows the Chrome command for %s', async (platform, command, dir) => {
  ;(window as any).redlog = { platform, hooks: { detect: async () => [] } }
  await act(async () => { render(<I18nProvider><BrowserWithLocale /></I18nProvider>) })
  // #108: the default profile gets no debugging port, so the command names another folder and says why.
  expect(screen.getByText(`Launch Chrome: ${command} --remote-debugging-port=9229 --user-data-dir=${dir}. Chrome 136 and later open this port only for a profile folder other than the default.`)).toBeTruthy()
})

// #138 S2: the port of a Chrome the operator starts themselves is closed until
// asked for, and never closed over a setting that is in effect.
const routing = (): HTMLDetailsElement => screen.getByTestId('browser-advanced-routing') as HTMLDetailsElement
it('keeps the advanced browser routing closed at the default port, under its own name', async () => {
  ;(window as any).redlog = { hooks: { detect: async () => [] } }
  await act(async () => { render(<BrowserPage config={{} as any} setConfig={vi.fn()} t={key => key} />) })
  expect(routing().open).toBe(false)
  expect(routing().querySelector('summary')?.textContent).toBe('settings.cdpAdvanced')
  // Every row is still in the page, so a settings search can land on it.
  expect(routing().textContent).toContain('settings.cdpPort')
  expect(routing().textContent).toContain('settings.testConnection')
})
it('opens the advanced browser routing when the project uses another port, at once or later', async () => {
  ;(window as any).redlog = { hooks: { detect: async () => [] } }
  const view = render(<BrowserPage config={{ browser: { cdpPort: 9333 } } as any} setConfig={vi.fn()} t={key => key} />)
  await act(async () => {})
  expect(routing().open).toBe(true)
  view.unmount()
  const later = render(<BrowserPage config={{} as any} setConfig={vi.fn()} t={key => key} />)
  await act(async () => {})
  expect(routing().open).toBe(false)
  await act(async () => { later.rerender(<BrowserPage config={{ browser: { cdpPort: 9333 } } as any} setConfig={vi.fn()} t={key => key} />) })
  expect(routing().open).toBe(true)
})
it('opens the advanced browser routing for a check result that arrives after it was closed', async () => {
  let answer: (tab: unknown) => void = () => undefined
  const getTab = vi.fn(() => new Promise(resolve => { answer = resolve }))
  ;(window as any).redlog = { hooks: { detect: async () => [] }, cdp: { setPort: vi.fn(), getTab } }
  await act(async () => { render(<BrowserPage config={{} as any} setConfig={vi.fn()} t={key => key} />) })
  const section = routing()
  await act(async () => { section.open = true; section.dispatchEvent(new Event('toggle')) })
  fireEvent.click(screen.getByRole('button', { name: 'settings.testConnection' }))
  await act(async () => { section.open = false; section.dispatchEvent(new Event('toggle')) })
  expect(routing().open).toBe(false)
  await act(async () => { answer({ connected: false }) })
  await screen.findByText('settings.cdpNotConnected')
  expect(routing().open).toBe(true)
})
