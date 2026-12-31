import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { workerPorts } from './ports'
import { TRACE_ACTIVE_ENV, traceDirFor } from './trace-paths'

// Loose typing for the preload bridge — the full surface is declared in the
// renderer source (src/renderer/src/env.d.ts) but that isn't imported here.
// Only the fields we actually call from tests need to be nameable.
export interface RedLogBridge {
  project: {
    active: () => Promise<{ id: string; name: string } | null>
    create: (name: string, initial?: Record<string, unknown>) => Promise<{ id: string; name: string }>
    open: (id: string) => Promise<{ id: string; name: string } | null>
    list: () => Promise<Array<{ id: string; name: string; lastOpened: number }>>
  }
  chain: {
    verify: () => Promise<{ ok: boolean; brokenAtEventId?: string }>
  }
}

export const REPO_ROOT = join(__dirname, '..')
export const MAIN_ENTRY = join(REPO_ROOT, 'out', 'main', 'index.js')

/**
 * For a spec that drives the real mitmdump: skip where none is installed —
 * except in a run that says it must be there (CI's e2e job sets
 * `REDLOG_E2E_REQUIRE_MITMDUMP=1`), where a missing mitmdump fails instead.
 *
 * A skip is a green result that checked nothing. These specs skipped on every
 * CI run for as long as the job did not install mitmproxy, and nothing said so.
 */
export function requireMitmdump(): void {
  const found = spawnSync('mitmdump', ['--version'], { timeout: 10_000 }).status === 0
  if (process.env.REDLOG_E2E_REQUIRE_MITMDUMP === '1') {
    expect(found, 'REDLOG_E2E_REQUIRE_MITMDUMP=1, but `mitmdump --version` failed').toBe(true)
  }
  test.skip(!found, 'Requires installed mitmdump for real source acceptance')
}

/**
 * A fresh, isolated fake home for one Electron launch.
 *
 * Windows: `mkdtemp` hands back a bare directory, and Electron dies during
 * startup — no stderr, exit `0xC0000005` — when `%USERPROFILE%\AppData\Roaming`
 * does not exist, because Chromium resolves the roaming-appdata path before
 * any RedLog code runs. Every spec that pointed `USERPROFILE` at a bare temp
 * dir therefore failed to launch on Windows, which is why the whole e2e suite
 * was unrunnable there. Creating that one directory is the whole fix.
 */
export function makeTempHome(prefix = 'redlog-e2e-'): string {
  const home = mkdtempSync(join(tmpdir(), prefix))
  if (process.platform === 'win32') {
    mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
  }
  // The worker's own API port (e2e/ports.ts), not the shared 6660. The app
  // still falls back to a free port when this one is taken, and writes the
  // port it bound to `~/.redlog/api-port`, which is what specs read.
  mkdirSync(join(home, '.redlog'), { recursive: true, mode: 0o700 })
  writeFileSync(join(home, '.redlog', 'api-prefs.json'), JSON.stringify({ port: workerPorts().api }), { mode: 0o600 })
  return home
}

interface ProxyConfigBridge {
  config: {
    get: () => Promise<{ httpCapture: { port: number }; browser: { proxy: string } } & Record<string, unknown>>
    save: (config: unknown) => Promise<unknown>
  }
  httpCapture: { start: () => Promise<unknown> }
}

/**
 * Move the open project's managed HTTP proxy to this worker's port
 * (e2e/ports.ts), so two workers never start mitmdump on the same one. The
 * capture browser's proxy follows when it pointed at the old port, as Settings
 * does. Call it before the proxy starts, or before the capture browser
 * launches; returns the port.
 */
export async function useWorkerProxyPort(page: Page): Promise<number> {
  const port = workerPorts().proxy
  await page.evaluate(async (port) => {
    const r = (window as unknown as { redlog: ProxyConfigBridge }).redlog
    const config = await r.config.get()
    const old = `http://127.0.0.1:${config.httpCapture.port}`
    const proxy = config.browser.proxy === old ? `http://127.0.0.1:${port}` : config.browser.proxy
    await r.config.save({ ...config, httpCapture: { ...config.httpCapture, port }, browser: { ...config.browser, proxy } })
  }, port)
  return port
}

