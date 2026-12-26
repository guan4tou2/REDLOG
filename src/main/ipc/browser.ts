import type { IpcMain } from 'electron'
import type { IpcContext } from './types'
import type { ProjectContext } from '../../core/project-runtime'
import { loadConfig, type RedLogConfig } from '../../core/config'
import { isProjectArchived } from '../../core/project-archive'
import { debugLog } from '../../core/debug-log'
import { insertEvent } from '../../core/db/events'
import { eventBus } from '../../core/event-bus'
import { invalidateHooksCache as invalidateHooksDetectCache } from '../../core/hooks-manager'
import { invalidateHooksCache } from '../../core/capture-health'
import { isVerifyNonce, verifyUrl } from '../../core/http-verify'
import { readChainListener, type ChainCheckResult } from '../../core/upstream-chain'
import { sendThroughListener } from '../services/upstream-chain-check'
import { DEFAULT_BROWSER } from '../../core/browser-defaults'
import { isManagedProxy, type CaptureEndpoint } from '../../core/managed-proxy-url'
import { getActiveBrowserTab, setCdpPort, configureCdpMonitor, stopCdpMonitor, openBrowserTab } from '../services/cdp-connector'
import { launchBrowser, stopBrowser, isBrowserRunning, detectBrowser, detectBrowsers, onBrowserExit, browserPipe } from '../services/browser-launcher'
import { settleLaunch } from '../services/browser-first-response'
import { readCaSpki, type ManagedProxyStatus } from '../services/managed-http-proxy'
import { countProxiedTerminals } from '../terminal-manager'

export interface BrowserIpcDeps {
  currentProject: () => ProjectContext | null
  isCurrent: (open: ProjectContext) => boolean
  openProjectDir: () => string | null
  /** The browser settings of the config applied to the open project, or
   *  null when no project is open or no config is applied to it. */
  appliedBrowserConfig: () => { browser: RedLogConfig['browser'] } | null
  httpCaptureStatus: () => ManagedProxyStatus
  startManagedHttpCapture: () => Promise<ManagedProxyStatus>
  stopManagedHttpCapture: () => ManagedProxyStatus
  managedProxyEndpoint: (config: RedLogConfig) => CaptureEndpoint
  /** The e2e harness (TestHooks.e2e): its fake HOME has no login keychain (#275). */
  e2e?: boolean
}

