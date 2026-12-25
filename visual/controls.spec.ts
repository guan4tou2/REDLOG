import { test, expect, type Page } from '@playwright/test'
import { measureFocus } from './focus'

async function open(page: Page, query: string) {
  await page.goto('/?' + query)
  await expect(page.getByRole('main')).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function fits(page: Page) {
  const clipped = await page.locator('#root,main,button,[role=dialog],h1,h2,h3,p,label,[role=alert]').evaluateAll(nodes =>
    // The icon-only button uses an absolutely positioned pseudo-element
    // outside its bounds to enlarge the hit target. It contains no label.
    nodes.filter(el => !(el.matches('button[aria-label]') && !el.textContent) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0).map(el => el.outerHTML.slice(0, 95)))
  expect(clipped).toEqual([])
}

test('picker · Tab contrast across the list', async ({ page }, info) => {
  await page.setViewportSize({ width: 800, height: 500 })
  await open(page, 'view=picker&lang=zh-TW')
  await expect(page.getByRole('option')).toHaveCount(3)
  // New, search, selected name, its actions, and Restore from backup.
  expect(await measureFocus(page, info)).toHaveLength(5)
})

for (const lang of ['zh-TW', 'en']) {
  test(`picker · scope badges stay in their rows after filtering · ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 620 })
    await open(page, `view=picker&lang=${lang}&scale=1.4`)
    const badges = page.getByTestId('project-scope-badge')
    await expect(badges).toHaveCount(3)
    await expect(badges.nth(0)).toHaveAttribute('data-state', 'set')
    await expect(badges.nth(1)).toHaveAttribute('data-state', 'unknown')
    await expect(badges.nth(2)).toHaveAttribute('data-state', 'unset')
    expect(await badges.evaluateAll(nodes => nodes.every(el => {
      const badge = el.getBoundingClientRect()
      const row = el.closest('[role=option]')!.getBoundingClientRect()
      return badge.width > 0 && badge.left >= Math.max(0, row.left) - 1 &&
        badge.right <= Math.min(innerWidth, row.right) + 1 && el.scrollWidth <= el.clientWidth + 1
    }))).toBe(true)
    const search = page.getByRole('searchbox')
    await search.fill('Summer')
    await expect(badges).toHaveCount(1)
    await expect(badges).toHaveAttribute('data-state', 'unknown')
    await expect(search).toBeFocused()
  })
}

for (const [lang, width] of [['zh-TW', 800], ['en', 390]] as const) {
  test(`picker · retry, edit and navigate · ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 500 })
    await open(page, `view=picker&fail&lang=${lang}&scale=1.4`)
    await page.getByRole('alert').getByRole('button').click()
    const search = page.getByRole('searchbox')
    await expect(search).toBeFocused()
    await search.fill('xyz')
    await expect(page.getByRole('option')).toHaveCount(0)
    await page.getByTestId('project-search-clear').click()
    await expect(search).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('ArrowDown')
    const name = button(page, 'Summer')
    await expect(name).toBeFocused()
    await page.keyboard.press('F2')
    const edit = page.getByRole('textbox')
    await edit.fill('夏季')
    await edit.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
    await expect(edit).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(name).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menuitem').first()).toBeFocused()
    await page.keyboard.press('Enter')
    await edit.fill('夏季')
    await page.keyboard.press('Enter')
    await expect(button(page, '夏季')).toBeFocused()
    await fits(page)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.locator('output')).toHaveText('秋季排版')
  })
}

test('picker · rename notice keeps both routes usable at 140%', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 })
  await open(page, 'view=picker&lang=zh-TW&scale=1.4')
  const search = page.getByRole('searchbox')
  await search.fill('Summer')
  await search.press('Tab')
  await page.keyboard.press('F2')
  const name = '長專案名稱'.repeat(24)
  const input = page.getByRole('textbox')
  await input.fill(name + '尾')
  await expect(input).toHaveValue(name)
  await input.press('Enter')
  await expect(page.getByTitle(name, { exact: true })).toBeVisible()
  await page.getByTestId('project-search-clear').click({ trial: true })
  const show = button(page, '在清單中查看')
  await expect(show).toBeInViewport({ ratio: 1 })
  await search.fill('長專案')
  await expect(button(page, name)).toBeVisible()
  await show.click()
  await expect(search).toHaveValue('')
  await expect(button(page, name)).toBeFocused()
  await expect(button(page, name)).toBeInViewport({ ratio: 1 })
})

