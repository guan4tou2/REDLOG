import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView } from './helpers'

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
    // Full forensic: one row per event, so each chip's rows are named by
    // their own text.
    await page.locator('#reading-tab-events').click()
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

    // AI opens the AI reading; All leaves it, back to Full forensic.
    await page.locator('#reading-tab-ai').click()
    await expect(page.locator('#reading-tab-ai')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#reading-panel-ai')).toContainText('No AI conversations in this project.')
    // `m` on the AI source select is the select's type-ahead, not the marker form.
    await page.getByLabel('AI source', { exact: true }).focus()
    await page.keyboard.press('m')
    await expect(page.getByTestId('mark-line')).toHaveCount(0)
    await chips.getByRole('button', { name: 'All', exact: true }).click()
    await expect(page.locator('#reading-tab-ai')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByRole('tab', { name: 'Full forensic', exact: true })).toHaveAttribute('aria-selected', 'true')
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
