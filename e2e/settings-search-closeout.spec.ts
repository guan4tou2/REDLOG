import { test, expect } from './fixtures'
import { captureWindow, openTestProject, openView, resizeMainWindow } from './helpers'

// The Settings sheet's search (UI v2 spec §3.3f): one result list in place of
// the section, each result naming its section and group; a result opens its
// section and the query clears. Escape closes the sheet, typed query or not
// (§12.3).
test('settings search shows a single result list and opens the matched group', async ({ app, page }) => {
  await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
  await openTestProject(page, 'settings-search')
  await openView(page, 'settings')
  await resizeMainWindow(app, 900, 700)
  const query = page.getByRole('searchbox', { name: 'Search settings…' })
  await query.fill('proxy')
  const results = page.getByTestId('settings-search-results')
  await expect(results).toBeVisible()
  await captureWindow(app, test.info().outputPath('settings-search-narrow.png'))
  const content = page.getByTestId('settings-content')
  await expect(content.locator('[data-settings-group]')).toHaveCount(0)
  await results.getByRole('button').first().click()
  await expect(results).toHaveCount(0)
  await expect(query).toHaveValue('')
  await expect(content.locator('[data-settings-group]').first()).toBeVisible()

  await query.fill('proxy')
  await query.press('Escape')
  await expect(page.getByTestId('settings-sheet')).toHaveCount(0)
})
