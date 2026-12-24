// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '../src/renderer/src/i18n/en.json'

// #101: on Windows WSL is offered once on the hooks page, as the distro list.
// The page used to carry a second, manual "WSL Bash" row above it that did
// less. `isWindows` is read when the module loads, so the bridge is installed
// first and Settings is imported after.

const CONFIG = {
  engagement: { id: 'proj-a', name: 'A' }, operator: { id: 'op' }, overlay: {}, packs: {}, screenshot: {},
  processMonitor: {}, connectionMonitor: {}, fileWatcher: {},
  scope: { targets: [], excludeTargets: [], personalDomains: [] },
  loot: { disabledRules: [] }, retention: { loggedTier: { keepDays: 30 } },
  network: { whitelist: [], blacklist: [], checkInterval: 61, providers: [], confirmations: 3, ipMode: 'auto', vpnAdapters: [] },
  browser: { binary: '', proxy: '', cdpPort: 9222, isolateProfile: true, ignoreCertErrors: false, startUrl: '', extraArgs: [] },
  httpCapture: { port: 6661, listenHost: '127.0.0.1', routeTerminals: false }
}
const hook = (id: string, name: string): Record<string, unknown> =>
  ({ id, name, installed: false, available: true, builtin: true, description: '', agentType: 'shell' })
const distro = {
  name: 'Ubuntu-24.04', state: 'Running', version: 2, isDefault: true, shells: ['bash'],
  hookStatus: { bash: 'not-installed', zsh: 'no-shell' }
}

function install(platform: string, networkMode = 'mirrored'): void {
  const fallback = (): unknown => new Proxy({}, { get: (_t, prop: string) => (prop.startsWith('on') ? () => () => {} : async () => null) })
  const known: Record<string, unknown> = {
    platform,
    config: { get: async () => structuredClone(CONFIG), patch: async () => ({ ok: true, config: structuredClone(CONFIG) }) },
    hooks: { detect: vi.fn(async () => [hook('shell-powershell', 'PowerShell adapter'), hook('shell-wsl', 'WSL Bash adapter')]) },
    wsl: { listDistros: async () => [distro], getNetworkMode: async () => networkMode },
    events: { onNewBatch: () => () => {} }
  }
  ;(window as unknown as { redlog: unknown }).redlog = new Proxy(known, { get: (t, prop: string) => (prop in t ? t[prop] : fallback()) })
}

beforeEach(() => { localStorage.setItem('redlog-locale', 'en'); vi.resetModules() })
afterEach(() => { cleanup(); localStorage.clear() })

async function openHooksPage(): Promise<void> {
  const { default: Settings } = await import('../src/renderer/src/components/Settings')
  const { I18nProvider } = await import('../src/renderer/src/i18n')
  render(<I18nProvider><Settings /></I18nProvider>)
  await screen.findByTestId('settings-home')
  fireEvent.click(document.querySelector('[data-settings-page="hooks"]') as HTMLElement)
}

it('on Windows the hooks page lists WSL once, as the distro list', async () => {
  install('win32')
  await openHooksPage()
  expect(await screen.findByText('PowerShell adapter')).toBeTruthy()
  expect(await screen.findByText(en['settings.wsl.title'])).toBeTruthy()
  expect(await screen.findByText('Ubuntu-24.04')).toBeTruthy()
  expect(screen.queryByText('WSL Bash adapter')).toBeNull()
})

it('off Windows the WSL adapter row is still listed and there is no distro list', async () => {
  install('darwin')
  await openHooksPage()
  expect(await screen.findByText('WSL Bash adapter')).toBeTruthy()
  expect(screen.queryByText(en['settings.wsl.title'])).toBeNull()
})

// #101: the distro list and first run draw the same reminder (WslNetworkNotice).
it('in NAT mode the distro list keeps its network reminder', async () => {
  install('win32', 'nat')
  await openHooksPage()
  const notice = await screen.findByTestId('wsl-network-notice')
  expect(notice.textContent).toContain(en['settings.wsl.networkNat'])
  expect(notice.textContent).toContain(en['settings.wsl.natFix'])
})
