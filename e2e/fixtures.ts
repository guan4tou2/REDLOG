import { test as base, type ElectronApplication, type Page } from '@playwright/test'
import { launchWithTempHome, mainWindowSize, openTestProject, resetSharedApp } from './helpers'

// One RedLog per Playwright worker, shared by every spec file that imports
// `test` from here. A cold start is most of what an e2e test costs, and most
// specs only need a project of their own, not an app of their own.
//
// A test that names `app`, `page` or `tmpHome` gets the shared app after
// `resetShared`; a `beforeAll` takes `sharedApp` and calls `resetShared`
// itself, and its `afterAll` calls it again. `resetShared` puts back what one test can leave for the next:
// - the open project is closed, and the capture browser and the managed HTTP
//   proxy are stopped;
// - a paused recording is resumed;
// - an official AI integration a test installed is removed;
// - the window's zoom and size, the renderer's localStorage (locale back to
//   en), and the page itself, which is reloaded to the project picker.
// It uses only the bridge calls the renderer already has, against an app the
// harness launched with REDLOG_E2E=1: nothing is added to RedLog, so there is
// no reset channel a release build could expose.
//
// What it cannot put back, and so what keeps a spec on its own launch
// (launchWithTempHome):
// - cold start, restart or crash recovery: the launch is what is tested;
// - IPC fault injection (`redlogOverrideIpc`, e2e/helpers.ts IpcOverride) or a patched `dialog`:
//   Electron gives no handle on the handler that was replaced;
// - files written into the home before the app starts, or global files under
//   ~/.redlog or ~/.claude a test edits behind the app's back;
// - a spec that counts the projects on the picker: earlier tests' projects
//   are still listed;
// - real OS focus (REDLOG_E2E_SHOW=1), a HUD launch, or a custom environment.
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

interface Bridge {
  project: { active: () => Promise<unknown>; close: () => Promise<unknown> }
  browser: { status: () => Promise<{ running: boolean }>; stop: () => Promise<unknown> }
  httpCapture: { status: () => Promise<{ state: string }>; stop: () => Promise<unknown> }
  recording: { get: () => Promise<boolean>; toggle: () => Promise<boolean> }
  plugins: {
    officialAgents: () => Promise<Array<{ agentKind: string; state: string }>>
    uninstallOfficialAgent: (kind: string) => Promise<{ ok: boolean; error?: string }>
  }
}

/** Put the shared app back to a just-launched state (see the list above). */
export async function resetShared(shared: SharedApp): Promise<void> {
  const { app, page, initialSize } = shared
  const left = await page.evaluate(async () => {
    const r = (window as unknown as { redlog: Bridge }).redlog
    if (await r.project.active()) await r.project.close()
    if ((await r.browser.status()).running) await r.browser.stop()
    if (!['stopped', 'unavailable', 'failed'].includes((await r.httpCapture.status()).state)) await r.httpCapture.stop()
    if (!(await r.recording.get())) await r.recording.toggle()
    const failed: string[] = []
    for (const agent of await r.plugins.officialAgents()) {
      if (agent.state === 'not-installed') continue
      const out = await r.plugins.uninstallOfficialAgent(agent.agentKind)
      if (!out.ok) failed.push(`${agent.agentKind}: ${out.error ?? 'refused'}`)
    }
    return { recording: await r.recording.get(), failed }
  })
  if (!left.recording || left.failed.length) throw new Error(`resetShared could not reset the app: ${JSON.stringify(left)}`)
  await resetSharedApp(app, page, initialSize, 'en')
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
}

export const test = base.extend<{ app: ElectronApplication; page: Page; tmpHome: string }, { sharedApp: SharedApp }>({
  sharedApp: [async ({}, use) => {
    const launched = await launchWithTempHome(process.env.REDLOG_PACKAGED_APP)
    const initialSize = await mainWindowSize(launched.app)
    try {
      await use({ ...launched, initialSize })
    } finally {
      await launched.app.close()
    }
  }, { scope: 'worker', timeout: 60_000 }],
  // Test-scoped: a test that names one of these starts from a reset app, and
  // the app is reset again after it. The second reset matters because specs
  // on their own launch run between these in the same worker: a proxy left
  // running here would hold the capture port their app wants.
  // `page` replaces Playwright's own browser page, which these specs never use.
  app: async ({ sharedApp }, use) => {
    await resetShared(sharedApp)
    await use(sharedApp.app)
    await resetShared(sharedApp)
  },
  page: async ({ sharedApp, app }, use) => { void app; await use(sharedApp.page) },
  tmpHome: async ({ sharedApp, app }, use) => { void app; await use(sharedApp.tmpHome) }
})

export { expect } from '@playwright/test'

/** `resetShared`, then a new project opened. `locale` is set before the open,
 *  whose reload makes the renderer read it. */
export async function resetProject(
  shared: SharedApp,
  name: string,
  opts: { locale?: 'en' | 'zh-TW'; initial?: Record<string, unknown> } = {}
): Promise<{ id: string; name: string }> {
  await resetShared(shared)
  if (opts.locale && opts.locale !== 'en') await shared.page.evaluate((l) => localStorage.setItem('redlog-locale', l), opts.locale)
  return openTestProject(shared.page, name, opts.initial)
}
