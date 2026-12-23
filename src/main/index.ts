import { createOfficialAgentPluginManager } from '../core/plugins/official-agents'
import { airgapEvent, createConfigApplier } from './config-apply'
import { createConfigStore } from './config-store'
import { app, BrowserWindow, ipcMain, Menu, Tray, globalShortcut, dialog, screen, session, shell, protocol, powerMonitor } from 'electron'
import { electronApp, is } from '@electron-toolkit/utils'
import path from 'path'
import { homedir } from 'os'
import { createMainWindow, createOverlayWindow } from './windows'
import { visibleWindowBounds } from './window-bounds'
import { availableProjectBytes } from './project-storage'
import { loadOverlayPosition, saveOverlayPosition } from './services/overlay-position'
import { createTray, refreshTrayMenu, setTrayRecording, setTrayText } from './tray'
import { AlertRuntime, type IPStatusShape } from './services/alert-runtime'
import { exportableProfile, writeProfileFile } from '../core/profile-export'
// Every loadConfig below throws on a config.yaml that is there but unusable
// rather than handing out defaults; each still reads the file for itself until
// the single config view (Spec 073).
import { loadConfig, prepareOpenConfig, snapshotScope, readScopeFile, mergeInitialConfig, DEFAULT_CONFIG, RedLogConfig } from '../core/config'
import { debugLog, debugLogPath, isDebugLogEnabled, setDebugLogEnabled } from '../core/debug-log'
import { unsavedGapForProject } from '../core/unsaved-gap'
import { findCli } from '../core/shipped-file'
import { diffSecurityConfig, describeOpsecDelta } from './config-audit'
import { initDB, closeDB, getProjectDir, bindDBEngagement } from '../core/db/index'
import { carryOverDoNotExport } from '../core/delivery/carry-over'
import { reconcileDeliveryRules } from '../core/delivery/rule-changes'
import { migrateBookmarksToMarks } from '../core/bookmark-migration'
import { restrictRedlogHome } from '../core/private-fs'
import { restrictProjectDirs } from './project-dir-modes'
import { insertEvent, queryEvents, queryEventById, type RedLogEvent } from '../core/db/events'
import { pivotsMayChange, type LastPivotAnswer } from './pivot-refresh'
import { readActivePivots, type ActivePivot } from './active-pivots'
import { inflightMarkerDirectory, reapInflightMarkers } from '../core/inflight-marker'
import { getActiveBrowserTab, setCdpPort, configureCdpMonitor, stopCdpMonitor, openBrowserTab } from './services/cdp-connector'
import { isVerifyNonce, verifyUrl, clientLabel } from '../core/http-verify'
import { httpVerificationState, type HttpVerificationContext, type HttpVerificationEvidence } from '../core/http-verification-evidence'
import { HttpVerificationHistory } from './services/http-verification-history'
import { QUICK_MARK_ACCELERATOR, QUICK_SHOT_ACCELERATOR } from '../core/shortcuts'
import fs from 'fs'
import { eventBus } from '../core/event-bus'
import { ScreenshotAgent } from './services/screenshot-agent'
import { currentScreenRecording, installCapturePrerequisites } from './services/capture-prerequisites'
import { screenshotRequestFile } from './screenshot-protocol'
import { externalUrlAllowed } from '../core/external-url'
import { LootDetector, listLootRules } from '../core/loot-detector'
import { startAnchorLoop, stopAnchorLoop, verifyRandomSample } from '../core/chain-anchor'
import { startNtpLoop, stopNtpLoop } from '../core/clock'
import { configureRedaction, redactFields } from '../core/redaction'
import { readProfileFile } from '../core/profile-file'
import type { ProfileImportResult } from '../core/profile-import'
import { runScopeRecompute,queryScopeObservationRows, queryLastScopeRecompute } from '../core/scope-recompute-run'
import { activeObservationCount, invalidateObservationCount } from '../core/scope-observation-count'
import { getVisibilitySignals, resetVisibilitySignalsCache } from '../core/visibility-signals'
import { alertFloorFor } from '../core/alert'
import type { ScopeSnapshot } from '../core/alert/policies'
import { sweepRetention, sweepLoggedTier, sweepBodyStore, sweepArtifactStore, storageBreakdown, cleanLargeSidecars } from '../core/retention'
import { resetBodiesDirCache } from '../core/http-body-store'
import {
  listProjects, listProjectEntries, projectsRoot, summarizeProjectScopes, inheritableFromLatest, createProject, openProject, deleteProject, renameProject,
  canRestoreProjectIndex, restoreProjectIndex, getProjectDir as getProjectPath, ProjectMeta
} from '../core/project-manager'
import { startApiServer, stopApiServer, configureApi, setPrimaryOperator, getApiToken, setAppVersion, getApiPort, setCastProbe, onApiProjectOpen, onApiProjectClose } from '../core/api-server'
import { createDirectBundleExporter } from '../core/export-direct-bundle'
import { runExportTask } from './services/export-runner'
import { ProjectQueryService } from './services/query-service'
import { AGGREGATE_TARGETS, BROWSER_OWN_HOSTS } from './services/query-protocol'
import {
  killAllTerminals, detachTerminalRecordings, resumeTerminalRecordings, setTerminalWindow, configureTerminal, configureTerminalProxy, recoverOrphanSessions, discoverShells,
  getCastPosition, listTerminals, countProxiedTerminals
} from './terminal-manager'
import { recordProjectOpen, writeMarkerWithRetry } from '../core/recording-state-marker'
import { quitImpact, quitDialog, defaultQuitText, parseQuitText, allowQuit, isQuitAllowed, isQuitChord, type QuitText } from './quit-guard'
import { runPreflight, type PreflightCommand } from '../core/runtime-preflight'
import { readExecutionPolicy } from '../core/powershell-policy'
import { installDependency } from './services/dependency-installer'
import { detectHooks, detectHooksAsync, getCachedHooks, getCaptureHookPath, invalidateHooksCache as invalidateHooksDetectCache, installHook, localFootprint, restoreLocalFootprint, previewHookInstall, refreshInstalledHooks, removeInstalledHooks, removeRetiredHookLines, uninstallHook } from '../core/hooks-manager'
import { readTerminalMode, readClassOverlay, readTerminalApp, writeTerminalApp } from '../core/terminal-enrollment'
import { compileClassPolicy, knownProfiles } from '../core/terminal-class'
import { createToolDetector, rescanTrigger } from '../core/tool-detection'
import { readContributedProfiles } from '../core/terminal-profiles'
import { listWslDistros, getNetworkMode, installHook as wslInstallHook, previewHookInstall as wslPreviewHookInstall, uninstallHook as wslUninstallHook, runDiagnostics as wslRunDiagnostics, removeWslHooks } from '../core/wsl-manager'
import { isInternalWslDistro } from '../core/shell-catalog'
import { removeRuntimeStateOnUninstall } from './uninstall-cleanup'
import { configureFileWatcher, stopFileWatcher } from './services/file-watcher'
import { configureProcessMonitor, stopProcessMonitor } from './services/process-monitor'
import { configureConnectionMonitor, stopConnectionMonitor } from './services/connection-monitor'
import { configurePowershellTranscript, stopPowershellTranscript } from './services/powershell-transcript'
import { configureAgentTailer, stopAgentTailer, describeAgentSources } from './services/agent-tailer'
import { readHookConfig, saveHookConfig } from './services/hook-config'
import { configureOpsecMonitor, startOpsecMonitor, stopOpsecMonitor, setVpnAdapters, OpsecStateDelta } from './services/opsec-state'
import { initPlugins, listPlugins } from '../core/plugins'
import { configureIngest, ingestEvent, type AlertRuntimeLike } from '../core/ingest'
import { watchExternalCommands } from '../core/interrupted-commands'
import { LEGACY_API, type IngestEntrance } from '../core/ingest/stamp'
import { resetCausesResolver } from '../core/causes-resolver'
import { setTailerContributionSink, type TailerLike } from '../core/plugins/tailer-registry'
import { registerAdapter as registerTailerAdapter, unregisterAdapter as unregisterTailerAdapter, listAgentSessions, type TailerAdapter } from './services/tailer-host'
import { applyLoginPath } from './login-path'
import { getCaptureHealth, invalidateHooksCache, noteSampleBroken, clearSampleBroken, configureCaptureHealth, configureManagedProxyHealth, noteDbError, pendingSpoolDirectory, clearUnattributedCommands } from '../core/capture-health'
import { launchBrowser, stopBrowser, isBrowserRunning, detectBrowser, onBrowserExit, browserPipe } from './services/browser-launcher'
import { settleLaunch } from './services/browser-first-response'
import { DEFAULT_BROWSER } from '../core/browser-defaults'
import { managedHttpProxy, readCaSpki, type ManagedProxyStatus } from './services/managed-http-proxy'
import { managedProxyUrl, isManagedProxy, proxyAlreadyOn, type CaptureEndpoint } from '../core/managed-proxy-url'
import { whoHoldsPort, reclaimOrphanProxy, recordProxyOwner, orphanDepsFor, proxyOwnerFile } from './services/port-holder'
import { detectLink, linkForDisplay, type NetworkLink } from './services/network-info'
import { checkForUpdates, setUpdaterAirgap, setUpdateImpactProvider, getUpdateStatus, onUpdateStatus, cancelUpdateDownload, installReadyUpdate, autoCheckForUpdates, setUpdateOutcome, takeUpdateOutcome, restoreUnfinishedUpdate } from './services/updater'
import { readUpdateMarker, clearUpdateMarker, judgeUpdateOutcome } from './services/update-marker'
import { recordUpdateOutcome } from '../core/update-anchor'
import { contentSecurityPolicy } from '../core/csp'
import { backfillCastIndex, closeCastIndex } from '../core/cast-index'
import { ProjectRuntime, type ProjectContext } from '../core/project-runtime'
import { applyOperatorChange } from './operator-change'
import { closeHttpBodyIndex, startHttpBodyIndexCatchUp } from '../core/http-body-index'
import { startSpoolDrain } from '../core/spool-replay'
import { drainSpoolOnce, SpoolDrainSession } from '../core/spool-drain'
import { writeActiveIdentity } from '../core/active-identity'
import { registerContextMenuIpc } from './context-menu'
import { registerClipboardIpc } from './ipc/clipboard'
import { registerDataExportIpc } from './ipc/data-export'
import { RecentExportStore } from './services/recent-export'
import {
  registerOverlayIpc, setOverlayPassThrough, bindOverlayReleaseShortcut, stopOverlayMouseTracking,
  handleIpExposedChange, isOverlayPassThrough, applyHudPrefs, openHudPrefs, syncReleaseShortcut
} from './ipc/overlay'
import { registerTerminalIpc } from './ipc/terminal'
import { registerPluginsIpc } from './ipc/plugins'
import { registerOperatorsIpc } from './ipc/operators'
import { registerEventsIpc } from './ipc/events'
import { registerChainIpc } from './ipc/chain'
import { registerMarkersIpc, MARKER_TEXT_FIELDS, hudMarkerFields, hudDraftBelongsHere } from './ipc/markers'
import { registerTargetContextIpc, operatorSelectedTarget, selectedTargetOf } from './ipc/target-context'
import { registerArtifactsIpc } from './ipc/artifacts'
import type { IpcContext } from './ipc/types'
import { launchPolicy } from './launch-policy'
import { SMOKE_BUILD, resolveTestHooks } from './test-hooks'

// First statement after the imports: before ready, before any switch is read.
{
  if (SMOKE_BUILD) process.stderr.write('RedLog SMOKE BUILD: test hooks enabled (e2e switches, Node inspector, remote debugging). Not for release.\n')
  const policy = launchPolicy(process.argv, process.env, app.isPackaged, SMOKE_BUILD)
  for (const name of policy.removeSwitches) app.commandLine.removeSwitch(name)
  // Fail closed: a debugging switch that survived would open a port once the
  // browser starts. Removal is effective today (launch-policy.ts); this is
  // what stops a future Electron from quietly changing that.
  const kept = policy.removeSwitches.filter((name) => app.commandLine.hasSwitch(name))
  if (kept.length) {
    process.stderr.write(`RedLog: refusing to start: could not remove --${kept.join(', --')} from this launch.\n`)
    process.exit(1)
  }
  for (const key of policy.clearEnv) delete process.env[key]
  if (policy.dropped.length) debugLog('app', 'launch switches ignored', policy.dropped.join(','))
}

// Resolved once, here; nothing else reads REDLOG_E2E* (test/test-hooks-scan.test.ts).
const testHooks = resolveTestHooks(process.env, app.isPackaged, SMOKE_BUILD)

// macOS routes ⌘C/⌘V/⌘Q through the application menu, so the default menu has
// to stay there. Windows and Linux don't — and RedLog draws its own title bar
// (titleBarStyle 'hidden'), so Electron's default File/Edit/View menu bar would
// sit inside the client area under it. Dropping it also skips building that
// menu at startup (Electron performance checklist item 8).
if (process.platform !== 'darwin') Menu.setApplicationMenu(null)

// Windows text rendering: DirectComposition improves font clarity on low-DPI
// screens; DirectWrite uses the native font rasterizer for crisper CJK glyphs.
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('enable-features', 'DirectComposition,DirectWriteAntiAliasing')
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
}

let mainWindow: BrowserWindow | null = null
let overlayWindow: BrowserWindow | null = null
let tray: Tray | null = null
let forceQuit = false
// One owned install per dependency, including the wait for login PATH.
const dependencyInstalls = new Map<PreflightCommand, AbortController>()
// Which open a timer or a late `.then` belongs to, and the stop that reaches
// all of them. The chain sample, the logged-tier sweep and the spool drain
// are its timers; stopProject closes it first. docs/design/DESIGN-project-runtime.md.
// It is also the one place an event's identity comes from: `current()` is the
// open's context, read when writing, so an operator changed in Settings is
// the one recorded from the next write on. Once stopProject has closed it,
// nothing here writes. And it is which project is open: `project()`, where a
// module variable of its own used to be set and cleared at moments of its own.
const projectRuntime = new ProjectRuntime()
const projectQueries = new ProjectQueryService()

