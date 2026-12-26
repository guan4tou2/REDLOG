// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'
import { LocalFootprintGroup } from '../src/renderer/src/components/settings/LocalFootprintGroup'

// #175: Settings lists what RedLog changed on this machine and restores it.

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const DIRTY = {
  hooks: [{ id: 'shell-zsh', name: 'Zsh Shell', files: ['~/.zshrc'] }, { id: 'shell-bash', name: 'Bash Shell', files: ['~/.bashrc', '~/.bash_profile'] }],
  hookDir: '~/.redlog',
  causeScripts: null,
  causeBridgeUnreadable: [] as string[],
  causeBridgeFailed: [] as Array<{ file: string; reason: string }>,
  ca: { sha1: 'AB12', untrust: 'sudo security delete-certificate -Z AB12 /Library/Keychains/System.keychain' }
}
const CLEAN = { ...DIRTY, hooks: [] }

function Host(): JSX.Element { const { t } = useI18n(); return <LocalFootprintGroup t={t} /> }
function mount(hooks: Record<string, unknown>) {
  ;(window as unknown as { redlog: unknown }).redlog = { hooks }
  render(<I18nProvider><Host /></I18nProvider>)
}

describe('Changes on this machine', () => {
  it('lists the files, the hook copies and the CA command', async () => {
    mount({ footprint: async () => DIRTY })
    expect((await screen.findByTestId('local-footprint-files')).textContent).toContain('~/.bashrc, ~/.bash_profile')
    expect(screen.getByTestId('local-footprint').textContent).toContain('~/.redlog')
    expect(screen.getByTestId('local-footprint-ca').textContent).toContain('sudo security delete-certificate -Z AB12')
  })

  it('restores only after a confirm that counts the files, then shows what is left', async () => {
    const restoreFootprint = vi.fn(async () => ({ removed: ['shell-zsh', 'shell-bash'], footprint: CLEAN }))
    mount({ footprint: async () => DIRTY, restoreFootprint })
    fireEvent.click(await screen.findByTestId('local-footprint-restore'))
    expect(restoreFootprint).not.toHaveBeenCalled()
    expect(screen.getByTestId('local-footprint-confirm').textContent).toContain('3')
    fireEvent.click(screen.getByTestId('local-footprint-restore-confirm'))
    await waitFor(() => expect(restoreFootprint).toHaveBeenCalledTimes(1))
    await screen.findByTestId('local-footprint-clean')
    expect(screen.queryByTestId('local-footprint-restore')).toBeNull()
    // The CA is still the operator's to remove.
    expect(screen.getByTestId('local-footprint-ca')).toBeTruthy()
  })

  // Security review of #354, lows 4 and 5.
  it('says where the cause bridge may still be on, and lists its scripts', async () => {
    mount({ footprint: async () => ({
      ...CLEAN, causeScripts: '~/.redlog/agent-cause', causeBridgeUnreadable: ['~/.claude/settings.json'],
      causeBridgeFailed: [{ file: '~/cfg/settings.json', reason: 'EACCES: permission denied' }]
    }) })
    expect((await screen.findByTestId('local-footprint-bridge-unreadable')).textContent).toContain('~/.claude/settings.json')
    const failed = screen.getByTestId('local-footprint-bridge-failed').textContent ?? ''
    expect(failed).toContain('~/cfg/settings.json')
    expect(failed).toContain('EACCES: permission denied')
    expect(failed).not.toContain('JSON')
    expect(screen.getByTestId('local-footprint').textContent).toContain('~/.redlog/agent-cause')
  })

  it('says when it could not read, and reads again on Retry', async () => {
    let fail = true
    mount({ footprint: async () => { if (fail) throw new Error('EACCES ~/.zshrc'); return CLEAN } })
    expect((await screen.findByRole('alert')).textContent).toContain('EACCES ~/.zshrc')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: /Retry|重試/ }))
    await screen.findByTestId('local-footprint-clean')
  })
})
