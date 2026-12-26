import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView } from './helpers'

// UI v2 §9.3 and §13.1 on the built app: three rows pinned from the Reader
// read "Pinned 3" in the Feed's controls; pressing it leaves only those three;
// the basket is still there after a reload; pinning changes neither the chain's
// row count nor its last hash; and the basket's export opens the dialog on it.
test('pins three rows from the Reader, filters the Feed to them, and keeps them across a reload', async ({}, testInfo) => {
  test.setTimeout(150_000)
  const { app, page, tmpHome } = await launchWithTempHome()
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'feed-pins')
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf8').trim()
    const words = ['pinalpha', 'pinbravo', 'pincharlie', 'pindelta', 'pinecho']
    for (const [i, word] of words.entries()) {
      const r = await fetch(`${base}/api/events/seed`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_end', command: `echo ${word}`, command_id: `pin-${i}`, exit_code: 0 } }) })
      expect(r.ok, `seed ${word}`).toBe(true)
    }
    const chain = (): Promise<{ count: number; last: string | null }> => page.evaluate(async () => {
      const rows = (await window.redlog.events.queryPage({ tier: 'chained', limit: 500 })).items
      return { count: rows.length, last: rows[0]?.hash ?? null }
    })

    await openView(page, 'search')
    const results = page.getByTestId('search-results')
    for (const word of words) await expect(results).toContainText(word)
    const before = await chain()

    const count = page.getByTestId('pinned-count')
    await expect(count).toHaveText('Pinned 0')
    await expect(count).toBeDisabled()
    for (const word of ['pinalpha', 'pincharlie', 'pinecho']) {
      await results.getByTestId('activity-row').filter({ hasText: word }).click()
      await page.getByTestId('activity-read').click()
      const reader = page.getByTestId('activity-reader')
      await reader.getByTestId('pin-toggle').click()
      await expect(reader.getByTestId('pin-toggle')).toHaveAttribute('aria-pressed', 'true')
      await reader.getByTestId('reader-close').click()
    }
    await expect(count).toHaveText('Pinned 3')
    await expect(results.getByTestId('activity-pinned')).toHaveCount(3)
    expect(await chain()).toEqual(before)

    await count.click()
    await expect(count).toHaveAttribute('aria-pressed', 'true')
    for (const word of ['pinalpha', 'pincharlie', 'pinecho']) await expect(results, word).toContainText(word)
    for (const word of ['pinbravo', 'pindelta']) await expect(results, word).not.toContainText(word)
    await expect(results.getByTestId('activity-row')).toHaveCount(3)
    await page.screenshot({ path: testInfo.outputPath('feed-pins-filtered.png') })
    await count.click()
    for (const word of words) await expect(results, word).toContainText(word)

    // The basket's export opens the export dialog.
    await page.getByTestId('export-pinned').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')

    // Kept across a reload: the pins live in the project's database.
    await page.reload()
    await openView(page, 'search')
    await expect(page.getByTestId('pinned-count')).toHaveText('Pinned 3')
  } catch (e) {
    console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
    throw e
  } finally {
    await app.close()
  }
})