/** A `recording_paused` / `recording_resumed` row: the whole record of a pause.
 *  Bypasses the paused gate (system rows always land). `occurredAt` for a
 *  retry, or a marker carried from an earlier open, so it lands at the toggle. */
function writeRecordingMarker(context: NonNullable<ReturnType<typeof projectRuntime.current>>, data: Record<string, unknown>, occurredAt?: number, entrance?: IngestEntrance): void {
  const ev = insertEvent('system', data, { ...context, ...(occurredAt === undefined ? {} : { occurredAt }), ...(entrance ? { entrance } : {}) })
  if (ev) eventBus.publish(ev, { bypassPause: true })
}
// One for the process, so concurrent API bundle requests queue across opens.
const apiBundleExporter = createDirectBundleExporter(runExportTask, () => projectRuntime.project())

/** The open project's directory, or null when none is open. */
function openProjectDir(): string | null {
  const project = projectRuntime.project()
  return project ? getProjectPath(project) : null
}

function managedProxyPort(config: RedLogConfig): number {
  const fallback = DEFAULT_CONFIG.httpCapture.port
  const port = Number(config.httpCapture?.port ?? fallback)
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : fallback
}

function managedProxyHost(config: RedLogConfig): string {
  const host = String(config.httpCapture?.listenHost ?? '').trim()
  return host === '' ? DEFAULT_CONFIG.httpCapture.listenHost : host
}

function managedProxyEndpoint(config: RedLogConfig): CaptureEndpoint {
  return { host: managedProxyHost(config), port: managedProxyPort(config) }
}

function publishManagedProxyEvent(subtype: 'http_proxy_started' | 'http_proxy_stopped' | 'http_proxy_failed', status: ManagedProxyStatus): void {
  const open = projectRuntime.current()
  if (!open) return
  ingestEvent('system', {
    subtype,
    source: 'managed-http-proxy',
    state: status.state,
    proxy: status.url,
    pid: status.pid ?? null,
    error: status.error ?? null
  }, open)
}

// One start at a time. A start from the operator and one from the capture
// browser can arrive while the other is still probing the port. The probe
// binds the port to test it, so two at once each
// found the port held — by the other's probe — and both failed with no holder
// named. Queued, the second finds the first's proxy up and returns it.
let managedStartQueue: Promise<unknown> = Promise.resolve()
function startManagedHttpCapture(): Promise<ManagedProxyStatus> {
  const run = managedStartQueue.then(startManagedHttpCaptureNow, startManagedHttpCaptureNow)
  managedStartQueue = run.catch(() => undefined)
  return run
}

async function startManagedHttpCaptureNow(): Promise<ManagedProxyStatus> {
  // Every failure below goes through `noteStartFailure`, so it reaches the
  // status every surface polls. These used to return a failed status object
  // that nothing recorded: the proxy's snapshot stayed `stopped`, and the
  // dashboard, the capture card and the status strip all reported "not
  // running" for an attempt that had been made and had a reason.
  //
  // It matters most for the start no button is behind: the capture browser
  // launching the proxy. A port already in use would otherwise mean a browser
  // that records no HTTP and never says why.
  const projectDir = openProjectDir()
  if (!projectDir) return managedHttpProxy.noteStartFailure('No project open')
  // Each await below can outlast the project that asked: mitmdump takes
  // seconds to come up. A switch in between stops the proxy, which resolves
  // this start as `stopped`, and that used to be published as the next
  // project's `http_proxy_failed` — a start it never attempted.
  const opening = projectRuntime.current()
  const stillOpen = (): boolean => opening !== null && projectRuntime.isCurrent(opening)
  // mitmdump is spawned by bare name; look it up on the operator's PATH.
  await loginPathReady
  // A proxy just stopped — closing a project stops it, and the next project
  // may start one at once — can still hold the port for a few hundred
  // milliseconds, and the probe below would report our own outgoing process
  // as the holder.
  await managedHttpProxy.released()
  if (!stillOpen()) return managedHttpProxy.status()
  const addonPath = getCaptureHookPath('mitmproxy')
  if (!addonPath) return managedHttpProxy.noteStartFailure('mitmproxy capture addon is disabled or missing')
  // Not on the defaults' port: the operator's endpoint is in the file that
  // cannot be read.
  let config: RedLogConfig
  try { config = loadConfig(projectDir) } catch (e) { return managedHttpProxy.noteStartFailure((e as Error).message) }
  const current = managedHttpProxy.status()
  const before = current.state
  const endpoint = managedProxyEndpoint(config)
  // Say what is holding the port before mitmdump does. Its own message is a
  // multi-line startup dump that ends in a localised winsock error and a
  // suggestion to pass `--mode regular@8082` — a mitmproxy flag, not a RedLog
  // setting — so the operator was told neither what took the port nor that
  // the port is theirs to change.
  //
  // #226: unless the answer is us. Starting capture and then launching the
  // capture browser — which starts capture again, because that is how it
  // guarantees the proxy is up before pointing a browser at it — reported
  // RedLog's own mitmdump as the intruder and refused to launch the browser.
  // `managedHttpProxy.start()` below already returns cleanly when it is
  // running or starting; this probe just ran first and failed before reaching
  // it.
  if (!proxyAlreadyOn(current, endpoint)) {
    let holder = await whoHoldsPort(endpoint)
    // The holder may be RedLog's own mitmdump left behind by a force-quit or
    // crash. That one is stopped, and the record says so; any other holder
    // keeps the message below.
    if (holder) {
      const reclaimed = await reclaimOrphanProxy(endpoint, orphanDepsFor(proxyOwnerFile(homedir())))
      if (reclaimed) {
        if (opening && stillOpen()) {
          ingestEvent('system', {
            subtype: 'http_proxy_orphan_reclaimed',
            source: 'managed-http-proxy',
            proxy: `${endpoint.host}:${endpoint.port}`,
            pid: reclaimed.pid,
            description: `Stopped a mitmdump left running by an earlier RedLog (PID ${reclaimed.pid}) that held ${endpoint.host}:${endpoint.port}`
          }, opening)
        }
        holder = await whoHoldsPort(endpoint)
      }
    }
    if (!stillOpen()) return managedHttpProxy.status()
    if (holder) {
      // The event was already written here; what was missing is the status.
      // An operator reading "stopped" has no reason to look for an event.
      const status = managedHttpProxy.noteStartFailure(holder.message, holder.reason)
      publishManagedProxyEvent('http_proxy_failed', status)
      return status
    }
  }
  const status = await managedHttpProxy.start({
    addonPath,
    port: endpoint.port,
    listenHost: endpoint.host,
    caPath: path.join(homedir(), '.mitmproxy', 'mitmproxy-ca-cert.pem')
  })
  if (!stillOpen()) return status
  if (status.state === 'running') {
    // The proof a later launch needs before it may stop this process as ours.
    if (before !== 'running' && status.pid) {
      void recordProxyOwner(proxyOwnerFile(homedir()), { pid: status.pid, host: endpoint.host, port: endpoint.port, addonPath })
    }
    if (before !== 'running') publishManagedProxyEvent('http_proxy_started', status)
  } else {
    publishManagedProxyEvent('http_proxy_failed', status)
  }
  return status
}

function stopManagedHttpCapture(record = true, graceful = true): ManagedProxyStatus {
  const before = managedHttpProxy.status()
  const status = managedHttpProxy.stop({ graceful })
  if (record && before.state === 'running') publishManagedProxyEvent('http_proxy_stopped', status)
  return status
}

const httpVerificationHistory = new HttpVerificationHistory()

function verificationContext(config: RedLogConfig, status: ManagedProxyStatus): HttpVerificationContext {
  return {
    projectId: projectRuntime.project()?.id ?? '',
    endpoint: managedProxyUrl(managedProxyEndpoint(config)),
    caFingerprint: status.caFingerprint?.sha256 ?? null,
    routing: JSON.stringify([config.httpCapture?.routeTerminals === true, config.browser?.proxy ?? '', config.browser?.ignoreCertErrors ?? DEFAULT_BROWSER.ignoreCertErrors]),
    sourceInstance: status.sourceInstance ?? null,
    running: status.state === 'running', failed: status.state === 'failed',
    // The addon observes UA, not a trustworthy process/client identity.
    clientIdentity: null
  }
}

function httpCaptureStatus(): ManagedProxyStatus {
  const status = managedHttpProxy.status()
  const projectDir = openProjectDir()
  if (!projectDir) return status
  try {
    // Inside the try: every capture-health read comes through here, and an
    // unreadable config.yaml leaves the proxy's own status true while the
    // verification against it is unknown.
    const context = verificationContext(loadConfig(projectDir), status)
    const evidence = httpVerificationHistory.read(projectDir).filter(row => row.projectId === context.projectId).at(-1) ?? null
    return { ...status, verificationEvidence: evidence, verificationState: httpVerificationState(evidence, context) }
  } catch {
    return { ...status, verificationEvidence: null, verificationState: 'unknown' }
  }
}

configureManagedProxyHealth(httpCaptureStatus)
installCapturePrerequisites()
managedHttpProxy.onStatusChange((next, previous) => {
  if (previous.state === 'running' && next.state === 'failed') {
    publishManagedProxyEvent('http_proxy_failed', next)
  }
})
// The addon could not write the gap itself, so its log line is all there is.
// Put the loss on the Timeline too, where an export will carry it — in the
// project the line says owns it, and only if that is the one open now (#507).
managedHttpProxy.onUnsavedGap((gap) => {
  const open = projectRuntime.current()
  const data = unsavedGapForProject(gap, open)
  if (!open || !data) {
    console.warn(`[http-proxy] a ${gap.reason} gap of ${gap.units} event(s) for engagement ${gap.engagementId} could not be saved and its project is not open`)
    return
  }
  ingestEvent('system', data, open)
})

const SPOOL_IDENTITY_PATH = path.join(homedir(), '.redlog', 'active-identity.json')

// Rewritten on an operator change as well as at open: the shell hooks and the
// HTTP addon stamp what they capture with whatever this file says.
function writeSpoolIdentity({ engagementId, operatorId }: ProjectContext): void {
  try {
    writeActiveIdentity(SPOOL_IDENTITY_PATH, { engagementId, operatorId })
  } catch { /* best-effort */ }
}

function clearSpoolIdentity(): void {
  try { fs.unlinkSync(SPOOL_IDENTITY_PATH) } catch { /* already gone */ }
}

function readSpoolIdentity(): { engagementId: string; operatorId: string } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(SPOOL_IDENTITY_PATH, 'utf8'))
    if (typeof raw.engagementId === 'string' && typeof raw.operatorId === 'string') return raw
  } catch { /* missing or malformed */ }
  return null
}

// Timers and pty callbacks keep firing while the app tears down, and a
// destroyed BrowserWindow is still non-null — send through here so a quit
// mid-poll can't raise "Object has been destroyed".
// Rest args, not one payload: `overlay:passThrough` sends (on, opacity) and the
// second was being dropped silently, so the HUD never received the configured
// pass-through opacity and fell back to its default.
function send(win: BrowserWindow | null, channel: string, ...payload: unknown[]): void {
  if (!win || win.isDestroyed()) return
  try { win.webContents.send(channel, ...payload) } catch { /* window tearing down */ }
}

function toggleRecording(): boolean {
  if (eventBus.paused) eventBus.resume('ui')
  else eventBus.pause('ui')
  return !eventBus.paused
}

// The marker fields an operator types or pastes, and therefore the ones that can
// carry a credential — a URL with a session token in its query string is the
// case this list exists for as much as a password in a note. Layer 4 can only mask a field that carries
// detection spans (src/core/sanitize.ts skips an event whose `data.redactions`
// is empty). The ingest door scans these for a marker; the HUD form writes with
// `insertEvent` directly, so it runs `redactFields` itself.
// MARKER_TEXT_FIELDS imported from ./ipc/markers

// Opens the marker dialog in the main window — shared by the global shortcut,
// the tray menu, and the HUD's "detailed" button. Steals focus by design: the
// operator is about to type a title and notes.
function triggerBookmark(): void {
  // When the operator is in another app, what they want recorded is on screen
  // NOW, before RedLog comes forward. Hold that frame; the marker claims it on
  // save, and an abandoned marker leaves nothing behind (UI/UX audit F2).
  // From inside RedLog there is nothing worth holding — the save hides
  // RedLog's windows for its own capture instead.
  const fromElsewhere = !BrowserWindow.getFocusedWindow()
  const hold = fromElsewhere ? screenshotAgent.holdFrame().catch(() => null) : Promise.resolve(null)
  void hold.then((heldFrame) => {
    send(mainWindow, 'shortcut:marker', heldFrame ? { heldFrame } : {})
    mainWindow?.show()
    mainWindow?.focus()
  })
}

/** The selected target of the open project, from the config applied to it. */
const selectedTarget = (): string | null => selectedTargetOf(projectRuntime.current(), configApplier.applied())

// The HUD's "Add marker" form. Drops a marker straight into the chain without
// raising the main window — a heads-up display should not pull the operator out
// of what they are doing. The marker's time is `at`, taken when the operator
// CLICKED "Add marker", not when the form was saved: filling in a title takes
// seconds, and the marker is about the moment they reached for it. An empty
// title is allowed and is stored as the fixed `HUD mark`; the time is the row's.
function addHudMarker(input: { title?: string; notes?: string; at?: number; bind?: string }): { ok: boolean; id?: string; reason?: 'project-changed' } {
  const open = projectRuntime.current()
  if (!projectRuntime.project() || !open) return { ok: false }
  // A draft written while another project was open must not land in this one.
  if (!hudDraftBelongsHere(input.bind, open.engagementId)) return { ok: false, reason: 'project-changed' }
  try {
    const f = hudMarkerFields(input, Date.now())
    const event = insertEvent('marker', redactFields({
      title: f.title,
      notes: f.notes,
      source_timestamp: f.source_timestamp,
      source: f.source
    }, MARKER_TEXT_FIELDS), { ...open, ...operatorSelectedTarget(selectedTarget()) })
    if (event) eventBus.publish(event, { bypassPause: true })
    return { ok: !!event, id: event?.id }
  } catch (e) {
    noteDbError('hud-add-marker', e)
    return { ok: false }
  }
}