// #179: moved out of src/main/index.ts unchanged: the managed HTTP proxy's
// start and stop, the capture browser, and the CDP tab read.
export function registerBrowserIpc(ipcMain: IpcMain, ctx: Pick<IpcContext, 'getMainWindow' | 'send'>, deps: BrowserIpcDeps): void {
  // --- Proxied browser ---
  ipcMain.handle('httpCapture:status', deps.httpCaptureStatus)
  ipcMain.handle('httpCapture:start', () => {
    const status = deps.startManagedHttpCapture()
    const state = (status as { state?: string }).state
    debugLog('httpCapture', 'start', `state=${state ?? '?'}`)
    // mitmdump was found, so a "not installed" the dashboard still holds from
    // an earlier probe is wrong now: read the hooks again (#97).
    if (state !== 'unavailable') { invalidateHooksCache(); invalidateHooksDetectCache() }
    return status
  })
  // The panes opened while routing was on keep a proxy URL in their
  // environment, which no longer answers. Say how many, so the operator is
  // told to reopen them rather than left to a pane where every request fails.
  ipcMain.handle('httpCapture:stop', () => {
    const result = { ...deps.stopManagedHttpCapture(), staleTerminals: countProxiedTerminals() }
    debugLog('httpCapture', 'stop', `staleTerminals=${result.staleTerminals}`)
    return result
  })
  ipcMain.handle('browser:detect', () => detectBrowser())
  // Every catalogued browser installed here, supported or not, for the
  // Settings choice (core/browser-catalog.ts).
  ipcMain.handle('browser:list', () => detectBrowsers())
  ipcMain.handle('browser:status', () => ({ running: isBrowserRunning() }))
  ipcMain.handle('browser:launch', () => launchCaptureBrowser())
  // #220: load the verification page in the capture browser — a new tab if
  // it is already open, which a second launch would refuse.
  ipcMain.handle('httpCapture:verifyInBrowser', async (_e, nonce: unknown) => {
    if (!isVerifyNonce(nonce)) return { ok: false, error: 'invalid verification nonce' }
    const url = verifyUrl('http', nonce)
    if (isBrowserRunning()) {
      return (await openBrowserTab(url)) ? { ok: true } : { ok: false, error: 'Could not open a tab in the RedLog browser' }
    }
    return launchCaptureBrowser(url)
  })
  // #176: one verification request through the operator's Burp or Caido
  // listener. The addon's report for this nonce, not this reply, says whether
  // it reached RedLog; the renderer waits for that.
  ipcMain.handle('httpCapture:checkChain', async (_e, nonce: unknown, listenerText: unknown): Promise<ChainCheckResult> => {
    if (!isVerifyNonce(nonce)) return { result: 'invalid', reason: 'nonce' }
    const read = readChainListener(typeof listenerText === 'string' ? listenerText : '')
    if (!read.ok) return { result: 'invalid', reason: read.reason }
    const status = deps.httpCaptureStatus()
    if (status.state !== 'running' || !status.url) return { result: 'proxyStopped' }
    let ownPort = 0
    try { ownPort = Number(new URL(status.url).port) } catch { /* no port to compare */ }
    if (read.listener.port === ownPort) return { result: 'self' }
    const send = await sendThroughListener(read.listener, nonce)
    debugLog('httpCapture', 'checkChain', `listener=${read.listener.host}:${read.listener.port} send=${send.kind}`)
    return { result: 'sent', send }
  })
  async function launchCaptureBrowser(startUrl?: string): Promise<{ ok: boolean; error?: string }> {
    const open = deps.currentProject()
    const projectDir = deps.openProjectDir()
    if (!projectDir || !open) return { ok: false, error: 'No project open' }
    // Spec 073 FR-032: its profile lives in the project folder, and it captures.
    if (isProjectArchived(projectDir)) return { ok: false, error: 'project-archived' }
    // Not with the defaults' proxy settings: they may route around the
    // operator's own upstream proxy.
    let cfg: RedLogConfig
    try { cfg = loadConfig(projectDir) } catch (e) { return { ok: false, error: (e as Error).message } }
    const browserCfg = { ...DEFAULT_BROWSER, ...(cfg.browser ?? {}), ...(startUrl ? { startUrl } : {}) }
    // Through RedLog's own proxy the browser trusts that proxy's CA by its key,
    // so HTTPS works without a root certificate in the OS trust store.
    let trustSpki: string | null = null
    let caPath: string | null = null
    if (isManagedProxy(browserCfg.proxy, deps.managedProxyEndpoint(cfg))) {
      const proxy = await deps.startManagedHttpCapture()
      if (proxy.state !== 'running') {
        return { ok: false, error: proxy.error || 'HTTP capture proxy is not running' }
      }
      browserCfg.proxy = proxy.url ?? browserCfg.proxy
      trustSpki = proxy.caPath ? readCaSpki(proxy.caPath) : null
      caPath = proxy.caPath ?? null
    }
    // The proxy start can outlast the project that asked: a browser launched
    // now would carry this project's profile into the next one.
    if (!deps.isCurrent(open)) return { ok: false, error: 'The project changed while the browser was starting' }
    const result = launchBrowser(browserCfg, projectDir, { trustSpki, caPath, e2e: deps.e2e === true })
    if (!result.ok) return result

    // #109: started is not readable. The browser's first answer on the pipe
    // says whether RedLog can read it; one that ends first never was a launch.
    // Firefox has no debugging pipe: its traffic goes through the proxy and is
    // recorded there, but RedLog reads no page visits or console from it.
    const pipe = browserPipe()
    const settled = result.family === 'firefox'
      ? { ...result, transport: 'none' as const, reason: 'not_chromium' as const }
      : await settleLaunch(result, pipe, { onExit: onBrowserExit })
    if (!settled.ok) return settled
    // The wait can be seconds long: a project opened meanwhile must not get
    // this launch's record or its monitor.
    if (!deps.isCurrent(open)) return { ok: false, error: 'The project changed while the browser was starting' }

    // Read the browser over its pipe so every navigation lands in the
    // timeline as an http_navigation event, and its console as browser rows.
    // Only one that answered: a monitor on a silent pipe would disagree with
    // the record below.
    if (settled.transport === 'pipe') configureCdpMonitor({ identity: open, enabled: true, pipe })
    const event = insertEvent('system', {
      subtype: 'browser_launched',
      binary: settled.binary,
      proxy: browserCfg.proxy || null,
      // #99/#109: how RedLog reads this browser, as the browser answered. A
      // pipe that never answers (Chrome and Edge on the operator's own profile)
      // is 'none' with reason 'no_answer'; `cdpPort: 0` is 'none' with 'disabled'.
      cdpTransport: settled.transport,
      ...(settled.product ? { cdpProduct: settled.product } : {}),
      ...(settled.transport === 'none' ? { cdpReason: settled.reason } : {}),
      isolatedProfile: browserCfg.isolateProfile,
      ...(settled.family ? { browserFamily: settled.family } : {}),
      ...(settled.caTrust ? { caTrust: settled.caTrust } : {}),
      pid: settled.pid
    }, open)
    if (event) eventBus.publish(event)
    return settled
  }
  ipcMain.handle('browser:stop', () => { stopCdpMonitor(); return { stopped: stopBrowser() } })
  // However the browser ends -- the button here, or the operator closing the
  // window, which is the ordinary way -- the same two things must happen:
  // stop polling a port that no longer answers, and tell the renderer, which
  // otherwise read `browser:status` once on mount and never again.
  onBrowserExit(() => {
    stopCdpMonitor()
    ctx.send(ctx.getMainWindow(), 'browser:exited')
  })

  // --- CDP ---
  // The mark form reads a Chrome the operator started with a debugging port
  // only on the port the project's settings name, read on every call: 0 keeps
  // RedLog off any port it did not open, and a changed port applies without
  // a press of "Test connection" first. Taken from the config applied to the
  // open project, not the file. No project open, no port.
  function configuredCdpPort(): number {
    const applied = deps.appliedBrowserConfig()
    if (!applied) return 0
    return { ...DEFAULT_BROWSER, ...(applied.browser ?? {}) }.cdpPort
  }
  ipcMain.handle('cdp:getTab', () => { setCdpPort(configuredCdpPort()); return getActiveBrowserTab() })
  ipcMain.handle('cdp:setPort', (_e, port: number) => { setCdpPort(port); return true })
}
