import { type ElectronApplication, type Page } from '@playwright/test'
import { test, expect, resetShared } from './fixtures'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openTestProject, openView } from './helpers'

// Spec 077 T102 (FR-016, FR-117), the owner's example in the real app: a command
// on 10.0.0.5 while the scope is 10.0.1.0/24, then 10.0.0.0/24 is added in a
// save. The row is in scope now and was not then, so the reader's first line
// adds 「當時範圍外」 ("Out of scope at the time") beside the delivery word. A
// command recorded after the save gets no word.

let app: ElectronApplication
let page: Page
let tmpHome: string

test.beforeAll(async ({ sharedApp }) => {
  test.setTimeout(60_000)
  await resetShared(sharedApp)
  const launched = sharedApp
  app = launched.app
  page = launched.page
  tmpHome = launched.tmpHome
  await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
})
test.afterAll(async ({ sharedApp }) => { await resetShared(sharedApp) })

test('the reader says a row was out of scope at the time, and says nothing when then and now agree', async () => {
  test.setTimeout(120_000)
  try {
    await openTestProject(page, 'reader-scope-then', { scope: { targets: ['10.0.1.0/24'] } })
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
    const post = async (command: string, id: string): Promise<void> => {
      const r = await fetch(`${base}/api/events`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: 'shell', target_id: '10.0.0.5', data: { subtype: 'command_end', shell: 'bash', terminalId: 'scope-then', command, command_id: id, exit_code: 0 } })
      })
      expect(r.status).toBe(201)
    }
    await post('nmap -sV 10.0.0.5 scope-then-before', 'c-before')
    // The save that adds 10.0.0.0/24: a `saved` scope version on its audit row.
    await page.waitForTimeout(50)
    await page.evaluate(async () => {
      const cfg = await window.redlog.config.get()
      cfg.scope.targets = ['10.0.1.0/24', '10.0.0.0/24']
      await window.redlog.config.save(cfg)
    })
    await page.waitForTimeout(50)
    await post('nmap -sV 10.0.0.5 scope-then-after', 'c-after')

    await openView(page, 'search')
    const read = async (text: string): Promise<void> => {
      await page.getByTestId('search-input').fill(text)
      await page.getByTestId('activity-row').filter({ hasText: text }).first().click()
      await page.getByTestId('activity-read').first().click()
      await expect(page.getByTestId('activity-reader')).toBeVisible()
    }

    await read('scope-then-before')
    await expect(page.getByTestId('reader-delivery-state')).toHaveText('Included in delivery')
    await expect(page.getByTestId('reader-scope-then')).toHaveText('Out of scope at the time')
    if (process.env.REDLOG_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.REDLOG_SCREENSHOT_DIR, 'reader-scope-then-before.png') })
    await page.getByTestId('reader-close').click()

    await read('scope-then-after')
    await expect(page.getByTestId('reader-delivery-state')).toHaveText('Included in delivery')
    await expect(page.getByTestId('reader-scope-then')).toHaveCount(0)
    if (process.env.REDLOG_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.REDLOG_SCREENSHOT_DIR, 'reader-scope-then-after.png') })

    // zh-TW: the same word in the owner's language.
    await page.getByTestId('reader-close').click()
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'zh-TW'))
    await page.reload()
    await page.waitForSelector('[data-testid="view-root"]')
    await openView(page, 'search')
    await read('scope-then-before')
    await expect(page.getByTestId('reader-scope-then')).toHaveText('當時範圍外')
    if (process.env.REDLOG_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.REDLOG_SCREENSHOT_DIR, 'reader-scope-then-zh.png') })
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  }
})