const WINDOW_STATE_PATH = path.join(homedir(), '.redlog', 'window-state.json')

function loadWindowState(): { bounds?: Electron.Rectangle; isMaximized?: boolean } | null {
  try { return JSON.parse(fs.readFileSync(WINDOW_STATE_PATH, 'utf-8')) } catch { return null }
}

/** True for an http(s) URL whose host is not loopback, link-local (incl. the
 *  169.254.169.254 cloud-metadata endpoint) or an RFC1918 private range. Gate
 *  for the plugin `net.fetch` egress (SSRF). Hostname-only — does not resolve
 *  DNS, so a name pointing at a private IP is not caught, but the literal
 *  metadata/loopback/private targets an attacker reaches for are. */
function isPublicHttpUrl(u: string): boolean {
  let url: URL
  try { url = new URL(u) } catch { return false }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const h = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0.0.0.0') return false
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (m) {
    const a = Number(m[1]), b = Number(m[2])
    if (a === 0 || a === 127) return false                 // this-host / loopback
    if (a === 10) return false                             // 10/8
    if (a === 169 && b === 254) return false               // link-local + metadata
    if (a === 172 && b >= 16 && b <= 31) return false       // 172.16/12
    if (a === 192 && b === 168) return false                // 192.168/16
  }
  return true
}

function saveWindowState(win: BrowserWindow): void {
  try {
    const isMaximized = win.isMaximized()
    const bounds = isMaximized ? undefined : win.getBounds()
    fs.mkdirSync(path.dirname(WINDOW_STATE_PATH), { recursive: true, mode: 0o700 })
    fs.writeFileSync(WINDOW_STATE_PATH, JSON.stringify({ bounds, isMaximized }))
  } catch {}
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
function debouncedSaveWindowState(win: BrowserWindow): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => saveWindowState(win), 500)
}

// v0.12.0: single alert runtime replaces the paired IPMonitor + ScopeMonitor.
// Constructed with placeholder ids; real engagement/operator ids land on the
// first `openProjectHandler` call via `alertRuntime.configure(...)`.
const alertRuntime = new AlertRuntime({ engagementId: '', operatorId: '' })
const screenshotAgent = new ScreenshotAgent()
// In-app captures must not photograph RedLog (UI/UX audit F2): take every
// visible RedLog window — main and HUD — off screen for the grab, then put
// them back without stealing focus from where it was.
screenshotAgent.setWindowHider(async () => {
  const shown = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible() && !w.isMinimized())
  const focused = BrowserWindow.getFocusedWindow()
  for (const w of shown) w.hide()
  // Give the compositor a frame or two to take them off the screen.
  await new Promise((r) => setTimeout(r, 250))
  return () => {
    for (const w of shown) if (!w.isDestroyed()) w.showInactive()
    if (focused && !focused.isDestroyed()) focused.focus()
  }
})
const lootDetector = new LootDetector()

function recordAirgap(data: ReturnType<typeof airgapEvent>, identity: ProjectContext): void {
  insertEvent('system', data, identity)
}

/** The one way a config takes effect (main/config-apply.ts). Open, every save,
 *  plugin and hook-exclusion changes and the current-target switch call it with
 *  their reason; it reconfigures only what the change touches. */
const configApplier = createConfigApplier({
  isCurrent: (identity) => projectRuntime.isCurrent(identity),
  getShowWifiName: () => showWifiName,
  setShowWifiName: (on) => { showWifiName = on },
  publishLink: () => publishLink(),
  broadcastIPStatus: () => broadcastIPStatus(alertRuntime.ipStatus()),
  screenshotConfigure: (opts) => screenshotAgent.configure(opts),
  alertResetOnProjectSwitch: () => alertRuntime.resetOnProjectSwitch(),
  alertConfigure: (cfg, identity, targets) => alertRuntime.configure(cfg, identity, targets),
  setUpdaterAirgap,
  recordAirgap,
  startOutboundLoops: () => { startAnchorLoop(); startNtpLoop() },
  stopOutboundLoops: () => { stopAnchorLoop(); stopNtpLoop() },
  lootConfigure: (opts) => lootDetector.configure(opts),
  configureCaptureHealth,
  configureRedaction,
  setVpnAdapters,
  configureTerminal,
  ingestCollaborators: () => ({
    // The unified ingest() pipeline (used by /api/events and the in-process
    // producers) needs the loot detector, the alert runtime for scope
    // dispatch, and the cast probe for bracketing built-in-terminal output.
    lootDetector,
    alertRuntime: {
      dispatchTargetHit: (input: Parameters<AlertRuntime['dispatchTargetHit']>[0]) => alertRuntime.dispatchTargetHit(input),
      scopeExcludes: (target: string) => alertRuntime.scopeExcludes(target)
      // `scopeExcludes` is optional to ingest, so that a test's stand-in need
      // not have it. Here it is the whole of the terminal's scope notice:
      // left out, everything typechecks and the notice is silently off.
    } satisfies Required<AlertRuntimeLike>,
    castProbe: getCastPosition
  }),
  configureIngest,
  configureFileWatcher,
  configureConnectionMonitor,
  configurePowershellTranscript,
  configureProcessMonitor,
  configureAgentTailer,
  logConfigDiff,
  proxyEndpoint: managedProxyEndpoint,
  proxyRunning: () => ['running', 'starting'].includes(managedHttpProxy.status().state),
  stopManagedHttpCapture: () => { stopManagedHttpCapture() },
  startManagedHttpCapture: () => { void startManagedHttpCapture() },
  scheduleScopeRecompute,
  apiPort: getApiPort,
  lootDetector,
  // v0.12.0: agent tool_call events reach the alert subsystem, so a Claude /
  // Codex session hitting an out-of-scope host registers a scope_violation
  // the same way a shell command would.
  scopeDispatch: (input: Parameters<AlertRuntime['dispatchTargetHit']>[0]) => alertRuntime.dispatchTargetHit(input),
  hookExcludedPaths: () => readHookConfig().excludedPaths,
  listPlugins,
  agentCatalog: () => {
    const manager = createOfficialAgentPluginManager(path.join(homedir(), '.redlog', 'plugins'))
    return { catalog: manager.list(), modulePath: (kind) => manager.modulePath(kind) }
  },
  homedir
})

/** The writer of a project's config.yaml once it exists (main/config-store.ts):
 *  Settings, the capture card, the Targets view, the current-target switch and
 *  project creation all write here, and everything but `create` applies what
 *  it wrote. (Opening a project rewrites its file in `startProject` and applies
 *  it through the open sequence.) */
const configStore = createConfigStore({
  projectDir: () => openProjectDir(),
  identity: () => projectRuntime.current(),
  // Before the write, so what is saved is the operator actually in effect (a
  // blank or refused id keeps the old one), and the audit row and every
  // source are already the new operator's. The sources hold the open's
  // context and need no identity passed again.
  resolveOperator: (prev, next, open) => applyOperatorChange(projectRuntime, open, prev, next, { writeSpoolIdentity, setPrimaryOperator }),
  apply: (request) => configApplier.apply(request)
})

/** Something the config diff cannot see changed (plugins, hook exclusions):
 *  re-apply the open project's config for that reason. */
function reapplyOpenConfig(reason: 'plugins-changed' | 'hook-config'): void {
  const dir = openProjectDir()
  const open = projectRuntime.current()
  if (!dir || !open) return
  let next: RedLogConfig
  try { next = loadConfig(dir) } catch (e) {
    // Not the defaults (no scope, no redaction rules, offline off) in place of
    // the operator's: the subsystems keep the config they were last given. Not
    // thrown either: the plugin change that called this is already made, and
    // its audit row comes after this call.
    console.warn(`[config] ${reason} not re-applied: ${(e as Error).message}`)
    return
  }
  configApplier.apply({ reason, identity: open, next })
}

// Which command_ends need a recompute at all: see pivot-refresh.ts.
let lastPivots: LastPivotAnswer | null = null
function getActivePivots(): ActivePivot[] {
  try {
    const out = readActivePivots()
    lastPivots = { projectId: projectRuntime.project()?.id ?? null, count: out.length }
    return out
  } catch { return [] }
}

// Active network link (Wi-Fi SSID / wired), read from local system tools. Cached
// and refreshed on a timer so the (blocking-ish) shell-outs never sit on the IP
// broadcast path; the last-known value rides along with every ip:status.
let currentLink: { type: 'wifi' | 'wired' | 'tunnel' | 'unknown'; name: string } = { type: 'unknown', name: '' }
// What detectLink read, before network.showWifiName decides whether the SSID
// may reach a surface. Kept so turning the setting off applies at once.
let detectedLink: NetworkLink = { type: 'unknown', name: '' }
let showWifiName = false
function publishLink(): void {
  currentLink = linkForDisplay(detectedLink, showWifiName)
  // Push the link into the IP producer so the next IPChangeSignal carries it —
  // IPPolicy's `lanSafety` verdict pathway (ea G-A4) reads the signal's link.
  alertRuntime.setLink(currentLink)
}
let linkTimer: ReturnType<typeof setInterval> | null = null

// Whether RedLog keeps a macOS Dock icon. Showing the overlay flips the app to an
// accessory (no Dock icon); this lets the operator choose to keep it (default) or
// run Dock-less. Applied on overlay show and on settings change.
let keepDockIcon = true
function applyDock(): void {
  if (process.platform !== 'darwin') return
  if (keepDockIcon) app.dock?.show()
  else app.dock?.hide()
}
function startLinkMonitor(): void {
  const refresh = (): void => {
    detectLink()
      .then((l) => {
        const shown = currentLink
        detectedLink = l
        publishLink()
        // The link reaches the HUD and the IP card inside ip:status. A link
        // read after a status went out would otherwise wait for the next IP
        // check, up to a minute, with no network named beside the address.
        if (shown.type !== currentLink.type || shown.name !== currentLink.name) broadcastIPStatus(alertRuntime.ipStatus())
      })
      .catch(() => {})
  }
  refresh()
  if (linkTimer) clearInterval(linkTimer)
  linkTimer = setInterval(refresh, 20_000)
}

// Broadcast the composed IPStatusShape to renderer + overlay on every producer
// tick. The audit event for a verdict change is written by the ChainEmitter
// surface — the old `system.ip_transition` write here was duplicative and
// caused two rows per real change, so it's gone. `ip:status` stays as an IPC
// name for compat with existing preload code.
function broadcastIPStatus(status: IPStatusShape): void {
  const s = { ...status, link: currentLink }
  send(mainWindow, 'ip:status', s)
  send(overlayWindow, 'ip:status', s)

  // §8: an exposed IP is the one condition allowed to override the operator's
  // own HUD preferences. A hidden HUD is shown, pass-through comes off and the
  // window goes fully opaque, because the failure being prevented is an
  // operator working through a HUD they had ghosted or closed and never seeing
  // that their real address is out.
  handleIpExposedChange(status.ipSafety === 'exposed')
}

// Log the security-relevant fields that changed on config:save. Cosmetic changes
// (Dock icon, HUD flash toggle) stay silent — we only record settings that would
// affect enforcement or attribution if silently loosened.
function logConfigDiff(oldCfg: RedLogConfig, newCfg: RedLogConfig): string | null {
  const open = projectRuntime.current()
  if (!open) return null
  const changed = diffSecurityConfig(oldCfg, newCfg)
  if (Object.keys(changed).length === 0) return null
  try {
    const ev = insertEvent('system', {
      subtype: 'config_changed',
      changed,
      description: `Config changed: ${Object.keys(changed).join(', ')}`
    }, open)
    if (ev) eventBus.publish(ev)
    // Returned so a scope recompute triggered by this save can cite the row
    // that recorded the change, rather than appearing to happen for no reason.
    return ev?.id ?? null
  } catch { /* additive */ }
  return null
}

// ─── Scope recompute scheduling (design turn 8a) ────────────────────────────
//
// The save is the only door. That is deliberate: TargetView's 〈+ 範圍〉 chip
// widens scope through a toast that defers the write for eight seconds and
// cancels on undo, so hanging the recompute off the click would re-judge the
// corpus for a change the operator then took back.
//
// Three gates, and each exists because of a real edit an operator makes:
//   • trailing debounce — Settings auto-saves on a 350 ms debounce and the
//     scope file is a free-text field, so typing a path produces a save per
//     keystroke burst.
//   • project bail — a queued job must never write into the next project's
//     chain.
//   • hash gate — the run itself skips when the boundary did not actually move.
const RECOMPUTE_DEBOUNCE_MS = 2000
let recomputeTimer: NodeJS.Timeout | null = null
let recomputePending: { projectId: string; before: ScopeSnapshot; configChangedId: string | null } | null = null
let recomputeRunning = false

function scheduleScopeRecompute(before: ScopeSnapshot, configChangedId: string | null): void {
  const project = projectRuntime.project()
  if (!project) return
  // Coalesce to the EARLIEST before-state of the burst: a→b→c is one boundary
  // move from a to c, and comparing c against b would report the wrong delta.
  if (!recomputePending || recomputePending.projectId !== project.id) {
    recomputePending = { projectId: project.id, before, configChangedId }
  } else if (configChangedId) {
    recomputePending.configChangedId = configChangedId
  }
  if (recomputeTimer) clearTimeout(recomputeTimer)
  recomputeTimer = setTimeout(() => { void runPendingRecompute() }, RECOMPUTE_DEBOUNCE_MS)
}

