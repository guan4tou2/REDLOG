import { test, expect } from '@playwright/test'
import { launchWithTempHome, openTestProject, openSettingsPage, openView, type IpcOverride } from './helpers'

test('a current HTTP start failure and retry outrank saved traffic on the dashboard', async () => {
  const { app, page } = await launchWithTempHome()
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    const setProxy = async (state: 'failed' | 'starting' | 'running' | 'stopped'): Promise<void> => {
      await app.evaluate((_electron, state) => {
        ;(globalThis as unknown as IpcOverride).redlogOverrideIpc('visibility:signals', () => ({ evidenceSeen: true, loggedEver: true }))
        ;(globalThis as unknown as IpcOverride).redlogOverrideIpc('capture:health', () => ({
          verdict: 'partial', hasRecorded: true, checkedAt: Date.now(), lastEventAt: 1,
          dbErrorTotal: 0, dbErrorFirstAt: null,
          sources: [{ id: 'mitmproxy', installed: true, state: 'ready', lastEventAt: 1 }],
          managedHttpProxy: { state, url: state === 'running' ? 'http://127.0.0.1:6661' : null,
            ...(state === 'failed' ? { error: 'Current proxy start failed' } : {}) }
        }))
      }, state)
      await page.reload()
    }
    // A reload opens the project on the Feed; the row is on the overview.
    const showProxy = async (state: 'failed' | 'starting' | 'running'): Promise<void> => { await setProxy(state); await openView(page, 'dashboard') }
    await setProxy('stopped')
    await openTestProject(page, 'http-state-recovery')
    await openView(page, 'dashboard')
    const row = page.getByTestId('capture-core-http')
    await expect(row).toHaveAttribute('data-state', 'recorded')
    await expect(row).toContainText('current proxy state is unconfirmed')
    await expect(row).not.toContainText('6661')
    await showProxy('failed')
    await expect(row).toHaveAttribute('data-state', 'failed')
    await expect(row).toContainText('Current proxy start failed')
    await showProxy('starting')
    await expect(row).toHaveAttribute('data-state', 'starting')
    await showProxy('running')
    await expect(row).toHaveAttribute('data-state', 'ready')
    await expect(row).not.toContainText('Current proxy start failed')
  } finally { await app.close() }
})

// Hold automated IP updates so the retry is the observation that restores the card.
test('an IP read can recover with the Pivot list still visible, and a CDP retry reports the new tab', async () => {
  const { app, page } = await launchWithTempHome()
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        const send = win.webContents.send.bind(win.webContents)
        win.webContents.send = (channel, ...args) => {
          if (!['ip:status', 'pivots:changed'].includes(channel)) send(channel, ...args)
        }
      }
      ;(globalThis as unknown as IpcOverride).redlogOverrideIpc('visibility:signals', () => ({ evidenceSeen: true, loggedEver: true }))
      ;(globalThis as unknown as IpcOverride).redlogOverrideIpc('ip:getStatus', () => { throw new Error('IP unavailable') })
      ;(globalThis as unknown as IpcOverride).redlogOverrideIpc('pivots:getActive', () => [{ via: 'audit-pivot', tool: 'ssh', ts: 1 }])
      ;(globalThis as unknown as IpcOverride).redlogOverrideIpc('cdp:getTab', () => ({ connected: false, timedOut: true }))
    })
    await openTestProject(page, 'network-recovery')
    await openView(page, 'dashboard')
    const ip = page.getByTestId('ip-status-card')
    await expect(ip).toContainText('Could not read the IP status.')
    await expect(page.getByText('audit-pivot', { exact: true })).toBeVisible()
    await app.evaluate(() => {
      ;(globalThis as unknown as IpcOverride).redlogOverrideIpc('ip:getStatus', () => ({ ipSafety: 'safe', internalIP: '192.0.2.1', lastCheck: 0 }))
    })
    await ip.getByRole('button', { name: 'Check again' }).click()
    await expect(ip).toContainText('192.0.2.1')
    await openView(page, 'settings')
    await openSettingsPage(page, 'browser')
    // #138 S2: the port of a Chrome the operator starts is in a closed section.
    await page.getByTestId('browser-advanced-routing').locator('summary').click()
    await page.getByRole('button', { name: 'Test Connection', exact: true }).click()
    const result = page.getByTestId('cdp-connection-result')
    await expect(result).toContainText('timed out')
    await app.evaluate(() => {
      ;(globalThis as unknown as IpcOverride).redlogOverrideIpc('cdp:getTab', () => ({ connected: true, title: 'Recovered tab', url: 'about:blank' }))
    })
    await result.locator('..').getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(result).toContainText('Recovered tab')
  } finally { await app.close() }
})