test('picker · changing the search result and leaving the editor', async ({ page }) => {
  await open(page, 'view=picker&lang=en')
  const search = page.getByRole('searchbox')
  await search.fill('Summer')
  await page.locator('[data-project-actions]').click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const edit = page.getByRole('textbox')
  await edit.fill('Winter')
  await page.keyboard.press('Enter')
  await expect(search).toBeFocused()
  await expect(page.getByRole('option')).toHaveCount(0)
  await expect(search).toHaveValue('Summer')
  await expect(page.getByText('Renamed to “Winter”')).toBeVisible()
  await button(page, 'Show in list').click()
  await expect(search).toHaveValue('')
  await expect(button(page, 'Winter')).toBeFocused()
  await search.fill('Winter')
  await page.locator('[data-project-actions]').click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await edit.fill('Winter 2')
  await search.click()
  await expect(button(page, 'Winter 2')).toBeVisible()
  await expect(search).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('output')).toHaveText('Winter 2')
})

test('picker · composition and draft survive cancelling a candidate', async ({ page }, info) => {
  await open(page, 'view=picker&lang=zh-TW&empty')
  await expect(page.getByTestId('project-list-status')).toHaveAttribute('data-state', 'empty')
  await expect(page.getByRole('searchbox')).toHaveCount(0)
  await expect(page.getByTestId('project-search-count')).toHaveCount(0)
  const create = page.getByTestId('project-new')
  await create.click()
  const field = page.getByRole('dialog').getByRole('textbox').first()
  await page.getByTestId('create-project-submit').click()
  await expect(field).toHaveAccessibleDescription('請輸入專案名稱')
  await expect(field).toHaveAttribute('maxlength', '120')
  await field.fill('字型')
  await expect(field).toHaveAccessibleDescription('')
  await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  await expect(field).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(create).toBeFocused()
  await create.click()
  await expect(field).toHaveValue('字型')
  expect(await measureFocus(page, info)).toHaveLength(5)
})

test('picker · no hidden activation or horizontal overflow after filtering', async ({ page }) => {
  await open(page, 'view=picker&lang=en&many')
  const search = page.getByRole('searchbox')
  const list = page.getByRole('listbox')
  await search.fill('   ')
  await search.press('Enter')
  await expect(search).toBeFocused()
  const longQuery = 'unbroken'.repeat(70)
  await search.fill(longQuery)
  await expect(page.getByText(longQuery)).toHaveAttribute('title', longQuery)
  await fits(page)
  await search.fill('排版')
  await expect(button(page, '春季排版 1')).toBeInViewport()
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(button(page, '春季排版 200')).toBeInViewport()
  await search.press('Enter')
  await expect(button(page, '春季排版 1')).toBeInViewport()
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(button(page, '春季排版 200')).toBeInViewport()
  await search.fill('春季')
  await expect(button(page, '春季排版 1')).toBeInViewport()
  await search.press('Enter')
  await expect(page.locator('output')).toHaveText('春季排版 1')
})

test('picker · a sliver of the name and held Enter cannot open a project', async ({ page }) => {
  await open(page, 'view=picker&many&scale=1.4')
  const search = page.getByRole('searchbox')
  await search.fill('春季')
  const first = button(page, '春季排版 1')
  await expect(first).toBeInViewport({ ratio: 1 })
  await first.evaluate(name => {
    const list = name.closest('[role=listbox]')!
    list.scrollTop = (name.getBoundingClientRect().bottom - list.getBoundingClientRect().top - 2) / parseFloat(getComputedStyle(document.body).zoom)
  })
  await expect(first).not.toBeInViewport({ ratio: 0.5 })
  await page.keyboard.down('Enter')
  await expect(first).toBeInViewport({ ratio: 1 })
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(search).toBeFocused()
  await expect(page.locator('output')).toHaveCount(0)
  await search.press('Enter')
  await expect(page.locator('output')).toHaveText('春季排版 1')
})

