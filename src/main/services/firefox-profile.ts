// Firefox as RedLog's isolated capture browser: its own profile directory,
// started with `-no-remote -profile <dir>`, a generated user.js that points it
// at the capture proxy and keeps its own background traffic out of the record,
// and the capture CA imported into that profile's certificate database only.
//
// Why certutil, and not the other ways Firefox can be told to trust a CA:
// - `security.enterprise_roots.enabled` reads the OS trust store. RedLog's
//   isolated browser exists so the CA never goes there, so there is nothing
//   for it to read. It is turned off here.
// - policies.json (`Certificates.Install`) is read from Firefox's install
//   directory, or the OS policy store, and applies to every profile on the
//   machine. Writing it would change the operator's own Firefox and, on macOS,
//   the signed app bundle.
// - NSS certutil writes the CA into this profile's cert9.db and nowhere else.
//   It needs the NSS tools (Homebrew `nss`, Debian/Ubuntu `libnss3-tools`),
//   which RedLog does not ship; without them the launch says so and HTTPS
//   pages show Firefox's certificate warning.
//
// Firefox has no command-line switch that pins a certificate, which is how
// the Chromium-family profile trusts the CA without any database.

import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import path from 'path'
import type { BrowserConfig } from '../../core/browser-defaults'

/** Reserved (RFC 6761) like the Chromium profile's: a host that never
 *  resolves and that the proxy is told to skip. */
const OFFLINE_SUFFIX = 'redlog-offline.invalid'

type Pref = string | number | boolean

/** The proxy URL as Firefox's manual-proxy prefs want it, or null for none. */
export function proxyHostPort(proxy: string): { host: string; port: number } | null {
  if (!proxy) return null
  try {
    const u = new URL(proxy)
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80)
    return { host: u.hostname.replace(/^\[|\]$/g, ''), port }
  } catch {
    return null
  }
}

/** Every pref the isolated Firefox profile is given, in write order. */
export function firefoxPrefs(cfg: Pick<BrowserConfig, 'proxy' | 'startUrl'>): Array<[string, Pref]> {
  const proxy = proxyHostPort(cfg.proxy)
  const offline = (what: string): string => `https://${what}.${OFFLINE_SUFFIX}/`
  return [
    // --- the capture proxy ---
    // Manual proxy for every scheme; none at all (not the system's) when the
    // config has no proxy, as the Chromium profile does.
    ['network.proxy.type', proxy ? 1 : 0],
    ...(proxy ? [
      ['network.proxy.http', proxy.host],
      ['network.proxy.http_port', proxy.port],
      ['network.proxy.ssl', proxy.host],
      ['network.proxy.ssl_port', proxy.port],
      ['network.proxy.share_proxy_settings', true],
      // Firefox, like Chrome, otherwise sends localhost direct, which hides a
      // local target from the proxy. The reserved suffix stays off the proxy
      // so the background services pointed at it below fail locally.
      ['network.proxy.allow_hijacking_localhost', true],
      ['network.proxy.no_proxies_on', `.${OFFLINE_SUFFIX}`]
    ] as Array<[string, Pref]> : []),
    // DNS over HTTPS would resolve around the proxy's view of names.
    ['network.trr.mode', 5],
    // --- trust: only the CA imported into this profile (see the top) ---
    ['security.enterprise_roots.enabled', false],
    // --- a blank start, no first-run pages ---
    ['browser.startup.page', 0],
    ['browser.startup.homepage', cfg.startUrl || 'about:blank'],
    ['browser.newtabpage.enabled', false],
    ['browser.aboutwelcome.enabled', false],
    ['browser.shell.checkDefaultBrowser', false],
    ['startup.homepage_welcome_url', ''],
    ['startup.homepage_welcome_url.additional', ''],
    ['browser.startup.homepage_override.mstone', 'ignore'],
    ['datareporting.policy.firstRunURL', ''],
    // --- Firefox's own background traffic, kept out of the record ---
    ['app.update.auto', false],
    ['app.update.enabled', false],
    ['app.normandy.enabled', false],
    ['app.shield.optoutstudies.enabled', false],
    ['messaging-system.rsexperimentloader.enabled', false],
    ['datareporting.healthreport.uploadEnabled', false],
    ['datareporting.policy.dataSubmissionEnabled', false],
    ['toolkit.telemetry.enabled', false],
    ['toolkit.telemetry.unified', false],
    ['toolkit.telemetry.server', ''],
    ['browser.ping-centre.telemetry', false],
    ['browser.safebrowsing.malware.enabled', false],
    ['browser.safebrowsing.phishing.enabled', false],
    ['browser.safebrowsing.downloads.remote.enabled', false],
    ['browser.safebrowsing.provider.google4.updateURL', ''],
    ['browser.safebrowsing.provider.mozilla.updateURL', ''],
    ['network.captive-portal-service.enabled', false],
    ['captivedetect.canonicalURL', ''],
    ['network.connectivity-service.enabled', false],
    ['extensions.update.enabled', false],
    ['extensions.getAddons.cache.enabled', false],
    ['extensions.systemAddon.update.enabled', false],
    ['browser.search.update', false],
    ['browser.search.suggest.enabled', false],
    ['browser.urlbar.suggest.searches', false],
    ['browser.urlbar.speculativeConnect.enabled', false],
    ['browser.places.speculativeConnect.enabled', false],
    ['network.prefetch-next', false],
    ['network.dns.disablePrefetch', true],
    ['network.http.speculative-parallel-limit', 0],
    ['security.OCSP.enabled', 0],
    ['security.remote_settings.crlite_filters.enabled', false],
    ['security.remote_settings.intermediates.enabled', false],
    ['identity.fxaccounts.enabled', false],
    ['dom.push.enabled', false],
    ['dom.push.serverURL', ''],
    ['browser.region.update.enabled', false],
    ['browser.region.network.url', ''],
    ['geo.provider.network.url', ''],
    ['media.gmp-manager.updateEnabled', false],
    // Remote settings has no off switch; pointed at the reserved host, which
    // the proxy skips and which never resolves.
    ['services.settings.server', offline('remote-settings') + 'v1'],
    ['media.gmp-manager.url', offline('gmp')]
  ]
}

