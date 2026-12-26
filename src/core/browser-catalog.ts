// The browsers RedLog can find on this machine, and which of them it can run
// as its isolated capture browser. Pure: the caller passes the platform, the
// environment and a file-exists check, so every platform's list is testable on
// any machine. No imports: the renderer bundles this file for its labels.

export type BrowserFamily = 'chromium' | 'firefox'

export type BrowserId = 'chrome' | 'chromium' | 'brave' | 'edge' | 'vivaldi' | 'arc' | 'firefox'

/** Why a browser that was found cannot be RedLog's capture browser. */
export type UnsupportedReason = 'arc-no-switches'

export interface DetectedBrowser {
  id: BrowserId
  name: string
  family: BrowserFamily
  path: string
  /** Absent when RedLog can launch it isolated, behind its proxy. */
  unsupported?: UnsupportedReason
}

interface CatalogEntry {
  id: BrowserId
  name: string
  family: BrowserFamily
  unsupported?: UnsupportedReason
}

/** In the order auto-detect prefers them: the first supported one found wins.
 *  Chrome first, as before this list existed; Firefox last, because RedLog
 *  reads page visits and the console only from a Chromium-family browser. */
export const BROWSER_CATALOG: readonly CatalogEntry[] = Object.freeze([
  { id: 'chrome', name: 'Google Chrome', family: 'chromium' },
  { id: 'chromium', name: 'Chromium', family: 'chromium' },
  { id: 'brave', name: 'Brave', family: 'chromium' },
  { id: 'edge', name: 'Microsoft Edge', family: 'chromium' },
  { id: 'vivaldi', name: 'Vivaldi', family: 'chromium' },
  // Arc is built on Chromium but is not started as a Chromium binary: it
  // takes none of Chromium's command-line switches that RedLog depends on
  // (--user-data-dir, --proxy-server, the certificate pin), so it cannot be
  // given RedLog's own profile or proxy. Listed so the operator sees why,
  // not hidden. Not verified on a real Arc: none was installed where this
  // was written.
  { id: 'arc', name: 'Arc', family: 'chromium', unsupported: 'arc-no-switches' },
  { id: 'firefox', name: 'Firefox', family: 'firefox' }
])

export interface CatalogEnv {
  /** %LOCALAPPDATA%, %PROGRAMFILES%, %PROGRAMFILES(X86)% on Windows. */
  LOCALAPPDATA?: string
  PROGRAMFILES?: string
  'PROGRAMFILES(X86)'?: string
}

/** Every path a browser is installed at, most common first. */
export function candidatePaths(id: BrowserId, platform: NodeJS.Platform, home: string, env: CatalogEnv = {}): string[] {
  if (platform === 'darwin') {
    const app = MAC_APPS[id]
    if (!app) return []
    const inBundle = `${app[0]}.app/Contents/MacOS/${app[1]}`
    return [`/Applications/${inBundle}`, `${home}/Applications/${inBundle}`]
  }
  if (platform === 'win32') {
    const roots = WIN_PATHS[id]
    if (!roots) return []
    const pf = env.PROGRAMFILES || 'C:\\Program Files'
    const pf86 = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
    const local = env.LOCALAPPDATA ?? ''
    // Per-user installs (`Chrome for me only`, Vivaldi's default) land under
    // %LOCALAPPDATA% and are what a non-admin installer produces. Audit P2-5.
    return roots.flatMap(([where, rel]) =>
      where === 'pf' ? [`${pf}\\${rel}`, `${pf86}\\${rel}`]
        : local ? [`${local}\\${rel}`] : [])
  }
  return (LINUX_PATHS[id] ?? []).slice()
}

const MAC_APPS: Partial<Record<BrowserId, [string, string]>> = {
  chrome: ['Google Chrome', 'Google Chrome'],
  chromium: ['Chromium', 'Chromium'],
  brave: ['Brave Browser', 'Brave Browser'],
  edge: ['Microsoft Edge', 'Microsoft Edge'],
  vivaldi: ['Vivaldi', 'Vivaldi'],
  arc: ['Arc', 'Arc'],
  firefox: ['Firefox', 'firefox']
}

