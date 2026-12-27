import { type ElectronApplication, type Page } from '@playwright/test'
import { test, expect, resetShared } from './fixtures'
import { openTestProject, openView, openSettingsPage } from './helpers'

// C3.2(b)2: the operator's mask words (`redaction.denylist`) get a page in
// Settings, with a box that tries the list on a pasted line. Synthetic values.
test.describe('mask words', () => {
  let app: ElectronApplication
  let page: Page
  test.beforeAll(async ({ sharedApp }) => {
    await resetShared(sharedApp)
    const launched = sharedApp
    app = launched.app; page = launched.page
  })
  test.afterAll(async ({ sharedApp }) => { await resetShared(sharedApp) })

  test('a word is saved, a bad entry is refused, and the box shows the view and the export', async () => {
    test.setTimeout(60_000)
    await openTestProject(page, 'mask-words')
    await openView(page, 'settings')
    await openSettingsPage(page, 'retention')
    const list = page.getByTestId('mask-words-list')
    const box = list.locator('textarea')
    await box.fill('acme\nabc\n/a(/\n/(a+)+$/')
    await box.press('ControlOrMeta+Enter')
    await expect(list.getByTestId('list-field-rejected')).toContainText('abc')
    await expect(list.getByTestId('list-field-rejected')).toContainText('/a(/')
    await expect(list.getByTestId('list-field-rejected')).toContainText('/(a+)+$/')
    await expect(box).toHaveValue('abc\n/a(/\n/(a+)+$/')
    await expect.poll(() => page.evaluate(async () =>
      ((await window.redlog.config.get()) as { redaction: { denylist: string[] } }).redaction.denylist
    )).toEqual(['acme'])

    await page.getByTestId('mask-words-sample').fill('host acme-internal-db01.example and acme alone')
    await page.getByTestId('mask-words-run').click()
    await expect(page.getByTestId('mask-words-view')).toHaveText(`host ${'•'.repeat(26)} and acme alone`)
    await expect(page.getByTestId('mask-words-delivery')).toContainText('[REDACTED:denylist]')
    await expect(page.getByTestId('mask-words-delivery')).not.toContainText('acme')
  })
})
