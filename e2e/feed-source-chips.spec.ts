import { test, expect } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, chooseFeedView, resizeMainWindow } from './helpers'

// UI v2 source chips (#346 review). Each chip, pressed with nothing else
// changed, re-reads the Feed: a chip that only changed the filter state and
// not the list read as working whenever another filter changed with it.
test('each source chip alone filters the Feed to its types, and All leaves the AI reading', async () => {
  test.setTimeout(120_000)
  const { app, page, tmpHome } = await launchWithTempHome()
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'feed-source-chips')
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf8').trim()
    const seed = async (agent_type: string, data: Record<string, unknown>): Promise<void> => {
      const r = await fetch(`${base}/api/events/seed`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ agent_type, data }) })
      expect(r.ok, `seed ${agent_type}`).toBe(true)
    }
    await seed('shell', { subtype: 'command_end', command: 'echo chipcmd', command_id: 'chip-1', exit_code: 0 })
    await seed('marker', { title: 'chipmark' })
    await seed('file_transfer', { subtype: 'artifact_added', stored: 'artifacts/chipother.txt' })

    await openView(page, 'search')
    // One list, and one button for its other views. CI uploads
    // test-results/visual/ on every run (e2e-visual-<n>).
    const shot = async (name: string): Promise<void> => {
      const png = await (await app.browserWindow(page)).evaluate(async (w) => (await w.webContents.capturePage()).toPNG().toString('base64'))
      mkdirSync(join('test-results', 'visual', 'feed'), { recursive: true })
      writeFileSync(join('test-results', 'visual', 'feed', name), Buffer.from(png, 'base64'))
    }
    await resizeMainWindow(app, 1440, 900)
    await expect(page.getByTestId('activity-row').first()).toBeVisible()
    await expect(page.getByTestId('feed-view')).toHaveText('View')
    await expect(page.getByTestId('pin-basket')).toHaveCount(0)
    await shot('list-1440x900.png')
    await page.getByTestId('feed-view').click()
    const menu = page.getByTestId('feed-view-menu')
    await expect(menu.getByRole('menuitemradio')).toHaveText(['Activity list', 'All events', 'Command input and output'])
    const inside = await menu.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight })
    expect(inside, 'the menu is whole inside the window').toBe(true)
    await shot('view-menu-1440x900.png')
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(page.getByTestId('feed-view')).toBeFocused()
    await page.getByTestId('search-input').fill('nothing-is-called-this')
    await expect(page.getByTestId('search-scope-note')).toBeVisible()
    await shot('no-results-1440x900.png')
    await page.getByTestId('search-input').fill('')
    await expect(page.getByTestId('search-scope-note')).toHaveCount(0)

    // All events: one row per event, so each chip's rows are named by
    // their own text.
    await chooseFeedView(page, 'events')
    const results = page.getByTestId('search-results')
    const chips = page.getByTestId('activity-source')
    const shows = async (expected: string[]): Promise<void> => {
      for (const text of ['chipcmd', 'chipmark', 'chipother']) {
        if (expected.includes(text)) await expect(results, text).toContainText(text)
        else await expect(results, text).not.toContainText(text)
      }
    }
    await shows(['chipcmd', 'chipmark', 'chipother'])
    await chips.getByRole('button', { name: 'Commands', exact: true }).click()
    await shows(['chipcmd'])
    await chips.getByRole('button', { name: 'Markers', exact: true }).click()
    await shows(['chipmark'])
    await chips.getByRole('button', { name: 'Other', exact: true }).click()
    await shows(['chipother'])
    await chips.getByRole('button', { name: 'Browser', exact: true }).click()
    await shows([])
    await chips.getByRole('button', { name: 'All', exact: true }).click()
    await shows(['chipcmd', 'chipmark', 'chipother'])

    // AI opens the AI reading; All leaves it, back to All events.
    await page.locator('#reading-tab-ai').click()
    await expect(page.locator('#reading-tab-ai')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#reading-panel-ai')).toContainText('No AI conversations in this project.')
    // `m` on the AI source select is the select's type-ahead, not the marker form.
    await page.getByLabel('AI source', { exact: true }).focus()
    await page.keyboard.press('m')
    await expect(page.getByTestId('mark-line')).toHaveCount(0)
    await chips.getByRole('button', { name: 'All', exact: true }).click()
    await expect(page.locator('#reading-tab-ai')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByTestId('feed-view')).toHaveText('View: All events')
    await shows(['chipcmd', 'chipmark', 'chipother'])

    // #346 review: the Feed's rows are a listbox, and `m` on a row reached by
    // the arrow keys opens the marker form (the most common Feed path).
    await results.getByRole('listbox').focus()
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('option')
    await page.keyboard.press('m')
    await expect(page.getByTestId('mark-line')).toBeVisible()
  } finally {
    await app.close()
  }
})