/** Start the open project's managed HTTP proxy on this worker's port. */
export async function startManagedProxy(page: Page): Promise<unknown> {
  await useWorkerProxyPort(page)
  return page.evaluate(() => (window as unknown as { redlog: ProxyConfigBridge }).redlog.httpCapture.start())
}

let traceCount = 0

/**
 * Record a Playwright trace (DOM snapshots and screenshots) of one Electron
 * launch, written when the app is closed, plus a screenshot of every window
 * it still has open. e2e/trace-reporter.ts deletes them when the spec file
 * passed. `REDLOG_E2E_TRACE=0` turns it off, and so does a run whose
 * `--reporter` replaces the configured ones (the install smokes).
 *
 * Here and not in playwright.config.ts: `use.trace` and `use.screenshot`
 * reach only the contexts Playwright's own fixtures open (see e2e/trace-paths.ts).
 * A spec that never closes its app leaves no trace.
 */
export async function traceElectronApp(app: ElectronApplication): Promise<void> {
  // Only with the trace reporter, which deletes the traces of passing files.
  if (process.env.REDLOG_E2E_TRACE === '0' || process.env[TRACE_ACTIVE_ENV] !== '1') return
  let dir: string
  let title: string
  let worker: number
  try {
    const info = test.info()
    dir = traceDirFor(info.file)
    title = info.titlePath.slice(1).join(' > ') || basename(info.file)
    worker = info.workerIndex
  } catch {
    return // launched outside a test or hook: nothing to name it after
  }
  // The worker in the name: a retry runs on a new worker whose count starts
  // again at 1, and must not overwrite the failed attempt's trace.
  const n = `w${worker}-${++traceCount}`
  const tracing = app.context().tracing
  await tracing.start({ screenshots: true, snapshots: true, title })
  const close = app.close.bind(app)
  let stopped = false
  app.close = async () => {
    if (!stopped) {
      stopped = true
      mkdirSync(dir, { recursive: true })
      // capturePage in the main process, not page.screenshot: under a zoom
      // factor page.screenshot returns only the top-left part of the window.
      const pngs = await Promise.race([
        app.evaluate(async ({ BrowserWindow }) => Promise.all(BrowserWindow.getAllWindows()
          .filter((w) => !w.isDestroyed())
          .map(async (w) => (await w.webContents.capturePage()).toPNG().toString('base64')))).catch(() => [] as string[]),
        new Promise<string[]>((r) => setTimeout(() => r([]), 5_000)),
      ])
      pngs.forEach((png, i) => writeFileSync(join(dir, `${n}-window-${i + 1}.png`), Buffer.from(png, 'base64')))
      // Bounded: an app left broken by a failed assertion must not spend the
      // teardown budget on its trace (CLAUDE.md, "A bare Test timeout").
      await Promise.race([
        tracing.stop({ path: join(dir, `${n}-trace.zip`) }).catch(() => undefined),
        new Promise((r) => setTimeout(r, 10_000)),
      ])
    }
    return close()
  }
}

/**
 * Launch the built Electron app with HOME pointed at a fresh temp dir so the
 * test never touches the operator's real `~/.redlog/`. Also asserts the build
 * artifact exists so the failure message is actionable.
 */
