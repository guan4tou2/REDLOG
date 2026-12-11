import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import os from 'node:os'

// Rulings 96 and 97 on the Windows path: the unasked check does not repeat a
// question the operator answered, and does not raise the restart question for
// an update that is already downloaded.

const electron = vi.hoisted(() => ({
  showMessageBox: vi.fn(async () => ({ response: 1 }))
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.0.0', getLocale: () => 'en', getPath: () => os.tmpdir() },
  dialog: { showMessageBox: electron.showMessageBox },
  shell: { openExternal: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

// Replace electron-updater at the lazy require boundary, as updater-airgap.test.ts does.
const require = createRequire(import.meta.url)
const libraryPath = require.resolve('electron-updater')
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const library = require.cache[libraryPath]
const release = (version: string) => ({ updateInfo: { version } })
const autoUpdater = {
  checkForUpdates: vi.fn<() => Promise<ReturnType<typeof release>>>(),
  downloadUpdate: vi.fn<(_token: unknown) => Promise<string[]>>(),
  quitAndInstall: vi.fn(),
  on: vi.fn()
}
class Token {
  cancelled = false
  cancel(): void { this.cancelled = true }
}
let updater: typeof import('../src/main/services/updater')

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  electron.showMessageBox.mockResolvedValue({ response: 1 })
  autoUpdater.checkForUpdates.mockResolvedValue(release('2.0.0'))
  require.cache[libraryPath] = {
    id: libraryPath, filename: libraryPath, loaded: true,
    exports: { autoUpdater, CancellationToken: Token }
  } as NodeModule
  Object.defineProperty(process, 'platform', { value: 'win32' })
  updater = await import('../src/main/services/updater')
})

afterEach(() => {
  updater?.setUpdaterAirgap(true)
  Object.defineProperty(process, 'platform', platform)
  if (library) require.cache[libraryPath] = library
  else delete require.cache[libraryPath]
})

describe('the unasked update check (win32 path)', () => {
  it('checks again but does not repeat the question after "Later"; the button asks again', async () => {
    await updater.autoCheckForUpdates()
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
    await updater.autoCheckForUpdates()
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'available', targetVersion: '2.0.0' })
    await updater.checkForUpdates()
    expect(electron.showMessageBox).toHaveBeenCalledTimes(2)
  })

  it('leaves a downloaded update waiting: no dialog and no restart', async () => {
    // Download question: yes. Ready notice: Later (button 0).
    electron.showMessageBox.mockResolvedValue({ response: 0 })
    autoUpdater.downloadUpdate.mockResolvedValue(['installer.exe'])
    await updater.autoCheckForUpdates()
    expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(electron.showMessageBox).toHaveBeenCalledTimes(2)
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'ready', targetVersion: '2.0.0' })

    await updater.autoCheckForUpdates()
    expect(electron.showMessageBox).toHaveBeenCalledTimes(2)
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'ready' })
  })
})
