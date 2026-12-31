// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { LocalApiGroup } from '../src/renderer/src/components/settings/LocalApiGroup'
import { confirmGraded } from '../src/renderer/src/components/ConfirmDialog'

vi.mock('../src/renderer/src/components/ConfirmDialog', () => ({ confirmGraded: vi.fn() }))
const confirmMock = vi.mocked(confirmGraded)

// Synthetic values and a mocked bridge only.
const t = (k: string, v?: Record<string, string | number>): string => (v ? `${k} ${JSON.stringify(v)}` : k)
const status = (port: number, preferredPort = port) => ({ host: '127.0.0.1', port, preferredPort, minPort: 1024, maxPort: 65535 })

function mount(localApi: Record<string, unknown> | undefined, cliPath: string | null = null): void {
  ;(window as unknown as { redlog: unknown }).redlog = localApi ? { localApi } : {}
  render(<LocalApiGroup t={t} cliPath={cliPath} />)
}

afterEach(() => cleanup())

describe('LocalApiGroup', () => {
  it('moves the API only when Move is pressed, and says where it listens', async () => {
    const setPort = vi.fn(async (port: number) => ({ ok: true, port, kept: true, status: status(port) }))
    mount({ status: vi.fn(async () => status(6660)), setPort })
    const field = await screen.findByLabelText('settings.localApiPort')
    fireEvent.change(field, { target: { value: '7010' } })
    fireEvent.blur(field)
    expect(setPort).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('local-api-move'))
    await screen.findByText('settings.localApiMoved {"port":7010}')
    expect(setPort).toHaveBeenCalledWith(7010)
  })

  it('says the move holds only until a restart when the setting was not saved', async () => {
    mount({ status: vi.fn(async () => status(6660)), setPort: vi.fn(async (port: number) => ({ ok: true, port, kept: false, status: status(port, 6660) })) })
    const field = await screen.findByLabelText('settings.localApiPort')
    fireEvent.change(field, { target: { value: '7012' } })
    fireEvent.click(screen.getByTestId('local-api-move'))
    expect((await screen.findByTestId('local-api-not-kept')).textContent).toBe('settings.localApiMovedNotKept {"port":7012,"preferred":6660}')
  })

  it('refuses a port out of range without asking main', async () => {
    const setPort = vi.fn()
    mount({ status: vi.fn(async () => status(6660)), setPort })
    const field = await screen.findByLabelText('settings.localApiPort')
    fireEvent.change(field, { target: { value: '80' } })
    fireEvent.click(screen.getByTestId('local-api-move'))
    expect((await screen.findByTestId('local-api-error')).textContent).toBe('settings.localApiPortInvalid {"min":1024,"max":65535}')
    expect(setPort).not.toHaveBeenCalled()
  })

  it('says the API stayed where it was when the port is taken', async () => {
    mount({ status: vi.fn(async () => status(6660)), setPort: vi.fn(async () => ({ ok: false, port: 6660, error: 'in-use', status: status(6660) })) })
    const field = await screen.findByLabelText('settings.localApiPort')
    fireEvent.change(field, { target: { value: '7011' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect((await screen.findByTestId('local-api-error')).textContent).toBe('settings.localApiPortInUse {"port":7011,"current":6660}')
    expect((field as HTMLInputElement).value).toBe('7011')
  })

  it('says so when the chosen port was taken at start', async () => {
    mount({ status: vi.fn(async () => status(51234, 6660)), setPort: vi.fn() })
    expect((await screen.findByTestId('local-api-fallback')).textContent).toBe('settings.localApiStartFallback {"preferred":6660,"port":51234}')
  })

  it('draws the CLI line without the port when the preload predates localApi', async () => {
    mount(undefined, '/opt/RedLog/resources/cli/redlog-cli.js')
    await screen.findByTestId('cli-command')
    await waitFor(() => expect(screen.queryByTestId('local-api-port')).toBeNull())
    expect(screen.getByText('settings.localApi')).toBeTruthy()
  })

  it('draws nothing when there is neither a port nor a CLI to show', async () => {
    mount(undefined, null)
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByText('settings.localApi')).toBeNull()
  })

  it('asks first, naming what copies outside this machine lose, and does nothing on cancel', async () => {
    const rotateToken = vi.fn()
    confirmMock.mockResolvedValueOnce(false)
    mount({ status: vi.fn(async () => status(6660)), setPort: vi.fn(), rotateToken })
    fireEvent.click(await screen.findByTestId('local-api-rotate'))
    await waitFor(() => expect(confirmMock).toHaveBeenCalled())
    const opts = confirmMock.mock.calls.at(-1)![0]
    expect(opts.level).toBe('irreversible')
    expect(opts.consequences).toEqual(['settings.localApiRotateLocal', 'settings.localApiRotateCopies', 'settings.localApiRotateLost'])
    expect(opts.ackLabel).toBe('settings.localApiRotateAck')
    expect(rotateToken).not.toHaveBeenCalled()
  })

  it('after a rotation says where the new token is, not what it is', async () => {
    confirmMock.mockResolvedValueOnce(true)
    const rotateToken = vi.fn(async () => ({ ok: true, revokedLegacy: 1, projectFile: '/p/api-token', machineFile: '/home/u/.redlog/api-token' }))
    mount({ status: vi.fn(async () => status(6660)), setPort: vi.fn(), rotateToken })
    fireEvent.click(await screen.findByTestId('local-api-rotate'))
    const done = await screen.findByTestId('local-api-rotated')
    expect(done.textContent).toContain('/home/u/.redlog/api-token')
    expect(done.textContent).toContain('settings.localApiRotatedCopy')
    expect(rotateToken).toHaveBeenCalledTimes(1)
  })

  it('says when the old token is refused but the hooks did not get the new one', async () => {
    confirmMock.mockResolvedValueOnce(true)
    mount({ status: vi.fn(async () => status(6660)), setPort: vi.fn(), rotateToken: vi.fn(async () => ({ ok: false, error: 'mirror-failed' })) })
    fireEvent.click(await screen.findByTestId('local-api-rotate'))
    expect((await screen.findByTestId('local-api-rotate-error')).textContent).toBe('settings.localApiRotateMirrorFailed')
  })
})