export async function launchWithTempHome(executablePath?: string, { showHud = false, show, home, onLaunch }: {
  showHud?: boolean
  /** REDLOG_E2E_SHOW for this launch: '1' shows and focuses windows as for an
   *  operator, 'inactive' shows them without focus. Default: no window shown. */
  show?: '1' | 'inactive'
  home?: string
  /** Called right after the process exists, before the first window — the place to attach stdout/stderr listeners that must see startup output. */
  onLaunch?: (app: ElectronApplication) => void
} = {}): Promise<{
  app: ElectronApplication
  page: Page
  tmpHome: string
}> {
  if (!executablePath && !existsSync(MAIN_ENTRY)) {
    throw new Error(
      `Electron build output not found at ${MAIN_ENTRY}. ` +
        `Run "npm run build" before "npm run e2e".`
    )
  }
  const tmpHome = home ?? makeTempHome()
  const app = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: executablePath ? [] : [MAIN_ENTRY],
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      CLAUDE_CONFIG_DIR: join(tmpHome, '.claude'),
      CODEX_HOME: join(tmpHome, '.codex'),
      // Enables dev-only IPC endpoints used by E2E specs. The main process
      // refuses those endpoints when this flag is unset.
      REDLOG_E2E: '1',
      REDLOG_E2E_HIDE_HUD: showHud ? '0' : '1',
      // #275: windows stay off the screen under the harness unless asked for.
      // A spec that shows the HUD is about what is on the screen; `show`
      // (or REDLOG_E2E_SHOW in the environment) is for one that needs focus.
      ...(show ? { REDLOG_E2E_SHOW: show } : showHud ? { REDLOG_E2E_SHOW: '1' } : {})
    }
  })
  onLaunch?.(app)
  await traceElectronApp(app)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page, tmpHome }
}

/**
 * Create and open a fresh RedLog project via the preload bridge, then wait
 * for the Feed to mount. Returns the new project's id + name.
 */
export async function openTestProject(
  page: Page,
  name = 'e2e-test',
  /** Config the project is created with, e.g. a scope. A project has none by
   *  default, and with no scope nothing is judged against one. */
  initial?: Record<string, unknown>,
  /** UI v2 §11: an empty project's Feed shows the Day-0 screen, and the
   *  project opens on the Feed. Most specs are about something else, so the
   *  setup starts skipped (as an operator pressing 略過設定) and the Feed
   *  shows its list. `day0: true` keeps it. */
  { day0 = false }: { day0?: boolean } = {}
): Promise<{ id: string; name: string }> {
  const project = await page.evaluate(async ([n, cfg, keepDay0]) => {
    const created = await (window as unknown as { redlog: RedLogBridge }).redlog.project.create(n, cfg)
    if (!keepDay0) localStorage.setItem(`redlog-day0:${created.id}`, '1|0')
    await (window as unknown as { redlog: RedLogBridge }).redlog.project.open(created.id)
    return { id: created.id, name: created.name }
  }, [name, initial, day0] as const)
  // App.tsx only reads project.active() once on mount; a reload lets that
  // effect see the now-active project and swap ProjectPicker out for the
  // main shell without needing to click through the picker UI.
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForSelector('[data-testid="view-root"][data-view="search"]', { timeout: 10_000 })
  return project
}

/**
 * Switch to a sidebar view and wait for it to actually mount.
 *
 * Every caller used to do `page.click('button:has-text("Timeline")')` with a
 * `.catch(() => {})`, which hid two problems at once. `:has-text()` is a
 * case-insensitive *substring* match, so with a project named
 * `timeline-geometry` open, that selector also matched the title bar's
 * close-project button (`◀ timeline-geometry`) — and clicking that closed the
 * project. The swallow then turned "we are on the project picker" into a
 * failure four tests later, reported as a missing DOM node.
 *
 * So: click the stable hook, and assert the view arrived rather than hoping.
 */
