// @vitest-environment jsdom
//
// #101: with WSL in NAT (or unset) networking its commands reach RedLog within
// a minute, not live. The shell menu said "hook supported" for those entries
// and nothing else; it now says when they arrive, and the fix is one hover away.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import en from '../src/renderer/src/i18n/en.json'

vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    element = document.createElement('div'); cols = 80; rows = 24; options: Record<string, unknown> = {}
    loadAddon(): void {} attachCustomKeyEventHandler(): void {} open(parent: HTMLElement): void { parent.appendChild(this.element) }
    write(): void {} onData(): { dispose(): void } { return { dispose() {} } } onResize(): { dispose(): void } { return { dispose() {} } }
    focus(): void {} dispose(): void {} hasSelection(): boolean { return false }
  }
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { findNext(): void {} findPrevious(): void {} } }))

const SHELLS = [
  { id: 'default', label: 'Default shell', flavour: 'posix' },
  { id: 'powershell', label: 'PowerShell', flavour: 'powershell' },
  { id: 'wsl:Ubuntu-24.04', label: 'WSL · Ubuntu-24.04', flavour: 'posix' },
  { id: 'wsl:kali-linux', label: 'WSL · kali-linux', flavour: 'posix' }
]

function install(getNetworkMode: (() => Promise<unknown>) | undefined): void {
  ;(window as unknown as { redlog: unknown }).redlog = {
    terminal: {
      list: vi.fn(async () => []),
      shells: vi.fn(async () => SHELLS),
      spawn: vi.fn(async () => ({ pid: 1, recording: true, castTruncated: false, paused: false, hookSourced: true, shell: 'x' })),
      write: vi.fn(), resize: vi.fn(), kill: vi.fn(),
      onData: () => () => {}, onExit: () => () => {}, onCastState: () => () => {}
    },
    wsl: getNetworkMode ? { getNetworkMode: vi.fn(getNetworkMode) } : undefined,
    events: { onNewBatch: () => () => {} },
    ui: { contextMenu: vi.fn() }
  }
}

beforeEach(() => {
  window.localStorage.setItem('redlog-locale', 'en')
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0 })
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear() })

async function openMenu(): Promise<HTMLElement> {
  const { default: TerminalView } = await import('../src/renderer/src/components/TerminalView')
  render(<I18nProvider><TerminalView /></I18nProvider>)
  fireEvent.click(await screen.findByRole('button', { name: en['terminal.pickShell'] }))
  return screen.findByRole('menu')
}
const item = (menu: HTMLElement, label: string): HTMLElement =>
  within(menu).getByText(label).closest('[role="menuitem"]') as HTMLElement

for (const mode of ['nat', 'not-configured']) {
  it(`${mode}: WSL entries say they are delivered within a minute, with the fix in the title`, async () => {
    install(async () => mode)
    const menu = await openMenu()
    for (const label of ['WSL · Ubuntu-24.04', 'WSL · kali-linux']) {
      const row = item(menu, label)
      await waitFor(() => expect(within(row).getByText(en['terminal.wslDelayed'])).toBeTruthy())
      expect(within(row).queryByText(en['terminal.hookSupported'])).toBeNull()
      expect(row.getAttribute('title')).toBe(en['settings.wsl.natFix'])
    }
  })
}

it('nat: PowerShell and the default shell keep "hook supported" and get no title', async () => {
  install(async () => 'nat')
  const menu = await openMenu()
  await waitFor(() => expect(within(menu).getAllByText(en['terminal.wslDelayed'])).toHaveLength(2))
  for (const label of ['PowerShell', 'Default shell']) {
    const row = item(menu, label)
    expect(within(row).getByText(en['terminal.hookSupported'])).toBeTruthy()
    expect(within(row).queryByText(en['terminal.wslDelayed'])).toBeNull()
    expect(row.getAttribute('title')).toBeNull()
  }
})

it('mirrored keeps "hook supported" on WSL entries', async () => {
  const read = vi.fn(async () => 'mirrored')
  install(read)
  const menu = await openMenu()
  await waitFor(() => expect(read).toHaveBeenCalled())
  const row = item(menu, 'WSL · Ubuntu-24.04')
  expect(within(row).getByText(en['terminal.hookSupported'])).toBeTruthy()
  expect(within(menu).queryByText(en['terminal.wslDelayed'])).toBeNull()
  expect(row.getAttribute('title')).toBeNull()
})

it('a failed read of the network mode is unknown and changes nothing', async () => {
  const read = vi.fn(async () => { throw new Error('ipc down') })
  install(read)
  const menu = await openMenu()
  await waitFor(() => expect(read).toHaveBeenCalled())
  expect(within(item(menu, 'WSL · Ubuntu-24.04')).getByText(en['terminal.hookSupported'])).toBeTruthy()
  expect(within(menu).queryByText(en['terminal.wslDelayed'])).toBeNull()
})

it('asks for the network mode only when a WSL shell is listed', async () => {
  const read = vi.fn(async () => 'nat')
  install(read)
  ;(window.redlog.terminal as unknown as { shells: () => Promise<unknown> }).shells = async () => SHELLS.filter((s) => !s.id.startsWith('wsl:'))
  const menu = await openMenu()
  expect(within(menu).getAllByText(en['terminal.hookSupported'])).toHaveLength(2)
  expect(read).not.toHaveBeenCalled()
})
