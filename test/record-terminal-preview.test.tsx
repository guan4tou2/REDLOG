// @vitest-environment jsdom
//
// D8: the "record my terminal" flow shows which of the operator's files an
// install will change, and the lines it adds, and waits for a click on
// Install. Opening the flow and changing the shell only read. When nothing
// would change there is nothing to consent to, and the flow goes straight on.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { I18nProvider } from '../src/renderer/src/i18n'
import { RecordTerminalFlow, type RecordTarget } from '../src/renderer/src/components/RecordTerminalFlow'

type Plan = { changes: Array<{ file: string; lines: string[]; creates: boolean }>; removes: string[]; guessed: boolean }

const zshPlan = (over: Partial<Plan> = {}): Plan => ({
  changes: [{ file: '~/.zshrc', lines: ['# RedLog shell hook', 'source /home/op/.redlog/shell-hook.zsh'], creates: false }],
  removes: [],
  guessed: false,
  ...over
})
const bashPlan = (): Plan => ({
  changes: [{ file: '~/.bashrc', lines: ['# RedLog shell hook', 'source /home/op/.redlog/shell-bash-hook.sh'], creates: false }],
  removes: [],
  guessed: false
})

const hook = (id: string): Record<string, unknown> => ({ id, name: id, description: '', agentType: 'shell', installed: false, available: true, installMethod: 'shell-source', hookFile: `/x/${id}` })

let installPreview: ReturnType<typeof vi.fn>
let hookInstall: ReturnType<typeof vi.fn>

function bridge(preview: (id: string) => Promise<Plan | null>): void {
  installPreview = vi.fn(preview)
  hookInstall = vi.fn(async () => ({ success: true, message: 'ok' }))
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform: 'darwin',
    runtime: { preflight: async () => ({
      platform: 'darwin', shell: { name: 'zsh', hookId: 'shell-zsh' },
      checks: [
        { id: 'python3', found: true, neededFor: ['shell-zsh', 'shell-bash'] },
        { id: 'curl', found: true, neededFor: ['shell-zsh', 'shell-bash'] },
        { id: 'zsh', found: true, neededFor: ['shell-zsh'] },
        { id: 'bash', found: true, neededFor: ['shell-bash'] }
      ]
    }) },
    hooks: { detect: async () => [hook('shell-zsh'), hook('shell-bash')], install: hookInstall, installPreview },
    events: { onNewBatch: () => () => {} }
  }
}

const TARGET: RecordTarget = { kind: 'host', hookId: 'shell-zsh', label: 'Zsh' }
const draw = (): void => {
  render(<I18nProvider><RecordTerminalFlow target={TARGET} onPrepare={vi.fn()} /></I18nProvider>)
}
const phase = (): string | null => screen.getByTestId('record-terminal-flow').getAttribute('data-phase')

beforeEach(() => { localStorage.setItem('redlog-locale', 'en') })
afterEach(() => { cleanup(); localStorage.clear() })

describe('the install preview', () => {
  it('shows the file and the lines, installs nothing until Install, then reaches the paste command', async () => {
    bridge(async () => zshPlan())
    draw()
    const preview = await screen.findByTestId('record-terminal-preview')
    expect(phase()).toBe('preview')
    expect(preview.textContent).toContain('~/.zshrc')
    expect(screen.getByTestId('record-terminal-preview-lines').textContent).toBe('# RedLog shell hook\nsource /home/op/.redlog/shell-hook.zsh')
    expect(installPreview).toHaveBeenCalledWith('shell-zsh')
    expect(hookInstall).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('record-terminal-install'))
    await screen.findByTestId('record-terminal-command')
    expect(hookInstall).toHaveBeenCalledTimes(1)
    expect(hookInstall).toHaveBeenCalledWith('shell-zsh')
  })

  it('previews the other shell when the selection changes, and still installs nothing', async () => {
    bridge(async (id) => (id === 'shell-bash' ? bashPlan() : zshPlan()))
    draw()
    await screen.findByTestId('record-terminal-preview')
    fireEvent.click(screen.getByTestId('record-terminal-adapter-shell-bash'))
    await waitFor(() => expect(installPreview).toHaveBeenCalledWith('shell-bash'))
    await waitFor(() => expect(screen.getByTestId('record-terminal-preview').textContent).toContain('~/.bashrc'))
    expect(screen.getByTestId('record-terminal-preview').textContent).not.toContain('~/.zshrc')
    expect(hookInstall).not.toHaveBeenCalled()
  })

  it('draws no preview and installs at once when nothing would change', async () => {
    bridge(async () => ({ changes: [], removes: [], guessed: false }))
    draw()
    await screen.findByTestId('record-terminal-command')
    expect(screen.queryByTestId('record-terminal-preview')).toBeNull()
    expect(hookInstall).toHaveBeenCalledWith('shell-zsh')
  })

  it('says the install is unavailable, and installs nothing, when main cannot preview it', async () => {
    bridge(async () => null)
    draw()
    await screen.findByTestId('record-terminal-unavailable')
    expect(hookInstall).not.toHaveBeenCalled()
  })

  it('reports a failed read as a failed install, with its message, and installs nothing', async () => {
    bridge(async () => { throw new Error('preview read failed') })
    draw()
    const failed = await screen.findByTestId('record-terminal-install-failed')
    expect(failed.textContent).toContain('preview read failed')
    expect(hookInstall).not.toHaveBeenCalled()
  })

  it('says a file is new, which file a retired line is removed from, and that the location is assumed', async () => {
    bridge(async () => zshPlan({
      changes: [{ file: '~/.zshrc', lines: ['# RedLog shell hook', 'source x'], creates: true }],
      removes: ['~/.bash_profile'],
      guessed: true
    }))
    draw()
    const preview = await screen.findByTestId('record-terminal-preview')
    expect(preview.textContent).toContain('~/.zshrc · new file')
    expect(preview.textContent).toContain('It also removes an earlier RedLog hook line from ~/.bash_profile.')
    expect(preview.textContent).toContain('zsh did not say where it reads .zshrc, so this location is assumed.')
  })

  it('does not say a file is new, or that a location is assumed, when neither is true', async () => {
    bridge(async () => zshPlan())
    draw()
    const preview = await screen.findByTestId('record-terminal-preview')
    expect(preview.textContent).not.toContain('new file')
    expect(preview.textContent).not.toContain('assumed')
    expect(preview.textContent).not.toContain('retired')
  })
})