export async function openView(page: Page, view: string): Promise<void> {
  // UI v2 (docs/UIUX-STANDARD.md §28): the three views and Settings are on the
  // top bar, Targets' pages on its context row; everything else (the overview,
  // the terminal drawer, the tabs inside a page) is a ⌘K palette entry, opened
  // from the omnibar so a focused text field cannot swallow the chord.
  // Settings is a sheet over the view (UI v2 spec §3.3f). It covers the top
  // bar, so it is closed before any other view is opened.
  const sheet = page.getByTestId('settings-sheet')
  if (view === 'settings') {
    if (await sheet.isVisible()) return
  } else if (await sheet.isVisible()) {
    await closeSettings(page)
  }
  const direct = page.locator(`[data-view-btn="${view}"]:visible`).first()
  if (view !== 'terminal' && await direct.count()) await direct.click()
  else {
    await page.getByTestId('omnibar').click()
    await page.locator(`[data-command-id="nav:${view}"]`).click()
  }
  if (view === 'terminal') {
    await page.getByTestId('terminal-drawer').waitFor({ state: 'visible', timeout: 10_000 })
    return
  }
  if (view === 'settings') {
    await page.getByTestId('settings-content').waitFor({ state: 'visible', timeout: 10_000 })
    return
  }
  await page.waitForSelector(`[data-testid="view-root"][data-view="${view === 'transcript' ? 'search' : view}"]`, { timeout: 10_000 })
}

/** The Timeline opens in standard mode (Spec 069 FR-008). Specs that assert
 *  on the swim-lane track ask for it by name rather than relying on a default. */
export async function openSwimLanes(page: Page): Promise<void> {
  await openView(page, 'timeline')
  if (await timelineMode(page) !== 'lanes') await setTimelineMode(page, 'lanes')
  await page.getByTestId('timeline-lane-scroll').waitFor({ state: 'visible', timeout: 10_000 })
}

/** Opens the Timeline's 更多 menu, unless it is open already. The mode, 搜尋區間,
 *  重設全貌 and the shortcut list live there (2026-11-14). */
export async function openTimelineMore(page: Page): Promise<void> {
  const panel = page.getByTestId('timeline-more-panel')
  if (await panel.isVisible()) return
  await page.getByTestId('timeline-more-menu').click()
  await panel.waitFor({ state: 'visible', timeout: 10_000 })
}

/** Closes 更多 if it is open (Escape hands focus back to its button). */
export async function closeTimelineMore(page: Page): Promise<void> {
  if (await page.getByTestId('timeline-more-panel').isVisible()) await page.keyboard.press('Escape')
  await page.getByTestId('timeline-more-panel').waitFor({ state: 'detached', timeout: 10_000 })
}

/** The Timeline's reading, read from 更多 (which is left closed). */
export async function timelineMode(page: Page): Promise<'standard' | 'lanes'> {
  await page.getByTestId('timeline-more-menu').waitFor({ state: 'visible', timeout: 10_000 })
  await openTimelineMore(page)
  const lanes = await page.getByTestId('timeline-mode-lanes').getAttribute('aria-checked')
  await closeTimelineMore(page)
  return lanes === 'true' ? 'lanes' : 'standard'
}

/** Chooses a reading in 更多; choosing closes the menu. */
export async function setTimelineMode(page: Page, mode: 'standard' | 'lanes'): Promise<void> {
  await openTimelineMore(page)
  await page.getByTestId(`timeline-mode-${mode}`).click()
  await page.getByTestId('timeline-more-panel').waitFor({ state: 'detached', timeout: 10_000 })
}

/** Resets the zoom through 更多 when it is not already at 100%. */
export async function resetTimelineZoom(page: Page): Promise<void> {
  await openTimelineMore(page)
  const reset = page.getByTestId('timeline-zoom-reset')
  if (await reset.isEnabled()) await reset.click()
  else await closeTimelineMore(page)
}

/** Chooses one of the Feed's views from its View menu. */
export async function chooseFeedView(page: Page, view: 'activities' | 'events' | 'io'): Promise<void> {
  const button = page.getByTestId('feed-view')
  await button.click()
  await page.getByTestId(`feed-view-${view}`).click()
  await expect(button).toHaveAttribute('data-view-mode', view)
}

/** Waits for the Day-0 screen, and opens the line whose controls a spec uses.
 *  Each line's flow runs closed too; only its controls are hidden. */
