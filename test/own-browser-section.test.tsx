// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'
import { OwnBrowserSection } from '../src/renderer/src/components/settings/OwnBrowserSection'
import { LocalFootprintGroup } from '../src/renderer/src/components/settings/LocalFootprintGroup'
import { ToastContainer } from '../src/renderer/src/components/Toast'

// Path B in Settings, with a mocked bridge: the installer is replaced at
// the IPC boundary, so nothing reaches a trust store.
const SHA1 = 'AB'.repeat(20)
const ENTRY = { sha1: SHA1, store: 'macos-system' as const, at: Date.UTC(2026, 11, 26), by: 'redlog' as const, pem: '' }
const FP = (systemCa: unknown[], store: string | null = 'macos-system') => ({ hooks: [], hookDir: null, ca: { sha1: SHA1, untrust: 'x' }, causeScripts: null, causeBridgeUnreadable: [], causeBridgeFailed: [], systemCa, systemCaStore: store })

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function Section(props: { url: string | null; caSha1: string | null; setConfig?: (c: unknown) => void; personal?: string[]; added?: string[] }): JSX.Element {
  const { t } = useI18n()
  const config = { scope: { targets: [], excludeTargets: [], scopeFile: '', personalDomains: props.personal ?? ['localhost'], backgroundRulesAdded: props.added } }
  return <OwnBrowserSection t={t} url={props.url} caSha1={props.caSha1} config={config as never} setConfig={(props.setConfig ?? (() => {})) as never} />
}
function mount(hooks: Record<string, unknown>, props: Parameters<typeof Section>[0], locale = 'en'): void {
  localStorage.setItem('redlog-locale', locale)
  ;(window as unknown as { redlog: unknown }).redlog = { hooks }
  render(<I18nProvider><Section {...props} /><ToastContainer /></I18nProvider>)
}