test('picker · resize and scroll close the menu without losing focus', async ({ page }) => {
  await open(page, 'view=picker&many&scale=1.4')
  const trigger = page.locator('[data-project-actions]').first()
  const menu = page.getByRole('menu')
  await trigger.click()
  await expect(menu).toBeVisible()
  await page.setViewportSize({ width: 700, height: 490 })
  await expect(menu).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.press('Enter')
  await expect(menu).toBeVisible()
  const list = page.getByRole('listbox')
  await list.evaluate(el => { el.scrollTop = 350 })
  await expect(menu).toHaveCount(0)
  await expect(trigger).toBeFocused()
  expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(300)
})

test('picker · returns to the open row even after recent projects reorder', async ({ page }) => {
  for (const order of ['', '&recent']) {
    await open(page, 'view=picker&many&scale=1.4' + order)
    const list = page.getByRole('listbox')
    const last = button(page, '春季排版 200')
    await expect(button(page, '春季排版 1')).toBeVisible()
    await expect.poll(() => list.evaluate(el => {
      el.scrollTop = el.scrollHeight
      const row = el.querySelector('[aria-posinset="200"]')
      return !!row && row.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1
    })).toBe(true)
    await last.click()
    await button(page, 'Back').click()
    await expect(last).toBeFocused()
    await expect(last).toBeInViewport({ ratio: 1 })
    await expect(last.locator('..')).toHaveAttribute('aria-posinset', order ? '1' : '200')
    // Back at the end of the list, measured on the list as it is now. The
    // test used to compare with a scrollTop read before the click; on macOS
    // CI the two differed by 30px (#262, twice) while the row was focused and
    // fully in view, most likely because the end moved after that read.
    await expect.poll(() => list.evaluate((el, top) => top ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop, !!order)).toBeLessThanOrEqual(1)
    await expect(page.getByRole('searchbox')).toHaveValue('')
  }
})

test('picker · context shortcut, Escape, focus and outside dismissal', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
  await open(page, 'view=picker&lang=zh-TW')
  const name = button(page, 'Summer')
  await name.focus()
  await name.press('Shift+F10')
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem').first()).toBeFocused()
  // Rename, Archive, Back up, Recover into a copy, Delete (last, apart from
  // the others): ArrowDown walks them in order and wraps.
  const items = menu.getByRole('menuitem')
  await expect(items).toHaveText(['重新命名F2', '封存', '備份…', '復原到副本…', '刪除專案'])
  const count = await items.count()
  for (let i = 1; i < count; i++) {
    await page.keyboard.press('ArrowDown')
    await expect(items.nth(i)).toBeFocused()
  }
  await expect(menu.getByRole('menuitem').last()).toBeFocused()
  await expect(menu.getByRole('menuitem').last()).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem').first()).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(menu.getByRole('menuitem').last()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Summer 的操作')).toBeFocused()
  await name.click({ button: 'right' })
  await page.getByRole('searchbox').click()
  await expect(menu).toHaveCount(0)
  await expect(page.getByRole('searchbox')).toBeFocused()
})

