import { writeFileSync } from 'node:fs'
import { expect, type Page, type TestInfo } from '@playwright/test'

// Walk without activating controls. Check the painted pixels on all four sides:
// computed styles alone cannot detect a ring clipped by a scroll container.
export async function measureFocus(page: Page, info: TestInfo) {
  await page.evaluate(() => {
    const body = document.body
    const previous = body.getAttribute('tabindex')
    body.tabIndex = -1
    body.focus()
    if (previous === null) body.removeAttribute('tabindex')
    else body.setAttribute('tabindex', previous)
  })
  const steps = []
  const visited = new Set<number>()
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab')
    const control = await page.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body || el === document.documentElement) return null
      const { x, y, width, height } = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      return {
        order: Array.from(document.querySelectorAll('*')).indexOf(el),
        name: el.getAttribute('data-testid') || el.getAttribute('data-view-btn') || el.getAttribute('aria-label') || el.tagName,
        inset: parseFloat(style.outlineOffset) < 0,
        visible: el.matches(':focus-visible'), ring: style.boxShadow, outline: style.outline,
        x, y, width, height
      }
    })
    if (!control || visited.has(control.order)) break
    visited.add(control.order)
    const png = await page.screenshot({ scale: 'css', animations: 'disabled' })
    const edges = await page.evaluate(async ({ control: c, image }) => {
      const bytes = Uint8Array.from(atob(image), ch => ch.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      const pixel = (x: number, y: number) => Array.from(ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data)
      const lum = (rgb: number[]) => rgb.slice(0, 3).map(v => v / 255)
        .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
      const edge = (dx: number, dy: number) => {
        const sample = (d: number) => pixel(c.x + (1 + dx) * c.width / 2 + dx * d, c.y + (1 + dy) * c.height / 2 + dy * d)
        const gap = sample(0.5)
        let ratio = 0
        for (let d = 1.5; d < (c.inset ? 3 : 6); d++) {
          const ring = sample(c.inset ? -d : d)
          // Match the opaque focus token, allowing for fractional zoom.
          if (ring[3] && gap[3] && Math.abs(ring[0] - 215) <= 15 && Math.abs(ring[1] - 95) <= 12 && Math.abs(ring[2] - 99) <= 12) {
            ratio = Math.max(ratio, (lum(ring) + 0.05) / (lum(gap) + 0.05))
          }
        }
        return Number(ratio.toFixed(2))
      }
      return { top: edge(0, -1), right: edge(1, 0), bottom: edge(0, 1), left: edge(-1, 0) }
    }, { control, image: png.toString('base64') })
    steps.push({ ...control, edges })
    if (!control.visible || Math.min(...Object.values(edges)) < 3) {
      await info.attach('focus-' + i, { body: png, contentType: 'image/png' })
    }
  }
  const path = info.outputPath('tab-order.json')
  writeFileSync(path, JSON.stringify(steps, null, 2))
  await info.attach('tab-order', { path, contentType: 'application/json' })
  expect(steps.length).toBeGreaterThan(0)
  expect(steps.length).toBeLessThan(80)
  expect(steps.filter(s => !s.visible || Math.min(...Object.values(s.edges)) < 3)
    .map(s => ({ name: s.name, edges: s.edges }))).toEqual([])
  return steps
}
