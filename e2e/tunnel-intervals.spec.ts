// #176: tunnels read from recorded command lines, drawn under the command on
// its terminal row and listed in the Inspector. Every row is seeded through
// /api/events/seed with made-up command lines; no ssh, chisel or socat runs.
import { type ElectronApplication, type Page } from '@playwright/test'
import { test, expect, resetShared } from './fixtures'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openTestProject, openView, resizeMainWindow, setTimelineMode, timelineMode } from './helpers'

test.describe('tunnel intervals', () => {
  let app: ElectronApplication
  let page: Page
  let tmpHome: string

  test.beforeAll(async ({ sharedApp }) => {
    await resetShared(sharedApp)
    app = sharedApp.app
    page = sharedApp.page
    tmpHome = sharedApp.tmpHome
    await openTestProject(page, 'tunnel-intervals')
  })

  test.afterAll(async ({ sharedApp }) => { await resetShared(sharedApp) })

  test('a foreground tunnel ends with its command, a backgrounded one has no recorded end', async ({}, testInfo) => {
    test.setTimeout(120_000)
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf8').trim()}`
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf8').trim()}` }
    const now = Date.now()
    const seed = async (data: Record<string, unknown>): Promise<void> => {
      const r = await fetch(`${base}/api/events/seed`, { method: 'POST', headers, body: JSON.stringify({ agent_type: 'shell', data }) })
      expect(r.ok, String(data.command)).toBe(true)
    }
    const run = async (terminalId: string, shell: string, id: string, command: string, from: number, to: number | null, exit = 0): Promise<void> => {
      const term = { terminalId, shell, cwd: '/home/op/acme' }
      await seed({ ...term, subtype: 'command_start', command, command_id: id, source_timestamp: now - from })
      if (to !== null) await seed({ ...term, subtype: 'command_end', command, command_id: id, exit_code: exit, duration_sec: (from - to) / 1000, source_timestamp: now - to })
    }
    // zsh: a foreground local forward for four minutes, then a backgrounded
    // one whose shell returned at once.
    await run('tun-a', 'zsh', 'a1', 'ssh -N -L 8080:10.0.0.5:80 op@192.0.2.10', 600_000, 360_000, 255)
    await run('tun-a', 'zsh', 'a2', 'ssh -fNL 9001:10.0.0.6:22 op@192.0.2.10', 300_000, 299_000)
    // PowerShell: a chisel client still running, and a line with a variable,
    // which claims nothing.
    await run('tun-b', 'powershell', 'b1', 'chisel client 192.0.2.10:8000 R:socks 3000:10.0.0.7:445', 500_000, null)
    await run('tun-c', 'bash', 'c1', 'ssh -N -L $PORT:10.0.0.5:80 op@192.0.2.10', 450_000, 400_000)

    const shoot = async (locale: 'en' | 'zh-TW'): Promise<void> => {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await page.waitForSelector('[data-testid="view-root"]', { timeout: 10_000 })
      await resizeMainWindow(app, 1600, 1000)
      await openView(page, 'timeline')
      if (await timelineMode(page) !== 'standard') await setTimelineMode(page, 'standard')
      const bands = page.getByTestId('timeline-tunnel-band')
      await expect(bands).toHaveCount(3, { timeout: 15_000 })
      expect((await bands.evaluateAll((els) => els.map((el) => el.getAttribute('data-tunnel-end')))).sort())
        .toEqual(['background', 'none', 'returned'])

      // The foreground forward: its mark's title names the tunnel, and the
      // Inspector lists it with the command's start and end.
      const mark = page.locator('[data-timeline-interval][aria-label*="ssh -N -L 8080"]')
      await expect(mark).toHaveCount(1)
      expect(await mark.getAttribute('title')).toMatch(/-L 8080:10\.0\.0\.5:80/)
      await mark.dblclick()
      const facts = page.getByTestId('detail-tunnel')
      await expect(facts).toBeVisible({ timeout: 10_000 })
      await expect(facts).toContainText('10.0.0.5:80')
      await expect(facts).toContainText('op@192.0.2.10')
      for (const [size, width, height] of [['desktop', 1600, 1000], ['narrow', 800, 700]] as const) {
        await resizeMainWindow(app, width, height)
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
        await facts.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath(`tunnel-${locale}-${size}-foreground.png`) })
      }

      // The backgrounded forward says its end is not recorded.
      await resizeMainWindow(app, 1600, 1000)
      const bg = page.locator('[data-timeline-interval][aria-label*="ssh -fNL 9001"]')
      await bg.dblclick()
      await expect(page.getByTestId('detail-tunnel-span')).toContainText(locale === 'en' ? 'End not recorded' : '未記錄結束')
      for (const [size, width, height] of [['desktop', 1600, 1000], ['narrow', 800, 700]] as const) {
        await resizeMainWindow(app, width, height)
        await page.getByTestId('detail-tunnel').scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath(`tunnel-${locale}-${size}-background.png`) })
      }
    }
    await shoot('en')
    await shoot('zh-TW')
  })
})
