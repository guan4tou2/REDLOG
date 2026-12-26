// #360: at 800 × 500 and 200% zoom the context row wrapped until it took the
// whole window, and the page under it had no height left. Short, the row keeps
// to one line and scrolls sideways; the page keeps its room. The shots go to
// test-results/visual/short-window/, which CI keeps on every run.
import { test, expect } from '@playwright/test'
import { launchWithTempHome, openTestProject, openView, resizeMainWindow } from './helpers'

const SIZES = [[1440, 900, 1], [800, 500, 2]] as const

for (const locale of ['en', 'zh-TW'] as const) {
  test(`the context row keeps to one line and the page keeps its height in a short window (${locale})`, async () => {
    test.setTimeout(120_000)
    const { app, page } = await launchWithTempHome()
    const win = await app.browserWindow(page)
    try {
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await page.reload()
      await openTestProject(page, `short-window-${locale}`)
      for (const [w, h, zoom] of SIZES) {
        await resizeMainWindow(app, w, h)
        await win.evaluate((bw, z) => bw.webContents.setZoomFactor(z), zoom)
        for (const view of ['search', 'targets', 'timeline'] as const) {
          await openView(page, view)
          const at = `${w}×${h} @${zoom * 100}% ${view}`
          const geo = await page.evaluate(() => {
            const row = document.querySelector<HTMLElement>('[data-testid="context-row"]')
            const root = document.querySelector<HTMLElement>('[data-testid="view-root"]')!
            // offset* are CSS pixels, in the same units as the 34px row (CLAUDE.md).
            return {
              row: row?.offsetHeight ?? 0,
              oneLine: row?.getAttribute('data-one-line') === 'true',
              root: root.offsetHeight,
              window: Math.round(innerHeight / (parseFloat(getComputedStyle(document.body).zoom) || 1)),
              sideways: document.documentElement.scrollWidth > innerWidth + 1
            }
          })
          if (zoom === 2) {
            expect(geo.oneLine, at).toBe(true)
            expect(geo.row, at).toBeLessThanOrEqual(35)
            // Top bar (44), the row (34) and the status bar take a fixed
            // share; the page keeps the rest, at least half the window.
            expect(geo.root, at).toBeGreaterThanOrEqual(geo.window / 2)
          } else {
            expect(geo.oneLine, at).toBe(false)
          }
          expect(geo.sideways, at).toBe(false)
          // The IP and recording status are never scrolled out of reach (§8.5).
          const status = page.getByTestId('recording-status').first()
          await expect(status, at).toBeInViewport()
          await page.screenshot({ path: `test-results/visual/short-window/${locale}-${w}x${h}-${zoom * 100}-${view}.png` })
        }
      }
    } finally {
      await win.evaluate((bw) => bw.webContents.setZoomFactor(1)).catch(() => {})
      await app.close()
    }
  })
}