test('picker · loading, long list and wraparound', async ({ page }) => {
  await open(page, 'view=picker&lang=en&loading')
  await expect(page.getByTestId('project-list-status')).toHaveAttribute('data-state', 'loading')
  await expect(page.getByRole('listbox')).toHaveAttribute('aria-busy', 'true')
  await open(page, 'view=picker&lang=en&many&scale=1.4')
  await expect(page.getByTestId('project-search-count')).toHaveText('200')
  await expect(page.getByRole('option').first()).toHaveAttribute('aria-setsize', '200')
  expect(await page.getByRole('option').count()).toBeLessThan(40)
  const search = page.getByRole('searchbox')
  await search.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('ArrowUp')
  const last = button(page, '春季排版 200')
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect(last.locator('..')).toHaveAttribute('aria-posinset', '200')
  await page.keyboard.press('ArrowDown')
  await expect(button(page, '春季排版 1')).toBeFocused()
  await expect(button(page, '春季排版 1')).toBeInViewport({ ratio: 1 })
  await search.fill('200')
  await expect(page.getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(page.locator('output')).toHaveText('春季排版 200')
})

test('picker · long list across resize, scroll and rename', async ({ page }) => {
  await open(page, 'view=picker&lang=en&many&scale=1.4')
  const list = page.getByRole('listbox')
  await expect(page.getByRole('option').first()).toBeVisible()
  await page.setViewportSize({ width: 390, height: 500 })
  // Changing width reflows the rows. Wait for the measured scroll extent
  // and the actual midpoint to agree before trying to interact with it.
  await expect.poll(() => list.evaluate(async el => {
    await document.fonts.ready
    const height = el.scrollHeight
    el.scrollTop = (height - el.clientHeight) / 2
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    if (el.scrollHeight !== height) return false
    const viewport = el.getBoundingClientRect()
    const row = el.querySelector('[aria-posinset="101"]')?.getBoundingClientRect()
    return !!row && row.top < viewport.bottom && row.bottom > viewport.top
  })).toBe(true)
  const mid = page.getByRole('option').filter({ has: button(page, '春季排版 101') })
  await mid.hover()
  await mid.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const edit = page.getByRole('textbox')
  await edit.fill('Winter')
  await list.evaluate(el => { el.scrollTop = 0 })
  await expect(button(page, '春季排版 2')).toBeVisible()
  await expect(edit).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Winter')).toBeFocused()
  await expect(button(page, 'Winter')).toBeInViewport({ ratio: 1 })
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(button(page, '春季排版 200')).toBeInViewport({ ratio: 1 })
  await fits(page)
})

test('controls · keyboard, validation, confirmation and return focus', async ({ page }) => {
  await open(page, 'lang=en')
  const field = page.getByLabel('Typeface')
  await page.keyboard.press('Tab')
  await expect(button(page, 'Close')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(field).toBeFocused()
  await expect(page).toHaveScreenshot('controls.png')
  await field.fill('')
  await expect(field).toHaveAccessibleDescription('Enter a typeface.')
  await expect(button(page, 'Apply')).toBeDisabled()
  await field.fill('Noto Sans TC')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  await expect(button(page, 'Tabular figures')).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Tab')
  const trigger = button(page, 'Remove')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  const check = dialog.getByRole('checkbox')
  await expect(check).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Remove' })).toBeDisabled()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(check).toBeFocused()
  await check.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  await expect(check).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(field).toHaveValue('Noto Sans TC')
})

test('narrow · large text, long names and empty state', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 })
  await open(page, 'lang=zh-TW&scale=1.4&density=tight')
  const field = page.getByRole('textbox')
  await field.fill('字型版本2026'.repeat(50))
  await button(page, '移除').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(page.getByTestId('confirm-content')).toBeFocused()
  await expect(dialog.getByRole('heading')).toBeInViewport({ ratio: 1 })
  await fits(page)
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('checkbox')).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.getByTestId('confirm-actions')).toBeInViewport({ ratio: 1 })
  await dialog.getByRole('button', { name: '移除' }).click()
  await fits(page)
  await expect(page).toHaveScreenshot('empty.png')
  await button(page, '選擇其他資料夾').click()
  await expect(field).toBeVisible()
})

test('read-only, disabled and selected controls survive forced colors', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' })
  await open(page, 'lang=en&view=readonly')
  const field = page.getByLabel('Typeface')
  await expect(field).not.toBeEditable()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(field).toBeFocused()
  await expect(field).toHaveCSS('outline-style', 'solid')
  await expect(button(page, 'Undo')).toBeDisabled()
  await expect(page).toHaveScreenshot('contrast.png')
})

test('settings · search, disclosure, back and keyboard return across densities', async ({ page }) => {
  for (const [width, density] of [[390, 'tight'], [900, 'comfortable']] as const) {
    await page.setViewportSize({ width, height: 500 })
    await open(page, `view=settings&lang=en&scale=1.4&density=${density}`)
    const home = page.getByTestId('settings-home')
    const search = home.getByRole('textbox')
    await search.fill('absent'.repeat(60))
    await fits(page)
    await search.press('Escape')
    await search.fill('At startup')
    const result = page.getByTestId('settings-search-results').getByText('At startup', { exact: true })
    await result.click()
    const summary = page.locator('summary')
    await expect(summary).toBeFocused()
    await expect(page.locator('details')).toHaveAttribute('open', '')
    await summary.press('Escape')
    await expect(page.locator('details')).not.toHaveAttribute('open', '')
    await summary.press('Escape')
    await expect(result.locator('..')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(search).toBeFocused()
    const general = home.locator('[data-settings-page=general]')
    await general.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 2 })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(button(page, 'English')).toBeFocused()
    await page.keyboard.press('Meta+[')
    await expect(general).toBeFocused()
    await expect(general).toBeInViewport({ ratio: 1 })
    await fits(page)
  }
})

