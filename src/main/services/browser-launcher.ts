import { spawn, ChildProcess } from 'child_process'
import { existsSync, mkdirSync } from 'fs'
import path from 'path'
import os from 'os'
import type { BrowserConfig } from '../../core/browser-defaults'
import { detectBrowsers as detectBrowsersOn, resolveBrowser, BROWSER_CATALOG, type BrowserFamily, type DetectedBrowser } from '../../core/browser-catalog'
import { buildFirefoxArgs, prepareFirefoxProfile, type FirefoxCaTrust } from './firefox-profile'

// The browsers this machine has, from the catalogue (core/browser-catalog.ts).
export function detectBrowsers(): DetectedBrowser[] {
  return detectBrowsersOn(os.platform(), existsSync, os.homedir(), {
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    PROGRAMFILES: process.env.PROGRAMFILES,
    'PROGRAMFILES(X86)': process.env['PROGRAMFILES(X86)']
  })
}

/** The browser auto-detect would launch: the first supported one found. */
export function detectBrowser(): string | null {
  const r = resolveBrowser({ binary: '' }, detectBrowsers())
  return 'path' in r ? r.path : null
}

// Chrome's own background traffic, kept out of the engagement record.
//
// Measured on a FRESH isolated profile, browser launched and then left alone
// for 25 seconds with nothing navigated to: 47 `scanner.http_request_start`
// rows (optimizationguide-pa.googleapis.com model downloads, gstatic,
// clients2.google.com), an 11 MB `http-body-index.db`, and — worst — three
// chained `credential_use` rows tagged MITRE T1078 (Valid Accounts) for
// Chrome's GCM registration against android.clients.google.com. None of that
// is the operator, and all of it ships to the client inside events.jsonl.
//
// This profile is RedLog's own, so the fix belongs here rather than in a
// filter downstream: traffic never generated needs no classifying. Only
// applied with `isolateProfile`, because an operator pointed at their own
// profile has chosen their own browser's behaviour and we do not override it.
/** Reserved (RFC 6761) and distinct from the HTTP check's
 *  `redlog.verify.invalid`, which must go through the proxy. */
const OFFLINE_SUFFIX = 'redlog-offline.invalid'

const QUIET_ARGS = [
  // The umbrella switch: variations seed, field trials, GCM/push
  // registration, the safe-browsing and component update fetches.
  '--disable-background-networking',
  // Not covered by the umbrella on every channel, so named too.
  '--disable-component-update',
  '--disable-domain-reliability',
  '--disable-sync',
  '--disable-features=OptimizationHints,OptimizationGuideModelDownloading,MediaRouter,Translate,'
    + 'NetworkTimeServiceQuerying,InterestFeedContentSuggestions,CalculateNativeWinOcclusion,'
    // #182, measured through the capture proxy on an idle about:blank tab:
    // PreconnectToSearch opens a socket to www.google.com; the omnibox AI Mode
    // eligibility service (`Aim*`) fetches www.google.com/async/folae.
    + 'PreconnectToSearch,AimEnabled,AimServerEligibilityEnabled,'
    + 'AimServerRequestOnStartupEnabled,AimServerRequestOnIdentityChangeEnabled,'
    // #38, measured on macOS (Chrome 159) through the managed proxy: with the
    // rest of this list in place, the only requests a three-page browse added
    // outside scope were autofill's field-type lookups for each form the
    // pages showed (POST content-autofill.googleapis.com). Local autofill
    // keeps working; only the server lookup stops.
    + 'AutofillServerCommunication',
  // Chrome's own bundled component extensions are what register for GCM
  // (android.clients.google.com/c2dm) and poll the update service. This does
  // NOT touch extensions the operator installs — those are often the point of
  // using a real browser on an engagement.
  '--disable-component-extensions-with-background-pages',
  '--disable-default-apps',
  '--no-pings',
  // Chrome's first-run and promo fetches.
  '--disable-client-side-phishing-detection',
  '--safebrowsing-disable-auto-update',
  '--metrics-recording-only',
  '--disable-search-engine-choice-screen',
  // Unbranded Chromium builds apply a testing field-trial config by default,
  // and it turns on search preconnect/prefetch: a `www.google.com/warmup.html`
  // fetch within seconds of launch with nothing typed. Measured through the
  // capture proxy (#182): gone with this switch. Playwright passes it too.
  '--disable-field-trial-config',
  // #182: two background services no switch turns off — the Gaia cookie
  // reconciler (POST accounts.google.com/ListAccounts, five times a minute)
  // and GCM device check-in (POST android.clients.google.com/checkin). Both
  // take their endpoint from a switch, so they are pointed at a reserved
  // `.invalid` host that bypasses the proxy (OFFLINE_BYPASS below): the
  // request never resolves, never leaves the machine and is never recorded.
  // Pages the operator opens, accounts.google.com included, are unaffected;
  // only Chrome's own profile sign-in to Google stops working, which a
  // capture profile with sync off does not use.
  `--gaia-url=https://gaia.${OFFLINE_SUFFIX}`,
  `--gcm-checkin-url=https://gcm.${OFFLINE_SUFFIX}/checkin`
]

