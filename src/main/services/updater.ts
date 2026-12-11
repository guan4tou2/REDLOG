import { app, dialog, shell } from 'electron'
import { anchorBeforeRestart } from '../../core/update-anchor'
import { getProjectDir } from '../../core/db/index'
import { writeUpdateMarker, readUpdateMarker, judgeUpdateOutcome, type UpdateOutcome } from './update-marker'
import { allowQuit, quitDialog, defaultQuitText, type QuitImpact } from '../quit-guard'
import { UpdateFlow } from './update-flow'
import { UpdateStatusStore, hasInstallerFor, type UpdateStatus } from './update-status'
import { isNewerVersion, isPreRelease } from '../../core/version-order'

// Windows: in-app auto-download+install via electron-updater (NSIS works
// unsigned). macOS/Linux: open the GitHub releases page — macOS auto-update
// needs code signing we don't ship, and Linux packages update through their
// own package manager or manual replacement.

const OWNER = 'guan4tou2'
const REPO = 'REDLOG'
const RELEASES_PAGE = `https://github.com/${OWNER}/${REPO}/releases/latest`

const TAG = '[updater]'

// What About shows. Created on first use so `app` is ready.
let statusStore: UpdateStatusStore | null = null
function store(): UpdateStatusStore {
  return statusStore ??= new UpdateStatusStore({
    method: process.platform === 'win32' ? 'in-app' : 'download-page',
    packaged: app.isPackaged,
    currentVersion: app.getVersion(),
    releaseUrl: RELEASES_PAGE
  })
}
export function getUpdateStatus(): UpdateStatus { return store().get() }


/** A manual update that was started and not finished stays visible until the
 *  running version says otherwise. Called once at launch. */
export function restoreUnfinishedUpdate(): void {
  const marker = readUpdateMarker(app.getPath('userData'))
  if (!marker || marker.method !== 'manual') return
  if (judgeUpdateOutcome(marker, app.getVersion()).kind === 'completed') return
  store().patch({ stage: 'available', targetVersion: marker.toVersion, unfinished: true })
}
export function onUpdateStatus(listener: (status: UpdateStatus) => void): () => void { return store().onChange(listener) }

interface Release { version: string; url: string; assets: string[]; prerelease: boolean }
interface GitHubRelease { tag_name?: string; html_url?: string; draft?: boolean; prerelease?: boolean; assets?: Array<{ name?: string }> }

