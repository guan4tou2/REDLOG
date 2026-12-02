// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import HooksPanel from '../src/renderer/src/components/settings/HooksPanel'
import en from '../src/renderer/src/i18n/en.json'
import type { HookInfo } from '../src/renderer/src/components/settings/SettingsShared'

// #873 D35 / D37. Two one-line notices on the shell-hook page: the API token
// stays on this machine, and a shell RedLog has no hook for says so. Neither
// is a section, a control or a paragraph.

const strings = en as Record<string, string>
const t = (key: string, vars?: Record<string, string | number>): string =>
  (strings[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(vars?.[k] ?? `{{${k}}}`))

const TOKEN_LINE = 'The API token can export, sanitize and switch recording. Keep it on this machine: do not copy it to a VPS or jump host.'
const UNSUPPORTED = (shell: string): string => `${shell} has no RedLog hook: commands typed in it are not recorded.`

const hook = (id: string, over: Partial<HookInfo> = {}): HookInfo => ({
  id, name: id, description: '', agentType: 'shell', installed: false, available: true,
  installMethod: 'shell-source', hookFile: '', builtin: true, ...over
}) as HookInfo

interface ShellEntry {
  id: string
  label: string
  flavour: 'powershell' | 'posix' | 'none'
  /** `terminal:shells` sends the whole ShellOption; the renderer type omits it. */
  command?: string
}

function draw({ hooks = [], shells = [] }: { hooks?: HookInfo[]; shells?: ShellEntry[] } = {}): ReturnType<typeof vi.fn> {
  const readShells = vi.fn(async () => shells)
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform: 'darwin',
    hooks: { detect: async () => hooks, terminalPolicy: async () => null },
    terminal: { shells: readShells }
  }
  render(<HooksPanel hooks={hooks} setHooks={() => {}} t={t} />)
  return readShells
}

afterEach(() => cleanup())

describe('D35: the API token stays on this machine', () => {
  it('says so when no hook is installed', () => {
    draw({ hooks: [hook('shell-zsh')] })
    expect(screen.getByText(TOKEN_LINE)).toBeTruthy()
  })

  it('still says so when every hook is installed', () => {
    draw({ hooks: [hook('shell-zsh', { installed: true }), hook('shell-bash', { installed: true })] })
    expect(screen.getByText(TOKEN_LINE)).toBeTruthy()
  })
})

describe('D37: a shell with no hook says so', () => {
  it('names the hook-less shell the picker detected', async () => {
    draw({
      hooks: [hook('shell-zsh')],
      shells: [
        { id: 'default', label: 'fish', flavour: 'none', command: '/opt/homebrew/bin/fish' },
        { id: 'zsh', label: 'zsh', flavour: 'posix', command: '/bin/zsh' }
      ]
    })
    expect(await screen.findByText(UNSUPPORTED('fish'))).toBeTruthy()
  })

  it('names sh too, which the picker labels POSIX although no sh adapter ships', async () => {
    draw({
      hooks: [hook('shell-zsh')],
      shells: [{ id: 'default', label: 'sh', flavour: 'posix', command: '/bin/sh' }]
    })
    expect(await screen.findByText(UNSUPPORTED('sh'))).toBeTruthy()
  })

  it('says nothing when every detected shell has a hook', async () => {
    const readShells = draw({
      hooks: [hook('shell-zsh'), hook('shell-bash')],
      shells: [
        { id: 'default', label: 'zsh', flavour: 'posix', command: '/bin/zsh' },
        { id: 'bash', label: 'bash', flavour: 'posix', command: '/bin/bash' }
      ]
    })
    await act(async () => {})
    expect(readShells).toHaveBeenCalled()
    expect(screen.queryAllByTestId('hook-shell-unhooked')).toHaveLength(0)
  })

  // Every machine has /bin/sh, and the picker lists every shell installed: only
  // the operator's own shell is judged, or the line would be on every page.
  it('does not name a hook-less shell that is merely installed', async () => {
    const readShells = draw({
      hooks: [hook('shell-zsh')],
      shells: [
        { id: 'default', label: 'zsh', flavour: 'posix', command: '/bin/zsh' },
        { id: 'fish', label: 'fish', flavour: 'none', command: '/opt/homebrew/bin/fish' },
        { id: 'sh', label: 'sh', flavour: 'posix', command: '/bin/sh' },
        { id: 'ksh', label: 'ksh', flavour: 'posix', command: '/bin/ksh' }
      ]
    })
    await act(async () => {})
    expect(readShells).toHaveBeenCalled()
    expect(screen.queryAllByTestId('hook-shell-unhooked')).toHaveLength(0)
  })

  it('says it once, for the operator\'s own shell only', async () => {
    draw({
      hooks: [hook('shell-zsh')],
      shells: [
        { id: 'default', label: 'fish', flavour: 'none', command: '/opt/homebrew/bin/fish' },
        { id: 'nu', label: 'nu', flavour: 'none', command: '/usr/local/bin/nu' },
        { id: 'sh', label: 'sh', flavour: 'posix', command: '/bin/sh' }
      ]
    })
    expect(await screen.findAllByTestId('hook-shell-unhooked')).toHaveLength(1)
    expect(screen.getByText(UNSUPPORTED('fish'))).toBeTruthy()
  })

  it('says nothing where the list has no login shell (Windows: Command Prompt is the picker\'s own disclosure)', async () => {
    const readShells = draw({
      hooks: [hook('shell-pwsh')],
      shells: [
        { id: 'pwsh', label: 'PowerShell', flavour: 'powershell', command: 'pwsh.exe' },
        { id: 'cmd', label: 'Command Prompt', flavour: 'none', command: 'cmd.exe' }
      ]
    })
    await act(async () => {})
    expect(readShells).toHaveBeenCalled()
    expect(screen.queryAllByTestId('hook-shell-unhooked')).toHaveLength(0)
  })
})