// #275: Chrome keys the profile's cookie and password store from the OS
// secret store: the login keychain on macOS ("Chrome Safe Storage"), the
// desktop keyring on Linux. With no usable one (a fresh account, a managed
// Mac, an SSH session, a HOME without Library/Keychains), the first navigation
// waits on it: measured on macOS 27.3 with Chrome 159 under a HOME with no
// keychain, 2.6-6.7 s before the first page loaded, against 0.3-0.9 s with
// the switch; the original report saw it hang outright. A locked keychain can
// also put up an unlock prompt.
//
// RedLog's own profile does not need the OS store, so it does not ask it.
// What that costs: the profile's cookies and saved logins are encrypted with
// a fixed key instead, so at rest they are as readable as the rest of the
// project folder (0700), which already holds every captured request and
// response, cookies included. A profile made before this change loses its
// cookies and saved logins once, because they were encrypted with the
// keychain's key. The operator's own profile is given these switches only
// under the e2e harness, whose fake HOME never has a keychain: there a real
// Chrome otherwise puts up macOS's "keychain not found" dialog on the
// owner's screen. Windows keys the store from DPAPI and has no such wait.
function secretStoreArgs(platform: NodeJS.Platform): string[] {
  if (platform === 'darwin') return ['--use-mock-keychain']
  if (platform === 'linux') return ['--password-store=basic']
  return []
}

/** `trustSpki`: the managed proxy CA's public-key pin. RedLog's own profile
 *  trusts that one CA by it, so HTTPS works without a root certificate in the
 *  OS trust store. Every other certificate is still checked, and the operator's
 *  own profile is never pinned. Chrome ignores the switch without
 *  --user-data-dir, which only the isolated profile passes. */
