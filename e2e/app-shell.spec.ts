import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { measureFocus } from '../visual/focus'
import { launchWithTempHome, mainWindowSize, resetSharedApp, openTestProject, openView, openSettingsPage, closeSettings, resizeMainWindow, type RedLogBridge } from './helpers'

// The app's frame and first-hour flows: the project picker, workspace
// navigation, chrome, status bar, rename and scope entry. One Electron launch
// for the file; each describe keeps its old spec's name, resets window
// size/zoom/localStorage and opens (or leaves) a project as its own journey
// needs.
//
// project-flow is first on purpose: it asserts the project list holds exactly
// the one project it creates, which is only true before anything else runs.

let app: ElectronApplication
let page: Page
let tmpHome: string
let initialSize: [number, number]

const resetShared = (): Promise<void> => resetSharedApp(app, page, initialSize)

test.beforeAll(async () => {
  test.setTimeout(60_000)
  // Shown (REDLOG_E2E_SHOW=1): on a Mac in quiet mode a never-shown window stalls this spec's keyboard shortcuts, which need OS focus (CI run 51894019574). e2e/README.md lists the specs that do this.
  const launched = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP, { show: '1' })
  app = launched.app
  page = launched.page
  tmpHome = launched.tmpHome
  initialSize = await mainWindowSize(app)
})

test.afterAll(async () => { if (app) await app.close() })

// Serial: test 1 opens a project, tests 2 & 3 exercise it. This describe must
// stay first in the file — it asserts the project list holds exactly the one it
// created, and it starts from the picker of a home with no projects.
test.describe.serial('project-flow: project flow', () => {
  test.beforeAll(async () => {
    await resetShared()
    await page.reload()
  })

  test('repeated Enter creates only one project and opens the Feed on its Day-0 cards', async () => {
    // Fresh HOME → no projects yet, so ProjectPicker owns the window.
    await expect(page).toHaveTitle(/RedLog/)
    await expect(page.locator('[data-testid="project-picker"]')).toBeVisible()

    await page.getByRole('button', { name: 'Create new project' }).click()
    const name = page.getByPlaceholder('e.g. Client-Pentest-Q3')
    await name.fill('e2e-flow')
    // Deliver key repeats before IPC can answer. This exercises the real
    // picker and project store, rather than creating a project through API.
    await name.evaluate(el => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const viewRoot = page.locator('[data-testid="view-root"]')
    // UI v2 §11: an empty project opens on the Feed, which shows the Day-0 cards.
    await expect(viewRoot).toHaveAttribute('data-view', 'search')
    await expect(page.getByTestId('day0-feed')).toBeVisible()
    // The rest of this block works the Feed's list: put the setup off.
    await page.getByTestId('first-run-later').click()
    await expect(page.getByTestId('day0-feed')).toHaveCount(0)
    const projects = await page.evaluate(() => window.redlog.project.list())
    expect(projects).toHaveLength(1)
    expect(projects[0]).toMatchObject({ name: 'e2e-flow', id: expect.any(String) })

    await page.screenshot({ path: test.info().outputPath('project-opened.png') })
  })

  test('the number shortcuts keep their meaning, and ⌘, ⌘9 and the drawer chord work', async () => {
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    const viewRoot = page.locator('[data-testid="view-root"]')

    // UI-V2-REDESIGN-SPEC §12.2: each number still reaches what it did.
    // Settings (⌘9 and ⌘,) is a sheet over the view on screen (§3.3f): the
    // view stays, and Escape closes the sheet (§12.3).
    const sheet = page.getByTestId('settings-sheet')
    for (const [key, expected] of [
      ['2', 'search'],
      ['3', 'timeline'],
      ['4', 'http_history'],
      ['5', 'targets'],
      ['6', 'evidence'],
      ['9', 'evidence'],
      ['2', 'search'],
      [',', 'search']
    ] as const) {
      await page.keyboard.press(`${mod}+${key}`)
      await expect(viewRoot).toHaveAttribute('data-view', expected, { timeout: 2_000 })
      if (key === '9' || key === ',') {
        await expect(sheet).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(sheet).toHaveCount(0)
      }
    }
    // ⌘1 opens the recording status, where the overview was.
    await page.keyboard.press(`${mod}+1`)
    await expect(page.getByTestId('recording-popover')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('recording-popover')).toHaveCount(0)
    // ⌘7 and ⌃` open and close the terminal drawer over the page on screen.
    await page.keyboard.press(`${mod}+7`)
    await expect(page.getByTestId('terminal-drawer')).toBeVisible()
    await expect(viewRoot).toHaveAttribute('data-view', 'search')
    await page.getByTestId('terminal-drawer-close').click()
    await page.keyboard.press('Control+Backquote')
    await expect(page.getByTestId('terminal-drawer')).toBeVisible()
    await page.getByTestId('terminal-drawer-close').click()
    await expect(page.getByTestId('terminal-drawer')).toHaveCount(0)
  })

  test('`m` opens the marker form on the Feed, but not from the search field or the terminal (spec §13.6)', async () => {
    await openView(page, 'search')
    const form = page.getByTestId('mark-line')
    await page.locator('body').click({ position: { x: 5, y: 300 } })
    await page.keyboard.press('m')
    await expect(form).toBeVisible()
    // The letter goes nowhere: the form opens empty.
    await expect(form.getByRole('textbox').first()).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)

    const search = page.getByTestId('search-input')
    await search.click()
    await page.keyboard.type('m')
    await expect(search).toHaveValue('m')
    await expect(form).toHaveCount(0)
    await search.fill('')

    await page.keyboard.press('Control+Backquote')
    await expect(page.getByTestId('terminal-drawer')).toBeVisible()
    const term = page.locator('.xterm-helper-textarea').first()
    await term.focus()
    await page.keyboard.press('m')
    await expect(form).toHaveCount(0)
    await page.getByTestId('terminal-drawer-close').click()
  })

  test('the `m` form writes a cleanup to-do as a chained marker with category cleanup (spec §13.7)', async () => {
    await openView(page, 'search')
    await page.locator('body').click({ position: { x: 5, y: 300 } })
    await page.keyboard.press('m')
    const form = page.getByTestId('mark-line')
    await expect(form.getByRole('radio', { name: 'Mark', exact: true })).toHaveAttribute('aria-checked', 'true')
    await form.getByRole('radio', { name: 'Cleanup to-do', exact: true }).click()
    await form.getByRole('textbox').first().fill('Delete /var/www/html/shell.php')
    await form.getByRole('textbox').first().press('Enter')
    await expect(form).toHaveCount(0)
    const row = await page.evaluate(async () => (await window.redlog.events.query({ limit: 50 })).find((e) => e.agentType === 'marker' && e.data.title === 'Delete /var/www/html/shell.php'))
    expect(row?.data).toMatchObject({ category: 'cleanup' })
    expect(row?.data.subtype).toBeUndefined()
    // The next opening starts on a plain mark again.
    await page.keyboard.press('m')
    await expect(form.getByRole('radio', { name: 'Mark', exact: true })).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
  })

  test('chain.verify() is ok on a fresh project', async () => {
    // A freshly opened project has only system events (api_started,
    // session_start, …) appended by the main process. Those are hashed into
    // the chain the same way user events are, so full verify should pass.
    const result = await page.evaluate(async () => {
      const bridge = (window as unknown as { redlog: RedLogBridge }).redlog
      return await bridge.chain.verify()
    })
    expect(result.ok, JSON.stringify(result)).toBe(true)
    // verifyChainFull returns `brokenAtEventId: null` when the walk is clean;
    // treat undefined and null as the same "no break" signal so we don't
    // depend on that internal choice.
    expect(result.brokenAtEventId ?? null).toBeNull()
  })
})