export async function openCaptureProof(page: Page, row?: 'terminal' | 'browser' | 'environment'): Promise<void> {
  await expect(page.getByTestId('first-run-strip')).toBeVisible({ timeout: 15_000 })
  if (!row) return
  const line = page.getByTestId(`day0-row-${row}`)
  await expect(line).toBeVisible({ timeout: 15_000 })
  if (await line.getAttribute('aria-expanded') !== 'true') await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
}

/**
 * Open a Settings category.
 *
 * Settings moved from a row of eight top-level tabs to a left list of thirteen
 * categories (§10), and the specs that reached those tabs by visible text —
 * `/^data$/i`, `/^plugins$/i` — broke, because "Data" no longer exists as one
 * place: it split into retention, chain, sharing and appearance. Reach the
 * category by its stable id instead, the same way `openView` reaches a view.
 */
/** Closes the Settings sheet with its close control, and waits for it to go. */
export async function closeSettings(page: Page): Promise<void> {
  const sheet = page.getByTestId('settings-sheet')
  if (!(await sheet.isVisible())) return
  await page.getByTestId('settings-close').click()
  await expect(sheet).toBeHidden()
}

/** Opens one Settings group (UI v2 spec §3.3f): the rail's link at 960 layout
 *  pixels and wider, the section picker below that. Opens the sheet first if
 *  it is closed, and leaves a plugin's detail for the list. */
export async function openSettingsPage(page: Page, id: string): Promise<void> {
  if (!(await page.getByTestId('settings-sheet').isVisible())) await openView(page, 'settings')
  const content = page.getByTestId('settings-content')
  await expect(content).toBeVisible()
  const search = page.getByTestId('settings-search')
  if (await search.inputValue()) await search.fill('')
  const back = page.getByTestId('settings-back')
  if (await back.isVisible()) await back.click()
  const link = page.locator(`[data-testid="settings-rail"] [data-settings-page="${id}"]`)
  if (await link.isVisible()) await link.click()
  else await page.getByTestId('settings-section-select').selectOption(id)
  await expect(content).toHaveAttribute('data-page', id)
}

/**
 * Spec 066: official AI integrations are installed, updated and removed on the
 * Plugins page only. These walk that path and come back to the AI agent
 * capture page, where the per-project settings live.
 */
export async function installOfficialAgentOnPlugins(page: Page, kind: string): Promise<void> {
  await openSettingsPage(page, 'plugins')
  await page.getByTestId(`plugin-details-official-ai-${kind}`).click()
  await page.getByTestId(`plugin-install-official-ai-${kind}`).click()
  await expect(page.getByTestId(`plugin-uninstall-official-ai-${kind}`)).toBeVisible()
  await openSettingsPage(page, 'agents')
}

export async function removeOfficialAgentOnPlugins(page: Page, kind: string): Promise<void> {
  await openSettingsPage(page, 'plugins')
  await page.getByTestId(`plugin-details-official-ai-${kind}`).click()
  await page.getByTestId(`plugin-uninstall-official-ai-${kind}`).click()
  const removal = page.getByRole('dialog', { name: 'Remove capture integration' })
  await expect(removal).toBeVisible()
  await expect(removal).toContainText('Every project on this computer stops recording this source.')
  await expect(removal).toContainText('Records already captured are kept.')
  await removal.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByTestId(`plugin-install-official-ai-${kind}`)).toBeVisible()
  await openSettingsPage(page, 'agents')
}

/**
 * Resize the MAIN window.
 *
 * Not `getAllWindows()[0]`. Opening a project creates the HUD overlay as a
 * second BrowserWindow, and that array's order is not creation order — so
 * `[0]` is sometimes the overlay. Both halves of that go wrong at once and
 * neither says so:
 *
 *  - the main window never gets resized, so a spec that shrinks it to force
 *    overflow silently measures an unshrunk window and the height assertion
 *    fails on a precondition that was never established;
 *  - the overlay *does* get resized, to a frameless transparent window the
 *    size of the main one, sitting always-on-top at `screen-saver` level over
 *    whatever the operator is looking at.
 *
 * Pick the window by URL, the way `hud-overlay.spec.ts` already does.
 */
