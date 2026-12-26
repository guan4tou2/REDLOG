// #176, decision 2026-12-25 §1: the dashboard's relay nodes are read from the
// recorded command lines, the same reading the Timeline draws. Every row is
// seeded through /api/events/seed with made-up command lines; no ssh, chisel
// or sshuttle runs.
import { type ElectronApplication, type Page } from '@playwright/test'
import { test, expect, resetShared } from './fixtures'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openTestProject, openView, resizeMainWindow } from './helpers'

test.describe('relay nodes from commands', () => {
  let app: ElectronApplication
  let page: Page
  let tmpHome: string

  test.beforeAll(async ({ sharedApp }) => {
    await resetShared(sharedApp)
    app = sharedApp.app
    page = sharedApp.page
    tmpHome = sharedApp.tmpHome
    await openTestProject(page, 'relay-nodes')
  })

  test.afterAll(async ({ sharedApp }) => { await resetShared(sharedApp) })

  test('a running and a backgrounded tunnel are listed, an ended one is not', async ({}, testInfo) => {
    test.setTimeout(120_000)
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf8').trim()}`
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf8').trim()}` }
    const now = Date.now()
    const seed = async (data: Record<string, unknown>): Promise<void> => {
      const r = await fetch(`${base}/api/events/seed`, { method: 'POST', headers, body: JSON.stringify({ agent_type: 'shell', data }) })
      expect(r.ok, String(data.command)).toBe(true)
    }
    const run = async (id: string, command: string, from: number, to: number | null): Promise<void> => {
      const term = { terminalId: 'relay-a', shell: 'zsh', cwd: '/home/op/acme' }
      await seed({ ...term, subtype: 'command_start', command, command_id: id, source_timestamp: now - from })
      if (to !== null) await seed({ ...term, subtype: 'command_end', command, command_id: id, exit_code: 0, duration_sec: (from - to) / 1000, source_timestamp: now - to })
    }
    await run('r1', 'ssh -N -L 8080:10.0.0.5:80 op@192.0.2.10', 600_000, 360_000)
    await run('r2', 'chisel client 192.0.2.11:8000 R:socks', 300_000, null)
    await run('r3', 'sshuttle -D -r op@192.0.2.12 10.10.0.0/16', 200_000, 199_000)

    for (const locale of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await page.waitForSelector('[data-testid="view-root"]', { timeout: 10_000 })
      await resizeMainWindow(app, 1600, 1000)
      await openView(page, 'dashboard')
      const nodes = page.getByTestId('pivot-node')
      await expect(nodes).toHaveCount(2, { timeout: 15_000 })
      const text = (await nodes.allTextContents()).join('\n')
      expect(text).toContain('192.0.2.11:8000')
      expect(text).toContain('op@192.0.2.12')
      expect(text).not.toContain('op@192.0.2.10')
      await expect(page.getByTestId('pivot-end-background')).toHaveText(locale === 'en'
        ? 'End not recorded: the tool kept running in the background'
        : '未記錄結束：工具在背景繼續執行')
      for (const [size, width, height] of [['desktop', 1600, 1000], ['narrow', 800, 700]] as const) {
        await resizeMainWindow(app, width, height)
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
        await page.getByTestId('pivot-nodes').scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath(`relay-${locale}-${size}.png`) })
      }
    }
  })
})