const WIN_PATHS: Partial<Record<BrowserId, Array<['pf' | 'local', string]>>> = {
  chrome: [['pf', 'Google\\Chrome\\Application\\chrome.exe'], ['local', 'Google\\Chrome\\Application\\chrome.exe']],
  chromium: [['local', 'Chromium\\Application\\chrome.exe']],
  brave: [['pf', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'], ['local', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe']],
  edge: [['pf', 'Microsoft\\Edge\\Application\\msedge.exe'], ['local', 'Microsoft\\Edge\\Application\\msedge.exe']],
  vivaldi: [['local', 'Vivaldi\\Application\\vivaldi.exe'], ['pf', 'Vivaldi\\Application\\vivaldi.exe']],
  // Arc for Windows is a Store (MSIX) app; its execution alias is the path a
  // launcher can see.
  arc: [['local', 'Microsoft\\WindowsApps\\Arc.exe']],
  firefox: [['pf', 'Mozilla Firefox\\firefox.exe']]
}

const LINUX_PATHS: Partial<Record<BrowserId, string[]>> = {
  chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'],
  chromium: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
  brave: ['/usr/bin/brave-browser'],
  edge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
  vivaldi: ['/usr/bin/vivaldi', '/usr/bin/vivaldi-stable'],
  firefox: ['/usr/bin/firefox', '/snap/bin/firefox']
}

/** Every catalogued browser installed here, in catalogue order, each at the
 *  first of its paths that exists. */
export function detectBrowsers(
  platform: NodeJS.Platform,
  exists: (p: string) => boolean,
  home: string,
  env: CatalogEnv = {}
): DetectedBrowser[] {
  const found: DetectedBrowser[] = []
  for (const entry of BROWSER_CATALOG) {
    const path = candidatePaths(entry.id, platform, home, env).find(exists)
    if (!path) continue
    found.push({ id: entry.id, name: entry.name, family: entry.family, path, ...(entry.unsupported ? { unsupported: entry.unsupported } : {}) })
  }
  return found
}

/** The browser a config launches: an explicit `binary` path wins, then the
 *  chosen browser, then (no choice) the first supported one found. A chosen
 *  browser that is gone or unsupported is an error, not another browser. A binary path RedLog cannot place is treated as Chromium-family,
 *  as every binary path was before this list existed. */
export function resolveBrowser(
  cfg: { binary: string; choice?: string },
  found: readonly DetectedBrowser[]
): { path: string; family: BrowserFamily; id: BrowserId | null } | { error: 'none-found' | 'unsupported' | 'chosen-missing'; id?: string } {
  if (cfg.binary) {
    const known = found.find((b) => b.path === cfg.binary)
    if (known?.unsupported) return { error: 'unsupported', id: known.id }
    return { path: cfg.binary, family: known?.family ?? familyOfPath(cfg.binary), id: known?.id ?? null }
  }
  if (cfg.choice) {
    const chosen = found.find((b) => b.id === cfg.choice)
    if (chosen?.unsupported) return { error: 'unsupported', id: chosen.id }
    if (chosen) return { path: chosen.path, family: chosen.family, id: chosen.id }
    // Not silently another browser: the operator picked this one.
    return { error: 'chosen-missing', id: cfg.choice }
  }
  const first = found.find((b) => !b.unsupported)
  return first ? { path: first.path, family: first.family, id: first.id } : { error: 'none-found' }
}

/** A custom path to a Firefox binary is still a Firefox. */
export function familyOfPath(binary: string): BrowserFamily {
  const base = binary.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  return /^firefox(\.exe|-bin|-esr)?$/.test(base) ? 'firefox' : 'chromium'
}