test('idle · no continuous animations on loaded picker and settings pages', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  for (const view of ['picker', 'settings', 'general']) {
    await open(page, 'view=' + view)
    if (view === 'settings') await expect(page.getByTestId('settings-home')).toBeVisible()
    if (view === 'picker') await expect(page.getByRole('option')).toHaveCount(3)
    const running = await page.evaluate(() => document.getAnimations().filter(a =>
      a.playState === 'running' && a.effect?.getTiming().iterations === Infinity
    ).length)
    expect(running).toBe(0)
  }
})

test('preferences · persisted state, cancellation, reset and focus', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 })
  await open(page, 'view=general&lang=zh-TW')
  await button(page, 'UTC').click()
  await button(page, '140%').click()
  // B9: the reset happens at once and says what it changed; 復原 puts it back.
  await button(page, '重設版面').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: '140%' })).toBeVisible()
  await button(page, '復原').click()
  await expect(button(page, '140%')).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(button(page, '140%')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '重設版面').click()
  await expect(button(page, '100%')).toBeFocused()
  await expect(button(page, 'UTC')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, '重設版面')).toHaveCount(0)
})

test('preference matrix · both languages, zoom, density and window sizes', async ({ page }) => {
  test.setTimeout(90_000)
  for (const [width, height] of [[390, 500], [800, 500], [1280, 800], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height })
    for (const lang of ['en', 'zh-TW']) {
      for (const scale of [1, 1.1, 1.25, 1.4]) {
        for (const density of ['comfortable', 'tight']) {
          await test.step([width, lang, scale, density].join(' · '), async () => {
            await open(page, new URLSearchParams({ view: 'general', lang, scale: String(scale), density }).toString())
            await expect(page.getByText(Math.round(scale * 100) + '%', { exact: true })).toBeVisible()
            await expect(page.locator('html')).toHaveAttribute('lang', lang)
            expect(await page.locator('html').getAttribute('data-density')).toBe(density === 'tight' ? 'tight' : null)
            await fits(page)
            expect(await page.locator('button').evaluateAll(nodes => nodes.every(el =>
              Math.min(el.getBoundingClientRect().height, el.getBoundingClientRect().width) >= 24))).toBe(true)
          })
        }
      }
    }
  }
})

test('about · folder retry keeps keyboard focus at 140%', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 })
  await page.clock.install()
  await open(page, 'lang=en&view=about&scale=1.4')
  await page.getByText('Storage location', { exact: true }).click()
  const reveal = button(page, 'Show in folder')
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000))
  await reveal.press('Enter')
  await expect(reveal).toBeDisabled()
  await expect(reveal).toBeFocused()
  await page.clock.fastForward(400)
  await expect(page.getByRole('alert')).toContainText('Could not open the folder')
  await expect(reveal).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.clock.fastForward(400)
  await expect(reveal).toBeEnabled()
  await expect(reveal).toBeFocused()
  await fits(page)
})

test('slow read · stable layout, retry, long path, failed save and copy', async ({ page }) => {
  await page.clock.install()
  await open(page, 'lang=en&view=about&slow')
  const toggle = page.getByTestId('debug-log-toggle')
  await expect(toggle).not.toBeChecked()
  const top = async () => (await toggle.boundingBox())!.y
  const start = await top()
  await page.clock.fastForward(400)
  await expect(page.getByRole('status')).toContainText('Loading')
  expect(await top()).toBeCloseTo(start, 0)
  await page.clock.fastForward(1800)
  await expect(page.getByRole('status')).toContainText('Loading')
  expect(await top()).toBeCloseTo(start, 0)
  await page.clock.fastForward(1200)
  await expect(page.getByRole('alert')).toContainText('update status')
  expect(await top()).toBeCloseTo(start, 0)
  await expect(page).toHaveScreenshot('retry.png')
  await button(page, 'Retry').press('Enter')
  await expect(page.getByTestId('update-state')).toHaveText('Not checked yet.')
  await expect(page.getByTestId('update-check')).toBeFocused()
  expect(await top()).toBeCloseTo(start, 0)
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(page.getByRole('alert')).toContainText('Could not save')
  await page.setViewportSize({ width: 390, height: 500 })
  await page.getByText('Storage location', { exact: true }).click()
  const path = page.getByTestId('debug-log-path')
  await expect(path).toBeVisible()
  expect(await path.evaluate(el => el.parentElement!.scrollHeight > el.parentElement!.clientHeight)).toBe(true)
  const copy = button(page, 'Copy path')
  await copy.press('Enter')
  await expect(page.getByText('Could not copy to the clipboard')).toBeVisible()
  await expect(copy).toBeFocused()
  await fits(page)
  await page.keyboard.press('Enter')
  await expect(page.getByText('Copied to clipboard')).toBeVisible()
  await expect(copy).toBeFocused()
  await expect(page.getByText('Could not copy to the clipboard')).toHaveCount(0)
})

