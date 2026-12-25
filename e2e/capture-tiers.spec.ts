import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, openSettingsPage } from './helpers'

// C2.2: the capture tiers on Other capture sources, in the built app. A
// source on that page lands on its row; one elsewhere opens its page.

const SHOTS = process.env.REDLOG_SCREENSHOT_DIR

test('the capture tiers group the sources and open the switch for each', async () => {
  test.setTimeout(90_000)
  const { app, page } = await launchWithTempHome()
  try {
    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      if (locale === 'en') await openTestProject(page, 'capture-tiers')
      await openView(page, 'settings')
      await openSettingsPage(page, 'captureControl')
      const tiers = page.getByTestId('capture-tiers')
      await expect(tiers.locator('li')).toHaveCount(3)
      if (SHOTS) {
        for (const [w, h] of [[1600, 1000], [800, 700]] as const) {
          await page.setViewportSize({ width: w, height: h })
          await tiers.scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(SHOTS, `capture-tiers-${locale}-${w}.png`) })
        }
        await page.setViewportSize({ width: 1600, height: 1000 })
      }
      // Keyboard: a source on this page takes focus to its row.
      await page.getByTestId('capture-tier-source-process-monitor').focus()
      await page.keyboard.press('Enter')
      await expect(page.locator('[data-source-id="process-monitor"]')).toBeFocused()
      await page.getByTestId('capture-tier-source-http').click()
      await expect(page.getByTestId('settings-content')).toHaveAttribute('data-page', 'browser')
    }
  } finally {
    await app.close()
  }
})