test.describe.serial('view-reachability', () => {
  test.beforeAll(async () => {
    await resetShared()
    await openTestProject(page, 'reachability')
  })

  const viewRoot = (): ReturnType<Page['locator']> => page.locator('[data-testid="view-root"]')

  // #558: every view has to be reachable by someone who is looking at the screen,
  // not by someone who has read the documentation.
  //
  // The suite already navigated to each view, but `openView()` in helpers falls
  // back to the command palette when it cannot find a control — and that fallback
  // is exactly what hid the gap: `timeline` and `transcript` had no entrance on
  // any screen for months, and every navigation test still passed because the
  // helper went around the UI to prove the view worked.
  //
  // So this spec never touches the palette. It asserts, per view, that a visible
  // control exists and that pressing it lands there. A view that can only be
  // reached by typing its name is not reachable.
  test('the top row gives way when the OS buttons\' room grows without a resize (caption-controls on Linux CI)', async () => {
    // CI's caption-controls failed intermittently at 800x600 and zoom 0.9:
    // Settings drawn under the window buttons with the inset already right.
    // The inset (--wco-inset-right) is published a frame or two after a
    // resize. It changes only the right group's padding, which a content-box
    // ResizeObserver does not see, so the row kept its step. Emulated here
    // with the inset alone, on any OS.
    try {
      await resizeMainWindow(app, 800, 600)
      await page.evaluate(() => document.body.style.setProperty('--app-zoom', '0.9'))
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
      const clear = () => page.getByTestId('titlebar').evaluate((bar) => {
        const group = bar.lastElementChild as HTMLElement
        const r = group.getBoundingClientRect()
        const scale = group.offsetWidth > 0 ? r.width / group.offsetWidth : 1
        const contentRight = r.right - (parseFloat(getComputedStyle(group).paddingRight) || 0) * scale
        const last = group.lastElementChild!.getBoundingClientRect().right
        return last <= contentRight + 1 && bar.scrollWidth <= bar.clientWidth + 1
      })
      await expect.poll(clear).toBe(true)
      await page.evaluate(() => {
        const style = document.createElement('style')
        style.id = 'wco-late'
        style.textContent = ':root { --wco-inset-right: 180px !important }'
        document.head.appendChild(style)
      })
      await expect.poll(clear, { timeout: 2_000 }).toBe(true)
    } finally {
      await page.evaluate(() => { document.getElementById('wco-late')?.remove(); document.body.style.removeProperty('--app-zoom') })
      await resizeMainWindow(app, ...initialSize)
    }
  })

  test('the three views, Targets\' pages, the overview and the terminal each have a visible control', async () => {
    // UI v2 PR 3a: HTTP and Evidence are All targets' two tabs in the Targets view.
    const control = (view: string): ReturnType<Page['locator']> => view === 'http_history'
      ? page.locator('#targets-detail-tab-http:visible')
      : view === 'evidence' ? page.locator('#targets-detail-tab-facts:visible')
        : page.locator(`[data-view-btn="${view}"]:visible`).first()
    for (const view of ['search', 'timeline', 'targets', 'http_history', 'evidence']) {
      const button = control(view)
      await expect(button, `${view} has no control on screen`).toBeVisible()
      await button.click()
      await expect(viewRoot()).toHaveAttribute('data-view', view)
    }
    // The overview and the terminal are in the recording status popover.
    await page.getByTestId('recording-status').click()
    await page.getByTestId('recording-popover').locator('[data-view-btn="dashboard"]').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'dashboard')
    await page.getByTestId('recording-status').click()
    await page.getByTestId('recording-popover-terminal').click()
    await expect(page.getByTestId('terminal-drawer')).toBeVisible()
    await page.getByTestId('terminal-drawer-close').click()
  })

  test('the timeline is reachable from the activity workspace, not only the palette', async () => {
    await page.locator('nav [data-view-btn="search"]').first().click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'search')
    const entry = page.getByTestId('workspace-open-timeline')
    await expect(entry, 'the timeline has no in-page entrance').toBeVisible()
    await entry.click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'timeline')
  })

  test('the activity page names itself, offers source kinds, and the status bar names the time zone', async () => {
    await page.locator('nav [data-view-btn="search"]').first().click()
    await expect(page.getByTestId('activity-title')).toHaveText('Activity')
    // 2026-11-18: the zone left the page header for the status bar (wide only).
    await expect(page.getByTestId('statusbar-zone')).toHaveText(/^(UTC|local \(UTC[+-]\d)/)
    await expect(page.getByTestId('activity-source').getByRole('button')).toHaveText(['All', 'Commands', 'Browser', 'AI', 'Markers', 'Other'])
    await expect(page.getByTestId('activity-source').locator('[aria-pressed="true"]')).toHaveText('All')
    // The collapsed "more filters" entrance is the existing shared FilterBar.
    await expect(page.getByRole('button', { name: /Filters?/ }).first()).toHaveAttribute('aria-expanded', 'false')
  })

  test('the timeline is its own view on ⌘3, and entering it directly offers no way back', async () => {
    await openView(page, 'dashboard')
    const row = page.locator('nav [data-view-btn="timeline"]').first()
    await expect(row).toHaveAttribute('title', /Timeline (⌘|Ctrl\+)3/)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+3' : 'Control+3')
    await expect(viewRoot()).toHaveAttribute('data-view', 'timeline')
    await expect(row).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('timeline-return')).toHaveCount(0)
    // Activity is no longer the timeline's owner: its row is not the current one.
    await expect(page.locator('nav [data-view-btn="search"]').first()).not.toHaveAttribute('aria-current', 'page')
    await page.keyboard.press('Control+Backquote')
    await expect(page.getByTestId('terminal-drawer')).toBeVisible()
    await expect(viewRoot()).toHaveAttribute('data-view', 'timeline')
    await page.keyboard.press('Control+Backquote')
    await expect(page.getByTestId('terminal-drawer')).toHaveCount(0)
  })

  test('Targets is one master-detail view: the rules strip, two fixed rows, and the old ids as its places', async () => {
    await page.locator('nav [data-view-btn="targets"]').first().click()
    const view = page.getByTestId('targets-view')
    await expect(view).toBeVisible()
    // A fresh project declares no rules: said so, never shown as in scope.
    await expect(page.getByTestId('scope-context')).toContainText('Scope is not set')
    // Fixed rows first (UI v2 §10.1); with no rules the observations have no count, never 0.
    await expect(page.getByTestId('targets-row-all')).toHaveText('All targets (global view)')
    await expect(page.getByTestId('targets-observations-count')).toHaveText('—')
    await page.getByTestId('targets-row-observations').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'scope')
    await expect(view).toHaveAttribute('data-row', 'observations')
    await page.getByTestId('targets-row-all').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'targets')
    await expect(view).toHaveAttribute('data-row', 'all')
    await page.locator('#targets-detail-tab-facts').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'evidence')
    await expect(page.getByTestId('evidence-header')).toBeVisible()
    // The sheet opens over the place on screen (the facts place, evidence) and moves no view.
    await page.getByTestId('targets-scope-settings').click()
    await expect(page.getByTestId('settings-content')).toHaveAttribute('data-page', 'scope')
    await expect(viewRoot()).toHaveAttribute('data-view', 'evidence')
    await closeSettings(page)
  })

  test('the context row draws no Targets tabs at 1440 × 900, and the views whole, with no scrollbar over them, at 800 × 500', async () => {
    try {
      for (const [w, h] of [[1440, 900], [800, 500]] as const) {
        await resizeMainWindow(app, w, h)
        await openView(page, 'targets')
        // UI v2 PR 3a: the Targets pages are places in its view, not context-row
        // tabs; the context row carries the views only when the shell is compact.
        if (w === 1440) { await expect(page.getByTestId('context-row').getByTestId('context-tabs')).toHaveCount(0); continue }
        // The three views, wherever the shell puts them at this size (the top
        // bar, or the context row when compact), are whole and unscrolled.
        const box = page.locator('[data-testid="view-nav"]:visible')
        await expect(box).toHaveCount(1)
        const geo = await box.evaluate((el) => {
          const row = (el.closest('[data-testid="context-row"]') ?? el.parentElement) as HTMLElement
          const r = row.getBoundingClientRect()
          const tabs = [...el.querySelectorAll('[data-view-btn]')].map((tab) => tab.getBoundingClientRect())
          return {
            sh: el.scrollHeight, ch: el.clientHeight, sw: el.scrollWidth, cw: el.clientWidth,
            rowSh: row.scrollHeight, rowCh: row.clientHeight, rowSw: row.scrollWidth, rowCw: row.clientWidth,
            tabs: tabs.length,
            clipped: tabs.filter((t) => t.top < r.top - 0.5 || t.bottom > r.bottom + 0.5 || t.left < r.left - 0.5 || t.right > r.right + 0.5).length
          }
        })
        const at = `${w}×${h}`
        expect(geo.tabs, at).toBe(3)
        expect(geo.sh, at).toBeLessThanOrEqual(geo.ch)
        expect(geo.sw, at).toBeLessThanOrEqual(geo.cw)
        expect(geo.rowSh, at).toBeLessThanOrEqual(geo.rowCh)
        expect(geo.rowSw, at).toBeLessThanOrEqual(geo.rowCw)
        expect(geo.clipped, at).toBe(0)
      }
    } finally {
      await resizeMainWindow(app, ...initialSize)
    }
  })

  test('at 800 × 500 and 200% zoom the IP and recording status stay whole while the context row scrolls', async () => {
    const win = await app.browserWindow(page)
    try {
      await resizeMainWindow(app, 800, 500)
      await win.evaluate((w) => w.webContents.setZoomFactor(2))
      for (const view of ['targets', 'search'] as const) {
        await openView(page, view)
        const status = page.getByTestId('context-row-status')
        await expect(status, view).toBeVisible()
        const geo = await status.evaluate((el) => {
          const r = el.getBoundingClientRect()
          const wrap = el.parentElement!.getBoundingClientRect()
          // Not inside the row's scroll box, and nothing cuts it.
          const scrolled = !!el.closest('[data-testid="context-row"]')
          const kids = [...el.querySelectorAll('[data-testid="titlebar-ip"], [data-testid="recording-status"]')].map((k) => k.getBoundingClientRect())
          return { scrolled, kids: kids.length, inside: kids.every((k) => k.top >= wrap.top - 0.5 && k.bottom <= wrap.bottom + 0.5 && k.right <= innerWidth + 0.5 && k.left >= -0.5), h: r.height }
        })
        expect(geo, view).toMatchObject({ scrolled: false, kids: 2, inside: true })
      }
      // #346 review kept the Feed's reading controls out of the context row's
      // scroll box at this size, because they were cut there. #360 puts the
      // Feed's whole header in that row, the only way the list keeps three
      // whole rows at 800 x 500 and 200%; the row now scrolls the control
      // that takes the focus whole into view (lib/rowScroll), which is what
      // the cut was about. So the contract is: in the row, and whole when focused.
      const io = page.getByTestId('context-row').locator('#reading-tab-io')
      await expect(io, 'the presentation toggle is in the context row').toHaveCount(1)
      await io.focus()
      const whole = await io.evaluate((el) => {
        const row = el.closest<HTMLElement>('[data-testid="context-row"]')!
        const b = row.getBoundingClientRect()
        const z = b.width / (row.offsetWidth || b.width || 1)
        const r = el.getBoundingClientRect()
        return r.left >= b.left - 0.5 && r.right <= b.left + row.clientWidth * z + 0.5
      })
      expect(whole, 'the focused presentation toggle is whole inside the row').toBe(true)
    } finally {
      await win.evaluate((w) => w.webContents.setZoomFactor(1))
      await resizeMainWindow(app, ...initialSize)
    }
  })

  test('evidence shares a heading and counted tabs, and each page opens with its own controls', async () => {
    await openView(page, 'evidence')
    await expect(viewRoot()).toHaveAttribute('data-view', 'evidence')
    const header = page.getByTestId('evidence-header')
    // Verification first (three standing rows), then the count line and the export block.
    await expect(page.getByTestId('evidence-standing')).toBeVisible()
    await expect(page.getByTestId('evidence-count-files')).toBeVisible()
    await expect(page.getByTestId('evidence-count-marks')).toBeVisible()
    await expect(page.getByTestId('evidence-count-screens')).toBeVisible()
    await expect(page.getByTestId('evidence-export-button')).toBeVisible()
    await page.locator('[data-view-btn="screenshots"][role="tab"]').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'screenshots')
    await expect(page.getByTestId('evidence-standing')).toHaveCount(0)
    await expect(header.getByRole('heading', { level: 1 })).toHaveText('Evidence')
    // Screenshots are counted over the project; loot has no second number.
    await expect(page.getByTestId('tab-count-screenshots')).toBeVisible()
    await expect(header.getByRole('tab')).toHaveCount(3)
    await expect(page.getByTestId('tab-count-loot')).toHaveCount(0)
    await page.locator('[data-view-btn="loot"][role="tab"]').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'loot')
    await expect(header).toBeVisible()
    await expect(page.getByTestId('loot-disclaimer')).toContainText('does not mean a credential is valid')
    await page.locator('[data-view-btn="screenshots"][role="tab"]').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'screenshots')
    // The overview is a tab too: the way back is in the same row (#138 S3).
    // The page's own tab, not the context row's Evidence tab (UI v2 §28.2).
    await header.locator('[data-view-btn="evidence"][role="tab"]').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'evidence')
    await expect(header.getByRole('tab', { selected: true })).toHaveAttribute('data-view-btn', 'evidence')
    await expect(page.getByTestId('evidence-standing')).toBeVisible()
  })

  test('the terminal opens on its tab strip, with no page header or status row, and the tab carries the pane\'s state', async () => {
    await openView(page, 'terminal')
    await expect(page.getByTestId('terminal-tabs')).toBeVisible()
    await expect(page.getByTestId('terminal-header')).toHaveCount(0)
    await expect(page.getByTestId('terminal-session-meta')).toHaveCount(0)
    await expect(page.getByTestId('terminal-tab-state').first()).toBeVisible()
    await page.getByTestId('terminal-drawer-close').click()
  })

  test('the dashboard names itself, keeps shortcuts folded, and shows relay nodes only as a read of its own', async () => {
    // A project with nothing recorded opens the first-run page; one event takes
    // it past that, which is the dashboard this checks.
    const base = `http://127.0.0.1:${readFileSync(join(tmpHome, '.redlog', 'api-port'), 'utf8').trim()}`
    const token = readFileSync(join(tmpHome, '.redlog', 'api-token'), 'utf8').trim()
    const seeded = await fetch(`${base}/api/events/seed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ agent_type: 'shell', data: { subtype: 'command_start', command: 'id' } })
    })
    expect(seeded.ok).toBe(true)
    await page.reload()
    await page.waitForSelector('[data-testid="view-root"][data-view="dashboard"]')
    const header = page.getByTestId('dashboard-header')
    await expect(header.getByRole('heading', { level: 1 })).toHaveText('Dashboard')
    const shortcuts = page.getByTestId('dashboard-shortcuts')
    await expect(shortcuts).not.toHaveAttribute('open', '')
    await shortcuts.locator('summary').click()
    await expect(shortcuts).toHaveAttribute('open', '')
    await expect(page.getByTestId('ip-status-card')).toBeVisible()
    await expect(page.getByTestId('ip-status-card')).not.toContainText('→')
    // Layout blocks from the Stitch draft: the record summary's breakdown and the project summary's scope row.
    await expect(page.getByTestId('dashboard-freshness-note')).toHaveCount(0)
    // The age cell is where freshness is stated now. It is empty until its source
    // has reported, and an empty cell has no box, so this asserts it is there.
    await expect(page.getByTestId('capture-core-commands-age')).toHaveCount(1)
    await expect(page.getByTestId('dashboard-record-total')).toBeVisible()
    // The chain breakdown is the Evidence page's (#136); the dashboard lists markers.
    await expect(page.getByTestId('dashboard-recent-markers')).toBeVisible()
    await expect(page.getByTestId('dashboard-scope-state')).toHaveText('Not set')
    await page.getByTestId('dashboard-open-activity').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'search')
  })

  test('dashboard keyboard focus stays visible at 800 × 720 (#110)', async ({}, info) => {
    test.setTimeout(60_000)
    // The preceding dashboard check left the populated project on Activity.
    await openView(page, 'dashboard')
    await resizeMainWindow(app, 800, 720)
    try {
      await expect(page.getByTestId('dashboard-shortcuts')).toBeVisible()
      // The top row has given way for the new width before any ring is read.
      await expect.poll(() => page.getByTestId('titlebar').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      const steps = await measureFocus(page, info)
      expect(steps.some(step => step.name === 'recording-status')).toBe(true)
      expect(steps.some(step => step.name === 'settings')).toBe(true)
      expect(steps.some(step => step.name === 'SUMMARY')).toBe(true)
      expect(steps.some(step => step.name === 'status-bar-scope')).toBe(true)
    } finally {
      await resizeMainWindow(app, ...initialSize)
    }
  })

  test('the transcript is reached through the Activity input/output tab', async () => {
    await page.locator('nav [data-view-btn="search"]').first().click()
    await page.locator('#reading-tab-io').click()
    await expect(viewRoot()).toHaveAttribute('data-view', 'search')
    await expect(page.locator('#reading-tab-io')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#reading-panel-io')).toBeVisible()
  })

})

// The "native desktop feel" work (PR #17) made the app's chrome behave like a
// desktop app rather than a web page: dragging across the sidebar, the status
// bar or the tab strip no longer paints everything blue, while content an
// operator needs to copy stays selectable.
//
// It shipped with the rule written down and never checked in a running app —
// the session that built it ended blocked on being able to launch one. This
// spec is the objective half of what that session listed as outstanding: the
// selection boundary is a computed style, so it can be measured rather than
// squinted at. (Native OS context menus, the other two items, are outside
// what Playwright can see and still need a human on each platform.)
//
// It also guards a boundary that moved afterwards. The export control (§10)
// now lives in the title bar, which is both `select-none` chrome and a
// `-webkit-app-region: drag` surface — and a button inside a drag region is
// decoration, because the OS takes the mousedown to move the window.


/** Resolved `user-select` for the first element matching a selector. */
async function userSelect(sel: string): Promise<string | null> {
  return page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el) return null
    return getComputedStyle(el).userSelect || getComputedStyle(el).webkitUserSelect
  }, sel)
}

async function appRegion(sel: string): Promise<string | null> {
  return page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el) return null
    return getComputedStyle(el).getPropertyValue('-webkit-app-region').trim()
  }, sel)
}

test.describe('chrome-selection', () => {
  test.beforeAll(async () => {
    await resetShared()
    await openTestProject(page, 'chrome-selection')
  })

  test.describe('chrome is not selectable, content is', () => {
    test('dragging across the view tabs does not select their labels', async () => {
      expect(await userSelect('[data-view-btn="search"]')).toBe('none')
    })

    test('the title bar does not select', async () => {
      // It is a drag surface. Text that highlights while you are moving the
      // window is the single most obvious "this is a web page" tell.
      const region = await appRegion('[data-testid="titlebar"]')
      expect(region).toBe('drag')
      expect(await userSelect('[data-testid="titlebar"]')).toBe('none')
    })

    test('the version string stays copyable, wherever it lives', async () => {
      // It used to sit in the title bar, where staying selectable was a
      // deliberate exception to the chrome rule. It moved to Settings ▸ About:
      // read once, pressed never, and it was taking a slot on the strip that
      // holds the evidence verbs. The guarantee did not move with it — a bug
      // report still starts with somebody copying this — so it is asserted
      // where the version now is.
      await openView(page, 'settings')
      await openSettingsPage(page, 'about')
      const version = page.locator('p').filter({ hasText: /^\s*RedLog v\d/ })
      await expect(version, 'no version on the About page').toBeVisible()
      await expect(version).toHaveCSS('user-select', 'text')
      // Leave the app where this test found it: the cases below are about the
      // chrome, and they should not inherit a settings view from this one.
      await openView(page, 'dashboard')
    })

    test('the export control is reachable, not decoration behind a drag region', async () => {
      // §10 put one export control in the title bar. Inside a drag region the
      // OS takes the mousedown to move the window and the click never lands —
      // the button would look right and do nothing.
      // The control opens the export dialog (c130476c); it was a menu before.
      const btn = page.getByTestId('titlebar-export')
      await expect(btn).toBeVisible()

      // `-webkit-app-region` does not inherit — its initial value is `none`, and
      // the drag surface is resolved by hit-testing the region boxes, not by
      // reading the computed style of the element under the cursor. So the
      // question is which region the button sits inside, which means walking up.
      const region = await btn.evaluate((el) => {
        for (let n: HTMLElement | null = el as HTMLElement; n; n = n.parentElement) {
          const v = getComputedStyle(n).getPropertyValue('-webkit-app-region').trim()
          if (v === 'drag' || v === 'no-drag') return v
        }
        return 'none'
      })
      expect(region).toBe('no-drag')

      await btn.click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    })

    test('timeline content selects', async () => {
      await openView(page, 'timeline')
      expect(await userSelect('[data-testid="view-root"]')).toBe('text')
    })

    test('overlays outside the view root select too', async () => {
      // Toasts routinely carry the error message going into a report, and
      // confirm dialogs carry the exact path or session name. They render
      // outside the view root, so they needed the exception spelled out; the
      // failure mode is silent, because a dialog you cannot select looks
      // completely normal until you try.
      const containers = await page.evaluate(() =>
        [...document.querySelectorAll('.select-text')].length
      )
      expect(containers, 'no select-text opt-outs found at all').toBeGreaterThan(0)
    })
  })
})

test.describe('shared-frame', () => {
  test.beforeEach(async () => { await resetShared() })

  // Spec 069 US5 (shared frame): the title bar, sidebar and status bar are the
  // frame every page sits in. Their sizes are pinned here, in CSS px (offset*,
  // not getBoundingClientRect — the body renders at zoom 0.9, CLAUDE.md).
  //
  //   title bar   44  UI v2's main row (§28.1); there is no sidebar
  //   status bar  28  the prototype's h-7; was 32. Its controls keep WCAG 2.5.8's
  //                   24px floor, so 28 is the smallest the bar can be.
  test('shared frame keeps its sizes and the status bar controls keep a 24px target', async () => {
    test.setTimeout(60_000)
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await openTestProject(page, 'Frame')
    const m = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="status-bar"]') as HTMLElement
      const title = document.querySelector('[data-testid="titlebar"]') as HTMLElement
      return {
        title: title.offsetHeight,
        status: bar.offsetHeight,
        smallestControl: Math.min(...[...bar.querySelectorAll('button')].filter((b) => b.offsetWidth > 0).map((b) => b.offsetHeight))
      }
    })
    expect(m.title, 'title bar').toBe(44)
    expect(m.status, 'status bar').toBe(28)
    expect(m.smallestControl, 'smallest status-bar control').toBeGreaterThanOrEqual(24)
    expect(m.smallestControl, 'and it fits inside the bar').toBeLessThanOrEqual(m.status)
  })

})

// Preload bridge slice for the recording endpoints. Full surface lives in
// src/renderer/src/env.d.ts — only the fields the tests actually call need
// names here.
interface RecordingBridge {
  get: () => Promise<boolean>
  toggle: () => Promise<boolean>
}

test.describe.serial('recording-flow: recording pause / resume', () => {
  test.beforeAll(async () => {
    await resetShared()
    // App.tsx's ⌘. shortcut early-returns when no project is active; open
    // one so the shortcut path fires.
    await openTestProject(page, 'e2e-recording')
  })

  test('recording.get is true on a fresh project', async () => {
    const initial = await page.evaluate(async () => {
      const api = (window as unknown as { redlog: { recording: RecordingBridge } }).redlog.recording
      return api.get()
    })
    expect(initial).toBe(true)

    // Status bar reflects the same state. The attribute is the recording
    // state and stays 'on' — but the LABEL is not "REC" here, and that is the
    // point of the test's own premise: on a fresh project nothing has been
    // captured yet, and the status bar now says so rather than claiming to be
    // recording something.
    //
    //   !recording                         → PAUSED
    //   recording && no event ever         → "Waiting for events…"
    //   recording && capture flowing       → REC
    //
    // "REC" on an engagement that has captured nothing is exactly the
    // reassuring lie the capture-health work exists to remove, so the
    // assertion follows the product rather than the other way round.
    const rec = page.locator('[data-testid="status-bar-recording"]')
    await expect(rec).toHaveAttribute('data-recording', 'on', { timeout: 2_000 })
    await expect(rec).toContainText('Waiting for events')
  })

  test('recording.toggle flips state and the status bar', async () => {
    const next = await page.evaluate(async () => {
      const api = (window as unknown as { redlog: { recording: RecordingBridge } }).redlog.recording
      return api.toggle()
    })
    expect(next).toBe(false)

    // recording.get must agree with toggle's return value.
    const confirmed = await page.evaluate(async () => {
      const api = (window as unknown as { redlog: { recording: RecordingBridge } }).redlog.recording
      return api.get()
    })
    expect(confirmed).toBe(false)

    // StatusBar subscribes to recording.onChange in its useEffect, so the
    // data-recording attribute + label flip on the next tick. No sleep —
    // let toHaveAttribute poll.
    const rec = page.locator('[data-testid="status-bar-recording"]')
    await expect(rec).toHaveAttribute('data-recording', 'off', { timeout: 2_000 })
    await expect(rec).toContainText('PAUSED')
  })

  test('⌘. (Ctrl+. on non-mac) flips recording back on', async () => {
    // App.tsx wires cmd+. to window.redlog.recording.toggle(). We're paused
    // from the previous test, so this press should flip to true.
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.press(`${mod}+.`)

    const rec = page.locator('[data-testid="status-bar-recording"]')
    await expect(rec).toHaveAttribute('data-recording', 'on', { timeout: 2_000 })
    // Same project, still nothing captured — so "Waiting for events…", not
    // "REC". What this test is about is the attribute flipping back to 'on';
    // see the first test for why the label reads the way it does.
    await expect(rec).toContainText('Waiting for events')

    // Double-check via IPC in case the DOM update raced somehow.
    const finalState = await page.evaluate(async () => {
      const api = (window as unknown as { redlog: { recording: RecordingBridge } }).redlog.recording
      return api.get()
    })
    expect(finalState).toBe(true)
  })
})

test.describe('http-verification-entry', () => {
  test.beforeEach(async () => { await resetShared() })

  test('HTTP settings exposes the real verification flow by keyboard at narrow width', async () => {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()
    await openTestProject(page, 'HTTP entry')
    await openView(page, 'settings')
    await openSettingsPage(page, 'browser')
    await resizeMainWindow(app, 900, 700)
    const entry = page.getByRole('button', { name: 'Verify HTTPS capture', exact: true })
    await expect(entry).toBeVisible()
    await entry.focus()
    await page.keyboard.press('Enter')
    await expect(entry).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('#http-verification-panel section')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('http-verification-entry.png') })
    await entry.click()
    await expect(page.locator('#http-verification-panel')).toHaveCount(0)
  })

})

test.describe('project-rename', () => {
  test.beforeEach(async () => { await resetShared() })

  // Wiring of `project:rename` / `project:active` (R1b-4). ProjectRuntime's own
  // rules are unit-tested; what only the real app can show is that the rename
  // IPC handler tells the runtime. The title bar flips on a renderer event the
  // moment Settings commits, so it proves nothing about main — a reload does: it
  // re-reads `project.active()`, with the same project still open.
  //
  // Not covered here: a rename that arrives through an open that has already
  // ended. The UI has no path to it — the field only exists while a project is
  // open, and the picker rename runs with none — so the refusal stays a unit
  // test (test/project-runtime.test.ts).
  test('renaming the open project reaches the runtime, keeps its identity, and ends with it', async () => {
    try {
      await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
      const project = await openTestProject(page, 'rename-before')
      const titleBar = page.getByTestId('titlebar-leave-project')
      await expect(titleBar).toContainText('rename-before')
      expect(await page.evaluate(() => window.redlog.project.active())).toMatchObject({ id: project.id, name: 'rename-before' })

      const marker = (title: string) => page.evaluate((t) => window.redlog.marker.create({ title: t, notes: '' }), title)
      const before = await marker('before rename')
      expect(before?.engagementId).toBe(project.id)

      // Rename the way a user does: the project's Name field in Settings, committed on blur.
      await openView(page, 'settings')
      await openSettingsPage(page, 'scope')
      const nameField = page.getByLabel('Name', { exact: true }).first()
      await expect(nameField).toHaveValue('rename-before')
      await nameField.fill('rename-after')
      await nameField.blur()

      // main answers at once: no reload, no reopen.
      await expect.poll(() => page.evaluate(() => window.redlog.project.active().then(p => p?.name))).toBe('rename-after')
      await expect(titleBar).toContainText('rename-after')
      expect(await page.evaluate(() => window.redlog.project.active())).toMatchObject({ id: project.id })

      // A fresh renderer reads the name from main; the project was never reopened.
      await page.reload()
      await page.waitForSelector('[data-testid="view-root"]', { timeout: 10_000 })
      await expect(page.getByTestId('titlebar-leave-project')).toContainText('rename-after')
      await expect(page.getByTestId('titlebar-leave-project')).not.toContainText('rename-before')

      // Same open, same identity: a row written after the rename carries the engagement of the one before.
      const after = await marker('after rename')
      expect(after?.engagementId).toBe(project.id)
      expect(after?.engagementId).toBe(before?.engagementId)
      const [stored] = await page.evaluate((id) => window.redlog.events.getById([id]), after!.id)
      expect(stored.engagementId).toBe(project.id)

      // Closing ends the open: nothing is active, and the picker lists the new name.
      await page.getByTestId('titlebar-leave-project').click()
      await page.getByTestId('project-menu-close').click()
      await page.getByRole('button', { name: 'Stop recording and leave', exact: true }).click()
      await expect(page.getByTestId('project-picker')).toBeVisible()
      expect(await page.evaluate(() => window.redlog.project.active())).toBeNull()
      await expect(page.getByText('rename-after', { exact: true })).toBeVisible()
      await expect(page.getByText('rename-before', { exact: true })).toHaveCount(0)
    } catch (e) {
      console.log(`[DBG] ${(e as Error).message.split('\n').slice(0, 5).join(' | ')}`)
      throw e
    }
  })

})

test.describe.serial('scope-entry: scope entry and project identity', () => {
  test.beforeAll(async () => {
    await resetShared()
    // Back to the picker: earlier describes left a project open.
    await page.evaluate(() => window.redlog.project.close())
    await page.reload()
  })
  test('takes excludes in Settings and keeps the engagement ID read-only', async () => {
    // Spec 037 put excludes on the create card, they came off it, and #588
    // put the targets back (excludes folded under "Advanced scope"). This test
    // creates by name only and sets the exclude in Settings, which still owns
    // every scope setting; test/project-create-scope.test.tsx covers the card.
    await page.getByRole('button', { name: 'Create new project' }).click()
    await page.getByPlaceholder('e.g. Client-Pentest-Q3').fill('Scope Lab')
    await page.getByRole('button', { name: 'Create project', exact: true }).click()
    await expect(page.locator('[data-testid="view-root"]')).toHaveAttribute('data-view', 'search')

    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.press(`${mod}+,`)
    await openSettingsPage(page, 'scope')
    // By its own placeholder: the page has three list fields and the labels
    // carry no `for`, so this is the one hook that names the exclude box
    // rather than the targets box above it.
    const excludeBox = page.getByPlaceholder('e.g. 10.0.0.1')
    await excludeBox.fill('127.0.0.1')
    // Commit with the button, not Enter. A validating list field takes a
    // paste, and the requirement splits it on newlines — so it is a textarea
    // where Enter stays a newline and ⌘/Ctrl+Enter or `+` commits.
    await excludeBox.locator('..').getByRole('button', { name: 'Add' }).click()

    const readConfig = (): Promise<{ engagement: { id: string }; scope: { excludeTargets: string[] } }> =>
      page.evaluate(() =>
        (window as unknown as { redlog: { config: { get: () => Promise<{ engagement: { id: string }; scope: { excludeTargets: string[] } }> } } }).redlog.config.get()
      )
    // Settings autosaves on a debounce, so the assertion polls rather than
    // reading once and racing it.
    await expect.poll(async () => (await readConfig()).scope.excludeTargets).toEqual(['127.0.0.1'])
    const config = await readConfig()

    // Already in Settings from the excludes above; move to the page that
    // shows the engagement identity — Scope since 0f79e841, where the project's
    // own settings now live. By its stable id, not its visible text: that
    // label has been reworded once already.
    await expect(page.getByTestId('settings-sheet')).toBeVisible()
    await expect(page.getByTestId('settings-content')).toHaveAttribute('data-page', 'scope')
    const id = page.getByLabel('ID', { exact: true }).first()
    await expect(id).toHaveValue(config.engagement.id)
    await expect(id).toHaveAttribute('readonly', '')

    const savedId = await page.evaluate(async () => {
      const api = (window as unknown as { redlog: { config: { get: () => Promise<any>; save: (config: any) => Promise<boolean> } } }).redlog.config
      const current = await api.get()
      current.engagement.id = 'attempted-rewrite'
      await api.save(current)
      return (await api.get()).engagement.id as string
    })
    expect(savedId).toBe(config.engagement.id)
  })
})

test.describe('uiux-convergence (terminal font shortcuts)', () => {
  test.beforeEach(async () => { await resetShared() })

  test('terminal font shortcuts keep search input and Electron zoom independent', async () => {
    await page.evaluate(() => window.redlog.project.create('terminal-font-focus', { network: { offline: true } }))
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'en'))
    await page.reload()
    await openView(page, 'terminal')
    const terminal = page.locator('.xterm-helper-textarea').first()
    await expect(terminal).toBeAttached()
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    const window = await app.browserWindow(page)
    const zoom = await window.evaluate(w => w.webContents.getZoomFactor())
    await page.evaluate(() => localStorage.setItem('redlog-terminal-fontsize', '13'))
    await terminal.focus()
    await page.keyboard.press(`${mod}+=`)
    await expect.poll(() => page.evaluate(() => Number(localStorage.getItem('redlog-terminal-fontsize')))).toBe(14)
    // Find is a shortcut, not a button on the strip.
    await page.keyboard.press(`${mod}+f`)
    await page.getByPlaceholder('Search terminal buffer… Enter = next, Shift+Enter = previous', { exact: true }).focus()
    await page.keyboard.press(`${mod}+-`)
    expect(await page.evaluate(() => Number(localStorage.getItem('redlog-terminal-fontsize')))).toBe(14)
    expect(await window.evaluate(w => w.webContents.getZoomFactor())).toBe(zoom)
    await terminal.focus()
    await page.keyboard.press(`${mod}+0`)
    await expect.poll(() => page.evaluate(() => Number(localStorage.getItem('redlog-terminal-fontsize')))).toBe(13)
  })

})