test('motion · hover, unchanging disabled state and reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await open(page, 'lang=en')
  const apply = button(page, 'Apply')
  const disabled = button(page, 'Undo')
  const color = (el: typeof apply) => el.evaluate(node => getComputedStyle(node).backgroundColor)
  const idleColor = await color(apply)
  const disabledColor = await color(disabled)
  await expect(apply).toHaveCSS('transition-duration', '0.15s')
  await apply.hover()
  await expect.poll(() => color(apply)).not.toBe(idleColor)
  await disabled.hover()
  await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished)))
  expect(await color(disabled)).toBe(disabledColor)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await apply.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThan(0.001)
  await button(page, 'Remove').click()
  expect(await page.getByRole('dialog').evaluate(el => parseFloat(getComputedStyle(el).animationDuration))).toBeLessThan(0.001)
})

test.describe('touch emulation', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  test('picker · touch uses a visible action with a real target', async ({ page }) => {
    await open(page, 'view=picker&lang=en&scale=1.4')
    const trigger = button(page, 'Actions for Summer')
    const bounds = await trigger.boundingBox()
    expect(Math.min(bounds!.width, bounds!.height)).toBeGreaterThanOrEqual(43.98)
    await expect(trigger).toHaveCSS('opacity', '1')
    await trigger.tap()
    await expect(page.getByRole('menu')).toBeInViewport({ ratio: 1 })
    await page.getByRole('menuitem', { name: 'Delete project' }).tap()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Summer')
    await expect(button(page, 'Delete permanently')).toBeDisabled()
    await button(page, 'Cancel').tap()
    await expect(trigger).toBeFocused()
    await expect(page.getByRole('option')).toHaveCount(3)
  })
  test('touch controls have room and retain their state', async ({ page }) => {
    await open(page, 'lang=en&view=general')
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    const smallest = await page.locator('button').evaluateAll(nodes =>
      Math.min(...nodes.map(el => Math.min(el.getBoundingClientRect().height, el.getBoundingClientRect().width))))
    expect(smallest).toBeGreaterThanOrEqual(43.98)
    await button(page, '140%').tap()
    await button(page, 'Reset layout').tap()
    await button(page, 'Undo').tap()
    await expect(button(page, '140%')).toHaveAttribute('aria-pressed', 'true')
    await fits(page)
  })
})

for (const [width, height, scale] of [[800, 720, 1], [390, 310, 1.4]]) {
  test('Tab focus contrast · sidebar ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    await open(page, 'view=sidebar&lang=en&scale=' + scale)
    const count = await page.getByRole('navigation').getByRole('button').count()
    expect(count).toBeGreaterThan(1)
    expect(await measureFocus(page, info)).toHaveLength(count)
  })
}

test('Tab focus contrast · frame and native disclosure', async ({ page }, info) => {
  await page.setViewportSize({ width: 800, height: 720 })
  await open(page, 'view=frame&lang=en')
  expect(await page.locator('footer').evaluate(node => (node as HTMLElement).offsetHeight)).toBe(28)
  const steps = await measureFocus(page, info)
  expect(steps.map(step => step.inset)).toEqual([false, false, true])
})