async function runPendingRecompute(): Promise<void> {
  const job = recomputePending
  recomputeTimer = null
  if (!job || recomputeRunning) return
  // By id, not by object: renaming a project replaces the runtime's project
  // with a fresh object for the same engagement, and a reference test would
  // read that as a project switch and drop the queued recompute.
  const running = projectRuntime.current()
  const project = projectRuntime.project()
  if (!project || project.id !== job.projectId || !running) { recomputePending = null; return }
  recomputePending = null
  recomputeRunning = true
  try {
    const config = loadConfig(getProjectPath(project))
    const snap = snapshotScope(config)
    await runScopeRecompute({
      before: job.before,
      after: { targets: snap.targets, excludeTargets: snap.excludeTargets, alertFloor: alertFloorFor(config.scope?.warnOnViolation) },
      engagementId: config.engagement.id,
      operatorId: config.operator.id,
      configChangedEventId: job.configChangedId,
      scopeFile: snap.scopeFile ? { path: snap.scopeFile, sha256: snap.scopeFileSha256, entries: snap.scopeFileEntries } : null,
      // It yields between reading and writing; a switch in between must not
      // land this project's re-judgement in the next one's chain.
      signal: running.signal
    })
  } catch (e) {
    // A recompute failure must never fail the save that triggered it.
    noteDbError('scope-recompute', e)
  } finally {
    recomputeRunning = false
  }
}

// Compress an OpsecStateDelta into a one-line human description for the event
// row. Prioritized: VPN state comes first (biggest OPSEC impact), then MAC
// (randomization signal), then DNS (leak signal), then hostname.
function startProject(project: ProjectMeta): void {
  // Opening is the one moment the renderer can do nothing but wait: every IPC
  // it needs queues behind this function. A number in the log is what turns
  // "it hung for a few seconds" into a phase to look at.
  const openedAt = Date.now()
  // Prepare configuration before closing the current project. A failed read
  // or write must not leave a new binding (or discard the usable old one).
  // A config.yaml that is there but unusable throws here, untouched: its
  // defaults are not its settings.
  const projectDir = getProjectPath(project)
  const config = prepareOpenConfig(projectDir)
  if (projectRuntime.current()) stopProject()
  const opening = projectRuntime.begin(project, { engagementId: config.engagement.id, operatorId: config.operator.id })
  try {
    initDB(projectDir)
    restrictProjectDirs(projectDir)
    bindDBEngagement(config.engagement.id)
    projectQueries.start({ projectDir, engagementId: opening.engagementId, generation: opening.generation }, opening.signal)
    // An old project's 「不匯出」 side table moves onto the chain once (Spec 077
    // ruling 31). A failure keeps the table and the next open tries again; it
    // does not fail the open.
    try {
      const carried = carryOverDoNotExport({ engagementId: opening.engagementId, operatorId: opening.operatorId })
      if (carried && (carried.ids > 0 || carried.skipped > 0)) console.log(`[project] carried ${carried.ids} do-not-export marks onto the chain in ${carried.marks} mark rows${carried.skipped > 0 ? `; skipped ${carried.skipped} that name no row` : ''}`)
    } catch (carryError) {
      noteDbError('delivery-carry-over', carryError)
      console.error('[project] do-not-export carry-over failed; the table stays and the next open retries:', carryError)
    }
    try { reconcileDeliveryRules({ engagementId: opening.engagementId, operatorId: opening.operatorId }) }
    catch (error) { noteDbError('delivery-rules-audit', error) }
    startProjectResources(project, projectDir, config, opening)
    // The 書籤 table of an older build becomes marks on the chain once (D11,
    // ruling 35): one marker per bookmark, not exported until the operator says
    // so. It sits after startProjectResources because it detects secrets with this
    // project's redaction rules, which that call applies. A failure keeps the
    // table and the next open tries again; it does not fail the open.
    try {
      const moved = migrateBookmarksToMarks({ engagementId: opening.engagementId, operatorId: opening.operatorId })
      if (moved && moved.bookmarks > 0) console.log(`[project] moved ${moved.bookmarks} bookmark(s) onto the chain as marks, withheld from export in ${moved.marks} mark row(s)`)
    } catch (migrateError) {
      noteDbError('bookmark-migration', migrateError)
      console.error('[project] bookmark migration failed; the table stays and the next open retries:', migrateError)
    }
    // Publish the shell identity only after synchronous initialization succeeds.
    writeSpoolIdentity(opening)
    projectRuntime.activate(opening)
  } catch (error) {
    try { stopProject() } catch (cleanupError) {
      console.error('[project] rollback failed:', cleanupError)
    }
    throw error
  }
  console.log(`[project] opened in ${Date.now() - openedAt}ms`)
}

