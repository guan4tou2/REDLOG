import { test, expect } from '@playwright/test'
import net from 'node:net'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, openSettingsPage, openCaptureProof } from './helpers'

// C2.1: the read-only environment scan in the built app, against a temporary
// home. A Claude Code session folder is made there, and a listener is opened
// on 127.0.0.1:8080 when that port is free, so both read "found". The list
// opens the existing flow for a row, here the Browser page for port 8080.

const SHOTS = process.env.REDLOG_SCREENSHOT_DIR

async function listen8080(): Promise<net.Server | null> {
  const server = net.createServer((socket) => socket.destroy())
  return new Promise((resolve) => {
    server.once('error', () => resolve(null))
    server.listen(8080, '127.0.0.1', () => resolve(server))
  })
}

test('the environment scan lists what this machine has and opens the flow that sets it up', async () => {
  test.setTimeout(90_000)
  const server = await listen8080()
  const { app, page, tmpHome } = await launchWithTempHome()
  try {
    mkdirSync(join(tmpHome, '.claude', 'projects'), { recursive: true })
    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      if (locale === 'en') await openTestProject(page, 'environment-scan', undefined, { day0: true })
      await openCaptureProof(page, 'environment')
      const list = page.getByTestId('first-run-environment').getByTestId('environment-scan-items')
      await expect(list).toBeVisible()
      await expect(list.locator('li')).toHaveCount(5)
      await expect(page.getByTestId('first-run-environment').getByTestId('environment-item-claude-code')).toHaveAttribute('data-state', 'found')
      // Something listens on 8080 either way: this test's listener, or what
      // already held the port.
      await expect(page.getByTestId('first-run-environment').getByTestId('environment-item-proxy-8080')).toHaveAttribute('data-state', 'found')
      // Detected is never verified.
      await expect(page.getByTestId('first-run-environment')).not.toContainText(locale === 'en' ? 'Verified' : '已驗證')
      if (SHOTS) {
        for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
          await page.setViewportSize({ width: w, height: h })
          await page.getByTestId('first-run-environment').scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(SHOTS, `environment-scan-first-run-${locale}-${w}.png`) })
        }
        await page.setViewportSize({ width: 1600, height: 1000 })
      }

      await openView(page, 'settings')
      await openSettingsPage(page, 'hooks')
      const settingsList = page.getByTestId('settings-content').getByTestId('environment-scan')
      await expect(settingsList.getByTestId('environment-scan-items').locator('li')).toHaveCount(5)
      if (SHOTS) {
        for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
          await page.setViewportSize({ width: w, height: h })
          await settingsList.scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(SHOTS, `environment-scan-settings-${locale}-${w}.png`) })
        }
        await page.setViewportSize({ width: 1600, height: 1000 })
      }
      // Rescan by keyboard, then open the Browser page from the 8080 row.
      await settingsList.getByTestId('environment-scan-rescan').focus()
      await page.keyboard.press('Enter')
      await expect(settingsList.getByTestId('environment-scan-items')).toBeVisible()
      await settingsList.getByTestId('environment-open-proxy-8080').click()
      await expect(page.getByTestId('settings-content')).toHaveAttribute('data-page', 'browser')
    }
  } finally {
    await app.close()
    server?.close()
  }
})