test('dashboard and status bar use the same issue labels and counts (#40)', async ({ page }) => {
  for (const [lang, attention, pending] of [
    ['zh-TW', '需要注意', '待處理'],
    ['en', 'Needs attention', 'Pending']
  ]) {
    for (const [width, height, scale, state] of [
      [1400, 900, 1, 'mixed'], [800, 720, 1, 'mixed'], [800, 720, 1.4, 'extra'],
      [533, 400, 1.4, 'mixed'], [400, 300, 1, 'mixed'],
      [390, 844, 1.4, 'mixed'], [390, 844, 1.4, 'empty']
    ] as const) {
      await page.setViewportSize({ width, height })
      await open(page, 'view=issues&lang=' + lang + '&scale=' + scale + '&' + state)
      await expect(page.getByTestId('status-bar-recording')).toHaveAttribute('data-recording', 'off')
      const bar = page.getByTestId('status-bar')
      if (width >= 800 && scale === 1) expect(await bar.evaluate(el => (el as HTMLElement).offsetHeight)).toBe(28)
      const clipped = await bar.getByRole('button').evaluateAll(buttons => buttons.filter(button => {
        const rect = button.getBoundingClientRect()
        return rect.left < 0 || rect.right > innerWidth + 1 || rect.width < 1 || rect.height < 1 ||
          rect.top < 0 || rect.bottom > innerHeight + 1
      }).map(button => button.getAttribute('data-testid')))
      expect(clipped, lang + ' at ' + width).toEqual([])
      for (const [tier, text] of [['attention', attention], ['pending', pending]]) {
        const group = page.getByTestId('dashboard-issues-' + tier)
        const counter = page.getByTestId('status-bar-' + tier)
        if (state === 'empty') {
          await expect(group).toHaveCount(0)
          await expect(counter).toHaveCount(0)
          continue
        }
        const count = tier === 'pending' && state === 'extra' ? 2 : 1
        const label = text + ' ' + count
        await expect(group.locator('[data-tier]')).toHaveCount(count)
        await expect(group.locator('> :first-child')).toHaveText(label)
        await expect(counter).toHaveText(label)
        await expect(counter).toHaveAccessibleName(label)
        await expect(counter).toBeInViewport({ ratio: 1 })
      }
    }
  }
})

// ---- TEMPORARY CI DIAGNOSTICS (diag/picker-macos-ci, never merge) ----
async function instrument(page: Page) {
  await page.addInitScript(() => {
    const w = window as any
    const log: string[] = w.__log = []
    const t0 = performance.now()
    const at = () => String(Math.round(performance.now() - t0)).padStart(5)
    w.__mark = (s: string) => log.push(`${at()} ${s}`)
    const desc = (el: Element) => `${el.getAttribute('role') ?? el.tagName}:${el.getAttribute('aria-label') ?? el.getAttribute('aria-posinset') ?? ''}`
    let lastFrame = 0
    const frame = (t: number) => {
      if (lastFrame && t - lastFrame > 40) log.push(`${at()} frame-gap ${Math.round(t - lastFrame)}`)
      lastFrame = t
      const el = document.querySelector('[role=listbox]') as HTMLElement | null
      if (el && w.__trackMenu) {
        const s = `ft top=${el.scrollTop.toFixed(2)} rows=${Array.from(el.querySelectorAll<HTMLElement>('[role=option]'), o => o.offsetHeight + '@' + o.offsetTop).join(',')} focus=${document.activeElement && desc(document.activeElement)}`
        if (w.__lastM !== s) { w.__lastM = s; log.push(`${at()} ${s}`) }
      }
      if (el && w.__track) {
        const sizes = Array.from(el.querySelectorAll<HTMLElement>('[role=option]'), o => o.offsetHeight)
        const s = `list top=${el.scrollTop.toFixed(2)} sh=${el.scrollHeight} ch=${el.clientHeight} gap=${(el.scrollHeight - el.clientHeight - el.scrollTop).toFixed(2)} rows=${[...new Set(sizes)].join('/')} n=${sizes.length} badges=${document.querySelectorAll('[data-testid=project-scope-badge]').length}`
        if (w.__lastList !== s) { w.__lastList = s; log.push(`${at()} ${s}`) }
      }
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
    addEventListener('scroll', e => { const el = e.target as HTMLElement; log.push(`${at()} scroll ${el.getAttribute?.('role') ?? 'doc'} ${el.scrollTop?.toFixed?.(2)}`) }, true)
    addEventListener('resize', () => log.push(`${at()} resize ${innerWidth}x${innerHeight}`))
    const lb = () => document.querySelector('[role=listbox]') as HTMLElement | null
    const st = () => lb()?.scrollTop?.toFixed(2)
    const siv = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element, arg?: any) { const b = st(); siv.call(this, arg); log.push(`${at()} scrollIntoView ${desc(this)} ${JSON.stringify(arg)} ${b}->${st()}`) }
    const foc = HTMLElement.prototype.focus
    HTMLElement.prototype.focus = function (this: HTMLElement, arg?: any) { const b = st(); foc.call(this, arg); log.push(`${at()} focus() ${desc(this)} ${JSON.stringify(arg ?? null)} ${b}->${st()}`) }
    const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get: d.get, set(this: Element, v: number) { const b = d.get!.call(this); d.set!.call(this, v); if ((this as HTMLElement).getAttribute?.('role') === 'listbox') log.push(`${at()} set scrollTop ${v} ${b}->${d.get!.call(this)}`) } })
    addEventListener('keydown', e => log.push(`${at()} keydown ${e.key} on ${(e.target as HTMLElement).getAttribute?.('aria-label') ?? (e.target as HTMLElement).textContent?.slice(0, 20)}`), true)
    addEventListener('focusin', e => log.push(`${at()} focusin ${(e.target as HTMLElement).getAttribute('role') ?? (e.target as HTMLElement).tagName} ${(e.target as HTMLElement).getAttribute('aria-label') ?? (e.target as HTMLElement).textContent?.slice(0, 20)}`), true)
    new MutationObserver(() => {
      const m = !!document.querySelector('[role=menu]')
      if (w.__m !== m) { w.__m = m; log.push(`${at()} menu ${m}`) }
      const b = document.querySelectorAll('[data-testid=project-scope-badge]').length
      if (w.__b !== b) { w.__b = b; log.push(`${at()} badges ${b}`) }
    }).observe(document, { subtree: true, childList: true })
  })
}
const dump = async (page: Page, title: string) => console.log(`--- ${title}\n` + (await page.evaluate(() => (window as any).__log as string[])).join('\n'))

