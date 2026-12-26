import { test as base, type ElectronApplication, type Page } from '@playwright/test'
import { launchWithTempHome, mainWindowSize, openTestProject, resetSharedApp, type RedLogBridge } from './helpers'

// One RedLog per Playwright worker, shared by every spec file that imports
// `test` from here. A cold start is most of what an e2e test costs, and most
// specs only need a project of their own, not an app of their own.
//
// Each test starts from `resetProject`: the open project is closed, the window
// zoom and size and the renderer's localStorage are put back, and a new
// project is created and opened. Nothing is added to RedLog for it: it uses the
// same project bridge an operator's renderer has, against an app the harness
// launched with REDLOG_E2E=1, so there is no reset channel a release build
// could expose.
//
// What it does not reset, and so what keeps a spec on its own launch
// (launchWithTempHome) instead:
// - cold start, restart or crash recovery: the launch is what is tested;
// - IPC fault injection (`ipcMain.removeHandler`), patched `dialog` or other
//   main-process objects;
// - global settings under ~/.redlog (hook config, HUD prefs, installed agents
//   and plugins), the managed HTTP proxy, a paused recording;
// - anything written into the home before the app starts.
//
// A failed test ends its worker, and the next test gets a fresh app, so a
// failure cannot leave state behind for the test after it.

export interface SharedApp {
  app: ElectronApplication
  page: Page
  tmpHome: string
  /** The main window's size at launch, restored by every reset. */
  initialSize: [number, number]
}

export const test = base.extend<object, { sharedApp: SharedApp }>({
  sharedApp: [async ({}, use) => {
    const launched = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
    const initialSize = await mainWindowSize(launched.app)
    try {
      await use({ ...launched, initialSize })
    } finally {
      await launched.app.close()
    }
  }, { scope: 'worker', timeout: 60_000 }]
})

export { expect } from '@playwright/test'

/** Close whatever project is open, put the window and the renderer's storage
 *  back, then create and open a new project. `locale` is set before the open,
 *  whose reload makes the renderer read it. */
export async function resetProject(
  shared: SharedApp,
  name: string,
  opts: { locale?: 'en' | 'zh-TW'; initial?: Record<string, unknown> } = {}
): Promise<{ id: string; name: string }> {
  const { app, page, initialSize } = shared
  await page.evaluate(async () => {
    const redlog = (window as unknown as { redlog: { project: Pick<RedLogBridge['project'], 'active'> & { close: () => Promise<unknown> } } }).redlog
    if (await redlog.project.active()) await redlog.project.close()
  })
  await resetSharedApp(app, page, initialSize, opts.locale ?? 'en')
  return openTestProject(page, name, opts.initial)
}
