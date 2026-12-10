// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen } from '@testing-library/react'
import AboutPage from '../src/renderer/src/components/settings/AboutPage'

const t = (key: string): string => key

function draw(app: Record<string, unknown>): void {
  const debug = {
    status: vi.fn(async () => ({ enabled: false, path: '/home/u/.redlog/debug.log' })),
    set: vi.fn(),
    reveal: vi.fn()
  }
  ;(window as unknown as { redlog: unknown }).redlog = {
    debug,
    app: { checkForUpdates: vi.fn(), updateStatus: vi.fn(() => new Promise(() => {})), onUpdateStatus: vi.fn(() => () => {}), ...app }
  }
  ;(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = 'test'
  render(<AboutPage t={t} />)
}

afterEach(() => cleanup())

describe('settings: command-line tool', () => {
  it('shows the line to type for the installed client', async () => {
    draw({ cliPath: vi.fn(async () => '/opt/RedLog/resources/cli/redlog-cli.js') })
    const line = await screen.findByTestId('cli-command')
    expect(line.textContent).toBe('node "/opt/RedLog/resources/cli/redlog-cli.js" help')
    expect(screen.getByText('settings.cli')).toBeTruthy()
    expect(screen.getByText('settings.cliHint')).toBeTruthy()
  })

  it('draws nothing when this build has no client', async () => {
    draw({ cliPath: vi.fn(async () => null) })
    await screen.findByTestId('debug-log-toggle')
    expect(screen.queryByTestId('cli-command')).toBeNull()
    expect(screen.queryByText('settings.cli')).toBeNull()
  })

  it('still renders when the preload predates cliPath', async () => {
    draw({})
    await screen.findByTestId('debug-log-toggle')
    expect(screen.queryByTestId('cli-command')).toBeNull()
  })
})
