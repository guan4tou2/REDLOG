// @vitest-environment jsdom
// C2.1: the environment list draws its own states and opens existing flows.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { EnvironmentScanList } from '../src/renderer/src/components/EnvironmentScanList'
import type { EnvironmentScan } from '../src/core/environment-scan'
import en from '../src/renderer/src/i18n/en.json'

const t = (key: string, vars?: Record<string, string | number>): string => {
  let text = (en as Record<string, string>)[key] ?? key
  for (const [k, v] of Object.entries(vars ?? {})) text = text.replace(`{{${k}}}`, String(v))
  return text
}
const SCAN: EnvironmentScan = {
  checkedAt: 1,
  items: [
    { id: 'shell', state: 'found', shells: [{ id: 'shell-zsh', name: 'zsh', installed: false }], loginShell: 'zsh', action: 'settings/hooks' },
    { id: 'tmux', state: 'found', action: 'settings/hooks' },
    { id: 'proxy-8080', state: 'found', holder: 'java (PID 4242)', action: 'settings/browser' },
    { id: 'claude-code', state: 'set-up', root: '/h/.claude/projects', action: 'settings/agents' },
    { id: 'codex', state: 'absent', action: 'settings/agents' }
  ]
}
afterEach(() => cleanup())

describe('EnvironmentScanList', () => {
  it('says it is scanning, then lists each item with its state', async () => {
    let resolve: (v: EnvironmentScan) => void = () => undefined
    render(<EnvironmentScanList t={t} onOpen={() => undefined} load={() => new Promise((r) => { resolve = r })} />)
    expect(screen.getByTestId('environment-scan-loading')).toBeTruthy()
    resolve(SCAN)
    const shell = await screen.findByTestId('environment-item-shell')
    expect(shell.getAttribute('data-state')).toBe('found')
    expect(shell.textContent).toContain('No hook yet: zsh.')
    expect(screen.getByTestId('environment-item-proxy-8080').textContent).toContain('java (PID 4242) listens on 127.0.0.1:8080. To record what goes through Burp Suite or Caido, start HTTP capture')
    expect(screen.getByTestId('environment-item-claude-code').textContent).toContain('set up')
    // Nothing says verified: only a real event does.
    expect(screen.getByTestId('environment-scan').textContent?.toLowerCase()).not.toContain('verified')
  })

  it('opens the existing flow for an item, and offers nothing for one that is not here', async () => {
    const onOpen = vi.fn()
    render(<EnvironmentScanList t={t} onOpen={onOpen} load={async () => SCAN} />)
    fireEvent.click(await screen.findByTestId('environment-open-shell'))
    expect(onOpen).toHaveBeenLastCalledWith('settings/hooks')
    fireEvent.click(screen.getByTestId('environment-open-proxy-8080'))
    expect(onOpen).toHaveBeenLastCalledWith('settings/browser')
    expect(within(screen.getByTestId('environment-item-codex')).queryByRole('button')).toBeNull()
  })

  it('shows a failed scan with its reason, and scans again on request', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('scan broke')).mockResolvedValueOnce(SCAN)
    render(<EnvironmentScanList t={t} onOpen={() => undefined} load={load} />)
    expect((await screen.findByTestId('environment-scan-failed')).textContent).toContain('scan broke')
    fireEvent.click(screen.getByTestId('environment-scan-rescan'))
    await waitFor(() => expect(screen.getByTestId('environment-item-shell')).toBeTruthy())
    expect(load).toHaveBeenCalledTimes(2)
  })
})