describe('Settings: use your own browser', () => {
  it('says to start capture when nothing is listening', async () => {
    mount({ footprint: async () => FP([]) }, { url: null, caSha1: SHA1 })
    expect((await screen.findByTestId('own-browser-stopped')).textContent).toBe('Start HTTP capture to get a proxy address.')
  })

  it('gives each client its fields, with copy buttons for host and port only', async () => {
    mount({ footprint: async () => FP([]) }, { url: 'http://127.0.0.1:6661', caSha1: SHA1 })
    expect((await screen.findByTestId('own-browser-fields')).textContent).toContain('Hostname127.0.0.1')
    fireEvent.click(screen.getByTestId('own-browser-client-firefox'))
    const fields = screen.getByTestId('own-browser-fields')
    expect(fields.textContent).toContain('Also use this proxy for HTTPSOn')
    expect(fields.querySelectorAll('button')).toHaveLength(2)
    expect(screen.getByTestId('own-browser-client-firefox').getAttribute('aria-pressed')).toBe('true')
  })

  it('installs only after a confirm that names the store and the fingerprint', async () => {
    const installSystemCa = vi.fn(async () => ({ ok: true, entry: ENTRY }))
    const footprint = vi.fn().mockResolvedValueOnce(FP([])).mockResolvedValue(FP([ENTRY]))
    mount({ footprint, installSystemCa }, { url: 'http://127.0.0.1:6661', caSha1: SHA1 })
    fireEvent.click(await screen.findByTestId('own-browser-install-ca'))
    expect(installSystemCa).not.toHaveBeenCalled()
    const confirm = screen.getByTestId('own-browser-install-confirm')
    expect(confirm.textContent).toContain('the System keychain, trusted for SSL only')
    expect(confirm.textContent).toContain('macOS asks for an administrator password next.')
    expect(confirm.textContent).toContain(`SHA-1 ${SHA1}`)
    expect(screen.getByText(/Firefox ignores the system store unless security\.enterprise_roots\.enabled is on/)).toBeTruthy()
    fireEvent.click(screen.getByTestId('own-browser-install-confirm-yes'))
    await waitFor(() => expect(installSystemCa).toHaveBeenCalledWith(SHA1))
    expect(await screen.findByTestId('own-browser-ca-installed')).toBeTruthy()
    expect(screen.queryByTestId('own-browser-install-ca')).toBeNull()
  })

  it('says to check the store when the install could not be confirmed', async () => {
    const pending = { ...ENTRY, unconfirmed: true }
    const footprint = vi.fn().mockResolvedValueOnce(FP([])).mockResolvedValue(FP([pending]))
    mount({ footprint, installSystemCa: async () => ({ ok: true, entry: pending }) }, { url: null, caSha1: SHA1 })
    fireEvent.click(await screen.findByTestId('own-browser-install-ca'))
    fireEvent.click(screen.getByTestId('own-browser-install-confirm-yes'))
    expect(await screen.findByTestId('own-browser-ca-unconfirmed')).toBeTruthy()
    expect(screen.getAllByText(/could not read the trust store to confirm it/).length).toBeGreaterThan(0)
  })

  it('says nothing changed when the administrator prompt is closed', async () => {
    mount({ footprint: async () => FP([]), installSystemCa: async () => ({ ok: false, reason: 'cancelled' }) }, { url: null, caSha1: SHA1 }, 'zh-TW')
    fireEvent.click(await screen.findByTestId('own-browser-install-ca'))
    expect(screen.getByTestId('own-browser-install-confirm').textContent).toContain('系統鑰匙圈')
    fireEvent.click(screen.getByTestId('own-browser-install-confirm-yes'))
    expect(await screen.findByText('系統提示已關閉。沒有任何變更。')).toBeTruthy()
  })

  it('offers no install where RedLog does not install the CA, and nothing without a CA', async () => {
    mount({ footprint: async () => FP([], null) }, { url: null, caSha1: SHA1 })
    await screen.findByText(/RedLog does not install the CA on Linux/)
    expect(screen.queryByTestId('own-browser-install-ca')).toBeNull()
    expect(screen.getByTestId('own-browser-export-ca')).toBeTruthy()
    cleanup()
    mount({ footprint: async () => FP([]) }, { url: null, caSha1: null })
    expect(screen.getByTestId('own-browser-ca').textContent).toContain('does not exist yet')
  })

  it('exports the CA and names where it went', async () => {
    mount({ footprint: async () => FP([]), exportCa: async () => ({ ok: true, path: '/Users/op/redlog-capture-ca.pem' }) }, { url: null, caSha1: SHA1 })
    fireEvent.click(await screen.findByTestId('own-browser-export-ca'))
    expect(await screen.findByText('CA saved to /Users/op/redlog-capture-ca.pem')).toBeTruthy()
  })

  it('turns the background-traffic filter on as personal rules, and off without touching a host the operator had added', async () => {
    const setConfig = vi.fn()
    mount({ footprint: async () => FP([]) }, { url: null, caSha1: null, setConfig, personal: ['mail.example', 'update.googleapis.com'] })
    fireEvent.click(screen.getByTestId('own-browser-noise').querySelector('input')!)
    const scope = setConfig.mock.calls[0][0].scope as { personalDomains: string[]; backgroundRulesAdded: string[] }
    expect(scope.personalDomains.slice(0, 2)).toEqual(['mail.example', 'update.googleapis.com'])
    expect(scope.personalDomains).toContain('content-autofill.googleapis.com')
    expect(scope.backgroundRulesAdded).not.toContain('update.googleapis.com')
    cleanup()
    mount({ footprint: async () => FP([]) }, { url: null, caSha1: null, setConfig, personal: scope.personalDomains, added: scope.backgroundRulesAdded })
    const box = screen.getByTestId('own-browser-noise').querySelector('input')!
    expect(box.checked).toBe(true)
    fireEvent.click(box)
    expect(setConfig.mock.calls[1][0].scope).toMatchObject({ personalDomains: ['mail.example', 'update.googleapis.com'], backgroundRulesAdded: [] })
    expect(screen.queryByTestId('own-browser-noise-already')).toBeNull()
  })

  it('says so when every host was already in the operator\'s own rules', async () => {
    const { BROWSER_BACKGROUND_RULES } = await import('../src/core/own-browser-setup')
    mount({ footprint: async () => FP([]) }, { url: null, caSha1: null, personal: [...BROWSER_BACKGROUND_RULES], added: [] })
    expect((screen.getByTestId('own-browser-noise').querySelector('input') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByTestId('own-browser-noise-already').textContent).toContain('already in your personal rules')
  })

  it('Windows: the per-user store, and its own thumbprint prompt', async () => {
    mount({ footprint: async () => FP([], 'windows-currentuser-root') }, { url: null, caSha1: SHA1 })
    fireEvent.click(await screen.findByTestId('own-browser-install-ca'))
    const confirm = screen.getByTestId('own-browser-install-confirm')
    expect(confirm.textContent).toContain('your user’s Trusted Root Certification Authorities')
    expect(confirm.textContent).toContain('Windows asks you to confirm the thumbprint next.')
    expect(confirm.textContent).not.toContain('administrator')
  })
})

describe('Changes on this machine: the system CA install', () => {
  function Host(): JSX.Element { const { t } = useI18n(); return <LocalFootprintGroup t={t} /> }

  it('lists it and removes it only after a confirm that shows the same fingerprint', async () => {
    localStorage.setItem('redlog-locale', 'en')
    const removeSystemCa = vi.fn(async () => ({ ok: true, entry: ENTRY }))
    const footprint = vi.fn().mockResolvedValueOnce(FP([ENTRY])).mockResolvedValue(FP([]))
    ;(window as unknown as { redlog: unknown }).redlog = { hooks: { footprint, removeSystemCa } }
    render(<I18nProvider><Host /><ToastContainer /></I18nProvider>)
    expect((await screen.findByTestId('local-footprint-system-ca')).textContent).toContain(`SHA-1 ${SHA1}`)
    fireEvent.click(screen.getByTestId('local-footprint-system-ca-remove'))
    expect(removeSystemCa).not.toHaveBeenCalled()
    expect(screen.getByTestId('local-footprint-system-ca-confirm').textContent).toContain(SHA1)
    fireEvent.click(screen.getByTestId('local-footprint-system-ca-remove-confirm'))
    await waitFor(() => expect(removeSystemCa).toHaveBeenCalledWith(SHA1))
    await waitFor(() => expect(screen.queryByTestId('local-footprint-system-ca')).toBeNull())
  })
})
