import { test, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { launchWithTempHome, openTestProject, openView, REPO_ROOT, chooseFeedView, openExportDetails } from './helpers'

test('external PTY output remains searchable and exportable while paused', async () => {
  test.setTimeout(90_000)
  test.skip(process.platform === 'win32', 'POSIX PTY launcher')
  const { app, page, tmpHome } = await test.step('launch isolated app', () => launchWithTempHome())
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'external-session')
    const child = spawn('python3', ['hooks/redlog-session.py', '--', '/bin/sh', '-c', 'printf external-pty-canary'], {
      cwd: REPO_ROOT, env: { ...process.env, HOME: tmpHome }, stdio: ['ignore', 'pipe', 'pipe']
    })
    let diagnostics = ''
    child.stderr.on('data', b => { diagnostics += b })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    expect(code, diagnostics).toBe(0)
    // Pausing is two steps: the recording status opens, its button pauses.
    await page.getByTestId('recording-status').click()
    await page.getByTestId('titlebar-pause').click()
    await expect(page.getByTestId('recording-status')).toHaveAttribute('data-recording', 'paused')
    await openView(page,'transcript')
    await expect(page.locator('#reading-panel-io')).toBeVisible()
    await expect(page.locator('#reading-panel-io')).toContainText('external-pty-canary')
    await openView(page, 'search')
    await chooseFeedView(page, 'events')
    await page.getByTestId('search-input').fill('external-pty-canary')
    // Visited readers stay mounted while hidden, so the same title also exists
    // in the Activity tab; the raw event row is the one this tab shows.
    await expect(page.getByTestId('search-results').getByRole('option').getByText(/PTY #1: external-pty-canary/)).toBeVisible()
    await page.getByLabel('Export', { exact: true }).click()
    await expect(page.getByLabel('Export range', { exact: true })).toHaveValue('all')
    await openExportDetails(page)
    await expect(page.getByText('Plan fingerprint')).toBeVisible()
    await page.getByTestId('export-confirm').click()
    await expect(page.getByTestId('export-completed')).toBeVisible()
    await page.getByRole('button', { name: 'Close', exact: true }).last().click()
  } finally {
    await app.close()
  }
})