export function buildArgs(
  cfg: BrowserConfig,
  profileDir: string,
  opts: { trustSpki?: string | null; platform?: NodeJS.Platform; e2e?: boolean } = {}
): string[] {
  const args: string[] = []
  if (cfg.proxy) {
    args.push(`--proxy-server=${cfg.proxy}`)
    // Chrome otherwise bypasses the proxy for localhost, which hides exactly
    // the traffic an operator testing a local target wants captured.
    // RedLog's own profile also sends the redirected background services
    // (QUIET_ARGS) direct, where they fail to resolve instead of reaching
    // mitmproxy. Nothing real lives under `.invalid`.
    args.push(cfg.isolateProfile
      ? `--proxy-bypass-list=<-loopback>;*.${OFFLINE_SUFFIX}`
      : '--proxy-bypass-list=<-loopback>')
  }
  // #99: the protocol runs over the pipe on fds 3 and 4 (spawned below), not a
  // TCP port. A port has no authentication, so any local program could drive
  // a browser logged in to the target; a fixed one also let another Chrome on
  // it be mistaken for this one. The port number is no longer passed: it is
  // for reading a Chrome the operator started themselves. Zero still means
  // what it always did here, that RedLog does not read this browser at all,
  // so an operator who turned that off is not turned back on. Someone who
  // wants a port on this browser too can add one in extraArgs; Chrome serves
  // both.
  if (cfg.cdpPort > 0) args.push(PIPE_FLAG)
  if (cfg.isolateProfile || opts.e2e) args.push(...secretStoreArgs(opts.platform ?? process.platform))
  if (cfg.isolateProfile) {
    args.push(`--user-data-dir=${profileDir}`)
    args.push('--no-first-run', '--no-default-browser-check')
    args.push(...QUIET_ARGS)
    if (opts.trustSpki) args.push(`--ignore-certificate-errors-spki-list=${opts.trustSpki}`)
  }
  if (cfg.ignoreCertErrors) args.push('--ignore-certificate-errors')
  args.push(...cfg.extraArgs.filter(Boolean))
  // With no start URL Chrome opens its New Tab Page, which is a real page
  // load against google.com — the promos, the OneGoogle bar, the doodle, the
  // logo from gstatic, the omnibox suggestion prefetch. Through the capture
  // proxy that is ~40 requests of the operator's browser fetching Google's
  // homepage furniture, recorded as engagement traffic before the operator
  // has typed anything. `about:blank` is the honest starting point for a
  // browser whose whole purpose is to be pointed at a target. Only applied
  // for RedLog's own profile, and any startUrl the operator sets still wins.
  args.push(cfg.startUrl || (cfg.isolateProfile ? 'about:blank' : ''))
  return args.filter(Boolean)
}

const PIPE_FLAG = '--remote-debugging-pipe'

let child: ChildProcess | null = null
let childHasPipe = false

/** The running capture browser's protocol pipe, or null. The shape is the
 *  connector's `CdpPipe`, restated rather than imported so the launcher does
 *  not become an importer of the capture-browser extension. */
export function browserPipe(): { input: NodeJS.WritableStream; output: NodeJS.ReadableStream } | null {
  if (!isBrowserRunning() || !childHasPipe) return null
  const input = child?.stdio[3] as NodeJS.WritableStream | null | undefined
  const output = child?.stdio[4] as NodeJS.ReadableStream | null | undefined
  return input && output ? { input, output } : null
}

// The launcher already learned the browser was gone -- `child.on('exit')` --
// and told nobody. So closing the window yourself left the title-bar control
// still offering to stop a browser that no longer existed, and left the CDP
// monitor polling a dead port for the rest of the session. The operator
// closing their own browser is the ordinary way a capture session ends; it
// should not be the one way RedLog misses it.
type ExitListener = () => void
const exitListeners = new Set<ExitListener>()

/** Called once per launched browser, whoever ended it. */
export function onBrowserExit(cb: ExitListener): () => void {
  exitListeners.add(cb)
  return () => exitListeners.delete(cb)
}

function announceExit(): void {
  for (const cb of exitListeners) {
    try { cb() } catch { /* a listener must not strand the others */ }
  }
}

export type LaunchErrorCode = 'already-running' | 'chosen-missing' | 'unsupported' | 'none-found' | 'binary-missing' | 'firefox-needs-isolation'

export interface LaunchResult {
  ok: boolean
  pid?: number
  binary?: string
  args?: string[]
  profileDir?: string
  /** English, for logs and the CLI. The UI shows `code` instead. */
  error?: string
  /** Why a launch did not start, for the UI to say in the operator's language. */
  code?: LaunchErrorCode
  /** The browser `code` is about, by its catalogue name. */
  name?: string
  /** Set by `settleLaunch` once the browser has answered (or not) on its pipe. */
  transport?: 'pipe' | 'none'
  /** The browser's own product string, from `Browser.getVersion`. */
  product?: string
  /** Why `transport` is `none`: no answer in time, the operator turned the
   *  pipe off, or a Firefox, which has no pipe. */
  reason?: 'no_answer' | 'disabled' | 'not_chromium'
  /** Started, but RedLog cannot read it, so it is not recording it. */
  unrecorded?: boolean
  family?: BrowserFamily
  /** Firefox: whether the capture CA is in its profile (firefox-profile.ts). */
  caTrust?: FirefoxCaTrust
}

