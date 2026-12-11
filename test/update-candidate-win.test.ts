import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import os from 'node:os'

// Ruling 98 on the Windows path: the library follows pre-releases only for a
// check where RedLog's own lookup found a newer candidate.

const electron = vi.hoisted(() => ({
  showMessageBox: vi.fn(async () => ({ response: 1 })),
  openExternal: vi.fn(),
  version: '1.0.0'
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => electron.version, getLocale: () => 'en', getPath: () => os.tmpdir() },
  dialog: { showMessageBox: electron.showMessageBox },
  shell: { openExternal: electron.openExternal },
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

const require = createRequire(import.meta.url)
const libraryPath = require.resolve('electron-updater')
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const library = require.cache[libraryPath]
const answer = (version: string) => ({ updateInfo: { version } })
const autoUpdater = {
  allowPrerelease: false,
  checkForUpdates: vi.fn<() => Promise<ReturnType<typeof answer>>>(),
  downloadUpdate: vi.fn<(_token: unknown) => Promise<string[]>>(),
  quitAndInstall: vi.fn(),
  on: vi.fn()
}
class Token {
  cancelled = false
  cancel(): void { this.cancelled = true }
}

interface Entry { tag_name: string; html_url: string; draft: boolean; prerelease: boolean; assets: Array<{ name: string }> }
const rel = (tag: string, o: { prerelease?: boolean; draft?: boolean; assets?: Array<{ name: string }> } = {}): Entry => ({
  tag_name: tag,
  html_url: `https://example.invalid/releases/${tag}`,
  draft: o.draft ?? false,
  prerelease: o.prerelease ?? false,
  assets: o.assets ?? [{ name: 'RedLog.Setup.x.exe' }]
})
let list: Entry[] = []
let listStatus = 200
let fetchMock: ReturnType<typeof vi.fn>
let whenAsked: boolean | undefined
let updater: typeof import('../src/main/services/updater')

beforeEach(() => {
  vi.resetAllMocks()
  electron.showMessageBox.mockResolvedValue({ response: 1 })
  autoUpdater.allowPrerelease = false
  whenAsked = undefined
  list = []
  listStatus = 200
  fetchMock = vi.fn(async () => new Response(JSON.stringify(list), { status: listStatus }))
  vi.stubGlobal('fetch', fetchMock)
  autoUpdater.checkForUpdates.mockImplementation(async () => {
    whenAsked = autoUpdater.allowPrerelease
    return answer('2.0.0-rc.2')
  })
  require.cache[libraryPath] = {
    id: libraryPath, filename: libraryPath, loaded: true,
    exports: { autoUpdater, CancellationToken: Token }
  } as NodeModule
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  updater?.setUpdaterAirgap(true)
  Object.defineProperty(process, 'platform', platform)
  vi.unstubAllGlobals()
  if (library) require.cache[libraryPath] = library
  else delete require.cache[libraryPath]
})

async function runningOn(version: string): Promise<void> {
  electron.version = version
  vi.resetModules()
  updater = await import('../src/main/services/updater')
}

const candidateExe = [{ name: 'RedLog.Setup.2.0.0-rc.2.exe' }]

describe('which release the library reads (win32 path)', () => {
  it('follows pre-releases for the check when the newest release is a newer candidate', async () => {
    await runningOn('2.0.0-rc.1')
    list = [rel('v2.0.0-rc.2', { prerelease: true, assets: candidateExe }), rel('v2.0.0-rc.1', { prerelease: true })]
    await updater.checkForUpdates()
    expect(whenAsked).toBe(true)
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'available', targetVersion: '2.0.0-rc.2' })
  })

  it('does not follow pre-releases when the newest release is the full one', async () => {
    await runningOn('2.0.0-rc.1')
    list = [rel('v2.0.0-rc.2', { prerelease: true }), rel('v2.0.0')]
    await updater.checkForUpdates()
    expect(whenAsked).toBe(false)
  })

  it('makes no lookup and does not follow pre-releases on a full release', async () => {
    await runningOn('1.0.0')
    autoUpdater.allowPrerelease = true
    await updater.checkForUpdates()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(whenAsked).toBe(false)
  })

  it('offers the release page when the library cannot read the candidate', async () => {
    await runningOn('2.0.0-rc.1')
    list = [rel('v2.0.0-rc.2', { prerelease: true, assets: candidateExe })]
    autoUpdater.checkForUpdates.mockRejectedValue(new Error('no feed'))
    await updater.checkForUpdates()
    expect(updater.getUpdateStatus().stage).not.toBe('failed')
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
    expect(electron.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      buttons: ['Open download page', 'Later'],
      message: expect.stringContaining('2.0.0-rc.2')
    }))
  })

  it('offers the release page when the library answers a version that is not newer', async () => {
    await runningOn('2.0.0-rc.1')
    list = [rel('v2.0.0-rc.2', { prerelease: true, assets: candidateExe })]
    autoUpdater.checkForUpdates.mockResolvedValue(answer('1.0.0'))
    await updater.checkForUpdates()
    expect(updater.getUpdateStatus().result).not.toBe('upToDate')
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
    expect(electron.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      buttons: ['Open download page', 'Later'],
      message: expect.stringContaining('2.0.0-rc.2')
    }))
  })

  it('still asks the library, without pre-releases, when the lookup fails', async () => {
    await runningOn('2.0.0-rc.1')
    listStatus = 500
    await updater.checkForUpdates()
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(whenAsked).toBe(false)
  })

  it('does not say "up to date" when the lookup failed and the library found nothing newer', async () => {
    await runningOn('2.0.0-rc.1')
    listStatus = 500
    autoUpdater.checkForUpdates.mockResolvedValue(answer('1.0.0'))
    await updater.checkForUpdates()
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'failed', result: 'failed' })
    expect(electron.showMessageBox).not.toHaveBeenCalled()
  })

  it('says "up to date" on a candidate when the lookup answered and nothing is newer', async () => {
    await runningOn('2.0.0-rc.2')
    list = [rel('v2.0.0-rc.2', { prerelease: true, assets: candidateExe })]
    autoUpdater.checkForUpdates.mockImplementation(async () => {
      whenAsked = autoUpdater.allowPrerelease
      return answer('1.0.0')
    })
    await updater.checkForUpdates()
    expect(whenAsked).toBe(false)
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'idle', result: 'upToDate' })
  })
})
