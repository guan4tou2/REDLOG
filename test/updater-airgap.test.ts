import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const electron = vi.hoisted(() => ({
  showMessageBox: vi.fn(async () => ({ response: 0 })),
  openExternal: vi.fn()
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.0.0', getLocale: () => 'en' },
  dialog: { showMessageBox: electron.showMessageBox },
  shell: { openExternal: electron.openExternal },
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

// updater.ts uses a lazy CommonJS require for electron-updater. Replace the
// module at that boundary, retaining real RedLog check, download and status code.
const require = createRequire(import.meta.url)
const libraryPath = require.resolve('electron-updater')
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const library = require.cache[libraryPath]
const release = (version: string) => ({ updateInfo: { version } })
const cancelled = { offline: true, stage: 'unavailable', result: 'airgap', progress: null }
const autoUpdater = {
  checkForUpdates: vi.fn<() => Promise<ReturnType<typeof release>>>(),
  downloadUpdate: vi.fn<(_token: Token) => Promise<string[]>>(),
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
  electron.showMessageBox.mockResolvedValue({ response: 0 })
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

it('skips a check asked for while offline even if the setting is switched back immediately', async () => {
  updater.setUpdaterAirgap(true)
  const check = updater.checkForUpdates()
  updater.setUpdaterAirgap(false)
  await check
  expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  expect(updater.getUpdateStatus()).toMatchObject({ offline: false, stage: 'idle', result: null })
})

it('sets air-gap immediately and never offers a release from a discarded Windows check', async () => {
  const old = Promise.withResolvers<ReturnType<typeof release>>()
  const fresh = Promise.withResolvers<ReturnType<typeof release>>()
  autoUpdater.checkForUpdates.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
  const first = updater.checkForUpdates()
  await vi.waitFor(() => expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1))

  updater.setUpdaterAirgap(true)
  await first
  expect(updater.getUpdateStatus()).toMatchObject(cancelled)
  updater.setUpdaterAirgap(false)
  expect(updater.getUpdateStatus()).toMatchObject({ offline: false, stage: 'idle' })
  const second = updater.checkForUpdates()
  expect(second).not.toBe(first)
  old.resolve(release('2.0.0'))
  await vi.waitFor(() => expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2))
  expect(electron.showMessageBox).not.toHaveBeenCalled()
  expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled()
  fresh.resolve(release('1.0.0'))
  await second
  expect(updater.getUpdateStatus()).toMatchObject({ offline: false, stage: 'idle', result: 'upToDate' })
})

it.each(['resolves', 'rejects'])('discards an abandoned download that later %s and allows a fresh Windows check', async (outcome) => {
  const old = Promise.withResolvers<string[]>()
  autoUpdater.checkForUpdates.mockResolvedValueOnce(release('2.0.0')).mockResolvedValue(release('3.0.0'))
  autoUpdater.downloadUpdate.mockReturnValueOnce(old.promise)
  const first = updater.checkForUpdates()
  await vi.waitFor(() => expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1))
  const [downloadToken] = autoUpdater.downloadUpdate.mock.calls[0]
  expect(downloadToken.cancelled).toBe(false)

  updater.setUpdaterAirgap(true)
  expect(downloadToken.cancelled).toBe(true)
  await first
  expect(updater.getUpdateStatus()).toMatchObject(cancelled)
  const progress = autoUpdater.on.mock.calls.find(([event]) => event === 'download-progress')?.[1]
  expect(progress).toBeTypeOf('function')
  progress({ percent: 95 })
  expect(updater.getUpdateStatus()).toMatchObject(cancelled)

  updater.setUpdaterAirgap(false)
  // A fresh check finishes even when the old download is still stalled.
  await updater.checkForUpdates()
  expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
  const available = { offline: false, stage: 'available', targetVersion: '3.0.0' }
  expect(updater.getUpdateStatus()).toMatchObject(available)
  expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
  if (outcome === 'resolves') old.resolve(['installer.exe'])
  else old.reject(new Error('download failed late'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(updater.getUpdateStatus()).toMatchObject(available)
  expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
  expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()

  autoUpdater.downloadUpdate.mockResolvedValueOnce(['new-installer.exe'])
  await updater.checkForUpdates()
  expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(2)
  expect(autoUpdater.downloadUpdate.mock.calls[1][0]).not.toBe(downloadToken)
  expect(updater.getUpdateStatus()).toMatchObject({ stage: 'ready', targetVersion: '3.0.0' })
})

it('discards an outstanding download offer even if the operator accepts it after going back online', async () => {
  const offer = Promise.withResolvers<{ response: number }>()
  autoUpdater.checkForUpdates.mockResolvedValue(release('2.0.0'))
  electron.showMessageBox.mockReturnValueOnce(offer.promise)
  const first = updater.checkForUpdates()
  await vi.waitFor(() => expect(electron.showMessageBox).toHaveBeenCalledTimes(1))

  updater.setUpdaterAirgap(true)
  await first
  expect(updater.getUpdateStatus()).toMatchObject(cancelled)
  updater.setUpdaterAirgap(false)
  offer.resolve({ response: 0 })
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled()
  expect(updater.getUpdateStatus()).toMatchObject({ offline: false, stage: 'idle', result: null })
})

it('never follows pre-releases on Windows when the running version is a full release', async () => {
  // The running version here is 1.0.0, a full release, so the library must
  // read GitHub's latest full release even if its own flag was left on.
  // Machines that run a candidate are covered by update-candidate-win.test.ts.
  const library = autoUpdater as unknown as { allowPrerelease?: boolean }
  library.allowPrerelease = true
  let whenAsked: boolean | undefined
  autoUpdater.checkForUpdates.mockImplementation(async () => {
    whenAsked = library.allowPrerelease
    return release('0.0.0')
  })
  await updater.checkForUpdates()
  expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
  expect(whenAsked).toBe(false)
})