/** user.js text for the prefs above. */
export function firefoxUserJs(cfg: Pick<BrowserConfig, 'proxy' | 'startUrl'>): string {
  const lines = firefoxPrefs(cfg).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
  return [
    '// Written by RedLog for its isolated capture profile. Rewritten on every launch.',
    ...lines,
    ''
  ].join('\n')
}

/** `-no-remote` keeps the launch from handing itself to a Firefox that is
 *  already open, which would take the operator's own profile instead. */
export function buildFirefoxArgs(cfg: Pick<BrowserConfig, 'startUrl' | 'extraArgs'>, profileDir: string): string[] {
  return ['-no-remote', '-profile', profileDir, ...cfg.extraArgs.filter(Boolean), cfg.startUrl || 'about:blank']
}

export const CA_NICKNAME = 'RedLog capture CA'

/** certutil invocations that make an empty NSS database in the profile (only
 *  when it has none) and add the CA to it as a trusted TLS issuer. */
export function certutilCommands(profileDir: string, caPath: string, hasDb: boolean): string[][] {
  const db = `sql:${profileDir}`
  return [
    ...(hasDb ? [] : [['-N', '-d', db, '--empty-password']]),
    ['-A', '-d', db, '-n', CA_NICKNAME, '-t', 'C,,', '-i', caPath]
  ]
}

const CERTUTIL_DIRS: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['/opt/homebrew/bin', '/opt/homebrew/opt/nss/bin', '/usr/local/bin', '/usr/local/opt/nss/bin'],
  linux: ['/usr/bin', '/usr/local/bin']
}

/** NSS certutil on PATH or where its packages put it. Not Windows' own
 *  `certutil.exe`, which is a different tool with the same name. */
export function findCertutil(platform: NodeJS.Platform, envPath: string, exists: (p: string) => boolean): string | null {
  if (platform === 'win32') return null
  // PATH is split the host's way; the binary is a POSIX path (NSS certutil
  // runs on macOS and Linux only), so it is joined the POSIX way.
  const dirs = [...envPath.split(path.delimiter).filter(Boolean), ...(CERTUTIL_DIRS[platform] ?? [])]
  for (const d of dirs) {
    const p = path.posix.join(d, 'certutil')
    if (exists(p)) return p
  }
  return null
}

export type FirefoxCaTrust = 'imported' | 'no-certutil' | 'failed' | 'no-ca'

/** Write user.js and import the CA. The profile directory is RedLog's own. */
export function prepareFirefoxProfile(
  cfg: Pick<BrowserConfig, 'proxy' | 'startUrl'>,
  profileDir: string,
  caPath: string | null,
  deps: { platform: NodeJS.Platform; envPath: string; run?: (bin: string, args: string[]) => void } = { platform: process.platform, envPath: process.env.PATH ?? '' }
): FirefoxCaTrust {
  mkdirSync(profileDir, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(profileDir, 'user.js'), firefoxUserJs(cfg), { mode: 0o600 })
  if (!caPath || !existsSync(caPath)) return 'no-ca'
  const certutil = findCertutil(deps.platform, deps.envPath, existsSync)
  if (!certutil) return 'no-certutil'
  const run = deps.run ?? ((bin, args) => { execFileSync(bin, args, { stdio: 'ignore', timeout: 15_000 }) })
  try {
    for (const args of certutilCommands(profileDir, caPath, existsSync(path.join(profileDir, 'cert9.db')))) run(certutil, args)
    return 'imported'
  } catch {
    return 'failed'
  }
}
