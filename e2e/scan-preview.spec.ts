// #176 with #5: an Nmap XML file attached the way `redlog attach` does it
// (POST /api/artifact) shows its rows in the Timeline inspector, tied to the
// recorded command that named it with -oA. The file is the synthetic fixture
// from test/fixtures/scan-output; the attach, the copy, the hash check and the
// read are the app's own.
import { type ElectronApplication, type Page } from '@playwright/test'
import { test, expect, resetShared } from './fixtures'
import { copyFileSync, mkdirSync, readFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { openTestProject, openView, resizeMainWindow, setTimelineMode, timelineMode } from './helpers'

test.describe('scan output preview', () => {
  let app: ElectronApplication
  let page: Page
  let tmpHome: string

  test.beforeAll(async ({ sharedApp }) => {
    await resetShared(sharedApp)
    app = sharedApp.app
    page = sharedApp.page
    tmpHome = sharedApp.tmpHome
    await openTestProject(page, 'scan-preview')
  })

  test.afterAll(async ({ sharedApp }) => { await resetShared(sharedApp) })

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
      for (const [size, width, height] of [['desktop', 1600, 1000], ['narrow', 800, 700]] as const) {
        await resizeMainWindow(app, width, height)
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
        // Scrolled to the top of the inspector.
        await page.getByTestId('timeline-detail-body').evaluate((el) => { el.scrollTop = 0 })
        await page.screenshot({ path: testInfo.outputPath(`scan-preview-${locale}-${size}-top.png`) })
        // Scrolled into the table: the box brought into view, and its own rows scrolled.
        await page.getByTestId('scan-preview-box').evaluate((el) => { el.scrollIntoView({ block: 'start' }); el.scrollTop = 40 })
        const geometry = await page.evaluate(() => {
          // CSS pixels throughout (offset*, scrollTop), per CLAUDE.md's geometry note.
          const top = (el: HTMLElement): number => {
            let y = 0
            for (let n: HTMLElement | null = el; n; n = n.offsetParent as HTMLElement | null) y += n.offsetTop
            for (let p = el.parentElement; p; p = p.parentElement) y -= p.scrollTop
            return y
          }
          const q = (id: string): HTMLElement => document.querySelector(`[data-testid="${id}"]`) as HTMLElement
          const head = q('scan-preview-head'), bar = q('timeline-detail-header'), body = q('timeline-detail-body')
          const row = q('scan-preview-table').querySelector('tbody tr') as HTMLElement
          return {
            headTop: top(head), headBottom: top(head) + head.offsetHeight,
            barBottom: top(bar) + bar.offsetHeight, bodyBottom: top(body) + body.clientHeight,
            headHeight: head.offsetHeight, rowHeight: row.offsetHeight
          }
        })
        expect(geometry.headTop, `header below the action bar at ${width}px: ${JSON.stringify(geometry)}`).toBeGreaterThanOrEqual(geometry.barBottom - 1)
        expect(geometry.headBottom, `header inside the pane at ${width}px: ${JSON.stringify(geometry)}`).toBeLessThanOrEqual(geometry.bodyBottom + 1)
        // One line per row: no cell wraps.
        expect(geometry.rowHeight, JSON.stringify(geometry)).toBeLessThan(geometry.headHeight * 1.5)
        await page.screenshot({ path: testInfo.outputPath(`scan-preview-${locale}-${size}.png`) })
      }
    }
    await shoot('zh-TW')
    await shoot('en')

    // The recorded command is one click away.
    await page.getByTestId('scan-preview-named-by').getByRole('button').click()
    await expect(page.getByRole('button', { name: /in hash chain Shell \$ nmap -sV -oA scans\/web/ })).toHaveAttribute('aria-pressed', 'true')
  })
})