// One request to the GitHub API: the timeout, the status check and the JSON.
// Null when it failed, said in the log unless the check was abandoned.
async function githubJson(path: string, signal: AbortSignal): Promise<unknown | null> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/${path}`, {
      headers: { 'User-Agent': 'RedLog', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.any([signal, controller.signal])
    })
    if (!res.ok) {
      await res.body?.cancel()
      console.warn(TAG, `GitHub API responded ${res.status}`)
      return null
    }
    return await res.json()
  } catch (e) {
    if (!signal.aborted) console.warn(TAG, 'fetch failed:', (e as Error).message)
    return null
  } finally {
    clearTimeout(timeout)
  }
}

function toRelease(data: GitHubRelease): Release | null {
  if (!data.tag_name) return null
  return {
    version: data.tag_name.replace(/^v/, ''),
    url: data.html_url || RELEASES_PAGE,
    assets: (data.assets ?? []).map((a) => String(a.name ?? '')),
    prerelease: data.prerelease === true
  }
}

/** GitHub's latest full release: never a candidate, never a draft. */
async function fetchLatest(signal: AbortSignal): Promise<Release | null> {
  const data = await githubJson('releases/latest', signal)
  if (!data) return null
  const release = toRelease({ ...(data as GitHubRelease), prerelease: false })
  if (release) console.log(TAG, `latest release: ${release.version}`)
  return release
}

/** The newest published release of any kind, by version order and not by the
 *  order GitHub lists them in. Drafts are not published and are skipped. */
async function fetchNewest(signal: AbortSignal): Promise<Release | null> {
  const data = await githubJson('releases?per_page=30', signal)
  if (!Array.isArray(data)) return null
  let newest: Release | null = null
  for (const entry of data as GitHubRelease[]) {
    if (entry.draft === true) continue
    const release = toRelease(entry)
    if (release && (!newest || isNewerVersion(release.version, newest.version))) newest = release
  }
  if (newest) console.log(TAG, `newest release: ${newest.version}`)
  return newest
}

// Ruling 98 (2026-12-11): a machine on a candidate is offered the newest
// published release of any kind, so a tester on rc.1 hears about rc.2 and,
// later, about the full release. A machine on a full release reads GitHub's
// latest full release and is never offered a candidate.
function fetchOffered(signal: AbortSignal): Promise<Release | null> {
  return isPreRelease(app.getVersion()) ? fetchNewest(signal) : fetchLatest(signal)
}

// ---------------------------------------------------------------------------
// Windows in-app updater (electron-updater)
// ---------------------------------------------------------------------------
let winUpdaterReady = false

function setupWindowsUpdater(): void {
  if (winUpdaterReady || process.platform !== 'win32') return

  // Lazy-import so macOS/Linux never load the module.
  const { autoUpdater } = require('electron-updater') as typeof import('electron-updater')
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  // electron-updater turns this on by itself when the running version is a
  // candidate, and then reads only releases whose tag carries the same
  // suffix: a machine on rc.1 would never be offered 0.20.0. So it starts
  // off, and windowsAutoUpdate turns it on for the one check where RedLog's
  // own lookup found that the newest release is a candidate (ruling 98).
  autoUpdater.allowPrerelease = false
  autoUpdater.logger = {
    info: (...args: unknown[]) => console.log(TAG, ...args),
    warn: (...args: unknown[]) => console.warn(TAG, ...args),
    error: (...args: unknown[]) => console.error(TAG, ...args),
    debug: (...args: unknown[]) => console.log(TAG, '[debug]', ...args)
  }
  autoUpdater.on('download-progress', (info) => {
    if (!downloadToken || downloadToken.cancelled || store().get().stage !== 'downloading') return
    console.log(TAG, `downloading… ${Math.round(info.percent)}%`)
    store().patch({ progress: Math.round(info.percent) })
  })
  winUpdaterReady = true
  console.log(TAG, 'electron-updater initialised (win32)')
}

// What a restart would end right now, supplied by the main process so the
// answer is read when it is asked for (Spec 061 FR-005).
let impactProvider: () => QuitImpact | null = () => null
export function setUpdateImpactProvider(fn: () => QuitImpact | null): void { impactProvider = fn }

const zh = (): boolean => app.getLocale().toLowerCase().startsWith('zh')

let flow: UpdateFlow | null = null
let downloadToken: import('electron-updater').CancellationToken | null = null

// Rulings 96 and 97 (2026-12-11): RedLog looks for an update by itself, at
// every launch and each time the project picker comes up. A check nobody
// pressed must not ask the same question twice in one run, so the version the
// operator has answered about is remembered until the app quits. Only the
// About button asks about it again.
let answeredVersion: string | null = null
/** Who asked for the check in flight. A press while an unasked check is
 *  running turns it into an asked one. */
interface CheckRequest { auto: boolean }

/** Stop a download in progress. False when there is none to stop. */
export function cancelUpdateDownload(): boolean { return flow?.cancel() ?? false }
/** Restart into a downloaded update, after the restart question. */
export async function installReadyUpdate(): Promise<void> { await flow?.install() }
function getFlow(autoUpdater: typeof import('electron-updater').autoUpdater): UpdateFlow {
  if (flow) return flow
  flow = new UpdateFlow({
    port: {
      download: async () => {
        const { CancellationToken } = require('electron-updater') as typeof import('electron-updater')
        downloadToken = new CancellationToken()
        try { await autoUpdater.downloadUpdate(downloadToken) } finally { downloadToken = null }
      },
      cancelDownload: () => {
        // A stalled Windows differential request may stay open until the
        // server sends data or the connection times out. Air-gap discards its result.
        downloadToken?.cancel()
      },
      quitAndInstall: () => autoUpdater.quitAndInstall(false, true)
    },
    askDownload: async (version) => {
      const yes = (await dialog.showMessageBox({
        type: 'info',
        buttons: zh() ? ['下載', '稍後'] : ['Download', 'Later'],
        defaultId: 0,
        cancelId: 1,
        title: zh() ? '有新版本' : 'Update available',
        message: zh()
          ? `RedLog ${version} 可用（目前 ${app.getVersion()}）`
          : `RedLog ${version} is available (you have ${app.getVersion()})`,
        detail: zh()
          ? '下載在背景進行，擷取不受影響。下載完成後不會自動重新啟動，由你決定何時安裝。'
          : 'The download runs in the background and recording is not affected. It will not restart on its own; you choose when to install.'
      })).response === 0
      answeredVersion = version
      return yes
    },
    announceReady: async (version) => (await dialog.showMessageBox({
      type: 'info',
      buttons: zh() ? ['稍後', '安裝並重新啟動'] : ['Later', 'Install and restart'],
      defaultId: 0,
      cancelId: 0,
      title: zh() ? '更新已準備完成' : 'Update ready',
      message: zh() ? `RedLog ${version} 已下載完成` : `RedLog ${version} is downloaded`,
      detail: zh()
        ? '擷取仍在進行，不會自動重新啟動。之後可在「關於」按「檢查更新」再安裝。'
        : 'Recording continues and nothing restarts by itself. Install later from About ▸ Check for updates.'
    })).response === 1 ? 'now' : 'later',
    impact: () => impactProvider(),
    confirmRestart: async (impact, version) => {
      // The list of what stops is the quit dialog's own, so the two never
      // describe the same restart differently.
      const lines = quitDialog(impact, defaultQuitText(app.getLocale())).detail
      return (await dialog.showMessageBox({
        type: 'question',
        buttons: zh() ? ['稍後', '停止並更新'] : ['Later', 'Stop and update'],
        defaultId: 0,
        cancelId: 0,
        title: zh() ? '安裝更新並重新啟動？' : 'Install the update and restart?',
        message: impact.project
          ? `${impact.project}\n\n${zh() ? `重新啟動到 RedLog ${version} 會停止：` : `Restarting into RedLog ${version} stops:`}`
          : (zh() ? `重新啟動到 RedLog ${version} 會停止：` : `Restarting into RedLog ${version} stops:`),
        detail: lines
      })).response === 1
    },
    onState: (state, readyVersion) => {
      if (state === 'downloading') store().patch({ stage: 'downloading', progress: 0 })
      else if (state === 'ready') store().patch({ stage: 'ready', progress: null, targetVersion: readyVersion })
      else if (state === 'installing') store().patch({ stage: 'installing' })
      // Back to idle with the update still on offer: cancelled, declined, or
      // failed (a failure then says so, below).
      else if (store().get().stage === 'downloading' || store().get().stage === 'installing') store().patch({ stage: 'available', progress: null })
    },
    onDownloadFailed: async (error) => {
      console.error(TAG, 'download failed:', error.message)
      store().patch({ stage: 'failed', result: 'failed', progress: null, checkedAt: Date.now() })
      await dialog.showMessageBox({
        type: 'error',
        buttons: [zh() ? '好' : 'OK'],
        title: zh() ? '更新失敗' : 'Update failed',
        message: zh()
          ? '下載更新失敗。目前版本照常運作，可稍後再試或前往 GitHub 手動下載。'
          : 'The download failed. The current version keeps working; try again later or download it from GitHub.'
      })
    },
    beforeRestart: async (version) => {
      // Mark the pause in the chain. This machine's own record is the one that
      // must succeed; the outside timestamp being out of reach, or air-gap
      // skipping it, is told in the marker and does not stop anything.
      const result = await anchorBeforeRestart({ fromVersion: app.getVersion(), toVersion: version, offline: airgap })
      if (result.localError) throw new Error(result.localError)
      console.log(TAG, `restart marked in the chain (external timestamp: ${result.external})`)
      // For the next launch to judge by the version that is then running.
      let projectDir: string | null = null
      try { projectDir = getProjectDir() } catch { /* no project open */ }
      try {
        writeUpdateMarker(app.getPath('userData'), { fromVersion: app.getVersion(), toVersion: version, at: Date.now(), projectDir })
      } catch (e) {
        console.warn(TAG, 'could not record the target version:', (e as Error).message)
      }
    },
    onRestartBlocked: async (error) => (await dialog.showMessageBox({
      type: 'warning',
      buttons: zh() ? ['取消', '重試'] : ['Cancel', 'Try again'],
      defaultId: 0,
      cancelId: 0,
      title: zh() ? '無法安全重新啟動' : 'Cannot restart safely',
      message: zh()
        ? '重新啟動前無法保存紀錄狀態，所以沒有重新啟動。'
        : 'The record could not be saved before the restart, so nothing was restarted.',
      detail: `${error.message}\n\n${zh()
        ? '終端、代理與擷取都維持原狀；更新仍已下載，之後可再安裝。'
        : 'Terminals, the proxy and recording are as they were; the update stays downloaded for later.'}`
    })).response === 1 ? 'retry' : 'cancel',
    allowQuit
  })
  return flow
}

// Windows: check → ask → download in the background → say "ready". Restarting
// is a separate step the operator takes (see update-flow.ts).
// Returns true if it handled the flow (even "no update"), false to fall back.
// How the check ended goes to the status About shows, not to a dialog: a
// result nobody has to decide on does not need to interrupt anyone.
let pendingWindowsCheck: Promise<import('electron-updater').UpdateCheckResult | null> | null = null

async function windowsAutoUpdate(signal: AbortSignal, request: CheckRequest): Promise<boolean> {
  if (process.platform !== 'win32') return false
  try {
    setupWindowsUpdater()
  } catch (e) {
    console.error(TAG, 'electron-updater setup failed, falling back to browser:', (e as Error).message)
    store().patch({ method: 'download-page' })
    return false
  }

  const { autoUpdater } = require('electron-updater') as typeof import('electron-updater')

  // Already downloaded, or being downloaded: do not check again. A ready update
  // goes straight to the restart question, which is how "later" is found again.
  const current = flow?.status().state
  if (current === 'downloading' || current === 'installing') return true
  if (current === 'ready') {
    // A downloaded update waits for the operator; an unasked check does not
    // raise the restart question.
    if (request.auto) return true
    await flow!.install()
    return true
  }

  // A machine on a candidate: ask GitHub which release is the newest of any
  // kind. Only when that is a candidate newer than this one does the library
  // follow pre-releases, for this check. Otherwise, and on every machine that
  // runs a full release, it reads the latest full release as before.
  let candidate: Release | null = null
  // The lookup did not answer. The library can still find a full release, but
  // without the list this check cannot say "up to date".
  let lookupFailed = false
  if (isPreRelease(app.getVersion())) {
    const newest = await fetchNewest(signal)
    if (signal.aborted) return true
    lookupFailed = newest === null
    if (newest?.prerelease && isNewerVersion(newest.version, app.getVersion())) candidate = newest
  }
  autoUpdater.allowPrerelease = candidate !== null

  let result: Awaited<ReturnType<typeof autoUpdater.checkForUpdates>>
  try {
    // No cancellation API. The library coalesces checks while one is pending,
    // so explicitly wait out an abandoned check before asking it for a new one.
    if (pendingWindowsCheck) await pendingWindowsCheck.catch(() => {})
    if (signal.aborted) return true
    console.log(TAG, 'checking for updates via electron-updater…')
    pendingWindowsCheck = autoUpdater.checkForUpdates().finally(() => { pendingWindowsCheck = null })
    result = await pendingWindowsCheck
  } catch (e) {
    if (signal.aborted) return true
    if (candidate) {
      // The release page is how a candidate is installed by hand.
      console.warn(TAG, `could not read candidate ${candidate.version} via electron-updater, offering the release page:`, (e as Error).message)
      return false
    }
    console.error(TAG, 'checkForUpdates failed:', (e as Error).message)
    store().patch({ stage: 'failed', result: 'failed', checkedAt: Date.now() })
    return true
  }
  if (signal.aborted) return true

  const remoteVer = result?.updateInfo?.version
  if (candidate && (!remoteVer || !isNewerVersion(remoteVer, app.getVersion()))) {
    console.log(TAG, `electron-updater answered ${remoteVer ?? 'none'} for candidate ${candidate.version}, offering the release page`)
    return false
  }
  if (!remoteVer || !isNewerVersion(remoteVer, app.getVersion())) {
    console.log(TAG, `remote=${remoteVer ?? 'none'} local=${app.getVersion()}`)
    store().patch(lookupFailed
      ? { stage: 'failed', result: 'failed', checkedAt: Date.now() }
      : { stage: 'idle', result: 'upToDate', targetVersion: null, checkedAt: Date.now() })
    return true
  }

  console.log(TAG, `remote=${remoteVer} local=${app.getVersion()}`)
  store().patch({ stage: 'available', result: null, targetVersion: remoteVer, checkedAt: Date.now() })
  // The operator has answered about this version in this run; About shows it.
  if (request.auto && answeredVersion === remoteVer) return true
  // The library would reuse an abandoned download that is still settling.
  // Report the fresh check now. A later press can offer a fresh download.
  if (!downloadToken && !signal.aborted) await getFlow(autoUpdater).offer(remoteVer)
  return true
}

// ---------------------------------------------------------------------------
// macOS / Linux: open-browser fallback (original behaviour)
// ---------------------------------------------------------------------------
async function browserFallbackUpdate(signal: AbortSignal, request: CheckRequest): Promise<void> {
  console.log(TAG, 'using browser fallback path')
  const latest = await fetchOffered(signal)
  if (signal.aborted) return
  if (!latest) {
    store().patch({ stage: 'failed', result: 'failed', checkedAt: Date.now() })
    return
  }

  if (!isNewerVersion(latest.version, app.getVersion())) {
    store().patch({ stage: 'idle', result: 'upToDate', targetVersion: null, unfinished: false, checkedAt: Date.now() })
    return
  }

  // A newer release with nothing this machine can install is not an update the
  // operator can take from here, and it is not "up to date" either.
  if (!hasInstallerFor(latest.assets, process.platform, process.arch)) {
    console.log(TAG, `${latest.version} has no installer for ${process.platform}/${process.arch}`)
    store().patch({ stage: 'unavailable', result: 'noInstaller', targetVersion: latest.version, releaseUrl: latest.url, checkedAt: Date.now() })
    return
  }

  store().patch({ stage: 'available', result: null, targetVersion: latest.version, releaseUrl: latest.url, checkedAt: Date.now() })
  if (signal.aborted) return
  // The operator has answered about this version in this run; About shows it.
  if (request.auto && answeredVersion === latest.version) return
  const detail = process.platform === 'darwin'
    ? (zh() ? 'macOS 版請前往下載頁手動更新（自動安裝需程式簽章）。' : 'On macOS, download the installer and replace the app yourself (automatic install needs code signing).')
    : (zh() ? '前往下載頁取得最新安裝檔。' : 'Open the download page to get the latest installer.')
  const r = await dialog.showMessageBox({
    type: 'info',
    buttons: zh() ? ['前往下載', '稍後'] : ['Open download page', 'Later'],
    defaultId: 0,
    cancelId: 1,
    title: zh() ? '有新版本' : 'Update available',
    message: zh()
      ? `RedLog ${latest.version} 可用（目前 ${app.getVersion()}）`
      : `RedLog ${latest.version} is available (you have ${app.getVersion()})`,
    detail
  })
  // Any answer counts: "Later", or going to the download page.
  if (!signal.aborted) answeredVersion = latest.version
  if (!signal.aborted && r.response === 0) {
    // RedLog restarts nothing on this path, so there is no pause to mark in the
    // chain and nothing to anchor; only the version aimed for is remembered, so
    // the running version can say later whether it was finished.
    let projectDir: string | null = null
    try { projectDir = getProjectDir() } catch { /* no project open */ }
    try {
      writeUpdateMarker(app.getPath('userData'), { fromVersion: app.getVersion(), toVersion: latest.version, at: Date.now(), projectDir, method: 'manual' })
      store().patch({ unfinished: true })
    } catch (e) {
      console.warn(TAG, 'could not record the target version:', (e as Error).message)
    }
    console.log(TAG, `opening release page: ${latest.url}`)
    await shell.openExternal(latest.url)
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
let airgap = false
// What the first launch after an update found, for the window to say once.
let pendingOutcome: UpdateOutcome | null = null
export function setUpdateOutcome(outcome: UpdateOutcome): void { pendingOutcome = outcome }
export function takeUpdateOutcome(): UpdateOutcome | null {
  const outcome = pendingOutcome
  pendingOutcome = null
  return outcome
}

export function setUpdaterAirgap(v: boolean): void {
  if (airgap === v) return
  airgap = v
  const status = store()
  if (v && (inFlight || flow?.status().state === 'downloading')) {
    inFlight?.controller.abort()
    inFlight = null
    flow?.discard()
    flow = null
    status.patch({ offline: true, stage: 'unavailable', result: 'airgap', checkedAt: Date.now(), targetVersion: null, progress: null })
    return
  }
  status.patch(!v && status.get().result === 'airgap'
    ? { offline: false, stage: 'idle', result: null, checkedAt: null }
    : { offline: v })
}

async function runCheck(signal: AbortSignal, request: CheckRequest): Promise<void> {
  if (airgap) {
    // No request is made. About says why, and where the setting is.
    console.log(TAG, 'skipped (air-gap mode)')
    store().patch({ stage: 'unavailable', result: 'airgap', checkedAt: Date.now() })
    return
  }
  // A development build checks when the About button asks; the unasked check
  // leaves development builds alone (see autoCheckForUpdates).
  console.log(TAG, `check starting (platform=${process.platform})`)

  // A download or a ready update is not a check in progress; leave its state.
  const stage = store().get().stage
  if (stage !== 'downloading' && stage !== 'ready' && stage !== 'installing') store().patch({ stage: 'checking' })
  if (signal.aborted) return

  // Windows: in-app download+install. Falls back to browser on failure.
  if (process.platform === 'win32') {
    const handled = await windowsAutoUpdate(signal, request)
    if (handled || signal.aborted) return
  }

  // macOS / Linux / Windows fallback
  await browserFallbackUpdate(signal, request)
}

// One check at a time: a second press while one runs gets that one, not a
// second request and a second dialog.
let inFlight: { controller: AbortController; promise: Promise<void>; request: CheckRequest } | null = null

function startCheck(auto: boolean): Promise<void> {
  if (inFlight) {
    // A press joins the check already running, and makes it an asked one.
    if (!auto) inFlight.request.auto = false
    return inFlight.promise
  }
  const request: CheckRequest = { auto }
  const controller = new AbortController()
  const { signal } = controller
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  inFlight = { controller, promise, request }
  signal.addEventListener('abort', () => resolve(), { once: true })
  void runCheck(signal, request)
    .catch((e: unknown) => {
      if (signal.aborted) return
      console.error(TAG, 'check failed unexpectedly:', (e as Error).message)
      store().patch({ stage: 'failed', result: 'failed', checkedAt: Date.now() })
    })
    .finally(() => { if (inFlight?.controller === controller) inFlight = null })
    .then(resolve, reject)
  return promise
}

/** The About button. */
export function checkForUpdates(): Promise<void> { return startCheck(false) }

/** The check nobody pressed: at launch and when the project picker comes up
 *  (rulings 96, 97). Not in a development build, which no installer updates. */
export function autoCheckForUpdates(): Promise<void> {
  if (!app.isPackaged) return Promise.resolve()
  return startCheck(true)
}
