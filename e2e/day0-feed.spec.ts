// UI v2 §11 (P0-8): an empty project's Feed shows the Day-0 screen: two
// actions, then one line per other way in. Verified means a real event arrived;
// a source that is only set up waits. Leaving the screen gives the Feed its list.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAIN_ENTRY, REPO_ROOT, makeTempHome, openTestProject, resizeMainWindow } from './helpers'

let app: ElectronApplication
let page: Page
let tmpHome: string

// CI uploads test-results/visual/ on every run (e2e-visual-<n>).
const SHOTS = join('test-results', 'visual', 'day0')

/** The window as drawn, whole: page.screenshot at 200% zoom keeps only the
 *  top-left quarter. */
async function shot(name: string): Promise<void> {
  const win = await app.browserWindow(page)
  const png = await win.evaluate(async (w) => (await w.webContents.capturePage()).toPNG().toString('base64'))
  mkdirSync(SHOTS, { recursive: true })
  writeFileSync(join(SHOTS, name), Buffer.from(png, 'base64'))
}

const seedCommand = async (command: string): Promise<void> => {
  const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf-8').trim()}`
  const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf-8').trim()
  const res = await fetch(`${base}/api/events/seed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_end', command, exit_code: 0, cwd: '/root', source: 'builtin-terminal' } })
  })
  expect(res.status, await res.text()).toBeLessThan(300)
}

/** Both tiles and the list stay inside the window horizontally, and nothing overlaps. */
const partsFit = async (): Promise<{ inside: boolean; overlap: boolean; n: number }> => page.evaluate(() => {
  const boxes = ['first-run-commands', 'day0-browser-card', 'day0-other'].map((c) => document.querySelector(`[data-testid="${c}"]`)!.getBoundingClientRect())
  const inside = boxes.every((b) => b.left >= -0.5 && b.right <= innerWidth + 0.5 && b.width > 0)
  const overlap = boxes.some((a, i) => boxes.some((b, j) => i < j && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5 && a.left < b.right - 0.5 && b.left < a.right - 0.5))
  return { inside, overlap, n: boxes.length }
})

for (const locale of ['en', 'zh-TW'] as const) {
  test.describe.serial(`Day-0 on the Feed (${locale})`, () => {
    test.beforeAll(async () => {
      tmpHome = makeTempHome('redlog-day0-')
      app = await electron.launch({
        ...(process.env.REDLOG_PACKAGED_APP ? { executablePath: process.env.REDLOG_PACKAGED_APP } : {}),
        args: process.env.REDLOG_PACKAGED_APP ? [] : [MAIN_ENTRY], cwd: REPO_ROOT,
        env: { ...process.env, NODE_ENV: 'test', HOME: tmpHome, USERPROFILE: tmpHome, REDLOG_E2E: '1' }
      })
      page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate((l) => localStorage.setItem('redlog-locale', l), locale)
      await openTestProject(page, `day0-${locale}`, undefined, { day0: true })
    })
    test.afterAll(async () => { if (app) await app.close() })

    test('an empty project opens on the Feed with two actions, nothing verified', async () => {
      await expect(page.getByTestId('view-root')).toHaveAttribute('data-view', 'search')
      await expect(page.getByTestId('day0-feed')).toBeVisible()
      for (const card of ['commands', 'browser', 'ai']) {
        await expect(page.getByTestId(`day0-${card}`)).not.toHaveAttribute('data-state', 'verified')
      }
      await expect(page.getByTestId('day0-open-terminal')).toBeVisible()
      await expect(page.getByTestId('day0-row-browser')).toHaveAttribute('aria-expanded', 'false')
      // The AI line has no signal yet: not set up.
      await expect(page.getByTestId('day0-ai')).toHaveAttribute('data-state', 'unset')
      await expect(page.getByTestId('day0-commands-proof')).toHaveCount(0)
    })

    test('keys outside a terminal leave the commands card as it was (#397 review)', async () => {
      const commands = page.getByTestId('day0-commands')
      const before = await commands.getAttribute('data-state')
      expect(before).not.toBe('waiting')
      // Tabbing through the page, and a word typed in the command palette, are
      // not a command typed into a terminal: they start no clock.
      for (let i = 0; i < 6; i++) await page.keyboard.press('Tab')
      await page.getByTestId('omnibar').click()
      await page.keyboard.type('day0 palette words')
      await page.keyboard.press('Escape')
      await expect(commands).toHaveAttribute('data-state', before!)
      await expect(page.getByTestId('day0-commands-retry')).toHaveCount(0)
    })

    test('no card is cut or overlapped at 1440 × 900, or sideways at 800 × 500 with 200% zoom', async () => {
      const win = await app.browserWindow(page)
      await resizeMainWindow(app, 1440, 900)
      expect(await partsFit()).toEqual({ inside: true, overlap: false, n: 3 })
      await shot(`${locale}-1440x900.png`)
      try {
        await resizeMainWindow(app, 800, 500)
        await win.evaluate((w) => w.webContents.setZoomFactor(2))
        // The shell has taken its short layout (the context row on one line,
        // §8.5) before anything is measured: read before it, the row still
        // wraps and the page under it is about 50px shorter.
        await expect(page.getByTestId('context-row')).toHaveAttribute('data-one-line', 'true')
        // No card is cut sideways and the window never scrolls sideways. The
        // page's vertical room at this size is the shell's (#360), not the cards'.
        expect(await partsFit()).toEqual({ inside: true, overlap: false, n: 3 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
        // The two actions come first: the first one is on the first
        // screen, the page as it opens, scrolled to its top. The page is put
        // back to its top so this does not depend on the tests before it
        // (CI logged scrollTop 0 after the keys test, so that was not it).
        await page.evaluate(() => {
          ;(document.activeElement as HTMLElement | null)?.blur()
          for (let el = document.querySelector('[data-testid="day0-open-terminal"]')?.parentElement ?? null; el; el = el.parentElement) el.scrollTop = 0
          document.scrollingElement?.scrollTo(0, 0)
        })
        // By geometry, like partsFit: toBeInViewport's IntersectionObserver
        // read ratio 0 after setZoomFactor(2) in CI while the shot showed the
        // card at about y 200. Rects and innerHeight are both device pixels.
        const top = await page.evaluate(() => {
          const r = document.querySelector('[data-testid="day0-open-terminal"]')!.getBoundingClientRect()
          return { top: r.top, bottom: r.bottom, height: innerHeight }
        })
        // With room to spare, not by rounding: CI saw 250.375 against 250 on
        // some runners and a pass on others while main sat at the edge.
        expect(top.top, `the first action starts on the first screen, 24px clear of the fold (${JSON.stringify(top)})`).toBeLessThan(top.height - 24)
        expect(top.bottom, 'the first action is below the top of the window').toBeGreaterThan(0)
        await shot(`${locale}-800x500-200.png`)
      } finally {
        await win.evaluate((w) => w.webContents.setZoomFactor(1))
        await resizeMainWindow(app, 1440, 900)
      }
    })

    test('a real command is named, and its missing output is said apart', async () => {
      await seedCommand('day0-canary')
      const commands = page.getByTestId('day0-commands')
      await expect(commands).toHaveAttribute('data-state', 'verified', { timeout: 15_000 })
      await expect(page.getByTestId('day0-commands-proof')).toContainText('day0-canary')
      await expect(page.getByTestId('day0-commands-proof')).toContainText(/\d{2}:\d{2}:\d{2}/)
      await expect(page.getByTestId('day0-commands-output')).toHaveAttribute('data-ok', 'false')
      await shot(`${locale}-recorded.png`)
      // The other two are still not verified: one source does not light them.
      await expect(page.getByTestId('day0-browser')).not.toHaveAttribute('data-state', 'verified')
      await expect(page.getByTestId('day0-ai')).not.toHaveAttribute('data-state', 'verified')
      await expect(page.getByTestId('day0-feed')).toBeVisible()
    })

    test('every other way in opens from its line', async () => {
      await page.getByTestId('day0-row-browser').click()
      await expect(page.getByTestId('first-run-http')).toBeVisible()
      await page.getByTestId('day0-row-environment').click()
      await expect(page.getByTestId('first-run-environment')).toBeVisible()
      await expect(page.getByTestId('first-run-http')).toBeHidden()
      await shot(`${locale}-row-open.png`)
      await page.getByTestId('day0-row-environment').click()
      await expect(page.getByTestId('first-run-environment')).toBeHidden()
    })

    test('View records gives the Feed its list', async () => {
      await page.getByTestId('first-run-start-work').click()
      await expect(page.getByTestId('day0-feed')).toHaveCount(0)
      await expect(page.getByTestId('search-input')).toBeVisible()
      // The button that had the focus went with the setup: the search has it, not <body>.
      await expect(page.getByTestId('search-input')).toBeFocused()
      await expect(page.getByText('day0-canary').first()).toBeVisible()
    })

    test('Show setup again brings the screen back', async () => {
      await page.getByTestId('omnibar').click()
      await page.locator('[data-command-id="action:showSetup"]').click()
      await expect(page.getByTestId('day0-feed')).toBeVisible()
      await expect(page.getByTestId('day0-commands')).toHaveAttribute('data-state', 'verified')
      // A reload keeps the reopened setup.
      await page.reload()
      await page.locator('[data-view-btn="search"]:visible').first().click()
      await expect(page.getByTestId('day0-feed')).toBeVisible()
    })
  })
}
