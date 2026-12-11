import { afterEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'

// The About button's check runs packaged or not. The unasked check (rulings 96
// and 97: at launch and at the project picker) does not run in a development
// build, which no installer updates.

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '0.0.0-test', getPath: () => os.tmpdir() },
  dialog: { showMessageBox: vi.fn(async () => ({ response: 1 })) },
  shell: { openExternal: vi.fn() },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

afterEach(() => { vi.unstubAllGlobals() })

describe('the update check', () => {
  it('asks the release server when called, packaged or not', async () => {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string | URL) => { asked.push(String(url)); return new Response('{}', { status: 404 }) })
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'linux' })
    try {
      const { checkForUpdates } = await import('../src/main/services/updater')
      await checkForUpdates()
    } finally { Object.defineProperty(process, 'platform', platform) }
    expect(asked.some((u) => u.includes('api.github.com'))).toBe(true)
  })

  it('does not run the unasked check in a development build', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'linux' })
    try {
      const { autoCheckForUpdates } = await import('../src/main/services/updater')
      await expect(autoCheckForUpdates()).resolves.toBeUndefined()
    } finally { Object.defineProperty(process, 'platform', platform) }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