function startProjectResources(project: ProjectMeta, projectDir: string, config: RedLogConfig, opening: ProjectContext): void {
  // The HUD's settings are the operator's, not this project's: an `overlay:`
  // block in its config.yaml seeds them if there are none yet, and is
  // otherwise ignored. Applied below, once the HUD window exists.
  const hud = openHudPrefs((config as { overlay?: unknown }).overlay)
  // The open's own work between config steps. The config steps themselves —
  // what each subsystem is given, and in which order — are in
  // main/config-apply.ts, shared with every later save.
  const resetProjectCaches = (): void => {
    invalidateObservationCount()
    resetVisibilitySignalsCache()
    recomputePending = null
  }
  const loadPlugins = (): void => {
    // v0.8.2: wire the `tailers` plugin contribution to the tailer host so
    // bundled plugins can register `TailerAdapter`s via plugin.json instead
    // of hard-coded main-init calls. Duck-typed on the core side to avoid
    // pulling main → services into core; the cast here is safe because the
    // contributor loader already validates `adapter.agentKind: string`.
    const kindByPlugin = new Map<string, string>()
    setTailerContributionSink(
      (pluginId: string, adapter: TailerLike) => {
        kindByPlugin.set(pluginId, adapter.agentKind)
        registerTailerAdapter(adapter as unknown as TailerAdapter)
      },
      (pluginId: string) => {
        const kind = kindByPlugin.get(pluginId)
        if (kind) {
          unregisterTailerAdapter(kind)
          kindByPlugin.delete(pluginId)
        }
      }
    )
    // Load plugins after core config so their 🟢 contributions (loot/redaction/
    // target/event-type/capture) layer on top. 🔴 code plugins only start if the
    // trust gate already passed.
    try {
      const psum = initPlugins()
      if (psum.total > 0) console.log(`[plugins] ${psum.active} active, ${psum.needsConsent} need consent, ${psum.errors} errors`)
    } catch (e) { console.error('[plugins] init failed:', e) }
  }

  const wireTerminalIngest = (): void => {
    configureTerminalProxy(() => {
      const status = managedHttpProxy.status()
      return loadConfig(getProjectDir()).httpCapture?.routeTerminals === true && status.state === 'running' ? status.url : null
    })
    // v0.9.6 (T2): core/ can't import main/, so hand the live cast position in.
    setCastProbe(getCastPosition)
  }

  const startProjectServices = (): void => {
    // Retention sweeps for every store under `config.retention` (Spec 028).
    // All default to 0 (keep forever); a positive `keepDays` / `maxBytes` makes
    // the sweep run on every project open and append an audit event per deletion.
    try {
      // v0.9.4 P0-4: statically imported. This used to be a runtime
      // `require('../core/retention')`, which rollup cannot see through — the
      // module was never bundled and the literal require survived into
      // out/main/index.js, where it resolved against a non-existent out/core/.
      // Every packaged build threw MODULE_NOT_FOUND into the catch below, so
      // cast and screenshot keep-days silently did nothing and the
      // cast_pruned / screenshot_pruned audit events were never written. Unit
      // tests missed it because they import core/retention directly.
      const swept = sweepRetention(config, opening)
      if (swept.cast > 0 || swept.screenshots > 0 || swept.httpBodies > 0) {
        console.log(`[retention] pruned ${swept.cast} .cast file(s) + ${swept.screenshots} screenshot(s) + ${swept.httpBodies} http body file(s)`)
      }
      // Size-pressure eviction of the body store, after the age sweep — whatever
      // aged out has already gone, so this only reaches live-but-cold bodies.
      const evicted = sweepBodyStore(config, opening)
      if (evicted.evicted > 0 || evicted.shortfallBytes > 0) {
        console.log(`[retention] evicted ${evicted.evicted} body file(s) under disk pressure` +
          (evicted.shortfallBytes > 0 ? ` (still ${evicted.shortfallBytes} bytes over budget; in-scope bodies kept)` : ''))
      }
      // §3b: same scope-pinned size-pressure eviction for the cast + screenshot
      // stores. Off by default (budget 0); when set, out-of-scope recordings go
      // before in-scope evidence instead of purely by age.
      for (const kind of ['cast', 'screenshot'] as const) {
        const ev = sweepArtifactStore(kind, config, opening)
        if (ev.evicted > 0 || ev.shortfallBytes > 0) {
          console.log(`[retention] evicted ${ev.evicted} ${kind} file(s) under disk pressure` +
            (ev.shortfallBytes > 0 ? ` (still ${ev.shortfallBytes} bytes over budget; in-scope ${kind}s kept)` : ''))
        }
      }
      // v0.13.0: row-level logged-tier sweep (docs/design/DESIGN-logged-tier-retention.md).
      // Runs on project open AND periodically — see the interval below.
      const loggedSwept = sweepLoggedTier(config.retention?.loggedTier, opening)
      if (loggedSwept.deleted > 0) {
        console.log(`[retention] pruned ${loggedSwept.deleted} logged-tier row(s), freed ~${(loggedSwept.bytesFreed / 1024 / 1024).toFixed(1)} MB`)
      }
      // Periodic timer — the design doc's §5.1 rationale: cast/screenshot
      // sweep runs only on project open because operators close/reopen
      // during a long engagement, but logged-tier can grow 20-40 GB DURING
      // a nine-hour engagement day. Every N hours we re-sweep in-process.
      const sweepIntervalHours = config.retention?.loggedTier?.sweepIntervalHours ?? 24
      if (sweepIntervalHours > 0) {
        projectRuntime.setInterval(opening, () => {
          try {
            const tick = sweepLoggedTier(config.retention?.loggedTier, opening)
            if (tick.deleted > 0) {
              console.log(`[retention] periodic sweep: ${tick.deleted} logged-tier row(s) pruned, freed ~${(tick.bytesFreed / 1024 / 1024).toFixed(1)} MB`)
            }
          } catch (e) { console.error('[retention] periodic sweep failed:', e) }
        }, sweepIntervalHours * 3600 * 1000)
      }
    } catch (e) { console.error('[retention] sweep failed:', e) }

    // Recover any terminal sessions from a prior app run whose session_end never
    // landed (crash / kill / disk full mid-write). Writes a synthetic session_end
    // tagged recovered=true so the audit chain gets its close signal and the
    // Timeline no longer shows a terminal that "never closed" (v0.6.86 P3).
    try {
      const n = recoverOrphanSessions()
      if (n > 0) console.log(`[terminal] recovered ${n} orphan session(s)`)
    } catch (e) { console.error('[terminal] orphan recovery failed:', e) }
    resumeTerminalRecordings()

    // Fill the shell catalog in the background so the picker opens instantly.
    // Not awaited: on Windows it enumerates WSL, and nothing here depends on
    // the answer (#100 is the reason that distinction matters).
    void discoverShells().catch(() => { /* probing is best effort */ })

    // Replay only records belonging to the active engagement. Mismatches remain
    // recoverable on disk and are picked up when their owning project opens.
    // What a file becomes — written, quarantined, counted — is decided in
    // core/spool-drain.ts, where the tests run the same code.
    // One drain, every slice of it, counts what it did not write once, at its
    // end: one gap row per reason per drain.
    let spoolSession: SpoolDrainSession | null = null
    const externalCommands = watchExternalCommands({ identity: opening, spoolDirectory: pendingSpoolDirectory(homedir()) })
    // Runs inside projectRuntime.close(), the first step of stopProject: the
    // database and the identity are still this project's. A quit is not a
    // switch: will-quit has already run killAllTerminals, and forceQuit is set
    // by before-quit. Nothing is written then; the next open decides by the pid.
    // The rollback of an open that failed is not a switch either: the operator
    // was never in this project, so its record is left as it was found.
    projectRuntime.onStop(opening, () => {
      try {
        if (!forceQuit && projectRuntime.wasActivated(opening)) {
          const n = externalCommands.closeForProjectSwitch()
          if (n > 0) console.log(`[terminal] closed ${n} command(s) left running by the project switch`)
        }
      } catch (e) { console.error('[terminal] project-switch boundary failed:', e) }
      externalCommands.stop()
    })
    const drainSpool = (limit = Number.POSITIVE_INFINITY, after = ''): string | null => {
      if (!projectRuntime.isCurrent(opening)) return null
      if (after === '') {
        // A proxy killed while it held events left a bound on disk (#291). Into
        // the spool with it, so its own project gets the gap and no other does.
        reapInflightMarkers(inflightMarkerDirectory(homedir()), pendingSpoolDirectory(homedir()))
        spoolSession = new SpoolDrainSession(opening)
      }
      const run = drainSpoolOnce(pendingSpoolDirectory(homedir()), opening, limit, after, {}, spoolSession ?? undefined)
      if (!run) return null
      if (run.replayed > 0) console.log(`[hook-spool] replayed ${run.replayed} spooled event(s)`)
      return run.last
    }
    const finishSpoolDrain = (): void => {
      const session = spoolSession
      spoolSession = null
      // A project that closed mid-drain counts nothing; its files stay.
      if (session && projectRuntime.isCurrent(opening)) session.commit()
      // Files of unknown owner it already moved go back, uncounted.
      else session?.abandon()
      // After the files this drain could replay: a command whose shell is gone
      // and whose result is not waiting in the spool gets its boundary (#857).
      try {
        if (projectRuntime.isCurrent(opening)) {
          const n = externalCommands.sweep()
          if (n > 0) console.log(`[terminal] closed ${n} command(s) whose shell is gone`)
        }
      } catch (e) { console.error('[terminal] interrupted-command sweep failed:', e) }
    }
    // The API shares this thread, so no drain holds it: the open starts one
    // that replays everything waiting ten files a turn once the open has
    // returned, and every 30 s the same drain looks at up to two hundred more
    // (Spec 071 FR-069; #291).
    startSpoolDrain({
      drainOnce: drainSpool, finish: finishSpoolDrain, total: 200, slice: 10, isCurrent: () => projectRuntime.isCurrent(opening),
      repeat: (tick) => projectRuntime.setInterval(opening, tick, 30_000)
    })

    alertRuntime.start()
    startLinkMonitor()
    configureOpsecMonitor((delta, current) => {
      if (!projectRuntime.isCurrent(opening)) return
      try {
        const ev = insertEvent('system', {
          subtype: 'opsec_state_changed',
          changed: delta,
          current: { vpnInterfaces: current.vpnInterfaces, primaryMac: current.primaryMac, primaryAdapter: current.primaryAdapter, hostname: current.hostname, dnsServers: current.dnsServers },
          description: describeOpsecDelta(delta)
        }, opening)
        if (ev) eventBus.publish(ev)
      } catch { /* additive */ }
    })
    startOpsecMonitor()
  }

  // Everything the config decides, in the order open has always run it, with
  // the work above slotted between: plugins load after loot and redaction so
  // their contributions layer on top, and the AI sources they gate are
  // decided after the plugins are listed.
  configApplier.apply({
    reason: 'open', identity: opening, next: config,
    hooks: { resetProjectCaches, loadPlugins, wireTerminalIngest, startProjectServices }
  })

  configureApi({
    engagementId: opening.engagementId,
    operatorId: opening.operatorId,
    operatorName: config.operator.name,
    testHooks: testHooks.e2e,
    configLoader: {
      getConfig: () => loadConfig(projectDir),
      getTargets: () => loadConfig(projectDir).scope.targets
    },
    lootDetector: lootDetector,
    screenshotAgent: screenshotAgent,
    bundleExporter: apiBundleExporter,
    alertRuntime,
    // #220: capture checks go to the screen that asked for them, not to the
    // record.
    httpVerifySink: (report) => {
      managedHttpProxy.noteVerification(report)
      const status = managedHttpProxy.status()
      if (report.scheme === 'https' && projectRuntime.isCurrent(opening) && status.httpsVerification?.receivedAt === report.receivedAt && status.httpsVerification?.nonce === report.nonce
        && !report.rejected && status.caFingerprint && status.url && status.sourceInstance) {
        const context = verificationContext(loadConfig(projectDir), status)
        const evidence: HttpVerificationEvidence = {
          version: 1, projectId: project.id, clientIdentity: null, clientLabel: clientLabel(report.userAgent),
          endpoint: status.url, caFingerprint: status.caFingerprint.sha256, routing: context.routing,
          sourceInstance: status.sourceInstance, verifiedAt: report.receivedAt, captureVerified: true,
          // An unidentifiable client can prove capture without granting durable CA trust.
          caTrustVerified: false
        }
        try { httpVerificationHistory.append(projectDir, evidence) }
        catch (error) { console.error('[http-verification] history not saved:', error) }
      }
      send(mainWindow, 'httpCapture:verify', report)
    }
  })
  onApiProjectOpen()

  // session_start, then what the record needs about recording: pause lives in
  // memory, not in the project (core/recording-state-marker). A marker that
  // fails to write must not stop the project opening; it is reported and
  // retried (the spool drain reads it, and starts on a later turn of the event
  // loop, after these).
  recordProjectOpen({
    sessionStart: () => { insertEvent('system', { subtype: 'session_start' }, opening) },
    write: (data, occurredAt) => writeRecordingMarker(opening, data, occurredAt),
    paused: eventBus.paused,
    onError: (error: unknown) => noteDbError('recording-marker', error),
    schedule: (retry: () => void, ms: number) => projectRuntime.setTimeout(opening, retry, ms),
    isCurrent: () => projectRuntime.isCurrent(opening)
  })

  // Record the mode alongside project open so the timeline explains
  // intentional gaps in anchoring.
  // A save that switches it later goes through the applier's `airgap` step,
  // which does the same to the updater and these two loops.
  const airgap = config.network?.offline === true
  setUpdaterAirgap(airgap)
  recordAirgap(airgapEvent(airgap), opening)
  if (airgap) {
    stopAnchorLoop()
    stopNtpLoop()
  } else {
    startAnchorLoop()
    startNtpLoop()
  }

  // The first launch after an update restart writes down what happened, judged
  // by the version now running, in the project that was open when it began.
  // Additive: a record that fails to write must not stop the project opening,
  // and the marker stays until it is written.
  try {
    const marker = readUpdateMarker(app.getPath('userData'))
    if (marker && (marker.projectDir === null || marker.projectDir === getProjectDir())) {
      const outcome = judgeUpdateOutcome(marker, app.getVersion())
      if (marker.method === 'manual' && outcome.kind === 'not-applied') {
        // The operator only went to the download page. Nothing was restarted,
        // so there is no event to write for an update that did not happen; About
        // keeps saying it is not finished until the running version moves.
      } else if (marker.projectDir === null || recordUpdateOutcome(outcome, opening)) {
        clearUpdateMarker(app.getPath('userData'))
        setUpdateOutcome(outcome)
        send(mainWindow, 'app:updateOutcomeReady')
      }
    }
  } catch (e) { console.warn('[updater] could not record the update outcome:', (e as Error).message) }

  // v0.6.89 P1-A: read-path sampling verify. On open, take a big (100)
  // sample immediately so the operator sees an early signal if the chain
  // was tampered with while the app was closed. After that, take a small
  // (50) sample every 5 minutes for continuous silent detection.
  //
  // On a sample failure we (1) surface via capture-health (verdict → dark
  // for the TTL window) and (2) chain a `system.chain_sample_broken` event
  // so the audit trail records the detection itself. Cleared previous
  // broken state on a clean open so a fresh project doesn't inherit the
  // last one's dark verdict.
  clearSampleBroken()
  try {
    const first = verifyRandomSample(100)
    if (!first.ok) {
      // v0.7.6 H3: include the broken row's own timestamp so the Dashboard
      // can tell "6d old pre-tailer historical row" from "fresh regression."
      const brokenRow = first.brokenAtEventId ? queryEventById(first.brokenAtEventId) : null
      noteSampleBroken({
        eventId: first.brokenAtEventId || '',
        reason: first.brokenReason || 'unknown',
        eventTimestamp: brokenRow?.timestamp
      })
      try {
        const ev = insertEvent('system', {
          subtype: 'chain_sample_broken',
          eventId: first.brokenAtEventId,
          reason: first.brokenReason,
          sampled: first.sampled
        }, opening)
        if (ev) eventBus.publish(ev)
      } catch { /* noteSampleBroken already surfaces via capture-health */ }
    }
  } catch (e) { console.error('[chain-sample] initial verify failed:', e) }

  // v0.6.89 P1-A: keep sampling while the project is open; the on-demand
  // verify button is too easy to skip.
  projectRuntime.setInterval(opening, () => {
    try {
      const result = verifyRandomSample(50)
      if (!result.ok) {
        const brokenRow = result.brokenAtEventId ? queryEventById(result.brokenAtEventId) : null
        noteSampleBroken({
          eventId: result.brokenAtEventId || '',
          reason: result.brokenReason || 'unknown',
          eventTimestamp: brokenRow?.timestamp
        })
        try {
          const ev = insertEvent('system', {
            subtype: 'chain_sample_broken',
            eventId: result.brokenAtEventId,
            reason: result.brokenReason,
            sampled: result.sampled
          }, opening)
          if (ev) eventBus.publish(ev)
        } catch { /* */ }
      }
    } catch { /* transient sqlite errors already surface through DB error path */ }
  }, 5 * 60 * 1000)

  // Every open honours autoShow, not only the first: closing a project hides
  // the HUD (stopProject), so this is what brings it back.
  const showHud = hud.autoShow && !testHooks.hideHud
  if (!overlayWindow) {
    overlayWindow = createOverlayWindow(loadOverlayPosition(), { show: showHud })
    bindOverlayReleaseShortcut(overlayWindow.webContents)
    // Every way the HUD is shown or hidden (tray, HUD button, project close)
    // ends in one of these, and the release chord follows its visibility.
    overlayWindow.on('show', syncReleaseShortcut)
    overlayWindow.on('hide', syncReleaseShortcut)
    overlayWindow.on('closed', syncReleaseShortcut)
    // §8: remember where the operator put it, per display. `moved` fires
    // throughout a drag, so debounce to the end of it.
    let moveTimer: ReturnType<typeof setTimeout> | null = null
    overlayWindow.on('moved', () => {
      if (moveTimer) clearTimeout(moveTimer)
      moveTimer = setTimeout(() => { if (overlayWindow) saveOverlayPosition(overlayWindow) }, 400)
    })
    // The overlay joins all Spaces / floats over fullscreen, which flips the app
    // to an accessory on macOS and drops the Dock icon. Re-apply the operator's
    // Dock preference whenever the overlay appears so it isn't silently changed.
    if (process.platform === 'darwin') {
      overlayWindow.on('show', applyDock)
      setTimeout(applyDock, 250)
    }
  } else if (showHud && !overlayWindow.isDestroyed() && !overlayWindow.isVisible()) {
    overlayWindow.showInactive()
    send(mainWindow, 'overlay:visibilityChanged', true)
  }
  // Dock, tray menu, and the HUD's own settings and pass-through.
  applyHudPrefs()
  if (tray) setTrayRecording(tray, !eventBus.paused)

  // Opening a project starts no HTTP capture. mitmdump is spawned only by the
  // `httpCapture:start` handler or by launching the capture browser (Spec 019,
  // owner decision D7).
  // Bring the recording index up to date in the background. Idempotent and
  // cheap when nothing changed — it hashes each cast and skips matches — so
  // running it on every open is what keeps a project that was recorded by an
  // older build, restored from a backup, or written to while RedLog was shut
  // searchable without anyone having to know to ask.
  //
  // Not awaited: a first index of an engagement's worth of recordings takes
  // real time, and holding project-open on it would trade a visible stall for
  // an invisible one. The UI reads `casts:status` and says how much is still
  // pending, which is the honest version of the same information.
  void backfillCastIndex(projectDir, undefined, opening.signal)
    .catch(() => { /* index is rebuildable; never block opening a project */ })
  // Queue saved-content indexing on open so it can make progress before the
  // first search. Each slice runs after project-open returns to the event loop.
  startHttpBodyIndexCatchUp(projectDir, {
    isCurrent: () => projectRuntime.isCurrent(opening),
    onError: (error) => noteDbError('http-body-index', error)
  })
}

function stopProject(): void {
  // Every cleanup must run even if an earlier source or partially initialized
  // store throws. In particular, never retain an API/spool binding after a
  // failed open. Preserve the first error for the caller.
  let failed = false
  let firstError: unknown
  const clean = (action: () => unknown): void => {
    try { action() } catch (error) {
      if (!failed) { failed = true; firstError = error }
      console.error('[project] cleanup failed:', error)
    }
  }
  // First, so nothing this open started can begin anything new while the
  // rest of it is taken down: aborts its signal and stops its timers.
  clean(() => projectRuntime.close())
  clean(() => configApplier.reset())
  clean(onApiProjectClose)
  clean(clearSpoolIdentity)
  // The capture browser's profile is this project's (`<project>/browser-profile`):
  // its cookies and sign-ins belong to this engagement. Left open, it sent the
  // next project HTTP through the restarted proxy while its navigations went
  // unrecorded. It closes with its project; the exit listener tells the UI.
  clean(stopBrowser)
  clean(() => stopManagedHttpCapture(false))
  clean(stopAnchorLoop)
  clean(stopNtpLoop)
  if (recomputeTimer) { clearTimeout(recomputeTimer); recomputeTimer = null }
  recomputePending = null
  clean(() => alertRuntime.stop())
  clean(stopFileWatcher)
  clean(stopProcessMonitor)
  clean(stopConnectionMonitor)
  clean(stopPowershellTranscript)
  clean(stopAgentTailer)
  clean(stopCdpMonitor)
  clean(stopOpsecMonitor)
  clean(() => screenshotAgent.stop())
  clean(closeCastIndex)
  clean(closeHttpBodyIndex)
  // Finish each binding while its DB is still open; the shell survives.
  clean(detachTerminalRecordings)
  clean(closeDB)
  clean(resetBodiesDirCache)
  clean(resetCausesResolver)
  // With no project nothing is recorded, so nothing may say it is: the HUD's
  // REC and its frozen IP verdict go away (the next open shows it again per
  // autoShow) and the tray goes to its idle icon. The exposure is forgotten
  // with the verdict, so the next project's first exposed tick is a change.
  clean(() => handleIpExposedChange(false))
  clean(() => {
    if (overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible()) {
      overlayWindow.hide()
      syncReleaseShortcut()
      send(mainWindow, 'overlay:visibilityChanged', false)
    }
  })
  clean(() => { if (tray) setTrayRecording(tray, null) })
  if (failed) throw firstError
}

// e2e only: keep Electron's own state under the temp HOME. `HOME` does not
// move userData on macOS (it comes from the account's Library), so every run
// shared ~/Library/Application Support/Electron with the developer's own dev
// app and with every earlier run. Chromium stores a per-URL zoom level there;
// one left at 380% made every later run render at half width, under the
// layout's narrow breakpoint, where the Settings sidebar is a <select> and
// `[data-settings-page]` does not exist. Linux CI honours HOME and never saw it.
// Must run before the single-instance lock, which also lives in userData.
if (testHooks.e2e) {
  app.setPath('userData', path.join(homedir(), '.electron-user-data'))
}

// The uninstaller runs the installed app once with this flag, before it deletes
// the files the hooks point at (resources/installer.nsh): take every enrolment
// out of its rc or profile, then exit. No window, no lock — whether another
// RedLog is still running does not change what has to be removed.
const removingHooks = process.argv.includes('--remove-hooks')
if (removingHooks) {
  void removeWslHooks()
    .then((wsl) => {
      debugLog('hooks', 'removed on uninstall', [...removeInstalledHooks(), ...wsl].join(',') || 'none')
      debugLog('hooks', 'runtime state removed on uninstall', removeRuntimeStateOnUninstall(path.join(homedir(), '.redlog')).join(',') || 'none')
    })
    .catch((e) => debugLog('hooks', 'remove on uninstall failed', (e as Error).message))
    .finally(() => app.exit(0))
}

