// #360: at 800 x 500 and 200% zoom the context row and the Feed's header
// wrapped until they took the whole window. Short, each keeps to one line and
// scrolls sideways; the page keeps its room, the recording popover opens whole,
// and a control the keyboard reaches is never under anything. The shots go to
// test-results/visual/short-window/, which CI keeps on every run.
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test, expect, resetProject } from './fixtures'
import { openView, resizeMainWindow } from './helpers'

/** The window as drawn, whole: page.screenshot at 200% zoom kept only the
 *  top-left quarter (#375's artefacts). */
async function capture(app: ElectronApplication, page: Page, path: string): Promise<void> {
  // The tabs' underline fades over 150ms: a shot inside it showed the tab
  // just left still half underlined, as if a second one were selected.
  await page.waitForTimeout(250)
  const win = await app.browserWindow(page)
  const png = await win.evaluate(async (w) => (await w.webContents.capturePage()).toPNG().toString('base64'))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.from(png, 'base64'))
}

const SIZES = [[1440, 900, 1], [800, 500, 2]] as const

/** The focused element's centre hits it (nothing is drawn over it), and its
 *  whole box is inside the visible part of every scroll box around it. */
const focusUnobscured = (page: Page): Promise<{ id: string; covered: boolean; clipped: boolean } | null> => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null
  if (!el || el === document.body) return null
  const r = el.getBoundingClientRect()
  const cx = r.left + r.width / 2
  const cy = r.top + r.height / 2
  const hit = document.elementFromPoint(cx, cy)
  const out = (b: { left: number; right: number; top: number; bottom: number }): boolean =>
    r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5
  let clipped = out({ left: 0, right: innerWidth, top: 0, bottom: innerHeight })
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p)
    if (!/(auto|scroll|hidden|clip)/.test(s.overflowX + s.overflowY)) continue
    // The scroll box's visible part: its client area, inside its borders.
    const b = p.getBoundingClientRect()
    const z = b.width / (p.offsetWidth || b.width || 1)
    const left = b.left + p.clientLeft * z
    const top = b.top + p.clientTop * z
    if (out({ left, top, right: left + p.clientWidth * z, bottom: top + p.clientHeight * z })) clipped = true
  }
  return {
    id: el.getAttribute('data-testid') ?? el.id ?? `${el.tagName}:${(el.textContent ?? '').trim().slice(0, 20)}`,
    covered: !(hit === el || (hit !== null && el.contains(hit))),
    clipped
  }
})

for (const locale of ['en', 'zh-TW'] as const) {
  test(`short window: one-line rows, the page keeps its height, the popover opens whole, focus is never covered (${locale})`, async ({ sharedApp }) => {
    test.setTimeout(180_000)
    const { app, page } = sharedApp
    await resetProject(sharedApp, `short-window-${locale}`, { locale })
    // Rows for the list: each marker is a row of its own.
    await page.evaluate(async () => {
      for (let i = 1; i <= 8; i++) await window.redlog.marker.create({ title: `short-window row ${i}` })
    })
    const win = await app.browserWindow(page)
    try {
      for (const [w, h, zoom] of SIZES) {
        await resizeMainWindow(app, w, h)
        await win.evaluate((bw, z) => bw.webContents.setZoomFactor(z), zoom)
        for (const view of ['search', 'targets', 'timeline'] as const) {
          await openView(page, view)
          const at = `${w}x${h} @${zoom * 100}% ${view}`
          // The shot first, so a failed check below still leaves the evidence.
          if (view === 'search') await page.getByTestId('activity-row').first().waitFor({ timeout: 10_000 }).catch(() => {})
          await capture(app, page, `test-results/visual/short-window/${locale}-${w}x${h}-${zoom * 100}-${view}.png`)
          const geo = await page.evaluate(() => {
            const row = document.querySelector<HTMLElement>('[data-testid="context-row"]')
            const root = document.querySelector<HTMLElement>('[data-testid="view-root"]')!
            const z = parseFloat(getComputedStyle(document.body).zoom) || 1
            // offset* are CSS pixels, the units the rows are written in (CLAUDE.md).
            return {
              row: row?.offsetHeight ?? 0,
              oneLine: row?.getAttribute('data-one-line') === 'true',
              root: root.offsetHeight,
              window: Math.round(innerHeight / z),
              sideways: document.documentElement.scrollWidth > innerWidth + 1
            }
          })
          if (zoom === 2) {
            expect(geo.oneLine, at).toBe(true)
            expect(geo.row, at).toBeLessThanOrEqual(43)
            // The top bar, this row and the status bar take a fixed share; the
            // page keeps the rest, at least half the window.
            expect(geo.root, at).toBeGreaterThanOrEqual(geo.window / 2)
          } else {
            expect(geo.oneLine, at).toBe(false)
          }
          expect(geo.sideways, at).toBe(false)
          await expect(page.getByTestId('recording-status').first(), at).toBeInViewport()
          if (zoom === 2 && view === 'search') {
            // The list itself keeps room: at least three whole rows in view.
            // The Feed's header is in the context row, not a row of its own.
            await expect(page.getByTestId('context-row').getByTestId('search-input'), at).toBeVisible()
            await expect(page.getByTestId('activity-row').first()).toBeVisible()
            const whole = await page.evaluate(() => {
              const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="activity-row"]')]
              let box: HTMLElement | null = rows[0]?.parentElement ?? null
              while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement
              if (!box) return 0
              const b = box.getBoundingClientRect()
              return rows.filter((row) => { const r = row.getBoundingClientRect(); return r.height > 0 && r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 }).length
            })
            expect(whole, `${at}: whole list rows in view`).toBeGreaterThanOrEqual(3)
          }
        }
      }

      // Still at 800 x 500 and 200%: the recording popover opens whole.
      await openView(page, 'search')
      await page.getByTestId('recording-status').first().click()
      const popover = page.getByTestId('recording-popover')
      await expect(popover).toBeVisible()
      await expect(popover).toBeInViewport({ ratio: 1 })
      await capture(app, page, `test-results/visual/short-window/${locale}-800x500-200-recording-popover.png`)
      await page.keyboard.press('Escape')
      await expect(popover).toHaveCount(0)

      // Tab through the context row and the Feed's header: every control the
      // keyboard reaches is drawn whole, under nothing, inside its scroll box.
      // From the context row's first control, forward through the Feed's header.
      await page.locator('[data-testid="context-row"] button').first().focus()
      const seen: string[] = []
      for (let i = 0; i < 24; i++) {
        await page.keyboard.press('Tab')
        const inHeader = await page.evaluate(() => {
          const el = document.activeElement
          return !!el?.closest('[data-testid="context-row"], [data-testid="activity-title-row"]')
        })
        if (!inHeader) continue
        const f = await focusUnobscured(page)
        if (!f) continue
        seen.push(f.id)
        expect(f, `Tab ${i}: ${f.id}`).toMatchObject({ covered: false, clipped: false })
      }
      expect(seen.length, 'the keyboard reached the header controls').toBeGreaterThan(3)
    } finally {
      await win.evaluate((bw) => bw.webContents.setZoomFactor(1)).catch(() => {})
    }
  })
}
