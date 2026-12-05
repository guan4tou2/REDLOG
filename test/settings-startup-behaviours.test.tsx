// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Settings ▸ General lists what RedLog does without being asked (issue 867).
// lib/platform reads window.redlog.platform once at import, so each case sets
// it and re-imports the page.
async function mount(platform: string): Promise<void> {
  vi.resetModules()
  ;(window as unknown as { redlog: { platform: string } }).redlog = { platform }
  const { I18nProvider } = await import('../src/renderer/src/i18n')
  const { default: GeneralPage } = await import('../src/renderer/src/components/settings/GeneralPage')
  render(<I18nProvider><GeneralPage /></I18nProvider>)
}

beforeEach(() => { try { localStorage.clear() } catch { /* ignore */ } })
afterEach(() => {
  cleanup()
  delete (window as unknown as { redlog?: unknown }).redlog
})

describe('Settings ▸ General: At startup', () => {
  it('names both global shortcuts as macOS writes them, and the PATH probe', async () => {
    await mount('darwin')
    expect(screen.getByText('At startup')).toBeTruthy()
    expect(screen.getByText(/Registers two global shortcuts.*⌘⇧M adds a mark, ⌘⇧2 takes a screenshot\./)).toBeTruthy()
    expect(screen.getByText(/Asks your login shell for its PATH once/)).toBeTruthy()
  })

  it('writes the shortcuts with Ctrl on Linux and keeps the PATH probe', async () => {
    await mount('linux')
    expect(screen.getByText(/Ctrl\+Shift\+M adds a mark, Ctrl\+Shift\+2 takes a screenshot\./)).toBeTruthy()
    expect(screen.getByText(/Asks your login shell for its PATH once/)).toBeTruthy()
  })

  it('leaves the PATH probe out on Windows, where it does not run', async () => {
    await mount('win32')
    expect(screen.getByText(/Registers two global shortcuts/)).toBeTruthy()
    expect(screen.queryByText(/login shell/)).toBeNull()
  })
})