// One RedLog at a time. Two instances race for port 6660 and clobber each
// other's ~/.redlog/api-token, which breaks hooks/CLI/MCP and can wedge the UI.
// A second launch just focuses the window that's already open.
const gotSingleInstanceLock = !removingHooks && app.requestSingleInstanceLock()
if (!gotSingleInstanceLock && !removingHooks) {
  app.quit()
}

// Dock / Finder launches inherit a minimal PATH; widen it from the login shell
// (src/main/login-path.ts) without blocking the window. Tool lookups that ran
// before it settled are cached, so drop those caches once PATH changes.
const loginPathReady: Promise<void> = gotSingleInstanceLock
  ? applyLoginPath()
    .then((changed) => { if (changed) { invalidateHooksCache(); invalidateHooksDetectCache() } })
    .catch(() => { /* PATH stays as launched */ })
  : Promise.resolve()

// #499 PR B. Which tools this machine has: RedLog's own PATH lookup, run on a
// trigger and never per command, joined to the reports the shells write. Read
// by the Tool Settings panel; it feeds nothing that decides how a command is
// recorded.
const toolDetector = createToolDetector({
  home: homedir(),
  platform: process.platform,
  env: () => process.env,
  profiles: () => knownProfiles(undefined, readContributedProfiles()),
  log: (line) => debugLog('tools', 'scan', line)
})
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
})

