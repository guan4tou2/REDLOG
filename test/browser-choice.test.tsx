// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import BrowserPanel from '../src/renderer/src/components/settings/BrowserPanel'
import type { DetectedBrowser } from '../src/core/browser-catalog'

// Settings: which browser RedLog starts. Mocked bridge; the list a real
// machine returns is browser-catalog.ts's, tested on its own.
const t = (key: string, vars?: Record<string, string | number>): string => vars ? `${key}:${Object.values(vars).join(',')}` : key

const CHROME: DetectedBrowser = { id: 'chrome', name: 'Google Chrome', family: 'chromium', path: '/c' }
const ARC: DetectedBrowser = { id: 'arc', name: 'Arc', family: 'chromium', path: '/a', unsupported: 'arc-no-switches' }
const FIREFOX: DetectedBrowser = { id: 'firefox', name: 'Firefox', family: 'firefox', path: '/f' }

function draw(list: () => Promise<DetectedBrowser[]>, choice?: string, over: Record<string, unknown> = {}): { setConfig: ReturnType<typeof vi.fn> } {
  ;(window as unknown as { redlog: unknown }).redlog = {
    browser: { detect: async () => null, list },
    httpCapture: { status: async () => ({ state: 'stopped', url: null }) }
  }
  const setConfig = vi.fn()
  const browser = { binary: '', proxy: '', cdpPort: 9222, isolateProfile: true, ignoreCertErrors: false, startUrl: '', extraArgs: [], ...(choice ? { choice } : {}), ...over }
  render(<I18nProvider><BrowserPanel t={t} config={{ browser } as never} setConfig={setConfig} /></I18nProvider>)
  return { setConfig }
}

afterEach(() => cleanup())

describe('settings: choosing the capture browser', () => {
  it('lists every browser found, Arc disabled with its reason, and saves a choice', async () => {
    const { setConfig } = draw(async () => [CHROME, ARC, FIREFOX])
    const select = await screen.findByTestId('browser-choice') as HTMLSelectElement
    await waitFor(() => expect(select.disabled).toBe(false))
    const options = [...select.options].map((o) => [o.value, o.textContent, o.disabled])
    expect(options).toEqual([
      ['', 'settings.browserChoiceAuto:Google Chrome', false],
      ['chrome', 'Google Chrome', false],
      ['arc', 'settings.browserChoiceUnsupported:Arc', true],
      ['firefox', 'Firefox', false]
    ])
    expect(screen.getByTestId('browser-unsupported-arc').textContent).toBe('settings.browserUnsupported.arc-no-switches:Arc')
    fireEvent.change(select, { target: { value: 'firefox' } })
    expect(setConfig.mock.calls.at(-1)?.[0]).toMatchObject({ browser: { choice: 'firefox' } })
  })

  it('says what Firefox records', async () => {
    draw(async () => [CHROME, FIREFOX], 'firefox')
    await waitFor(() => expect(screen.getByTestId('browser-choice-status').textContent).toBe('settings.browserFirefoxNote'))
  })

  it('names a chosen browser that is no longer installed instead of showing another', async () => {
    draw(async () => [CHROME], 'brave')
    await waitFor(() => expect(screen.getByTestId('browser-choice-status').textContent).toBe('settings.browserChoiceMissingHint'))
    const select = screen.getByTestId('browser-choice') as HTMLSelectElement
    expect(select.value).toBe('brave')
    expect(select.selectedOptions[0].textContent).toBe('settings.browserChoiceMissing:Brave')
  })

  it('says what Firefox records when the automatic pick or a custom binary is Firefox', async () => {
    draw(async () => [ARC, FIREFOX])
    await waitFor(() => expect(screen.getByTestId('browser-choice-status').textContent).toBe('settings.browserFirefoxNote'))
    cleanup()
    draw(async () => [CHROME], undefined, { binary: '/opt/ff/firefox' })
    await waitFor(() => expect(screen.getByTestId('browser-choice-status').textContent).toBe('settings.browserFirefoxNote'))
  })

  it('says up front that Firefox needs the project profile', async () => {
    draw(async () => [FIREFOX], 'firefox', { isolateProfile: false })
    await waitFor(() => expect(screen.getByTestId('browser-choice-status').textContent).toBe('settings.browserFirefoxNeedsIsolation'))
  })

  it('treats a machine with only Arc as one with no browser', async () => {
    draw(async () => [ARC])
    await waitFor(() => expect(screen.getByTestId('browser-choice-status').textContent).toBe('settings.browserNotFound'))
    expect(screen.getByRole('option', { name: 'settings.browserChoiceAutoNone' })).toBeTruthy()
  })

  it('announces the status and why an option is disabled', async () => {
    draw(async () => [CHROME, ARC])
    const select = await screen.findByTestId('browser-choice')
    await waitFor(() => expect(screen.getByTestId('browser-unsupported-arc')).toBeTruthy())
    const ids = (select.getAttribute('aria-describedby') ?? '').split(' ')
    expect(ids.map((i) => document.getElementById(i)?.dataset.testid)).toEqual(['browser-choice-status', 'browser-unsupported-arc'])
  })

  it('comes before the launch button', async () => {
    draw(async () => [CHROME])
    const select = await screen.findByTestId('browser-choice')
    const launch = screen.getByRole('button', { name: 'browser.launch' })
    expect(select.compareDocumentPosition(launch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows loading, then an empty machine', async () => {
    let resolve: (v: DetectedBrowser[]) => void = () => {}
    draw(() => new Promise((r) => { resolve = r }))
    expect(screen.getByTestId('browser-choice-status').textContent).toBe('settings.browserChoiceLoading')
    expect((screen.getByTestId('browser-choice') as HTMLSelectElement).disabled).toBe(true)
    resolve([])
    await waitFor(() => expect(screen.getByTestId('browser-choice-status').textContent).toBe('settings.browserNotFound'))
    expect(screen.getByRole('option', { name: 'settings.browserChoiceAutoNone' })).toBeTruthy()
  })

  it('shows a failed read and reads again on retry', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('list bridge rejected')).mockResolvedValue([CHROME])
    draw(list)
    await waitFor(() => expect(screen.getByTestId('browser-choice-status').textContent).toContain('list bridge rejected'))
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))
    await waitFor(() => expect(screen.getByTestId('browser-choice-status').textContent).toBe('settings.browserChromiumNote'))
    expect(list).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('browser-choice')))
  })
})
