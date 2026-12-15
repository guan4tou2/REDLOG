// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, act, waitFor } from '@testing-library/react'
import AboutPage from '../src/renderer/src/components/settings/AboutPage'
import en from '../src/renderer/src/i18n/en.json'
import zhTW from '../src/renderer/src/i18n/zh-TW.json'
import type { UpdateStatus } from '../src/main/services/update-status'

// Spec 061 US1: About says what the last check found. A check that failed, or
// found a release with nothing to install, is never shown as "up to date".

const t = (key: string, vars?: Record<string, string | number>): string =>
  vars ? `${key}|${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(',')}` : key

const base: UpdateStatus = {
  stage: 'idle', method: 'download-page', packaged: true, currentVersion: '1.0.0', targetVersion: null,
  progress: null, result: null, checkedAt: null, releaseUrl: 'https://example.test/releases',
  unfinished: false
}

function draw(initial: Partial<UpdateStatus>, platform = 'darwin', read = async () => ({ ...base, ...initial })) {
  let push: (s: UpdateStatus) => void = () => {}
  const app = {
    checkForUpdates: vi.fn(async () => {}),
    updateStatus: vi.fn(read),
    onUpdateStatus: vi.fn((cb: (s: UpdateStatus) => void) => { push = cb; return () => {} }),
    cancelUpdate: vi.fn(async () => true),
    installUpdate: vi.fn(async () => {}),
    openExternal: vi.fn(async (_url: string): ReturnType<Window['redlog']['app']['openExternal']> => ({ ok: true }))
  }
  ;(window as unknown as { redlog: unknown }).redlog = {
    platform,
    app,
    debug: { status: vi.fn(async () => ({ enabled: false, path: '/x' })), set: vi.fn(), reveal: vi.fn() }
  }
  ;(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = 'test'
  render(<AboutPage t={t} />)
  return { app, push: (s: Partial<UpdateStatus>) => act(() => push({ ...base, ...initial, ...s })) }
}

afterEach(() => cleanup())

const state = async (): Promise<string> => (await screen.findByTestId('update-state')).textContent ?? ''

describe('About: update status', () => {
  it('says "up to date" only for a check that really found nothing newer', async () => {
    draw({ result: 'upToDate', checkedAt: 1 })
    expect(await state()).toBe('update.state.upToDate')
    expect(screen.getByText(/RedLog v/).textContent).toContain('test-build')
    expect(screen.getByTestId('update-checked-at')).not.toBeNull()
  })

  it('says a failed check failed, and offers a retry and the download page', async () => {
    draw({ stage: 'failed', result: 'failed' })
    expect(await state()).toBe('update.state.failed')
    expect(screen.getByTestId('update-check').textContent).toBe('common.retry')
    const alternatives = screen.getByText('update.otherActions').closest('details')!
    expect(alternatives.open).toBe(false)
    fireEvent.click(screen.getByText('update.otherActions'))
    expect(alternatives.open).toBe(true)
    fireEvent.click(screen.getByTestId('update-open-page'))
    expect(window.redlog.app.openExternal).toHaveBeenCalledWith('https://example.test/releases')
  })

  it('says a release with no installer for this machine is not an update it can take', async () => {
    draw({ stage: 'unavailable', result: 'noInstaller', targetVersion: '2.0.0' })
    expect(await state()).toBe('update.state.noInstaller|version=2.0.0')
    expect(screen.getByTestId('update-open-page')).not.toBeNull()
  })

  it('shows checks are disabled before a check, and restores the prior result when switched off', async () => {
    const { push } = draw({ stage: 'failed', result: 'failed' })
    expect(await state()).toBe('update.state.failed')
    push({ offline: true })
    expect(await state()).toBe('update.state.airgap')
    expect(screen.queryByTestId('update-check')).toBeNull()
    push({})
    expect(await state()).toBe('update.state.failed')
  })

  it('says why air-gap made no request, and where to change it', async () => {
    draw({ stage: 'unavailable', result: 'airgap' })
    expect(await state()).toBe('update.state.airgap')
    expect(screen.getByTestId('update-airgap-hint')).not.toBeNull()
    expect(screen.queryByTestId('update-open-page')).toBeNull()
  })

  // Air-gap switched on after an earlier check: pressing Check replaces the old
  // "up to date" with why nothing was asked, not with an error
  // (test/airgap-live.test.ts shows main answering this status after the switch).
  it.each([en, zhTW])('directs the operator to the existing Network setting', (locale) => {
    expect(locale['update.airgapHint']).toContain(locale['settings.pageNetwork'])
    expect(locale['update.airgapHint']).toContain(locale['settings.offline'])
  })

  it('a check pressed after air-gap was switched on says air-gap stopped it, not an error or "up to date"', async () => {
    const { app, push } = draw({ result: 'upToDate', checkedAt: 1 })
    expect(await state()).toBe('update.state.upToDate')
    fireEvent.click(screen.getByTestId('update-check'))
    expect(app.checkForUpdates).toHaveBeenCalledTimes(1)
    push({ stage: 'unavailable', result: 'airgap', checkedAt: 2 })
    expect(await state()).toBe('update.state.airgap')
    expect(screen.getByTestId('update-airgap-hint').textContent).toBe('update.airgapHint')
    expect(screen.queryByTestId('update-open-page')).toBeNull()
  })

  it('does not let a check start while one runs, and says so', async () => {
    draw({ stage: 'checking' })
    expect(await state()).toBe('update.state.checking')
    expect(screen.queryByTestId('update-check')).toBeNull()
  })

  it('shows download progress and can cancel it', async () => {
    const { app } = draw({ stage: 'downloading', targetVersion: '2.0.0', progress: 40, method: 'in-app' })
    expect(await state()).toBe('update.state.downloading|version=2.0.0,percent=40')
    expect(screen.queryByTestId('update-check')).toBeNull()
    fireEvent.click(screen.getByTestId('update-cancel'))
    expect(app.cancelUpdate).toHaveBeenCalled()
  })

  it('keeps a downloaded update findable, and restarts only on its own button', async () => {
    const { app } = draw({ stage: 'ready', targetVersion: '2.0.0', method: 'in-app' })
    expect(await state()).toBe('update.state.ready|version=2.0.0')
    expect(app.installUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('update-install'))
    expect(app.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('follows what main pushes', async () => {
    const { push } = draw({})
    expect(await state()).toBe('update.state.notChecked')
    push({ stage: 'available', targetVersion: '2.0.0' })
    expect(await state()).toBe('update.state.available|version=2.0.0')
  })

  it('reports a failed status read and retries without checking for an update', async () => {
    const { app } = draw({}, 'darwin', async () => { throw new Error('internal') })
    expect((await screen.findByRole('alert')).textContent).toBe('update.statusFailed')
    app.updateStatus.mockResolvedValueOnce({ ...base, result: 'upToDate' })
    const retry = screen.getByRole('button', { name: 'common.retry' })
    retry.focus()
    fireEvent.click(retry)
    expect(await state()).toBe('update.state.upToDate')
    expect(document.activeElement).toBe(screen.getByTestId('update-check'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(app.updateStatus).toHaveBeenCalledTimes(2)
    expect(app.checkForUpdates).not.toHaveBeenCalled()
  })

  it('keeps keyboard focus on retry after another failure without stealing it on a late success', async () => {
    const { app } = draw({}, 'darwin', async () => { throw Error('offline') })
    const retry = await screen.findByRole('button', { name: 'common.retry' })
    retry.focus()
    fireEvent.click(retry)
    const again = await screen.findByRole('button', { name: 'common.retry' })
    expect(document.activeElement).toBe(again)
    const late = Promise.withResolvers<UpdateStatus>()
    app.updateStatus.mockReturnValueOnce(late.promise)
    fireEvent.click(again)
    const toggle = screen.getByTestId('debug-log-toggle')
    toggle.focus()
    await act(async () => { late.resolve(base); await late.promise })
    expect(await state()).toBe('update.state.notChecked')
    expect(document.activeElement).toBe(toggle)
  })

  it('keeps a pushed status when the earlier read rejects or answers later', async () => {
    const reads = [
      Promise.withResolvers<UpdateStatus>(),
      Promise.withResolvers<UpdateStatus>()
    ]
    for (const [index, read] of reads.entries()) {
      const { push } = draw({}, 'darwin', () => read.promise)
      push({ stage: 'available', targetVersion: '2.0.0' })
      await act(() => {
        if (index === 0) read.resolve(base)
        else read.reject(new Error('old read failed'))
      })
      expect(await state()).toBe('update.state.available|version=2.0.0')
      expect(screen.queryByRole('alert')).toBeNull()
      cleanup()
    }
  })

  it('keeps a refused download cancellation available for retry', async () => {
    const { app } = draw({ stage: 'downloading', targetVersion: '2.0.0', method: 'in-app' })
    app.cancelUpdate.mockResolvedValueOnce(false)
    fireEvent.click(await screen.findByTestId('update-cancel'))
    expect((await screen.findByRole('alert')).textContent).toBe('update.cancelFailed')
    fireEvent.click(screen.getByTestId('update-cancel'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(app.cancelUpdate).toHaveBeenCalledTimes(2)
  })

  it('shows a download page refusal beside the available update', async () => {
    const { app } = draw({ stage: 'available', targetVersion: '2.0.0' })
    app.openExternal.mockResolvedValueOnce({ ok: false, error: 'internal' })
    fireEvent.click(await screen.findByTestId('update-open-page'))
    expect((await screen.findByRole('alert')).textContent).toBe('update.openPageFailed')
    expect(await state()).toBe('update.state.available|version=2.0.0')
  })

  it('shows an install rejection while the update remains ready, and can retry', async () => {
    const { app } = draw({ stage: 'ready', targetVersion: '2.0.0', method: 'in-app' })
    app.installUpdate.mockRejectedValueOnce(new Error('internal'))
    fireEvent.click(await screen.findByTestId('update-install'))
    expect((await screen.findByRole('alert')).textContent).toBe('update.installFailed')
    expect(await state()).toBe('update.state.ready|version=2.0.0')
    fireEvent.click(screen.getByTestId('update-install'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(app.installUpdate).toHaveBeenCalledTimes(2)
  })

  it('allows cancelling in-progress downloads and ignores the older check rejection', async () => {
    const check = Promise.withResolvers<void>()
    const { app, push } = draw({ method: 'in-app' })
    app.checkForUpdates.mockReturnValueOnce(check.promise)
    await state()
    fireEvent.click(screen.getByTestId('update-check'))
    fireEvent.click(screen.getByTestId('update-check'))
    expect(app.checkForUpdates).toHaveBeenCalledTimes(1)
    push({ stage: 'downloading', targetVersion: '2.0.0' })
    fireEvent.click(screen.getByTestId('update-cancel'))
    expect(app.cancelUpdate).toHaveBeenCalledTimes(1)
    await act(() => check.reject(new Error('old action failed')))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a rejected check when its result is still current', async () => {
    const { app } = draw({})
    app.checkForUpdates.mockRejectedValueOnce(new Error('internal'))
    fireEvent.click(await screen.findByTestId('update-check'))
    expect((await screen.findByRole('alert')).textContent).toBe('update.checkFailed')
    fireEvent.click(screen.getByTestId('update-check'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(app.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('names a development build', async () => {
    draw({ packaged: false })
    expect((await screen.findByTestId('update-method')).textContent).toContain('update.devBuild')
  })

  it('says on macOS why the update is by hand, and what to do', async () => {
    draw({}, 'darwin')
    expect((await screen.findByTestId('update-method')).textContent).toContain('update.method.downloadPageMac')
  })

  it('says on Linux that it is by hand and not through a package source', async () => {
    draw({}, 'linux')
    expect((await screen.findByTestId('update-method')).textContent).toContain('update.method.downloadPageLinux')
  })

  it('keeps saying a manual update is not finished, and does not call opening the page an update', async () => {
    draw({ stage: 'available', targetVersion: '2.0.0', unfinished: true })
    expect(await state()).toBe('update.state.unfinished|version=2.0.0')
  })

  it('has no launch-check switch: the update check runs only when pressed (ruling 7)', async () => {
    draw({})
    expect(await screen.findByTestId('update-check')).toBeTruthy()
    expect(screen.queryByTestId('update-auto-check')).toBeNull()
  })
})