export function isBrowserRunning(): boolean {
  return !!child && child.exitCode === null && !child.killed
}

export function launchBrowser(cfg: BrowserConfig, projectDir: string, opts: { trustSpki?: string | null; caPath?: string | null; e2e?: boolean } = {}): LaunchResult {
  if (isBrowserRunning()) {
    return { ok: false, code: 'already-running', error: 'A RedLog browser is already running', pid: child?.pid }
  }

  const resolved = resolveBrowser(cfg, detectBrowsers())
  if ('error' in resolved) {
    const name = BROWSER_CATALOG.find((b) => b.id === resolved.id)?.name ?? resolved.id
    if (resolved.error === 'unsupported') return { ok: false, code: 'unsupported', name, error: `${name} cannot be RedLog's capture browser: it takes no command-line switches for a profile or a proxy.` }
    if (resolved.error === 'chosen-missing') return { ok: false, code: 'chosen-missing', name, error: `${name} is not installed here. Choose another browser in Settings.` }
    return { ok: false, code: 'none-found', error: 'No supported browser found. Choose one or set the binary path in Settings.' }
  }
  const binary = resolved.path
  if (!existsSync(binary)) {
    return { ok: false, code: 'binary-missing', name: binary, error: `Browser binary not found: ${binary}` }
  }
  const family = resolved.family

  if (family === 'firefox') {
    // Path A only. The operator's own Firefox is theirs to point at the proxy
    // (path B); RedLog never starts or locks that profile.
    if (!cfg.isolateProfile) return { ok: false, code: 'firefox-needs-isolation', error: 'RedLog starts Firefox only with its own profile. Point your own Firefox at the proxy instead.' }
    const profileDir = path.join(projectDir, 'browser-profile-firefox')
    const caTrust = prepareFirefoxProfile(cfg, profileDir, opts.caPath ?? null)
    return spawnBrowser(binary, buildFirefoxArgs(cfg, profileDir), profileDir, { family, caTrust })
  }

  const profileDir = path.join(projectDir, 'browser-profile')
  if (cfg.isolateProfile) mkdirSync(profileDir, { recursive: true, mode: 0o700 })

  return spawnBrowser(binary, buildArgs(cfg, profileDir, opts), profileDir, { family })
}

function spawnBrowser(binary: string, args: string[], profileDir: string, extra: Pick<LaunchResult, 'family' | 'caTrust'>): LaunchResult {
  try {
    // fds 3 and 4 are the --remote-debugging-pipe. Chrome exits when they
    // close, so a RedLog that dies takes its capture browser with it.
    childHasPipe = args.includes(PIPE_FLAG)
    const spawned = spawn(binary, args, { detached: true, stdio: childHasPipe ? ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] : 'ignore' })
    child = spawned
    spawned.unref()
    spawned.on('exit', () => {
      // The pipe ends of a browser that is gone would otherwise stay open, and
      // a later write to them is an unhandled 'error'. Optional: a test
      // double has no stdio.
      spawned.stdio?.[3]?.destroy()
      spawned.stdio?.[4]?.destroy()
      // Only this browser's own handle: a newer launch may already hold `child`
      // (stopBrowser clears it before this event arrives).
      if (child === spawned) child = null
      announceExit()
    })
    return { ok: true, pid: spawned.pid, binary, args, profileDir, ...extra }
  } catch (e) {
    child = null
    return { ok: false, error: (e as Error).message }
  }
}

export function stopBrowser(): boolean {
  if (!isBrowserRunning()) return false
  try { child!.kill() } catch { /* already gone */ }
  // Cleared here as well as in the exit handler: kill() is asynchronous, and
  // a status read between the two would say the browser was still running.
  // Whichever path clears it, listeners hear exactly once -- `announceExit`
  // runs from the exit handler only, which fires for a killed child too.
  child = null
  return true
}