for (let i = 0; i < 2; i++) test(`DIAG restore ${i}`, async ({ page }) => {
  await instrument(page)
  await open(page, 'view=picker&many&scale=1.4')
  console.log('env', JSON.stringify(await page.evaluate(() => ({ dpr: devicePixelRatio, zoom: getComputedStyle(document.body).zoom, ua: navigator.userAgent, w: innerWidth, h: innerHeight, cores: navigator.hardwareConcurrency }))))
  const list = page.getByRole('listbox')
  const last = button(page, '春季排版 200')
  await expect(button(page, '春季排版 1')).toBeVisible()
  await expect.poll(() => list.evaluate(el => {
    el.scrollTop = el.scrollHeight
    const row = el.querySelector('[aria-posinset="200"]')
    return !!row && row.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1
  })).toBe(true)
  await page.evaluate(() => { (window as any).__track = true; (window as any).__mark('before click') })
  await last.click()
  await page.evaluate(() => (window as any).__mark('opened'))
  await button(page, 'Back').click()
  await page.evaluate(() => (window as any).__mark('back clicked'))
  await expect(last).toBeFocused()
  await page.waitForTimeout(1200)
  const gap = await list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
  await dump(page, `restore ${i} gap=${gap.toFixed(2)}`)
  expect(gap).toBeLessThanOrEqual(1)
})

for (let i = 0; i < 40; i++) test(`DIAG menu ${i}`, async ({ page }) => {
  await instrument(page)
  await page.setViewportSize({ width: 390, height: 500 })
  await open(page, `view=picker&fail&lang=en&scale=1.4`)
  await page.evaluate(() => { (window as any).__trackMenu = true })
  await page.getByRole('alert').getByRole('button').click()
  const search = page.getByRole('searchbox')
  await expect(search).toBeFocused()
  await search.fill('xyz')
  await expect(page.getByRole('option')).toHaveCount(0)
  await page.getByTestId('project-search-clear').click()
  await expect(search).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('ArrowDown')
  const name = button(page, 'Summer')
  await expect(name).toBeFocused()
  await page.keyboard.press('F2')
  const edit = page.getByRole('textbox')
  await edit.fill('夏季')
  await edit.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  await expect(edit).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(name).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(600)
  const open_ = await page.getByRole('menu').count()
  await dump(page, `menu ${i} open=${open_}`)
  expect(open_).toBe(1)
})