export async function resizeMainWindow(
  app: ElectronApplication,
  width: number,
  height: number
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }, size) => {
    const main = BrowserWindow.getAllWindows()
      .find((w) => !w.isDestroyed() && !w.webContents.getURL().includes('overlay'))
    if (!main) throw new Error('main window not found (only the overlay was open)')
    main.setSize(size.width, size.height)
  }, { width, height })
}

/** Check identity in the already-running app; never launch another window just
 * to inspect its build. The caller chooses where to navigate afterwards. */
export async function expectAppBuild(app: ElectronApplication, page: Page, expected?: string): Promise<void> {
  if (!expected) return
  const version = await app.evaluate(({app}) => app.getVersion())
  await openView(page,'settings')
  await openSettingsPage(page,'about')
  await expect(page.getByText(`RedLog v${version} (${expected})`,{exact:true})).toBeVisible()
}

/**
 * Write a PNG of the main window as it is drawn, taken by the main process with
 * `webContents.capturePage()`. Use it for every shot taken under a zoom factor
 * or in a short window. `page.screenshot` keeps the viewport Playwright measured
 * before `setZoomFactor`: at 200 % in an 800×500 window it returns the top-left
 * 400×250. capturePage takes the whole surface at any zoom and size.
 */
export async function captureWindow(app: ElectronApplication, path: string): Promise<void> {
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows()
      .find((w) => !w.isDestroyed() && !w.webContents.getURL().includes('overlay'))
    if (!main) throw new Error('main window not found (only the overlay was open)')
    return (await main.webContents.capturePage()).toPNG().toString('base64')
  })
  writeFileSync(path, Buffer.from(png, 'base64'))
}

/** The main window's size right after launch, for `resetSharedApp` to return to. */
export async function mainWindowSize(app: ElectronApplication): Promise<[number, number]> {
  return app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows()
      .find((w) => !w.isDestroyed() && !w.webContents.getURL().includes('overlay'))
    if (!main) throw new Error('main window not found (only the overlay was open)')
    return main.getSize() as [number, number]
  })
}

/**
 * Put a shared Electron instance back to a known state between the describes of
 * a file that launches once: zoom, window size and localStorage (zoom level,
 * selection, dividers, locale…). Project state is not touched — each describe
 * opens its own project with `openTestProject`.
 */
export async function resetSharedApp(
  app: ElectronApplication,
  page: Page,
  size: [number, number],
  locale = 'en'
): Promise<void> {
  const win = await app.browserWindow(page)
  await win.evaluate((w) => w.webContents.setZoomFactor(1))
  await resizeMainWindow(app, size[0], size[1])
  await page.evaluate((l) => { localStorage.clear(); localStorage.setItem('redlog-locale', l) }, locale)
}

/**
 * Pick one entry of the Source session picker (#561). The picker is a listbox
 * behind a trigger button, not a native <select>, so `selectOption` no longer
 * reaches it. `which` is an option index (0 is "All sessions") or text that
 * exactly one option contains (the raw session id is on the option's second line).
 */
export async function pickSourceSession(page: Page, which: number | string): Promise<void> {
  await page.locator('button[aria-haspopup="listbox"]').first().click()
  const options = page.getByRole('listbox').getByRole('option')
  if (typeof which === 'number') {
    await expect.poll(() => options.count()).toBeGreaterThan(which)
    await options.nth(which).click()
  } else {
    const target = options.filter({ hasText: which })
    await expect(target).toHaveCount(1)
    await target.click()
  }
  await expect(page.getByRole('listbox')).toHaveCount(0)
}

/**
 * Spec 077 FR-027: a row `deliver` cannot place is pending and an export leaves
 * it out until someone answers. Answers every pending group 交付, as an
 * operator would. It may be called while a plan is still resolving (right after
 * a format change, or after an answer): it waits for a plan to be shown before
 * it looks, and waits for the NEW plan after each answer. Test ids only, so the
 * same spec runs in en and zh-TW. Returns how many groups it answered.
 */
