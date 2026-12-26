import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchWithTempHome, openTestProject, openView, openSettingsPage, resizeMainWindow, type IpcOverride } from './helpers'

// Settings, Browser: the browser choice, captured for the UI review at
// 1440x900 and at 800x500 with 200% zoom, in en and zh-TW, and its
// accessible description checked. CI only (ubuntu, which has Chrome and
// Firefox installed); it starts no browser, only lists them.
const OUT = join(process.cwd(), 'test-results', 'visual')

test.skip(!process.env.CI, 'CI only: captures the real window')

test('browser choice: the select is described by its status and every unsupported reason, at both sizes', async () => {
  test.setTimeout(180_000)
  const { app, page } = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
  try {
    // No live address in a capture that is uploaded. Through the gate's test
    // override (#384): a raw ipcMain.removeHandler + handle is a bypass the
    // runtime audit stops the app for.
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        const send = win.webContents.send.bind(win.webContents)
        win.webContents.send = (channel, ...args) => { if (channel !== 'ip:status') send(channel, ...args) }
      }
      ;(globalThis as unknown as IpcOverride).redlogOverrideIpc('ip:getStatus', () => ({ ipSafety: 'safe', externalIP: '192.0.2.10', internalIP: '192.0.2.20', lastCheck: 0, error: null }))
    })
    mkdirSync(OUT, { recursive: true })
    for (const locale of ['en', 'zh-TW']) {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await openTestProject(page, `browser-choice-${locale}`)
      await openView(page, 'settings')
      await openSettingsPage(page, 'browser')
      const select = page.getByTestId('browser-choice')
      await expect(select).toBeEnabled()
      const ids = ((await select.getAttribute('aria-describedby')) ?? '').split(' ').filter(Boolean)
      expect(ids.length).toBeGreaterThan(0)
      const described = await page.evaluate((list) => list.map((id) => document.getElementById(id)?.dataset.testid ?? null), ids)
      expect(described[0]).toBe('browser-choice-status')
      expect(described.slice(1).every((t) => t?.startsWith('browser-unsupported-'))).toBe(true)
      // The select comes before the launch button.
      const order = await page.evaluate(() => {
        const s = document.querySelector('[data-testid="browser-choice"]')
        const b = [...document.querySelectorAll('button')].find((x) => /Launch capture browser|啟動擷取瀏覽器/.test(x.textContent ?? ''))
        return !!s && !!b && !!(s.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
      })
      expect(order).toBe(true)

      for (const v of [{ name: '1440x900', size: [1440, 900], zoom: 1 }, { name: '800x500-200', size: [800, 500], zoom: 2 }] as const) {
        await resizeMainWindow(app, v.size[0], v.size[1])
        const win = await app.browserWindow(page)
        await win.evaluate((w, z) => w.webContents.setZoomFactor(z), v.zoom)
        await select.scrollIntoViewIfNeeded()
        await expect(select).toBeVisible()
        const png = await app.evaluate(async ({ BrowserWindow }) => {
          const main = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && !w.webContents.getURL().includes('overlay'))
          if (!main) throw new Error('main window not found')
          return (await main.webContents.capturePage()).toPNG().toString('base64')
        })
        writeFileSync(join(OUT, `settings-browser-choice-${locale}-${v.name}.png`), Buffer.from(png, 'base64'))
        await win.evaluate((w) => w.webContents.setZoomFactor(1))
      }
      await page.evaluate(async () => { await (window as unknown as { redlog: { project: { close: () => Promise<unknown> } } }).redlog.project.close() })
    }
  } finally {
    await app.close()
  }
})
