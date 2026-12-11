import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Ruling 98: a machine on a candidate is offered the newest published release
// of any kind; a machine on a full release still reads only the latest one.

const electron = vi.hoisted(() => ({
  showMessageBox: vi.fn(async () => ({ response: 1 })),
  openExternal: vi.fn(),
  version: '1.0.0',
  userData: ''
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => electron.version, getLocale: () => 'en', getPath: () => electron.userData },
  dialog: { showMessageBox: electron.showMessageBox },
  shell: { openExternal: electron.openExternal },
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

interface Entry { tag_name: string; html_url: string; draft: boolean; prerelease: boolean; assets: Array<{ name: string }> }
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const rel = (tag: string, o: { prerelease?: boolean; draft?: boolean; assets?: Array<{ name: string }> } = {}): Entry => ({
  tag_name: tag,
  html_url: `https://example.invalid/releases/${tag}`,
  draft: o.draft ?? false,
  prerelease: o.prerelease ?? false,
  assets: o.assets ?? [{ name: 'redlog_x_amd64.deb' }]
})
let latest: Entry = rel('v1.0.0')
let list: Entry[] = []
let listStatus = 200
let asked: string[] = []
let updater: typeof import('../src/main/services/updater')

beforeEach(() => {
  electron.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'redlog-candidate-'))
  electron.showMessageBox.mockReset()
  electron.showMessageBox.mockResolvedValue({ response: 1 })
  electron.openExternal.mockReset()
  latest = rel('v1.0.0')
  list = []
  listStatus = 200
  asked = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(url)
    if (url.endsWith('/releases/latest')) return new Response(JSON.stringify(latest), { status: 200 })
    if (url.includes('/releases?')) return new Response(JSON.stringify(list), { status: listStatus })
    return new Response('{}', { status: 404 })
  }))
  Object.defineProperty(process, 'platform', { value: 'linux' })
})

afterEach(() => {
  fs.rmSync(electron.userData, { recursive: true, force: true })
  Object.defineProperty(process, 'platform', platform)
  vi.unstubAllGlobals()
})

async function runningOn(version: string): Promise<void> {
  electron.version = version
  vi.resetModules()
  updater = await import('../src/main/services/updater')
}

describe('which release is offered (linux path)', () => {
  it('reads only the latest full release on a full release', async () => {
    await runningOn('1.0.0')
    list = [rel('v2.0.0-rc.1', { prerelease: true })]
    latest = rel('v1.0.0')
    await updater.autoCheckForUpdates()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatch(/\/releases\/latest$/)
    expect(updater.getUpdateStatus()).toMatchObject({ result: 'upToDate' })
  })

  it('offers the newest candidate to a candidate, and skips drafts', async () => {
    await runningOn('2.0.0-rc.1')
    list = [
      rel('v2.0.0-rc.2', { prerelease: true }),
      rel('v2.0.0-rc.1', { prerelease: true }),
      rel('v1.9.0'),
      rel('v9.9.9', { draft: true })
    ]
    await updater.autoCheckForUpdates()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('/releases?')
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'available', targetVersion: '2.0.0-rc.2' })
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('offers the full release over a candidate of the same numbers', async () => {
    await runningOn('2.0.0-rc.1')
    list = [rel('v2.0.0-rc.2', { prerelease: true }), rel('v2.0.0')]
    await updater.autoCheckForUpdates()
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'available', targetVersion: '2.0.0' })
  })

  it('offers a candidate of a later version over the full release before it', async () => {
    await runningOn('2.0.0-rc.1')
    list = [rel('v2.0.0'), rel('v2.0.1-rc.1', { prerelease: true })]
    await updater.autoCheckForUpdates()
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'available', targetVersion: '2.0.1-rc.1' })
  })

  it('says up to date, with no dialog, when the running candidate is the newest', async () => {
    await runningOn('2.0.0-rc.2')
    list = [rel('v2.0.0-rc.2', { prerelease: true }), rel('v2.0.0-rc.1', { prerelease: true })]
    await updater.autoCheckForUpdates()
    expect(updater.getUpdateStatus()).toMatchObject({ result: 'upToDate' })
    expect(electron.showMessageBox).not.toHaveBeenCalled()
  })

  it('does not offer a candidate that has no installer for this platform', async () => {
    await runningOn('2.0.0-rc.1')
    list = [rel('v2.0.0-rc.2', { prerelease: true, assets: [{ name: 'RedLog.Setup.2.0.0-rc.2.exe' }] })]
    await updater.autoCheckForUpdates()
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'unavailable', result: 'noInstaller' })
    expect(electron.showMessageBox).not.toHaveBeenCalled()
  })

  it('reports a failed check when the list request fails', async () => {
    await runningOn('2.0.0-rc.1')
    listStatus = 500
    await updater.autoCheckForUpdates()
    expect(updater.getUpdateStatus()).toMatchObject({ result: 'failed' })
    expect(electron.showMessageBox).not.toHaveBeenCalled()
  })

  it('picks the newest by version, not by its place in the list', async () => {
    await runningOn('2.0.0-rc.1')
    list = [rel('v2.0.0-rc.2', { prerelease: true }), rel('v1.0.0'), rel('v2.0.0-rc.4', { prerelease: true }), rel('v2.0.0-rc.3', { prerelease: true })]
    await updater.autoCheckForUpdates()
    expect(updater.getUpdateStatus()).toMatchObject({ stage: 'available', targetVersion: '2.0.0-rc.4' })
  })
})