export async function answerPendingInDialog(page: Page): Promise<number> {
  const inclusion = page.getByTestId('export-inclusion')
  const toggle = page.getByTestId('export-unanswered')
  const number = page.getByTestId('export-inclusion-unanswered')
  let answered = 0
  for (let round = 0; round < 40; round++) {
    // The inclusion section is unmounted while a plan resolves.
    await expect(inclusion).toBeVisible({ timeout: 30_000 })
    if (!(await toggle.isVisible())) return answered
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
    const before = (await number.textContent())?.trim() ?? ''
    await page.getByTestId('export-question-deliver').first().click()
    answered++
    await expect(async () => {
      // Loading state between the two plans: not an answer to wait for.
      expect(await inclusion.isVisible()).toBe(true)
      const gone = !(await toggle.isVisible())
      const now = gone ? '' : ((await number.textContent({ timeout: 500 }).catch(() => null))?.trim() ?? before)
      expect(gone || now !== before).toBe(true)
    }).toPass({ timeout: 30_000 })
  }
  throw new Error(`answerPendingInDialog: still pending after ${answered} answers in 40 rounds`)
}

/** Opens the export dialog's details: the plan's facts and the attachment list. */
export async function openExportDetails(page: Page): Promise<void> {
  const toggle = page.getByTestId('export-details-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(page.getByTestId('export-details')).toBeVisible()
}

/**
 * The bridge form of the same step, for a spec that resolves and executes a
 * plan itself: answer every pending group 交付, then resolve again until
 * nothing is pending. The caller then resolves its own plan and executes it.
 * A group whose key is in `options.withhold` is answered 不交付 instead. The
 * reply names the keys answered each way.
 */
export async function answerPendingViaBridge(
  page: Page,
  request: Record<string, unknown>,
  options: { withhold?: string[] } = {}
): Promise<{ delivered: string[]; withheld: string[] }> {
  return await page.evaluate(async ({ req, withhold }) => {
    const api = (window as unknown as {
      redlog: {
        data: { resolveExportPlan: (r: unknown) => Promise<{ ok: true; plan: { id: string; counts: { unanswered: number }; questions: Array<{ key: string }> } } | { ok: false; error: string }> }
        delivery: { answer: (i: { planId: string; key: string; decision: 'deliver' | 'withhold' }) => Promise<{ ok: true } | { ok: false; error: string }> }
      }
    }).redlog
    const delivered: string[] = []
    const withheld: string[] = []
    for (let round = 0; round < 5; round++) {
      const resolved = await api.data.resolveExportPlan(req)
      if (!resolved.ok) throw new Error(`answerPendingViaBridge: resolve failed: ${resolved.error}`)
      if (resolved.plan.counts.unanswered === 0) return { delivered, withheld }
      for (const q of resolved.plan.questions) {
        const decision = withhold.includes(q.key) ? 'withhold' : 'deliver'
        const done = await api.delivery.answer({ planId: resolved.plan.id, key: q.key, decision })
        if (!done.ok) throw new Error(`answerPendingViaBridge: answer failed for ${q.key}: ${done.error}`)
        ;(decision === 'withhold' ? withheld : delivered).push(q.key)
      }
    }
    throw new Error('answerPendingViaBridge: still pending after 5 rounds')
  }, { req: request, withhold: options.withhold ?? [] })
}

/** What an e2e spec reaches inside `app.evaluate` to replace an invoke
 *  handler with a fixture. It goes through the IPC gate (src/main/index.ts
 *  installs it only under REDLOG_E2E); a removeHandler + handle on ipcMain
 *  itself is a gate bypass, and the audit stops the app. Use it as
 *  `(globalThis as unknown as IpcOverride).redlogOverrideIpc(channel, fn)`. */
export interface IpcOverride {
  redlogOverrideIpc(channel: string, listener: (...args: unknown[]) => unknown): void
}
