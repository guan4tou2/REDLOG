// #176 with #5: an Nmap XML file attached the way `redlog attach` does it
// (POST /api/artifact) shows its rows in the Timeline inspector, tied to the
// recorded command that named it with -oA. The file is the synthetic fixture
// from test/fixtures/scan-output; the attach, the copy, the hash check and the
// read are the app's own.
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { copyFileSync, mkdirSync, readFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, resizeMainWindow, setTimelineMode, timelineMode } from './helpers'

test.describe('scan output preview', () => {
  let app: ElectronApplication
  let page: Page
  let tmpHome: string

  test.beforeAll(async () => {
    const launched = await launchWithTempHome()
    app = launched.app
    page = launched.page
    tmpHome = launched.tmpHome
    await openTestProject(page, 'scan-preview')
  })

  test.afterAll(async () => {
    if (app) await app.close()
  })

  test('an attached Nmap file shows its rows and the command that named it', async ({}, testInfo) => {
    test.setTimeout(120_000)
    const work = join(tmpHome, 'work')
    mkdirSync(join(work, 'scans'), { recursive: true })
    const file = join(work, 'scans', 'web.xml')
    copyFileSync(join(__dirname, '..', 'test', 'fixtures', 'scan-output', 'nmap-sv.xml'), file)
    const now = Date.now()
    utimesSync(file, new Date(now - 30_000), new Date(now - 30_000))

    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf8').trim()}`
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf8').trim()}` }
    const command = 'nmap -sV -oA scans/web 192.0.2.10 192.0.2.11 192.0.2.12'
    const term = { terminalId: 'scan-term', shell: 'zsh' }
    for (const data of [
      { ...term, subtype: 'command_start', command, command_id: 'scan-1', cwd: work, source_timestamp: now - 120_000 },
      { ...term, subtype: 'command_end', command, command_id: 'scan-1', cwd: work, exit_code: 0, duration_sec: 115, source_timestamp: now - 5_000 }
    ]) {
      const seeded = await fetch(`${base}/api/events/seed`, { method: 'POST', headers, body: JSON.stringify({ agent_type: 'shell', data }) })
      expect(seeded.ok, String(data.subtype)).toBe(true)
    }
    const attached = await fetch(`${base}/api/artifact`, { method: 'POST', headers, body: JSON.stringify({ path: file, terminal_id: 'scan-term' }) })
    expect(attached.ok).toBe(true)

    const shoot = async (locale: 'en' | 'zh-TW'): Promise<void> => {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await page.waitForSelector('[data-testid="view-root"]', { timeout: 10_000 })
      await resizeMainWindow(app, 1600, 1000)
      await openView(page, 'timeline')
      if (await timelineMode(page) !== 'standard') await setTimelineMode(page, 'standard')
      // The artifact's row in the event list (its title names the file).
      const row = page.getByRole('button', { name: /web\.xml/ }).last()
      await expect(row).toBeVisible({ timeout: 15_000 })
      await row.click()
      if (!await page.getByTestId('timeline-detail-body').isVisible()) await row.dblclick()
      const preview = page.getByTestId('scan-preview')
      await expect(preview).toBeVisible({ timeout: 10_000 })
      const table = page.getByTestId('scan-preview-table')
      await expect(table.locator('tbody tr')).toHaveCount(6)
      await expect(table).toContainText('OpenSSH 9.6p1 Ubuntu 3ubuntu13.5')
      await expect(page.getByTestId('scan-preview-named-by')).toContainText('-oA')
      await preview.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await page.screenshot({ path: testInfo.outputPath(`scan-preview-${locale}-desktop.png`) })
      await resizeMainWindow(app, 800, 700)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
      await preview.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await page.screenshot({ path: testInfo.outputPath(`scan-preview-${locale}-narrow.png`) })
    }
    await shoot('zh-TW')
    await shoot('en')

    // The recorded command is one click away.
    await page.getByTestId('scan-preview-named-by').getByRole('button').click()
    await expect(page.getByRole('button', { name: /in hash chain Shell \$ nmap -sV -oA scans\/web/ })).toHaveAttribute('aria-pressed', 'true')
  })
})
