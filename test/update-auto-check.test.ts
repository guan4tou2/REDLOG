import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Rulings 96 and 97: the unasked check asks the release server, says so once
// per version, and leaves the answer to About's button after that.

const electron = vi.hoisted(() => ({
  showMessageBox: vi.fn(async () => ({ response: 1 })),
  openExternal: vi.fn(),
  // Going to the download page writes a marker into userData.
  userData: ''
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.0.0', getLocale: () => 'en', getPath: () => electron.userData },
  dialog: { showMessageBox: electron.showMessageBox },
  shell: { openExternal: electron.openExternal },
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const release = (tag: string): Response => new Response(JSON.stringify({
  tag_name: tag, html_url: 'https://example.invalid/r', assets: [{ name: 'redlog_2.0.0_amd64.deb' }]
}), { status: 200 })
let updater: typeof import('../src/main/services/updater')
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  electron.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-auto-update-'))
  vi.resetModules()
  electron.showMessageBox.mockReset()
  electron.showMessageBox.mockResolvedValue({ response: 1 })
  electron.openExternal.mockReset()
  fetchMock = vi.fn(async () => release('v2.0.0'))
  vi.stubGlobal('fetch', fetchMock)
  Object.defineProperty(process, 'platform', { value: 'linux' })
  updater = await import('../src/main/services/updater')
})

afterEach(() => {
  fs.rmSync(electron.userData, { recursive: true, force: true })
  Object.defineProperty(process, 'platform', platform)
  vi.unstubAllGlobals()
})

describe('the unasked update check (linux path)', () => {
  it('asks the release server and shows the dialog once for a newer version', async () => {
    await updater.autoCheckForUpdates()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'available', targetVersion: '2.0.0' })
  })

  it('does not ask again about a version the operator answered "Later" to', async () => {
    await updater.autoCheckForUpdates()
    await updater.autoCheckForUpdates()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'available', targetVersion: '2.0.0' })
  })

  it('asks again when the About button is pressed', async () => {
    await updater.autoCheckForUpdates()
    await updater.autoCheckForUpdates()
    await updater.checkForUpdates()
    expect(electron.showMessageBox).toHaveBeenCalledTimes(2)
  })

  it('counts going to the download page as an answer too', async () => {
    electron.showMessageBox.mockResolvedValue({ response: 0 })
    await updater.autoCheckForUpdates()
    expect(electron.openExternal).toHaveBeenCalledTimes(1)
    await updater.autoCheckForUpdates()
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
    expect(electron.openExternal).toHaveBeenCalledTimes(1)
  })

  it('turns an unasked check in flight into an asked one when the button is pressed', async () => {
    await updater.autoCheckForUpdates()
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
    const pending = Promise.withResolvers<Response>()
    fetchMock.mockReturnValueOnce(pending.promise)
    const unasked = updater.autoCheckForUpdates()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const pressed = updater.checkForUpdates()
    pending.resolve(release('v2.0.0'))
    await Promise.all([unasked, pressed])
    expect(electron.showMessageBox).toHaveBeenCalledTimes(2)
  })

  it('makes no request while offline and says why', async () => {
    updater.setUpdaterAirgap(true)
    await updater.autoCheckForUpdates()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toMatchObject({ result: 'airgap' })
  })

  it('shows no dialog when the running version is the latest', async () => {
    fetchMock.mockImplementation(async () => release('v1.0.0'))
    await updater.autoCheckForUpdates()
    expect(electron.showMessageBox).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toMatchObject({ result: 'upToDate' })
  })
})