// v0.6.97 B: `redlog-screenshot://` privileged scheme — MUST be registered
// BEFORE app.whenReady() or Chromium won't grant it URL-loading permissions
// (image src, fetch, etc). The `protocol.handle` implementation lives inside
// the ready block below where getProjectDir() is safe to call.
protocol.registerSchemesAsPrivileged([
  { scheme: 'redlog-screenshot', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return
  electronApp.setAppUserModelId('com.redlog')
  debugLog('app', 'start', `version=${typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'} platform=${process.platform}-${process.arch} packaged=${app.isPackaged}`)
  setAppVersion(typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev')

  // Installs made before modes were passed at creation: ~/.redlog and what is
  // under it become owner-only, and a first run creates it that way.
  restrictRedlogHome()

  // Before any terminal opens: an enrolled shell sources ~/.redlog, and an
  // upgrade does not touch it otherwise.
  const refreshedHooks = refreshInstalledHooks()
  if (refreshedHooks.length) debugLog('hooks', 'refreshed', refreshedHooks.join(','))

  // Behind the login PATH, and not awaited: this must never hold up startup.
  void loginPathReady.then(() => toolDetector.rescan('startup')).catch((e) => debugLog('tools', 'startup detection failed', (e as Error).message))

  startApiServer(6660).catch((err) => console.error('[api] failed to start:', err))

  // v0.6.97 B: serve screenshots via a custom protocol instead of piping
  // 33%-inflated base64 data URIs through IPC. Renderer uses
  // `<img src="redlog-screenshot://<filename>">` and Chromium streams the
  // bytes directly from disk. Only a regular file in <project>/screenshots is
  // served, so `redlog-screenshot://../../.ssh/id_ed25519` and a link planted
  // in that folder are both refused.
  protocol.handle('redlog-screenshot', async (req) => {
    try {
      // Name checks and real-path containment (no links): screenshot-protocol.ts.
      const target = screenshotRequestFile(req.url, getProjectDir())
      if ('status' in target) return new Response('', { status: target.status })
      const resolved = target.file
      // v0.6.100 F4: async read. With v0.6.98 A lazy-loading, 500 thumbs
      // burst-fire requests as ScreenshotsView scrolls — each 800KB-1.5MB
      // JPEG readFileSync blocked the main thread 5-15ms (same reason
      // v0.6.97 D moved screenshot-agent writes off main). libuv thread
      // pool handles the syscall.
      const buf = await fs.promises.readFile(resolved)
      return new Response(buf, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
    } catch { return new Response('', { status: 404 }) }
  })

  // Guarantee a Dock presence on macOS. A CLI-launched dev build (electron-vite)
  // registers as an accessory (UIElement) and gets no Dock icon; force 'regular'
  // so RedLog always shows in the Dock, matching the packaged app.
  if (process.platform === 'darwin') app.dock?.show()

  // Content-Security-Policy. windows.ts blocks navigation off our own origin;
  // this caps what the loaded document may fetch/execute, so a captured link or
  // an evidence body rendered into the DOM can't pull remote script. Delivered
  // as a header (not a <meta> tag) so prod file:// stays locked to 'self' while
  // dev permits Vite's inline HMR preamble + websocket. Both renderer entries
  // share defaultSession, so one handler covers index.html and overlay.html.
  //
  // Stamps every response and strips any prior CSP first: stamping unconditionally
  // guarantees the document is covered however file:// classifies its request,
  // and a CSP header on the harmless redlog-screenshot image subresource is
  // ignored by the browser. This is the item flagged 'needs runtime validation'
  // — confirm the header is actually delivered on the packaged file:// load
  // (see the verify steps), because the failure mode here is fail-open.
  const csp = contentSecurityPolicy({ dev: is.dev, rendererUrl: process.env['ELECTRON_RENDERER_URL'] })
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    const headers: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(details.responseHeaders ?? {})) {
      if (k.toLowerCase() === 'content-security-policy') continue
      headers[k] = Array.isArray(v) ? v : [String(v)]
    }
    headers['Content-Security-Policy'] = [csp]
    cb({ responseHeaders: headers })
  })

  // Allow the renderer's opt-in geolocation request (Settings ▸ 網路 ▸ show Wi-Fi
  // name). Granting macOS Location Services un-redacts the SSID for `ipconfig`.
  // Nothing else is permitted.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'geolocation')
  })

  const savedState = loadWindowState()
  // Only onto a display that exists. The saved position outlives the monitor
  // it was saved on — unplug one, rearrange them, or reconnect over RDP into a
  // different desktop geometry, and the window opens off the screen: running,
  // in the task bar, drawing nothing. See window-bounds.ts.
  mainWindow = createMainWindow(
    visibleWindowBounds(savedState?.bounds, screen.getAllDisplays().map((d) => d.workArea))
  )
  bindOverlayReleaseShortcut(mainWindow.webContents)
  // Read here, ahead of the renderer, so a focused terminal cannot take it.
  // app.quit() goes through before-quit, which asks when something is live.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (!isQuitChord(input, process.platform)) return
    event.preventDefault()
    app.quit()
  })
  if (savedState?.isMaximized) mainWindow.maximize()

  setTerminalWindow(mainWindow)

  mainWindow.on('resize', () => { if (mainWindow) debouncedSaveWindowState(mainWindow) })
  mainWindow.on('move', () => { if (mainWindow) debouncedSaveWindowState(mainWindow) })
  mainWindow.on('close', (e) => {
    if (!forceQuit) {
      e.preventDefault()
      if (mainWindow) saveWindowState(mainWindow)
      mainWindow?.hide()
    }
  })

  tray = createTray(mainWindow, () => overlayWindow, toggleRecording, triggerBookmark, () => setOverlayPassThrough(false), isOverlayPassThrough)

  // Renderer-requested native menus (the terminal's right-click — xterm owns
  // its own selection, so Chromium's context-menu event sees nothing there).
  registerContextMenuIpc(ipcMain)
  registerClipboardIpc(ipcMain)

  // Shared context for extracted IPC handler modules.
  const ipcCtx: IpcContext = {
    getActiveProject: () => projectRuntime.project(),
    getMainWindow: () => mainWindow,
    getOverlayWindow: () => overlayWindow,
    getCurrentEngagementId: () => projectRuntime.current()?.engagementId ?? null,
    readTargetAggregates: async () => {
      const open = projectRuntime.current()
      if (!open) return []
      const result = await projectQueries.query({ ...AGGREGATE_TARGETS, generation: open.generation, params: null, minSeq: 0 })
      if (!result.ok) throw new Error(result.error)
      if (!projectRuntime.isCurrent(open)) throw new Error('project-changed')
      return result.value
    },
    readBrowserOwnHosts: async () => {
      const open = projectRuntime.current()
      if (!open) return []
      const result = await projectQueries.query({ ...BROWSER_OWN_HOSTS, generation: open.generation, params: null, minSeq: 0, supersedes: BROWSER_OWN_HOSTS.kind })
      if (!result.ok) throw new Error(result.error)
      if (!projectRuntime.isCurrent(open)) throw new Error('project-changed')
      return result.value
    },
    getCurrentOperatorId: () => projectRuntime.current()?.operatorId ?? null,
    getSelectedTarget: selectedTarget,
    send,
    triggerBookmark,
    addHudMarker,
    hudMarkerBinding: () => (projectRuntime.project() ? projectRuntime.current()?.engagementId ?? null : null),
    onPluginsChanged: () => reapplyOpenConfig('plugins-changed')
  }
  registerOverlayIpc(ipcMain, ipcCtx, {
    prefsDir: path.join(homedir(), '.redlog'),
    onPrefsApplied: (p) => {
      keepDockIcon = p.showInDock
      applyDock()
      refreshTrayMenu(tray)
    }
  })
  // The tray was built before the stored prefs were read.
  refreshTrayMenu(tray)
  registerDataExportIpc(ipcMain, ipcCtx, { recentExports: new RecentExportStore(path.join(app.getPath('userData'), 'recent-exports')) })
  registerTerminalIpc(ipcMain, ipcCtx)
  registerPluginsIpc(ipcMain, ipcCtx)
  registerOperatorsIpc(ipcMain, ipcCtx)
  registerEventsIpc(ipcMain, ipcCtx)
  registerChainIpc(ipcMain, ipcCtx)
  registerMarkersIpc(ipcMain, ipcCtx, screenshotAgent)
  registerTargetContextIpc(ipcMain, ipcCtx, {
    commit: (next, prev) => {
      const dir = openProjectDir()
      const open = projectRuntime.current()
      if (!dir || !open) return false
      configStore.commit(dir, next, { reason: 'target-context', identity: open, diskPrev: prev })
      return true
    }
  })
  registerArtifactsIpc(ipcMain, ipcCtx)

  // --- Project management ---
  ipcMain.handle('project:list', () => listProjects())
  ipcMain.handle('project:scopeSummaries', () => summarizeProjectScopes(listProjectEntries()))
  ipcMain.handle('project:inheritableScope', () => inheritableFromLatest(listProjectEntries()))
  ipcMain.handle('project:root', () => projectsRoot())
  ipcMain.handle('project:availableBytes', () => availableProjectBytes(projectsRoot()))
  ipcMain.handle('project:canRestoreIndex', () => !projectRuntime.current() && canRestoreProjectIndex())
  ipcMain.handle('project:restoreIndex', () => !projectRuntime.current() && restoreProjectIndex())
  ipcMain.handle('project:create', (_e, name: string, initialConfig?: Partial<RedLogConfig>) => {
    const project = createProject(name)
    // The engagement is the project. Every new project used to inherit the
    // template's `default` / "Default Engagement", so the dashboard of a
    // project called Review-Engagement announced a different name, and every
    // event carried `engagement_id: default` — the same id for every project
    // on the box. Seed both from what the operator just typed; the advanced
    // setup (or a later edit) still overrides.
    const projectDir = getProjectPath(project)
    // Written, not applied: another project may still be open. The open below
    // applies it.
    configStore.commit(projectDir, mergeInitialConfig(loadConfig(projectDir), project.id, initialConfig), { reason: 'create' })
    startProject(project)
    return project
  })
  ipcMain.handle('project:open', (_e, id: string) => {
    const project = openProject(id)
    if (!project) return null
    startProject(project)
    return project
  })
  // Never the open project: its database, casts and API token are in use, and
  // the API answered 401 once the folder went. The picker deletes from the
  // closed state; `false` is the refusal it already reports.
  ipcMain.handle('project:delete', (_e, id: string) => deleteProject(id, projectRuntime.project()?.id))
  ipcMain.handle('project:rename', (_e, id: string, name: string) => {
    const updated = renameProject(id, name)
    // Keep the open project's name in sync if it is the one renamed — the
    // main-window title bar reads it on subsequent renders.
    const open = projectRuntime.current()
    if (updated && open?.projectId === id) projectRuntime.renameProject(open, updated.name)
    // The bridge contract (preload/api-contract.ts) is `{ ok, name?, error? }`. This returned
    // the bare ProjectMeta, so both callers read `res.ok` as undefined and
    // treated every successful rename as a refusal.
    return updated ? { ok: true, name: updated.name } : { ok: false, error: 'rename-refused' }
  })
  ipcMain.handle('project:active', () => {
    const project = projectRuntime.project()
    return project ? { id: project.id, name: project.name, createdAt: project.createdAt } : null
  })
  ipcMain.handle('project:close', () => {
    if (projectRuntime.current()) stopProject()
    return true
  })

  // --- IP ---
  ipcMain.handle('ip:getStatus', () => alertRuntime.ipStatus())
  ipcMain.handle('config:get', () => {
    const dir = openProjectDir()
    return dir ? loadConfig(dir) : null
  })

  // AI source metadata and shared hook exclusions. The folder picker itself
  // does not grant capture permission.
  ipcMain.handle('agents:sessions', () => listAgentSessions())
  ipcMain.handle('agents:sources', (_event, roots?: Record<string, string>) => {
    const dir = openProjectDir()
    const config = dir ? loadConfig(dir) : {}
    if (roots === undefined) return describeAgentSources(config)
    // Metadata-only preview of the unsaved form: directory existence is not permission.
    if (!roots || typeof roots !== 'object' || Array.isArray(roots) || Object.entries(roots).some(([kind, root]) => !createOfficialAgentPluginManager(path.join(homedir(), '.redlog', 'plugins')).list().some(p => p.agentKind === kind) || typeof root !== 'string' || !path.isAbsolute(root))) throw new Error('Invalid AI source directory')
    return describeAgentSources({ agentTailer: { sources: Object.fromEntries(Object.entries(roots).map(([kind, root]) => [kind, { sourceRoot: root }])) } })
  })
  ipcMain.handle('hookConfig:get', () => readHookConfig())
  ipcMain.handle('hookConfig:save', (_e, cfg: { excludedPaths?: string[] }) => {
    try {
      // Live-reconfigure the tailer so the new gate takes effect immediately
      saveHookConfig(cfg)
      reapplyOpenConfig('hook-config')
      return true
    } catch { return false }
  })
  // Native folder picker for the Settings UI — text input is fine but a
  // real picker matches how operators actually pick engagement folders.
  ipcMain.handle('hookConfig:pickPath', async (_e, title?: unknown) => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
      title: typeof title === 'string' && title.trim() ? title.slice(0, 120) : 'Pick a folder'
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })
  // Settings and the capture card: the fields the page changed, each with the
  // value it last saw (core/config-patch.ts). Validated here — the renderer is
  // not trusted to send a well-formed patch.
  ipcMain.handle('config:patch', (_e, patch: unknown) => configStore.patch(patch))
  // The whole-object save. No renderer page uses it any more; the e2e suite
  // sets its fixtures through it. Same validation, write and apply as a patch.
  ipcMain.handle('config:save', (_e, newConfig: unknown, opts?: { expectProjectId?: string }) =>
    configStore.saveWhole(newConfig, opts))
  // Widening the scope by one target. The Targets view used to read the whole
  // config when the button was pressed and write the whole thing back when the
  // undo window closed, seconds later: a project switch in between wrote A's
  // settings into B, and two targets added inside the window overwrote each
  // other. The merge belongs here, against the config as it is NOW, and the
  // caller says which project it meant.
  ipcMain.handle('scope:addTarget', (_e, target: unknown, opts?: { expectProjectId?: string }) => {
    const projectDir = openProjectDir()
    if (!projectDir || typeof target !== 'string' || !target.trim()) return false
    const targets = loadConfig(projectDir).scope?.targets ?? []
    if (targets.includes(target)) return true
    return configStore.patch({
      ops: [{ path: ['scope', 'targets'], value: [...targets, target], base: targets }],
      ...(opts?.expectProjectId ? { expectProjectId: opts.expectProjectId } : {})
    }).ok
  })
  // Per-tick push — fires every IP check so `lastCheck`/link updates reach the
  // UI even when the verdict doesn't flip. IPPolicy dedup ensures the CHAIN
  // only sees actual verdict changes; this listener is UI-only.
  alertRuntime.onIpTick(() => broadcastIPStatus(alertRuntime.ipStatus()))

  // --- Events (extracted to ipc/events.ts) ---

  // Coalesce event bursts into one renderer delivery per event-loop turn.
  let batchBuffer: RedLogEvent[] = []
  let batchScheduled = false
  const flushBatch = (): void => {
    batchScheduled = false
    if (batchBuffer.length === 0) return
    const drained = batchBuffer
    batchBuffer = []
    send(mainWindow, 'events:new-batch', drained)
  }
  eventBus.on('event', (event) => {
    batchBuffer.push(event)
    if (!batchScheduled) {
      batchScheduled = true
      setImmediate(flushBatch)
    }
    // keep the overlay + dashboard pivot views live — on new pivots, and on the
    // command_end that closes a foreground tunnel so it drops from the HUD at once.
    if (pivotsMayChange(event, lastPivots, projectRuntime.project()?.id ?? null)) {
      const p = getActivePivots()
      send(overlayWindow, 'pivots:changed', p)
      send(mainWindow, 'pivots:changed', p)
    }
  })
  ipcMain.handle('pivots:getActive', () => getActivePivots())

  // --- Markers + Screenshots (extracted to ipc/markers.ts) ---

  // --- Scope ---
  // Read from the chain, not from the in-process log the alert runtime keeps.
  // That log holds 500 rows and resets on every project switch, so it could
  // never show a retroactive row and would go on counting one that had been
  // withdrawn — the page would contradict the record it exists to show.
  ipcMain.handle('scope:getObservations', () => (projectRuntime.project() ? queryScopeObservationRows() : { rows: [], truncated: false }))
  ipcMain.handle('scope:getObservationCount', () => (projectRuntime.project() ? activeObservationCount() : 0))
  ipcMain.handle('scope:getLastRecompute', () => (projectRuntime.project() ? queryLastScopeRecompute() : null))
  ipcMain.handle('scope:isConfigured', () => alertRuntime.scopeIsConfigured())
  // The scope file merged into the lists, as the app enforces it. Only the
  // path saved in this project's config is read: the renderer never supplies a
  // path, so this cannot be used to read an arbitrary file.
  ipcMain.handle('scope:policy', () => {
    const projectDir = openProjectDir()
    if (!projectDir) return null
    const config = loadConfig(projectDir)
    const scope = snapshotScope(config)
    if (scope.scopeFileState === 'unreadable' || scope.scopeFileState === 'invalid') throw new Error('Scope file unavailable')
    return { targets: scope.targets, excludeTargets: scope.excludeTargets }
  })
  ipcMain.handle('scope:fileInForce', () => {
    const projectDir = openProjectDir()
    if (!projectDir) return null
    const file = loadConfig(projectDir).scope?.scopeFile
    return file ? { path: file, ...readScopeFile(file) } : null
  })

  // §22: which nouns this engagement has the data for. Read-only, and the
  // flags are monotonic, so a mature project costs no queries at all.
  ipcMain.handle('visibility:signals', () => (projectRuntime.project() ? getVisibilitySignals() : null))

  // --- Evidence Chain + Clock (extracted to ipc/chain.ts) ---

  // --- Loot ---
  ipcMain.handle('loot:rules', () => listLootRules())

  // --- Saved Timeline views (extracted to ipc/views.ts) ---

  // --- Proxied browser ---
  ipcMain.handle('httpCapture:status', httpCaptureStatus)
  ipcMain.handle('httpCapture:start', () => {
    const status = startManagedHttpCapture()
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
    const result = { ...stopManagedHttpCapture(), staleTerminals: countProxiedTerminals() }
    debugLog('httpCapture', 'stop', `staleTerminals=${result.staleTerminals}`)
    return result
  })
  ipcMain.handle('browser:detect', () => detectBrowser())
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
  async function launchCaptureBrowser(startUrl?: string): Promise<{ ok: boolean; error?: string }> {
    const open = projectRuntime.current()
    const projectDir = openProjectDir()
    if (!projectDir || !open) return { ok: false, error: 'No project open' }
    // Not with the defaults' proxy settings: they may route around the
    // operator's own upstream proxy.
    let cfg: RedLogConfig
    try { cfg = loadConfig(projectDir) } catch (e) { return { ok: false, error: (e as Error).message } }
    const browserCfg = { ...DEFAULT_BROWSER, ...(cfg.browser ?? {}), ...(startUrl ? { startUrl } : {}) }
    // Through RedLog's own proxy the browser trusts that proxy's CA by its key,
    // so HTTPS works without a root certificate in the OS trust store.
    let trustSpki: string | null = null
    if (isManagedProxy(browserCfg.proxy, managedProxyEndpoint(cfg))) {
      const proxy = await startManagedHttpCapture()
      if (proxy.state !== 'running') {
        return { ok: false, error: proxy.error || 'HTTP capture proxy is not running' }
      }
      browserCfg.proxy = proxy.url ?? browserCfg.proxy
      trustSpki = proxy.caPath ? readCaSpki(proxy.caPath) : null
    }
    // The proxy start can outlast the project that asked: a browser launched
    // now would carry this project's profile into the next one.
    if (!projectRuntime.isCurrent(open)) return { ok: false, error: 'The project changed while the browser was starting' }
    const result = launchBrowser(browserCfg, projectDir, { trustSpki })
    if (!result.ok) return result

    // #109: started is not readable. The browser's first answer on the pipe
    // says whether RedLog can read it; one that ends first never was a launch.
    const pipe = browserPipe()
    const settled = await settleLaunch(result, pipe, { onExit: onBrowserExit })
    if (!settled.ok) return settled
    // The wait can be seconds long: a project opened meanwhile must not get
    // this launch's record or its monitor.
    if (!projectRuntime.isCurrent(open)) return { ok: false, error: 'The project changed while the browser was starting' }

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
    send(mainWindow, 'browser:exited')
  })

  // --- CDP ---
  // The mark form reads a Chrome the operator started with a debugging port
  // only on the port the project's settings name, read on every call: 0 keeps
  // RedLog off any port it did not open, and a changed port applies without
  // a press of "Test connection" first. Taken from the config applied to the
  // open project, not the file. No project open, no port.
  function configuredCdpPort(): number {
    const open = projectRuntime.current()
    const applied = configApplier.applied()
    if (!open || !applied || applied.generation !== open.generation) return 0
    return { ...DEFAULT_BROWSER, ...(applied.input.config.browser ?? {}) }.cdpPort
  }
  ipcMain.handle('cdp:getTab', () => { setCdpPort(configuredCdpPort()); return getActiveBrowserTab() })
  ipcMain.handle('cdp:setPort', (_e, port: number) => { setCdpPort(port); return true })

  // --- Config Profile Export/Import ---
  ipcMain.handle('config:exportProfile', async () => {
    const project = projectRuntime.project()
    if (!project) return null
    const projectDir = getProjectPath(project)
    const profile = exportableProfile(loadConfig(projectDir))
    const result = await dialog.showSaveDialog(mainWindow!, {
      defaultPath: `redlog-profile-${project.name.replace(/[^a-z0-9]/gi, '-')}.yaml`,
      filters: [
        { name: 'REDLOG Profile', extensions: ['yaml', 'yml'] },
        { name: 'JSON', extensions: ['json'] }
      ]
    })
    if (result.canceled || !result.filePath) return null
    writeProfileFile(result.filePath, profile)
    return result.filePath
  })

  ipcMain.handle('config:importProfile', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      filters: [
        { name: 'RedLog profile, Burp or Caido scope', extensions: ['yaml', 'yml', 'json'] }
      ],
      properties: ['openFile']
    })
    // Cancelling is its own answer. It used to share `null` with a file that
    // could not be read, so the operator got no reason for either (#297).
    if (result.canceled || !result.filePaths[0]) return { status: 'cancelled' } satisfies ProfileImportResult
    return readProfileFile(result.filePaths[0])
  })

  // --- Hooks ---
  ipcMain.handle('hooks:detect', async () => {
    const cached = getCachedHooks()
    if (cached) {
      detectHooksAsync().catch(() => {})
      return cached
    }
    return detectHooksAsync()
  })
  ipcMain.handle('capture:health', () => projectRuntime.project() ? getCaptureHealth() : null)
  // #255. `upTo` is the newest write time the card was showing: the operator
  // confirmed deleting what they were shown, not whatever has arrived since.
  // A4: where the open project's disk goes, and the operator's cleanup of the
  // large sidecars no in-scope event points at. `upTo` is the newest write
  // time the page showed, as with the spool below. The scope is the one
  // applied to the open project, not a fresh read of the file; with none
  // applied there is nothing to pin against, so both answer nothing.
  const appliedScope = (): { targets: string[]; identity: { engagementId: string; operatorId: string } } | null => {
    const open = projectRuntime.current()
    const applied = configApplier.applied()
    if (!open || !applied || applied.generation !== open.generation) return null
    return { targets: applied.input.config.scope?.targets ?? [], identity: { engagementId: open.engagementId, operatorId: open.operatorId } }
  }
  ipcMain.handle('storage:breakdown', () => {
    const scope = appliedScope()
    return scope ? storageBreakdown(scope.targets) : null
  })
  ipcMain.handle('storage:cleanLarge', (_e, upTo: unknown) => {
    const none = { removed: 0, freedBytes: 0, failed: 0 }
    const scope = appliedScope()
    if (!scope || typeof upTo !== 'number' || !Number.isFinite(upTo)) return none
    return cleanLargeSidecars(scope.targets, upTo, scope.identity)
  })
  ipcMain.handle('capture:clearUnattributedSpool', (_e, upTo: unknown) => {
    if (typeof upTo !== 'number' || !Number.isFinite(upTo)) return { removed: 0, failed: 0 }
    return clearUnattributedCommands(upTo)
  })
  // Spec 052 T034. Settings shows what the SHELL will do — the machine's mode
  // and the effective class lists, defaults with the operator's `redlog class`
  // edits on top. Read on demand rather than cached: `redlog mode manual`
  // happens in a terminal RedLog knows nothing about, and a panel showing a
  // stale `auto` is worse than one showing nothing.
  // `profiles` are the ones the compiler read, so a card can name the tool a
  // mode came from; one read of the snapshot serves both.
  ipcMain.handle('hooks:terminalPolicy', () => {
    const contributed = readContributedProfiles()
    return {
      mode: readTerminalMode(),
      app: readTerminalApp(),
      ...compileClassPolicy(readClassOverlay(), undefined, contributed),
      profiles: knownProfiles(undefined, contributed)
    }
  })
  // #499 PR B. `detection` only reads; `rescan` is the one way the renderer can
  // cause a lookup, and only for the two reasons it can have.
  ipcMain.handle('tools:detection', () => toolDetector.snapshot())
  ipcMain.handle('tools:rescan', (_e, reason: unknown) => {
    const trigger = rescanTrigger(reason)
    return trigger ? toolDetector.rescan(trigger) : toolDetector.snapshot()
  })
  ipcMain.handle('hooks:setTerminalApp', (_e, value: unknown) => writeTerminalApp(value))
  // Installing or removing a capture hook changes what the record contains
  // from then on, so the record says when it happened.
  const auditHookChange = (hookId: string, installed: boolean, r: { success: boolean; message: string }, what: 'installed' | 'retiredLine' = 'installed'): void => {
    debugLog('hooks', what === 'retiredLine' ? 'remove-retired-line' : installed ? 'install' : 'uninstall', `id=${hookId} success=${r.success}`)
    const open = projectRuntime.current()
    if (!r.success || !open) return
    try {
      const ev = insertEvent('system', {
        subtype: 'config_changed',
        changed: { [`hook.${hookId}.${what}`]: { from: !installed, to: installed } },
        description: r.message
      }, open)
      if (ev) eventBus.publish(ev)
    } catch { /* additive */ }
  }
  ipcMain.handle('hooks:install', (_e, hookId: string) => {
    invalidateHooksCache(); invalidateHooksDetectCache()
    const r = installHook(hookId)
    auditHookChange(hookId, true, r)
    return r
  })
  // A read: what install would add to which files. Nothing is written, so no
  // audit row and no cache to drop.
  ipcMain.handle('hooks:installPreview', (_e, hookId: string) => previewHookInstall(hookId))
  ipcMain.handle('hooks:uninstall', (_e, hookId: string) => {
    invalidateHooksCache(); invalidateHooksDetectCache()
    const r = uninstallHook(hookId)
    auditHookChange(hookId, false, r)
    return r
  })
  // #175: what RedLog changed on this machine, and the one click that takes
  // the hook lines back out. Each removal is audited as an uninstall is.
  ipcMain.handle('local:footprint', () => localFootprint())
  ipcMain.handle('local:restore', () => {
    invalidateHooksCache(); invalidateHooksDetectCache()
    const r = restoreLocalFootprint()
    for (const id of r.removed) auditHookChange(id, false, { success: true, message: 'removed by Restore in Settings' })
    return r
  })
  // #879. Recorded when a file was rewritten: the copy the line names may
  // still be on disk and loading, and then this ends what it was sending.
  ipcMain.handle('hooks:removeRetiredLines', (_e, hookId: string) => {
    invalidateHooksCache(); invalidateHooksDetectCache()
    const r = removeRetiredHookLines(hookId)
    auditHookChange(hookId, false, { success: r.changed.length > 0, message: r.message }, 'retiredLine')
    return r
  })
  // Wait for the login shell's PATH (login-path.ts): a Dock-launched app starts
  // with a minimal PATH, and probing before it lands reports installed tools
  // (python3, curl, mitmdump in ~/.local/bin or /opt/homebrew/bin) as missing.
  // The PowerShell execution policy rides along rather than living in
  // runPreflight: that function is documented as spawning nothing, so it stays
  // safe to call from the main thread on every onboarding render. This handler
  // is already async, and the probe is the one question on Windows whose
  // answer cannot be read off the filesystem.
  ipcMain.handle('runtime:preflight', async () => {
    await loginPathReady
    // #175: the screenshot permission rides along, so the first-run page can
    // say it before the first capture comes back with the wallpaper only.
    const result = { ...runPreflight(), screenRecording: currentScreenRecording() }
    const shell = result.platform === 'win32' ? result.shell?.name : null
    return shell ? { ...result, powershell: await readExecutionPolicy(shell) } : result
  })
  // The operator's PATH has to be resolved first, or uv/brew installed outside
  // launchd's minimal PATH are invisible and the install ENOENTs.
  // An install changes what is on PATH, and `commandExists` caches a miss for
  // the session — so without this a mitmdump installed from the first-run card
  // stayed "not installed" in the health row while the proxy ran it (#254).
  ipcMain.handle('runtime:install', async (e, id: PreflightCommand) => {
    if (dependencyInstalls.has(id)) return { success: false, message: `An installation for ${id} is already running` }
    const controller = new AbortController()
    dependencyInstalls.set(id, controller)
    const cancelOwned = (): void => controller.abort()
    // A renderer reload does not run React unmount cleanup. Never leave a
    // hidden installer behind when its requesting frame reloads or crashes.
    e.sender.once('did-start-loading', cancelOwned)
    e.sender.once('destroyed', cancelOwned)
    e.sender.once('render-process-gone', cancelOwned)
    try {
      await loginPathReady
      return await installDependency(id, { signal: controller.signal })
    } finally {
      e.sender.removeListener('did-start-loading', cancelOwned)
      e.sender.removeListener('destroyed', cancelOwned)
      e.sender.removeListener('render-process-gone', cancelOwned)
      if (dependencyInstalls.get(id) === controller) dependencyInstalls.delete(id)
      invalidateHooksCache(); invalidateHooksDetectCache()
    }
  })
  ipcMain.handle('runtime:cancelInstall', (_e, id: PreflightCommand) => {
    const controller = dependencyInstalls.get(id)
    if (!controller) return false
    controller.abort()
    return true
  })

  // --- WSL ---
  // What Settings and first run show: not Docker Desktop's plumbing (#101).
  // The full list stays in wsl-manager, where removal walks every distro.
  ipcMain.handle('wsl:listDistros', async () => (await listWslDistros()).filter((d) => !isInternalWslDistro(d.name)))
  ipcMain.handle('wsl:getNetworkMode', () => getNetworkMode())
  ipcMain.handle('wsl:installHook', (_e, distro: string, shell: string) =>
    wslInstallHook(distro, shell as 'bash' | 'zsh'))
  ipcMain.handle('wsl:installPreview', (_e, distro: string, shell: string) =>
    wslPreviewHookInstall(distro, shell as 'bash' | 'zsh'))
  ipcMain.handle('wsl:uninstallHook', (_e, distro: string, shell: string) =>
    wslUninstallHook(distro, shell as 'bash' | 'zsh'))
  ipcMain.handle('wsl:runDiagnostics', (_e, distro: string) =>
    wslRunDiagnostics(distro))

  // --- Recording ---
  ipcMain.handle('recording:get', () => !eventBus.paused)
  ipcMain.handle('recording:toggle', () => toggleRecording())
  eventBus.on('recording', (recording: boolean, source?: string) => {
    send(mainWindow, 'recording:changed', recording)
    send(overlayWindow, 'recording:changed', recording)
    if (tray) setTrayRecording(tray, recording)
    // Log the toggle so a reviewer can explain gaps in the timeline — "no events
    // for 20 min" reads very differently as "recording was paused" vs "idle".
    // Bypass the paused gate for this one write: pause events must always land.
    const open = projectRuntime.current()
    if (open) {
      // These two rows are the entire record of the gap, and the spool drain
      // reads them: one that fails is reported and retried at its own time.
      const at = Date.now()
      const record = {
        subtype: recording ? 'recording_resumed' as const : 'recording_paused' as const,
        at,
        data: {
          subtype: recording ? 'recording_resumed' : 'recording_paused',
          description: recording ? 'Recording resumed' : 'Recording paused',
          // v0.9.5: who flipped it.
          source: source || 'unknown'
        }
      }
      writeMarkerWithRetry({
        at,
        record,
        // A toggle that came through the API is written with the API's door
        // (Spec 071 FR-005), on the first try and every retry. Not through
        // withEntrance: this listener's siblings start long-lived work on
        // resume, which must not inherit the API's door.
        write: (retry) => writeRecordingMarker(open, record.data, retry ? at : undefined, source === 'api' ? LEGACY_API : undefined),
        onError: (error) => noteDbError('recording-marker', error),
        schedule: (retry, ms) => projectRuntime.setTimeout(open, retry, ms),
        isCurrent: () => projectRuntime.isCurrent(open)
      })
    }
  })

  // --- Quick mark (global shortcut + tray + overlay all route here) ---
  globalShortcut.register(QUICK_MARK_ACCELERATOR, triggerBookmark)
  // §8's way back out of click-through (⌘⇧P) is registered by ipc/overlay.ts,
  // and only while pass-through is on: a global chord is taken from every
  // other application for as long as it is held.
  // Screenshot now, from whatever tool the operator is in. RedLog's own
  // windows (the HUD included) are taken off screen for the grab. A chord
  // another app already owns is not an error worth refusing to start over;
  // the palette and the title-bar button still capture.
  if (!globalShortcut.register(QUICK_SHOT_ACCELERATOR, () => {
    void screenshotAgent.captureNow('manual', undefined, {
      hideOwnWindows: true,
      targetId: operatorSelectedTarget(selectedTarget()).targetId
    })
      .then((file) => send(mainWindow, 'screenshot:shortcutResult', { ok: !!file }))
      .catch(() => send(mainWindow, 'screenshot:shortcutResult', { ok: false }))
  })) console.warn(`[shortcuts] ${QUICK_SHOT_ACCELERATOR} is taken by another application`)

  // --- Updates ---
  ipcMain.handle('app:checkForUpdates', () => checkForUpdates())
  // The window asks at launch and when the project picker comes up (rulings 96,
  // 97). The e2e harness never reaches the release server and never gets a
  // native dialog it cannot answer.
  ipcMain.handle('app:autoCheckForUpdates', () => (testHooks.e2e ? undefined : autoCheckForUpdates()))
  ipcMain.handle('app:updateStatus', () => getUpdateStatus())
  ipcMain.handle('app:cancelUpdate', () => cancelUpdateDownload())
  ipcMain.handle('app:installUpdate', () => installReadyUpdate())
  ipcMain.handle('app:takeUpdateOutcome', () => takeUpdateOutcome())
  // The entry file's own directory: a shared module can be hoisted into
  // out/main/chunks, one level further down.
  ipcMain.handle('app:cliPath', () => findCli(__dirname))
  onUpdateStatus((status) => send(mainWindow, 'app:updateStatusChanged', status))
  // --- Debug log (machine-wide switch; see core/debug-log.ts) ---
  ipcMain.handle('debug:status', () => ({ enabled: isDebugLogEnabled(), path: debugLogPath() }))
  ipcMain.handle('debug:set', (_e, on: unknown) => {
    setDebugLogEnabled(on === true)
    return { enabled: isDebugLogEnabled(), path: debugLogPath() }
  })
  ipcMain.handle('debug:reveal', async () => {
    const file = debugLogPath()
    if (fs.existsSync(file)) shell.showItemInFolder(file)
    else if (await shell.openPath(path.dirname(file))) throw new Error('Could not open the log folder')
  })
  ipcMain.on('app:setQuitText', (_e, raw: unknown) => {
    const parsed = parseQuitText(raw)
    if (parsed) quitText = parsed
  })
  ipcMain.on('app:setTrayText', (_e, raw: unknown) => { setTrayText(tray, raw) })
  // The palette's "Quit RedLog": the same quit as the tray's, confirmation included.
  ipcMain.on('app:quit', () => { app.quit() })
  // The OS going down is not the operator choosing to quit.
  powerMonitor.on('shutdown', () => { allowQuit() })
  // Renderer needs a way to open a URL in the operator's real browser (marks
  // page, plugin homepage, etc.). Only http/https allowed — Electron's
  // openExternal can dispatch file:/// and other schemes with unbounded side
  // effects, and untrusted plugin content might reach this handler.
  ipcMain.handle('app:openExternal', async (_e, url: string) => {
    try {
      // http(s) only, and no `user:pass@` — credentials in a link are handed
      // to the OS and the browser along with it (external-url.ts).
      if (!externalUrlAllowed(url)) return { ok: false, error: 'url not allowed' }
      await shell.openExternal(url)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })
  // Rulings 96 and 97 (2026-12-11) replaced ruling 7's "only when pressed": the
  // window asks for a check at launch and at the project picker. There is still
  // no timer here and no switch for it. A `update-check-off` flag file an older
  // version left in userData is not read and not removed.
  restoreUnfinishedUpdate()

  app.on('activate', () => {
    mainWindow?.show()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// The renderer sends its current language's wording; until it does the dialog
// follows the system language.
let quitText: QuitText | null = null
let quitPrompt: Promise<void> | null = null

/** When a command last arrived from a terminal outside RedLog, or null. A
 *  failed health read means "unknown", which must not block a quit. */
function externalShellLastEventAt(): number | null {
  if (!projectRuntime.project()) return null
  try {
    const terminal = getCaptureHealth().sources.find((s) => s.id === 'terminal')
    return terminal?.ownShellLastEventAt ?? null
  } catch { return null }
}

/** What quitting would stop right now. Read when asked, never cached: the
 *  update restart question and the quit dialog both depend on it being current. */
function currentQuitImpact(): ReturnType<typeof quitImpact> {
  return quitImpact({
    terminals: listTerminals().length,
    proxyState: managedHttpProxy.status().state,
    project: projectRuntime.project()?.name ?? null,
    externalLastEventAt: externalShellLastEventAt(),
    browserRunning: isBrowserRunning()
  })
}
setUpdateImpactProvider(currentQuitImpact)

/** A quit that stops live sources is the operator's call (#346). Returns true
 *  when the quit should be held for the dialog. */
function holdQuitForConfirmation(): boolean {
  if (forceQuit || isQuitAllowed()) return false
  // The e2e harness closes the app with live terminals; nothing is there to ask.
  if (testHooks.e2e) return false
  const impact = currentQuitImpact()
  if (!impact) return false
  if (!quitPrompt) {
    mainWindow?.show()
    const options = quitDialog(impact, quitText ?? defaultQuitText(app.getLocale()))
    const win = mainWindow
    quitPrompt = (win ? dialog.showMessageBox(win, { type: 'question', ...options }) : dialog.showMessageBox({ type: 'question', ...options }))
      .then((answer) => {
        if (answer.response === 1) { forceQuit = true; app.quit() }
      })
      .catch((e) => console.warn('quit confirmation failed:', (e as Error).message))
      .finally(() => { quitPrompt = null })
  }
  return true
}

app.on('before-quit', (event) => {
  if (holdQuitForConfirmation()) { event.preventDefault(); return }
  forceQuit = true
  for (const controller of dependencyInstalls.values()) controller.abort()
})

app.on('will-quit', () => {
  // Killed, not asked: see ManagedHttpProxy.stop.
  stopManagedHttpCapture(false, false)
  stopBrowser()
  globalShortcut.unregisterAll()
  stopOverlayMouseTracking()
  killAllTerminals()
  stopProject()
  stopApiServer()
  tray?.destroy()
})
